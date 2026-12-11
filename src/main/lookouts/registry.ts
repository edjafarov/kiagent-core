import type {
  LookoutBlockDecl,
  LookoutRecipeDecl,
  SourcePollInput,
  SourcePollResult,
} from '../../shared/lookout-blocks';
import { checkParams, checkSchema } from '../../shared/params-schema';
import { PLACEHOLDER } from './describe';

/** From when a core block's own work starts (its query is sent). */
const CORE_TIMEOUT_MS = 5_000;
/** Queued behind other reads and queries before that: busy, not broken. */
const CORE_WAIT_MS = 120_000;
const EXTENSION_TIMEOUT_MS = 30_000;
const MAX_ITEMS = 500;
const MAX_KEY = 300;
const MAX_VALUE = 500;
const MAX_TITLE = 200;
const MAX_DETAIL = 400;
const MAX_DATA_ENTRIES = 30;
const MAX_DATA_STRING = 1000;
const MAX_DATA_KEY = 60;
const MAX_DOC_IDS = 20;
const MAX_DOC_ID = 120;
const MAX_REASON = 300;
const MAX_STATE_BYTES = 64 * 1024;
const NAME_RE = /^[a-z0-9-]{1,40}$/;

export class BlockMissing extends Error {
  constructor(id: string) {
    super(`block ${id} is not registered`);
    this.name = 'BlockMissing';
  }
}

/** A block that ran past its time limit. */
export class BlockTimeout extends Error {
  constructor(id: string, ms: number) {
    super(`block ${id} timed out after ${ms} ms`);
    this.name = 'BlockTimeout';
  }
}

/** A block whose work never started within the wait limit, queued behind
 *  other work: the source could not be checked now, which is not the
 *  definition failing. */
export class BlockBusy extends Error {
  constructor(waitMs: number) {
    super(`KIAgent was too busy to start this check within ${waitMs / 1000} s`);
    this.name = 'BlockBusy';
  }
}

export type CorePoll = (
  i: SourcePollInput,
  signal: AbortSignal,
  /** Call when the block's own work starts (e.g. its query is sent): the
   *  time limit counts from here. Only read with `reportsStart`. */
  started: () => void,
) => Promise<SourcePollResult>;

export interface BlockRegistry {
  registerCore(
    decl: LookoutBlockDecl,
    poll: CorePoll,
    opts?: { reportsStart?: boolean },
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
    if (a.reason.length > MAX_REASON)
      return `reason longer than ${MAX_REASON} characters`;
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
    if (typeof it.value === 'string' && it.value.length > MAX_VALUE) {
      return `item ${i} has a value longer than ${MAX_VALUE} characters`;
    }
    for (const [field, max] of [
      ['title', MAX_TITLE],
      ['detail', MAX_DETAIL],
    ] as const) {
      const v = it[field];
      if (v !== undefined && typeof v !== 'string') {
        return `item ${i} has a bad "${field}"`;
      }
      if (typeof v === 'string' && Array.from(v).length > max) {
        return `item ${i} has a ${field} longer than ${max} characters`;
      }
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
    if (Array.isArray(it.docIds)) {
      if (it.docIds.length > MAX_DOC_IDS) {
        return `item ${i} has more than ${MAX_DOC_IDS} docIds`;
      }
      if (it.docIds.some((d: string) => d.length > MAX_DOC_ID)) {
        return `item ${i} has a docId longer than ${MAX_DOC_ID} characters`;
      }
    }
    const data = it.data ?? {};
    if (!isObj(data)) return `item ${i} has bad "data"`;
    if (Object.keys(data).length > MAX_DATA_ENTRIES) {
      return `item ${i} has more than ${MAX_DATA_ENTRIES} data entries`;
    }
    for (const [dk, v] of Object.entries(data)) {
      if (dk.length > MAX_DATA_KEY) {
        return `item ${i} has a data key longer than ${MAX_DATA_KEY} characters`;
      }
      if (typeof v === 'string' && v.length > MAX_DATA_STRING) {
        return `item ${i} has a data string longer than ${MAX_DATA_STRING} characters`;
      }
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
      ...(it.title !== undefined ? { title: it.title as string } : {}),
      ...(it.detail !== undefined ? { detail: it.detail as string } : {}),
      ...(it.value !== undefined ? { value: it.value as string } : {}),
      ...(it.docIds !== undefined ? { docIds: it.docIds as string[] } : {}),
      data: data as Record<string, string | number | boolean | null>,
    });
  }
  if (
    a.asOf !== undefined &&
    (typeof a.asOf !== 'number' || !Number.isFinite(a.asOf))
  ) {
    return 'asOf must be a finite number';
  }
  const asOf = a.asOf === undefined ? {} : { asOf: a.asOf as number };
  if (a.state === undefined) return { status: 'ok', items, ...asOf };
  let json: string | undefined;
  try {
    json = JSON.stringify(a.state);
  } catch {
    json = undefined;
  }
  if (json === undefined) return 'state is not JSON-serialisable';
  if (Buffer.byteLength(json) > MAX_STATE_BYTES)
    return 'state is larger than 64 KB';
  return { status: 'ok', items, state: JSON.parse(json) as unknown, ...asOf };
}

const DANGEROUS = ['__proto__', 'constructor', 'prototype'];

const ONLY_SOURCES = 'only source blocks can be contributed in this version';

/** Non-empty text of at most `max` characters (code points), or the reason. */
function textProblem(v: unknown, name: string, max: number): string | null {
  return typeof v === 'string' && v !== '' && Array.from(v).length <= max
    ? null
    : `${name} must be 1 to ${max} characters`;
}

function recipeProblem(decl: LookoutRecipeDecl): string | null {
  const declared = Object.keys(decl.params.properties);
  const required = decl.params.required ?? [];
  let problem: string | null = null;
  // Steps and endings are not contributed in this version.
  const given = decl.definition;
  if (
    isObj(given) &&
    ['steps', 'endings'].some((k) => Array.isArray(given[k]) && given[k].length)
  ) {
    return ONLY_SOURCES;
  }
  const walk = (v: unknown): void => {
    if (problem) return;
    if (typeof v === 'string') {
      const m = /^\{\{([A-Za-z0-9_]+)\}\}$/.exec(v);
      if (m && !declared.includes(m[1])) {
        problem = `recipe ${decl.id} uses {{${m[1]}}}, which is not one of its parameters`;
      } else if (m && !required.includes(m[1])) {
        problem = `recipe references optional parameter "${m[1]}"`;
      }
    } else if (Array.isArray(v)) {
      v.forEach(walk);
    } else if (isObj(v)) {
      for (const k of Object.keys(v)) {
        if (DANGEROUS.includes(k)) {
          problem = `recipe ${decl.id} uses the key "${k}", which is not allowed`;
          return;
        }
        walk(v[k]);
      }
    }
  };
  walk(decl.definition);
  return problem ?? displayProblem(decl, declared, required);
}

/** The recipe's plain words: text of the right size whose `{{name}}`
 *  placeholders are all required parameters of the recipe, so none stays
 *  unfilled. */
function displayProblem(
  decl: LookoutRecipeDecl,
  declared: string[],
  required: string[],
): string | null {
  const shown = decl.display;
  if (shown === undefined) return null;
  if (!isObj(shown)) return `recipe ${decl.id} has a display that is not text`;
  const texts: unknown[] = [shown.summary];
  if (shown.assumptions !== undefined) {
    if (!Array.isArray(shown.assumptions))
      return `recipe ${decl.id} has assumptions that are not a list`;
    texts.push(...shown.assumptions);
  }
  if (texts.some((t) => typeof t !== 'string'))
    return `recipe ${decl.id} has a display that is not text`;
  for (const t of texts as string[]) {
    for (const m of t.matchAll(PLACEHOLDER)) {
      if (!declared.includes(m[1]))
        return `recipe ${decl.id} display uses {{${m[1]}}}, which is not one of its parameters`;
      if (!required.includes(m[1]))
        return `recipe ${decl.id} display uses optional parameter "${m[1]}"`;
    }
  }
  return null;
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
      reject(new BlockTimeout(id, ms));
    }, ms);
  });
  return Promise.race([run(), timeout]).finally(() => clearTimeout(timer));
}

/** `waitMs` until the block calls started(), then `runMs` from that call.
 *  Either limit passing aborts the block; a late answer is dropped. */
function withStartTimeout<T>(
  run: (started: () => void) => Promise<T>,
  waitMs: number,
  runMs: number,
  id: string,
  onTimeout: () => void,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let done = false;
    let begun = false;
    const end = () => {
      done = true;
      clearTimeout(timer);
    };
    const fail = (e: Error) => {
      if (done) return;
      end();
      onTimeout();
      reject(e);
    };
    let timer = setTimeout(() => fail(new BlockBusy(waitMs)), waitMs);
    const started = () => {
      if (begun || done) return;
      begun = true;
      clearTimeout(timer);
      timer = setTimeout(() => fail(new BlockTimeout(id, runMs)), runMs);
    };
    let p: Promise<T>;
    try {
      p = run(started);
    } catch (e) {
      p = Promise.reject(e);
    }
    p.then(
      (v) => {
        if (done) return;
        end();
        resolve(v);
      },
      (e: unknown) => {
        if (done) return;
        end();
        reject(e);
      },
    );
  });
}

export function createBlockRegistry(
  opts: {
    coreTimeoutMs?: number;
    /** How long a core block that reports its start may wait to start. */
    coreWaitMs?: number;
    extensionTimeoutMs?: number;
  } = {},
): BlockRegistry {
  const coreMs = opts.coreTimeoutMs ?? CORE_TIMEOUT_MS;
  const coreWaitMs = opts.coreWaitMs ?? CORE_WAIT_MS;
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
    registerCore(decl, poll, registerOpts) {
      if (!decl.id.startsWith('core/')) {
        throw new Error(`core block id ${decl.id} must start with core/`);
      }
      const bad = checkSchema(decl.params, { core: true });
      if (bad)
        throw new Error(`core block ${decl.id} has bad parameters: ${bad}`);
      core.set(decl.id, {
        decl,
        owner: 'core',
        run: (input) => {
          const ctl = new AbortController();
          if (registerOpts?.reportsStart) {
            return withStartTimeout(
              (started) => poll(input, ctl.signal, started),
              coreWaitMs,
              coreMs,
              decl.id,
              () => ctl.abort(),
            );
          }
          return withTimeout(
            () => poll(input, ctl.signal, () => undefined),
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
      const seen = new Set<string>();
      for (const decl of blocks) {
        if (seen.has(decl.id)) {
          refused.push({ name: decl.id, why: `${decl.id} is declared twice` });
          continue;
        }
        seen.add(decl.id);
        const why =
          idProblem(decl.id, extensionId) ??
          (decl.role !== 'source' ? ONLY_SOURCES : null) ??
          (decl.effect !== undefined &&
          decl.effect !== 'private' &&
          decl.effect !== 'draft'
            ? 'effect must be private or draft'
            : null) ??
          checkSchema(decl.params) ??
          textProblem(decl.title, 'title', 80) ??
          textProblem(decl.description, 'description', 1000) ??
          textProblem(decl.summary, 'summary', 200) ??
          (decl.cost !== 'cheap' && decl.cost !== 'model'
            ? 'cost must be cheap or model'
            : null) ??
          (decl.egress !== null && typeof decl.egress !== 'string'
            ? 'egress must be text or null'
            : null) ??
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

      const seenRecipes = new Set<string>();
      for (const decl of recipeDecls) {
        const dup = seenRecipes.has(decl.id)
          ? `${decl.id} is declared twice`
          : null;
        seenRecipes.add(decl.id);
        const why =
          dup ??
          idProblem(decl.id, extensionId) ??
          checkSchema(decl.params) ??
          textProblem(decl.title, 'title', 80) ??
          textProblem(decl.description, 'description', 1000) ??
          recipeProblem(decl);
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
      const [problem] = checkParams(e.decl.params, input.params);
      if (problem) throw new Error(`block ${id}: ${problem}`);
      const answer = validateAnswer(await e.run(input));
      if (typeof answer === 'string') {
        throw new Error(`block ${id} returned a malformed answer: ${answer}`);
      }
      return answer;
    },
  };
}
