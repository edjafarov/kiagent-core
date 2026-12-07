import type {
  LookoutBlockDecl,
  LookoutRecipeDecl,
  SourcePollInput,
  SourcePollResult,
} from '../../shared/lookout-blocks';
import { checkSchema } from '../../shared/params-schema';

const CORE_TIMEOUT_MS = 5_000;
const EXTENSION_TIMEOUT_MS = 30_000;
const MAX_ITEMS = 500;
const MAX_KEY = 300;
const NAME_RE = /^[a-z0-9-]{1,40}$/;

export class BlockMissing extends Error {
  constructor(id: string) {
    super(`block ${id} is not registered`);
    this.name = 'BlockMissing';
  }
}

export interface BlockRegistry {
  registerCore(
    decl: LookoutBlockDecl,
    poll: (
      i: SourcePollInput,
      signal: AbortSignal,
    ) => Promise<SourcePollResult>,
  ): void;
  setExtension(
    extensionId: string,
    owner: { title: string; hasNet: boolean } | null,
    blocks: LookoutBlockDecl[],
    recipes: LookoutRecipeDecl[],
    call: (
      name: string,
      input: unknown,
      opts: { timeoutMs: number },
    ) => Promise<unknown>,
  ): { refused: { name: string; why: string }[] };
  catalog(): {
    blocks: (LookoutBlockDecl & { owner: string })[];
    recipes: (LookoutRecipeDecl & { owner: string })[];
  };
  block(id: string): { decl: LookoutBlockDecl; owner: string } | null;
  recipe(id: string): LookoutRecipeDecl | null;
  poll(id: string, input: SourcePollInput): Promise<SourcePollResult>;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Returns the normalised answer, or a sentence saying why it is malformed. */
function validateAnswer(a: unknown): SourcePollResult | string {
  if (!isObj(a)) return 'not an object';
  if (a.status === 'unavailable') {
    if (typeof a.reason !== 'string' || a.reason === '') {
      return 'unavailable without a reason';
    }
    return { status: 'unavailable', reason: a.reason };
  }
  if (a.status !== 'ok') return 'status must be "ok" or "unavailable"';
  if (!Array.isArray(a.items)) return 'items must be a list';
  if (a.items.length > MAX_ITEMS) return `more than ${MAX_ITEMS} items`;
  const items: Extract<SourcePollResult, { status: 'ok' }>['items'] = [];
  for (const [i, it] of a.items.entries()) {
    if (!isObj(it)) return `item ${i} is not an object`;
    if (typeof it.key !== 'string' || it.key === '')
      return `item ${i} has no key`;
    if (it.key.length > MAX_KEY)
      return `item ${i} has a key longer than ${MAX_KEY} characters`;
    if (
      it.at !== undefined &&
      (typeof it.at !== 'number' || !Number.isFinite(it.at))
    ) {
      return `item ${i} has a bad "at"`;
    }
    if (it.value !== undefined && typeof it.value !== 'string') {
      return `item ${i} has a bad "value"`;
    }
    if (
      it.docIds !== undefined &&
      !(
        Array.isArray(it.docIds) &&
        it.docIds.every((d) => typeof d === 'string')
      )
    ) {
      return `item ${i} has bad "docIds"`;
    }
    const data = it.data ?? {};
    if (!isObj(data)) return `item ${i} has bad "data"`;
    for (const v of Object.values(data)) {
      if (
        v !== null &&
        typeof v !== 'string' &&
        typeof v !== 'number' &&
        typeof v !== 'boolean'
      ) {
        return `item ${i} has non-scalar "data"`;
      }
    }
    items.push({
      key: it.key,
      ...(it.at !== undefined ? { at: it.at as number } : {}),
      ...(it.value !== undefined ? { value: it.value as string } : {}),
      ...(it.docIds !== undefined ? { docIds: it.docIds as string[] } : {}),
      data: data as Record<string, string | number | boolean | null>,
    });
  }
  return a.state !== undefined
    ? { status: 'ok', items, state: a.state }
    : { status: 'ok', items };
}

function withTimeout<T>(
  run: () => Promise<T>,
  ms: number,
  id: string,
  onTimeout?: () => void,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      onTimeout?.();
      reject(new Error(`block ${id} timed out after ${ms} ms`));
    }, ms);
  });
  return Promise.race([run(), timeout]).finally(() => clearTimeout(timer));
}

export function createBlockRegistry(
  opts: { coreTimeoutMs?: number; extensionTimeoutMs?: number } = {},
): BlockRegistry {
  const coreMs = opts.coreTimeoutMs ?? CORE_TIMEOUT_MS;
  const extMs = opts.extensionTimeoutMs ?? EXTENSION_TIMEOUT_MS;

  type Entry = {
    decl: LookoutBlockDecl;
    owner: string;
    run: (i: SourcePollInput) => Promise<unknown>;
  };
  const core = new Map<string, Entry>();
  const recipes = new Map<
    string,
    { decl: LookoutRecipeDecl; owner: string; ext: string | null }
  >();
  const extensions = new Map<string, Map<string, Entry>>();

  const find = (id: string): Entry | undefined => {
    const c = core.get(id);
    if (c) return c;
    for (const m of extensions.values()) {
      const e = m.get(id);
      if (e) return e;
    }
    return undefined;
  };

  const idProblem = (id: string, extensionId: string): string | null => {
    const prefix = `${extensionId}/`;
    if (!id.startsWith(prefix)) return `id must start with ${prefix}`;
    if (!NAME_RE.test(id.slice(prefix.length))) {
      return 'name must be 1 to 40 characters of a-z, 0-9 and -';
    }
    return null;
  };

  return {
    registerCore(decl, poll) {
      if (!decl.id.startsWith('core/')) {
        throw new Error(`core block id ${decl.id} must start with core/`);
      }
      core.set(decl.id, {
        decl,
        owner: 'core',
        run: (input) => {
          const ctl = new AbortController();
          return withTimeout(
            () => poll(input, ctl.signal),
            coreMs,
            decl.id,
            () => ctl.abort(),
          );
        },
      });
    },

    setExtension(extensionId, owner, blocks, recipeDecls, call) {
      extensions.delete(extensionId);
      for (const [id, r] of recipes)
        if (r.ext === extensionId) recipes.delete(id);
      const refused: { name: string; why: string }[] = [];
      if (owner === null) return { refused };

      const map = new Map<string, Entry>();
      for (const decl of blocks) {
        const why =
          idProblem(decl.id, extensionId) ??
          (decl.role !== 'source'
            ? 'only source blocks are supported'
            : null) ??
          (decl.effect !== undefined &&
          decl.effect !== 'private' &&
          decl.effect !== 'draft'
            ? 'effect must be private or draft'
            : null) ??
          checkSchema(decl.params) ??
          (owner.hasNet && decl.egress === null
            ? 'an extension with network access must say what leaves the device (egress)'
            : null);
        if (why) {
          refused.push({ name: decl.id, why });
          continue;
        }
        const name = decl.id.slice(extensionId.length + 1);
        map.set(decl.id, {
          decl,
          owner: owner.title,
          run: (input) =>
            withTimeout(
              () => call(name, input, { timeoutMs: extMs }),
              extMs,
              decl.id,
            ),
        });
      }
      extensions.set(extensionId, map);

      for (const decl of recipeDecls) {
        const why = idProblem(decl.id, extensionId) ?? checkSchema(decl.params);
        if (why) {
          refused.push({ name: decl.id, why });
          continue;
        }
        recipes.set(decl.id, { decl, owner: owner.title, ext: extensionId });
      }
      return { refused };
    },

    catalog() {
      const blocks: (LookoutBlockDecl & { owner: string })[] = [];
      for (const e of core.values()) blocks.push({ ...e.decl, owner: e.owner });
      for (const m of extensions.values()) {
        for (const e of m.values()) blocks.push({ ...e.decl, owner: e.owner });
      }
      return {
        blocks,
        recipes: [...recipes.values()].map((r) => ({
          ...r.decl,
          owner: r.owner,
        })),
      };
    },

    block(id) {
      const e = find(id);
      return e ? { decl: e.decl, owner: e.owner } : null;
    },

    recipe(id) {
      return recipes.get(id)?.decl ?? null;
    },

    async poll(id, input) {
      const e = find(id);
      if (!e) throw new BlockMissing(id);
      const answer = validateAnswer(await e.run(input));
      if (typeof answer === 'string') {
        throw new Error(`block ${id} returned a malformed answer: ${answer}`);
      }
      return answer;
    },
  };
}
