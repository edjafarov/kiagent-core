/**
 * The lookouts service: preview a standing request, make it live, manage it,
 * list it. It runs on every device, but `preview`, `create` and `manage` are
 * core operations that run on the leading device (see `ops.ts`); `list` and
 * `get` read this device's own copy. All database work goes through the store
 * client, so it works where the connection lives in the DB worker.
 */
import type { AttentionService } from '../attention/service';
import type { HeadsUp } from '../attention/heads-up';
import type { CoreOpCaller } from '../core/ops';
import { LOOKOUT_LIMITS } from '../../shared/lookouts';
import type { SourcePollResult } from '../../shared/lookout-blocks';
import { checkParams } from '../../shared/params-schema';
import { checkQueryParams, QUERY_BLOCK_ID } from './blocks/query';
import { buildSteps, describeLookout, expandRecipe, fill } from './describe';
import {
  brokenPrefix,
  oneLine,
  TITLE_MAX,
  DETAIL_MAX,
  FROM_MAX,
} from './heads-up-text';
import type { BlockRegistry } from './registry';
import { canonical, type ManageAction } from './store';
import type { LookoutStoreClient } from './store-client';
import type {
  Lookout,
  LookoutCheckOutcome,
  LookoutDefinition,
  LookoutDetail,
  LookoutDisplay,
  PreviewInput,
  PreviewResult,
} from './types';
import { NOT_YOURS } from './types';

export type { LookoutDetail, PreviewInput, PreviewResult };

export interface LookoutsService {
  catalog(): ReturnType<BlockRegistry['catalog']>;
  preview(
    input: PreviewInput,
    caller: CoreOpCaller & { opId: string },
  ): Promise<PreviewResult>;
  create(draftId: string, caller: CoreOpCaller): Promise<Lookout>;
  manage(
    id: string,
    action: ManageAction,
    caller: CoreOpCaller,
  ): Promise<Lookout>;
  list(caller?: CoreOpCaller): Promise<
    (Lookout & {
      description: string;
      lastResult: string | null;
      lastOutcome: LookoutCheckOutcome | null;
      lastToldAt: number | null;
    })[]
  >;
  get(id: string, caller?: CoreOpCaller): Promise<LookoutDetail | null>;
  onChanged(fn: () => void): () => void;
  start(): void;
  stop(): Promise<void>;
}

const REQUEST_MAX = 500;
const NAME_MAX = 80;
const DEFAULT_NAME_MAX = 40;
const SAMPLE_ITEMS = 5;
const MAX_EVERY_MIN = 1440;
const CAP_MAX = 20;
const PREVIEW_LIMIT_MS = 10_000;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const FIRING_LIMIT = 20;
const SUMMARY_MAX = 400;
const ASSUMPTIONS_MAX = 6;
const ASSUMPTION_MAX = 300;
const EDIT_NOTE_OPEN =
  'Items already found are kept and are not told again. Items not found yet can be told.' as const;
const EDIT_NOTE_BASELINE =
  'Items already found are kept and are not told again. Items not found yet are not told on the next check: they count as already there.' as const;
const EDIT_REFUSALS = {
  ended: 'This lookout has ended. Set up a new one.',
  switch:
    'A change cannot switch what it checks. Stop this one and set up a new lookout.',
  changed: 'This lookout changed since the preview. Preview it again.',
  delivering:
    'A heads-up from this lookout is still being delivered. Try again in a minute.',
  gone: 'There is no such lookout.',
  end_passed: 'The end date has passed. Choose a later one or clear it.',
} as const;
const END_AHEAD_MS = 365 * 24 * 60 * 60 * 1000;

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const isWhole = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v);

const characters = (s: string): number => Array.from(s).length;

/** Sentences for every way the definition's shape is wrong, in order; an empty
 *  list means `raw` is a definition. Unknown keys are refused so nothing the
 *  checks never looked at is stored. */
function shapeProblems(raw: unknown): string[] {
  if (!isObj(raw)) return ['The definition must be an object.'];
  const out: string[] = [];
  const unknown = (o: Record<string, unknown>, known: string[], at: string) => {
    for (const k of Object.keys(o)) {
      if (!known.includes(k)) {
        out.push(`The ${at} has a part it does not know: "${k}".`);
      }
    }
  };
  unknown(raw, ['source', 'when', 'steps', 'endings', 'tell'], 'definition');

  const { source, when, tell } = raw;
  if (!isObj(source)) out.push('source must be an object.');
  else {
    unknown(source, ['block', 'params'], 'source');
    if (typeof source.block !== 'string' || source.block === '') {
      out.push('source.block must be the id of a block.');
    }
    if (source.params !== undefined && !isObj(source.params)) {
      out.push('source.params must be an object.');
    }
  }
  if (!isObj(when)) out.push('when must be an object.');
  else {
    unknown(
      when,
      [
        'fire',
        'baseline',
        'waitMin',
        'everyMin',
        'stopAfterFirstFiring',
        'stopWhenGone',
      ],
      'when',
    );
    if (when.fire !== 'once') out.push('when.fire must be "once".');
    if (
      when.baseline !== 'ignore_existing' &&
      when.baseline !== 'include_existing'
    ) {
      out.push(
        'when.baseline must be "ignore_existing" or "include_existing".',
      );
    }
    if (!isWhole(when.everyMin)) {
      out.push('when.everyMin must be a whole number of minutes.');
    }
    if (
      when.waitMin !== undefined &&
      (!isWhole(when.waitMin) || when.waitMin < 0)
    ) {
      out.push('when.waitMin must be a whole number of minutes, or left out.');
    }
    if (
      when.stopAfterFirstFiring !== undefined &&
      typeof when.stopAfterFirstFiring !== 'boolean'
    ) {
      out.push('when.stopAfterFirstFiring must be true or false.');
    }
    if (
      when.stopWhenGone !== undefined &&
      typeof when.stopWhenGone !== 'boolean'
    ) {
      out.push('when.stopWhenGone must be true or false.');
    }
    if (when.stopWhenGone === true && when.waitMin === undefined) {
      out.push('stopWhenGone needs a wait (waitMin).');
    }
  }
  for (const part of ['steps', 'endings'] as const) {
    const v = raw[part];
    if (v === undefined) continue;
    if (!Array.isArray(v) || v.length > 0) {
      out.push(`${part} must be empty: this version has no ${part}.`);
    }
  }
  if (!isObj(tell)) out.push('tell must be an object.');
  else {
    unknown(tell, ['notify', 'cooldownMin', 'capPerDay'], 'tell');
    if (tell.notify !== 'push' && tell.notify !== 'quiet') {
      out.push('tell.notify must be "push" or "quiet".');
    }
    if (
      tell.cooldownMin !== undefined &&
      (!isWhole(tell.cooldownMin) || tell.cooldownMin < 0)
    ) {
      out.push(
        'tell.cooldownMin must be a whole number of minutes, or left out.',
      );
    }
    if (!isWhole(tell.capPerDay)) {
      out.push('tell.capPerDay must be a whole number.');
    }
  }
  return out;
}

/** `raw` has passed `shapeProblems`: the definition with every default filled. */
function toDefinition(raw: Record<string, unknown>): LookoutDefinition {
  const source = raw.source as Record<string, unknown>;
  const when = raw.when as LookoutDefinition['when'];
  const tell = raw.tell as LookoutDefinition['tell'];
  return {
    source: {
      block: source.block as string,
      params: (source.params as Record<string, unknown> | undefined) ?? {},
    },
    when: {
      fire: 'once',
      baseline: when.baseline,
      everyMin: when.everyMin,
      ...(when.waitMin !== undefined ? { waitMin: when.waitMin } : {}),
      ...(when.stopAfterFirstFiring !== undefined
        ? { stopAfterFirstFiring: when.stopAfterFirstFiring }
        : {}),
      ...(when.stopWhenGone !== undefined
        ? { stopWhenGone: when.stopWhenGone }
        : {}),
    },
    steps: [],
    endings: [],
    tell: {
      notify: tell.notify,
      capPerDay: tell.capPerDay,
      ...(tell.cooldownMin !== undefined
        ? { cooldownMin: tell.cooldownMin }
        : {}),
    },
  };
}

/** The AI's (or a recipe's) words checked and trimmed: a value over a cap is
 *  a problem, never cut short; empty assumptions are dropped. */
function checkDisplay(raw: unknown): {
  display: LookoutDisplay | null;
  problems: string[];
} {
  if (!isObj(raw) || typeof raw.summary !== 'string') {
    return { display: null, problems: ['The display needs a summary.'] };
  }
  const problems: string[] = [];
  const summary = raw.summary.trim();
  if (characters(summary) < 1 || characters(summary) > SUMMARY_MAX) {
    problems.push(`The summary must be 1 to ${SUMMARY_MAX} characters.`);
  }
  const given = raw.assumptions ?? [];
  const assumptions: string[] = [];
  if (!Array.isArray(given) || given.some((a) => typeof a !== 'string')) {
    problems.push('The assumptions must be a list of text.');
  } else {
    for (const a of given as string[]) {
      const t = a.trim();
      if (t === '' || assumptions.includes(t)) continue;
      if (characters(t) > ASSUMPTION_MAX) {
        problems.push(
          `Each assumption must be at most ${ASSUMPTION_MAX} characters.`,
        );
        break;
      }
      assumptions.push(t);
    }
    if (assumptions.length > ASSUMPTIONS_MAX) {
      problems.push(`Give at most ${ASSUMPTIONS_MAX} assumptions.`);
    }
  }
  return problems.length > 0
    ? { display: null, problems }
    : { display: { summary, assumptions }, problems };
}

export function createLookoutsService(d: {
  store: LookoutStoreClient;
  blocks: BlockRegistry;
  headsUp: HeadsUp;
  attention: Pick<AttentionService, 'resolve' | 'list'>;
  now(): number;
  /** Null on the device that runs the checks; else the name of the one that does. */
  checksOn(): string | null;
  limits?: { maxLive: number };
  /** One-shot timer, returning its cancel (a test seam). */
  after?: (fn: () => void, ms: number) => () => void;
  log?: (message: string) => void;
  /** The zone dates are written in; the process zone when not given. */
  timeZone?: string;
}): LookoutsService {
  const maxLive = d.limits?.maxLive ?? LOOKOUT_LIMITS.maxLive;
  const after =
    d.after ??
    ((fn: () => void, ms: number) => {
      const t = setTimeout(fn, ms);
      t.unref?.();
      return () => clearTimeout(t);
    });
  const listeners = new Set<() => void>();
  const inFlight = new Set<Promise<unknown>>();

  const changed = (): void => {
    for (const fn of [...listeners]) {
      try {
        fn();
      } catch (e) {
        d.log?.(`lookouts: a listener failed: ${String(e)}`);
      }
    }
  };

  /** The extension id a caller is limited to: set for an extension that is
   *  not bundled, undefined for everyone else (the app, an AI client, a
   *  bundled extension), who see and manage every lookout. */
  const scopeOf = (caller: CoreOpCaller): string | undefined =>
    caller.ext && !caller.ext.all ? caller.ext.id : undefined;

  const track = <T>(work: Promise<T>): Promise<T> => {
    inFlight.add(work);
    const done = () => void inFlight.delete(work);
    work.then(done, done);
    return work;
  };

  /** The source asked once, without touching the ledger, for at most the
   *  preview limit. */
  async function sample(
    def: LookoutDefinition,
  ): Promise<
    | { kind: 'answer'; result: SourcePollResult }
    | { kind: 'late' }
    | { kind: 'missing' }
    | { kind: 'failed'; message: string }
  > {
    const at = d.now();
    return new Promise((resolve) => {
      const cancel = after(() => resolve({ kind: 'late' }), PREVIEW_LIMIT_MS);
      d.blocks
        .poll(def.source.block, {
          params: def.source.params,
          everyMin: def.when.everyMin,
          now: at,
          lookoutStartedAt: at,
          state: null,
        })
        .then(
          (result) => {
            cancel();
            resolve({ kind: 'answer', result });
          },
          (e: unknown) => {
            cancel();
            if ((e as Error)?.name === 'BlockMissing') {
              resolve({ kind: 'missing' });
            } else {
              resolve({
                kind: 'failed',
                message: e instanceof Error ? e.message : String(e),
              });
            }
          },
        );
    });
  }

  interface EditTarget {
    id: string;
    name: string;
    activeVersion: number;
    endAt: number | null;
    params: unknown;
  }

  const notYours = (caller: CoreOpCaller): string =>
    `This lookout was not set up by ${caller.client ?? 'this extension'}.`;

  /** The lookout a change is for, or the sentence for why it cannot be
   *  changed. An outside extension cannot tell a lookout that is not its own
   *  from one that does not exist, as with `manage`. */
  async function checkEditTarget(
    id: unknown,
    def: LookoutDefinition | null,
    recipeId: string | null,
    caller: CoreOpCaller,
  ): Promise<string | EditTarget> {
    const only = scopeOf(caller);
    const none =
      only !== undefined ? notYours(caller) : 'There is no such lookout.';
    if (typeof id !== 'string' || id === '') return none;
    const found = await d.store.detail(id, 1);
    if (
      !found ||
      found.lookout.deletedAt !== null ||
      found.lookout.activeVersion === null
    ) {
      return none;
    }
    if (only !== undefined && found.lookout.createdBy.ext !== only) {
      return notYours(caller);
    }
    if (
      found.lookout.state === 'stopped' ||
      found.lookout.state === 'expired'
    ) {
      return EDIT_REFUSALS.ended;
    }
    if (
      def &&
      found.version &&
      (found.version.definition.source.block !== def.source.block ||
        // A version made before recipes were kept has none: any recipe on the
        // same block may change it.
        (found.version.recipe !== null && found.version.recipe !== recipeId))
    ) {
      return EDIT_REFUSALS.switch;
    }
    return {
      id,
      name: found.lookout.name,
      activeVersion: found.lookout.activeVersion,
      endAt: found.lookout.endAt,
      params: found.version?.definition.source.params ?? {},
    };
  }

  async function preview(
    input: PreviewInput,
    caller: CoreOpCaller & { opId: string },
  ): Promise<PreviewResult> {
    const raw: unknown = input;
    const given = isObj(raw) ? raw : {};
    const problems: string[] = [];

    const { request } = given;
    if (
      typeof request !== 'string' ||
      characters(request) < 1 ||
      characters(request) > REQUEST_MAX ||
      request.trim() === ''
    ) {
      problems.push(`The request must be 1 to ${REQUEST_MAX} characters.`);
    }
    if (given.name !== undefined && typeof given.name !== 'string') {
      problems.push('The name must be text.');
    }

    // The definition: from a recipe, or as given.
    let rawDefinition: unknown;
    let recipeTitle: string | null = null;
    let recipeId: string | null = null;
    let recipeDisplay: unknown;
    const hasRecipe = given.recipe !== undefined;
    const hasDefinition = given.definition !== undefined;
    if (hasRecipe && hasDefinition) {
      problems.push('Give either a recipe or a definition, not both.');
    } else if (!hasRecipe && !hasDefinition) {
      problems.push('Give a recipe with params, or a definition.');
    } else if (hasRecipe) {
      const recipe =
        typeof given.recipe === 'string' ? d.blocks.recipe(given.recipe) : null;
      if (!recipe) {
        problems.push(`There is no recipe called "${String(given.recipe)}".`);
      } else {
        const params = given.params ?? {};
        const bad = checkParams(recipe.params, params);
        if (bad.length > 0) problems.push(...bad);
        else {
          try {
            rawDefinition = expandRecipe(
              recipe,
              params as Record<string, unknown>,
            );
            recipeTitle = recipe.title;
            recipeId = recipe.id;
            if (recipe.display) {
              const p = params as Record<string, unknown>;
              recipeDisplay = {
                summary: fill(recipe.display.summary, p),
                assumptions: (recipe.display.assumptions ?? []).map((a) =>
                  fill(a, p),
                ),
              };
            }
          } catch (e) {
            problems.push(e instanceof Error ? e.message : String(e));
          }
        }
      }
    } else {
      rawDefinition = given.definition;
    }

    // The words: the caller's win over the recipe's.
    let display: LookoutDisplay | null = null;
    const words = given.display !== undefined ? given.display : recipeDisplay;
    if (words !== undefined) {
      const checked = checkDisplay(words);
      display = checked.display;
      problems.push(...checked.problems);
    }

    let endAt: number | null = null;
    if (given.endAt !== undefined && given.endAt !== null) {
      const t = given.endAt;
      if (typeof t !== 'number' || !Number.isInteger(t)) {
        problems.push('The end date must be a moment in time.');
      } else if (t <= d.now()) {
        problems.push('The end date must be in the future.');
      } else if (t > d.now() + END_AHEAD_MS) {
        problems.push('The end date must be within a year from now.');
      } else {
        endAt = t;
      }
    }

    let def: LookoutDefinition | null = null;
    if (rawDefinition !== undefined) {
      const shape = shapeProblems(rawDefinition);
      if (shape.length > 0) problems.push(...shape);
      else def = toDefinition(rawDefinition as Record<string, unknown>);
    }

    const found = def ? d.blocks.block(def.source.block) : null;
    const scope = scopeOf(caller);
    if (
      def &&
      scope !== undefined &&
      !def.source.block.startsWith(`${scope}/`)
    ) {
      // Checked after a recipe is expanded: an outside extension may read
      // only its own sources, never `core/query` or another extension's.
      return {
        problems: [
          `${oneLine(caller.client ?? scope, FROM_MAX)} can only use its own lookout sources.`,
        ],
      };
    }
    if (def) {
      if (!found) {
        problems.push(`There is no block called "${def.source.block}".`);
      } else if (found.decl.role !== 'source') {
        problems.push(`"${def.source.block}" is not a source block.`);
      } else {
        problems.push(
          ...(def.source.block === QUERY_BLOCK_ID
            ? checkQueryParams(def.source.params)
            : checkParams(found.decl.params, def.source.params)),
        );
        const min = found.decl.minEveryMin ?? 1;
        if (def.when.everyMin < min) {
          problems.push(
            `everyMin must be at least ${min} minutes for ${found.decl.title}.`,
          );
        } else if (def.when.everyMin > MAX_EVERY_MIN) {
          problems.push(
            `everyMin must be at most ${MAX_EVERY_MIN} minutes (once a day).`,
          );
        }
      }
      if (def.tell.capPerDay < 1 || def.tell.capPerDay > CAP_MAX) {
        problems.push(`capPerDay must be 1 to ${CAP_MAX}.`);
      }
    }
    // A change: the lookout it is for, and what the person may do with it.
    let editTarget: EditTarget | null = null;
    if (given.lookoutId !== undefined) {
      const refused = await checkEditTarget(
        given.lookoutId,
        def,
        recipeId,
        caller,
      );
      if (typeof refused === 'string') return { problems: [refused] };
      editTarget = refused;
    }
    if (problems.length > 0 || !def || !found) return { problems };

    // A change keeps the end date unless it names one (null clears it).
    if (editTarget && given.endAt === undefined) endAt = editTarget.endAt;
    if (editTarget && endAt !== null && endAt <= d.now()) {
      problems.push(EDIT_REFUSALS.end_passed);
      return { problems };
    }
    const paramsChanged =
      editTarget !== null &&
      canonical(editTarget.params) !== canonical(def.source.params);

    const polled = await sample(def);
    let sampled: PreviewResult['sample'];
    if (polled.kind === 'failed') {
      return { problems: [`The check failed: ${polled.message}`] };
    }
    // What a change keeps and what it does to items not found yet: said even
    // when the source could not be asked.
    const editNote = editTarget
      ? paramsChanged && def.when.baseline === 'ignore_existing'
        ? EDIT_NOTE_BASELINE
        : EDIT_NOTE_OPEN
      : undefined;
    const aside = editNote ? { note: editNote } : {};
    if (polled.kind === 'late') {
      sampled = { unavailable: 'could not check in time', ...aside };
    } else if (polled.kind === 'missing') {
      sampled = { unavailable: `needs ${def.source.block}`, ...aside };
    } else if (polled.result.status === 'unavailable') {
      sampled = { unavailable: polled.result.reason, ...aside };
    } else {
      const { items } = polled.result;
      sampled = {
        count: items.length,
        items: items.slice(0, SAMPLE_ITEMS),
        note:
          editNote ??
          (def.when.baseline === 'ignore_existing'
            ? 'these already exist and will not be told'
            : 'these will be told'),
      };
    }

    const asked =
      typeof given.name === 'string' ? oneLine(given.name, NAME_MAX) : '';
    const name = editTarget
      ? asked
      : asked !== ''
        ? asked
        : (recipeTitle ?? oneLine(request as string, DEFAULT_NAME_MAX));
    const description = describeLookout(def, d.blocks);
    const egress = found.decl.egress === null ? [] : [found.decl.egress];
    const steps = buildSteps(def, endAt, d.blocks, d.timeZone);
    await d.store.saveDraft({
      id: caller.opId,
      name,
      request: request as string,
      createdBy: {
        client: caller.client,
        transport: caller.transport,
        ...(caller.ext ? { ext: caller.ext.id } : {}),
      },
      endAt,
      ...(editTarget
        ? { editOf: editTarget.id, baseVersion: editTarget.activeVersion }
        : {}),
      version: {
        definition: def,
        description,
        blocks: [
          { id: def.source.block, owner: found.owner, title: found.decl.title },
        ],
        egress,
        display,
        steps,
        recipe: recipeId,
      },
    });
    return {
      problems: [],
      draftId: caller.opId,
      name: editTarget && asked === '' ? editTarget.name : name,
      ...(editTarget ? { editOf: editTarget.id } : {}),
      description,
      egress,
      sample: sampled,
      steps,
      display,
    };
  }

  /** The quiet "an AI app changed a lookout" item. It never fails the change. */
  async function announceChange(
    lookout: Lookout,
    said: string,
    version: number,
    by: CoreOpCaller,
  ): Promise<void> {
    const who = oneLine(by.client ?? '', FROM_MAX) || 'An AI app';
    try {
      await d.headsUp.add({
        id: `core.lookouts:changed:${lookout.id}:${version}`,
        producer: 'core.lookouts',
        title: oneLine(`${who} changed a lookout · ${lookout.name}`, TITLE_MAX),
        detail: `"${oneLine(said, DETAIL_MAX - 2)}"`,
        from: who,
        notify: false,
        expiresAt: d.now() + WEEK_MS,
        action: {
          id: 'open',
          label: 'Open',
          target: { view: 'lookouts', params: { lookoutId: lookout.id } },
        },
      });
    } catch (e) {
      d.log?.(`lookouts: could not add the "changed" item: ${String(e)}`);
    }
  }

  /** Resolves this lookout's open heads-ups: the broken ones and the ones it
   *  raised. Never fails the caller. */
  async function resolveHeadsUps(
    id: string,
    what: { broken: boolean; raised: boolean; receipts?: boolean },
  ): Promise<void> {
    try {
      const prefix = brokenPrefix(id);
      const raised = new Set<string>();
      if (what.raised) {
        for (const a of await d.store.firingAttentionIds(id)) raised.add(a);
      }
      for (const item of await d.attention.list()) {
        if (item.producer !== 'core.lookouts') continue;
        const broken =
          what.broken &&
          (item.id === prefix || item.id.startsWith(`${prefix}:`));
        const receipt =
          what.receipts === true &&
          (item.id === `core.lookouts:added:${id}` ||
            item.id.startsWith(`core.lookouts:changed:${id}:`));
        if (broken || receipt || raised.has(item.id)) {
          await d.attention.resolve('core.lookouts', item.id);
        }
      }
    } catch (e) {
      d.log?.(`lookouts: could not clear the heads-ups: ${String(e)}`);
    }
  }

  /** The quiet "an AI app added a lookout" item. It never fails the create. */
  async function announce(lookout: Lookout): Promise<void> {
    const who =
      oneLine(lookout.createdBy.client ?? '', FROM_MAX) || 'An AI app';
    try {
      await d.headsUp.add({
        id: `core.lookouts:added:${lookout.id}`,
        producer: 'core.lookouts',
        title: oneLine(`${who} added a lookout · ${lookout.name}`, TITLE_MAX),
        detail: `"${oneLine(lookout.request, DETAIL_MAX - 2)}"`,
        from: who,
        notify: false,
        expiresAt: d.now() + WEEK_MS,
        action: {
          id: 'open',
          label: 'Open',
          target: { view: 'lookouts', params: { lookoutId: lookout.id } },
        },
      });
    } catch (e) {
      d.log?.(`lookouts: could not add the "added" item: ${String(e)}`);
    }
  }

  const service: LookoutsService = {
    catalog: () => d.blocks.catalog(),

    preview: (input, caller) => track(preview(input, caller)),

    create: (draftId, caller) =>
      track(
        (async () => {
          const r = await d.store.activateDraft(draftId, {
            max: maxLive,
            now: d.now(),
            ...(scopeOf(caller) !== undefined
              ? { onlyExt: scopeOf(caller) }
              : {}),
          });
          if (!r.ok) {
            if (r.reason === 'end_passed') {
              throw new Error(EDIT_REFUSALS.end_passed);
            }
            if (r.reason === 'edit') {
              throw new Error(
                r.why === 'not_yours' ? notYours(caller) : EDIT_REFUSALS[r.why],
              );
            }
            throw new Error(
              r.reason === 'full'
                ? `You have ${maxLive} lookouts. Stop one first.`
                : 'This preview has expired. Preview it again.',
            );
          }
          if (r.activated) {
            if (r.editedTo !== undefined) {
              if (r.wasBroken) {
                await resolveHeadsUps(r.lookout.id, {
                  broken: true,
                  raised: false,
                });
              }
              if (caller.transport !== 'app') {
                await announceChange(
                  r.lookout,
                  r.changeRequest ?? '',
                  r.editedTo,
                  caller,
                );
              }
            } else if (caller.transport !== 'app') {
              await announce(r.lookout);
            }
            changed();
          }
          return r.lookout;
        })(),
      ),

    manage: (id, action, caller) =>
      track(
        (async () => {
          const only = scopeOf(caller);
          const r = await d.store.manage(id, action, d.now(), only);
          if (!r.ok) {
            // For an extension that is not bundled, a lookout that is not its
            // own and one that does not exist look the same.
            if (
              only !== undefined &&
              (r.reason === NOT_YOURS ||
                r.reason === 'There is no such lookout.')
            ) {
              throw new Error(notYours(caller));
            }
            throw new Error(r.reason);
          }
          if (action === 'resume' && r.wasBroken) {
            // Otherwise a second break could not tell again.
            await resolveHeadsUps(id, { broken: true, raised: false });
          } else if (action === 'stop' || action === 'delete') {
            await resolveHeadsUps(id, {
              broken: true,
              raised: true,
              receipts: action === 'delete',
            });
          }
          changed();
          return r.lookout;
        })(),
      ),

    async list(caller) {
      const all = await d.store.overview();
      const only = caller ? scopeOf(caller) : undefined;
      return only === undefined
        ? all
        : all.filter((l) => l.createdBy.ext === only);
    },

    async get(id, caller) {
      const found = await d.store.detail(id, FIRING_LIMIT);
      const only = caller ? scopeOf(caller) : undefined;
      if (
        !found ||
        (only !== undefined && found.lookout.createdBy.ext !== only) ||
        found.lookout.deletedAt !== null ||
        found.lookout.activeVersion === null
      ) {
        return null;
      }
      const elsewhere = d.checksOn();
      return {
        lookout: found.lookout,
        // A version made before steps were kept gets them worked out now.
        version:
          found.version && found.version.steps === null
            ? {
                ...found.version,
                steps: buildSteps(
                  found.version.definition,
                  found.lookout.endAt,
                  d.blocks,
                  d.timeZone,
                ),
              }
            : found.version,
        firings: found.firings,
        items: found.items,
        counts: found.counts,
        versions: found.versions,
        check:
          elsewhere !== null
            ? { onDevice: elsewhere }
            : {
                lastAt: found.runtime?.lastCheckAt ?? null,
                result: found.runtime?.lastResult ?? null,
                lastOutcome: found.runtime?.lastOutcome ?? null,
                nextAt:
                  found.lookout.state === 'active'
                    ? (found.runtime?.nextRunAt ?? null)
                    : null,
                recent: found.runs.map((r) => {
                  const cut = r.line.indexOf(': ');
                  return cut < 0
                    ? { at: r.at, outcome: '', note: r.line }
                    : {
                        at: r.at,
                        outcome: r.line.slice(0, cut),
                        note: r.line.slice(cut + 2),
                      };
                }),
              },
      };
    },

    onChanged(fn) {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },

    start() {
      // Nothing runs on its own: calls arrive as core operations.
    },

    async stop() {
      listeners.clear();
      await Promise.allSettled([...inFlight]);
    },
  };
  return service;
}
