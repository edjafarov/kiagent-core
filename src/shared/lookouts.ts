import type {
  LookoutBlockDecl,
  LookoutItem,
  LookoutRecipeDecl,
} from './lookout-blocks';

export type { LookoutItem };

/** Limits on lookouts (standing requests the app checks and tells once). */
export const LOOKOUT_LIMITS = { maxLive: 20 } as const;

export type LookoutState =
  | 'active'
  | 'paused'
  | 'stopped'
  | 'broken'
  | 'expired';

export interface LookoutDefinition {
  source: { block: string; params: Record<string, unknown> };
  when: {
    fire: 'once';
    baseline: 'ignore_existing' | 'include_existing';
    waitMin?: number;
    everyMin: number;
    stopAfterFirstFiring?: boolean;
    /** End the lookout once nothing is left to wait for: no key is waiting,
     *  nothing fires, and this pass moved a waiting key to gone. Needs
     *  `waitMin`. */
    stopWhenGone?: boolean;
  };
  steps: [];
  endings: [];
  tell: { notify: 'push' | 'quiet'; cooldownMin?: number; capPerDay: number };
}

export interface Lookout {
  id: string;
  name: string;
  request: string;
  state: LookoutState;
  stateReason: string | null;
  endAt: number | null;
  /** `client` is the display name; `ext` is the id of the extension that set
   *  it up, when one did (ownership is by this id, never by name). */
  createdBy: { client: string | null; transport: string; ext?: string };
  activeVersion: number | null;
  createdAt: number;
  deletedAt: number | null;
}

/** What a person is told a lookout does, in plain words. */
export interface LookoutDisplay {
  summary: string;
  assumptions: string[];
}

export type LookoutStepKind = 'checks' | 'waits' | 'tells' | 'ends';

export interface LookoutStep {
  kind: LookoutStepKind | string;
  say: string;
  facts: { label: string; value: string }[];
  technical?: { label: string; value: string }[];
}

export interface LookoutVersion {
  lookoutId: string;
  version: number;
  createdAt: number;
  definition: LookoutDefinition;
  description: string;
  blocks: { id: string; owner: string; title: string }[];
  egress: string[];
  display: LookoutDisplay | null;
  /** null for a version written before steps were kept; computed on read. */
  steps: LookoutStep[] | null;
  /** What was asked when this version was made. */
  request: string;
  recipe: string | null;
}

export interface LookoutFiring {
  id: string;
  lookoutId: string;
  version: number;
  at: number;
  status: 'pending' | 'told' | 'skipped';
  told: 'push' | 'quiet';
  items: LookoutItem[];
  title: string;
  body: string | null;
  attentionId: string | null;
  note: string | null;
}

export type KeyStatus = 'baseline' | 'waiting' | 'fired' | 'gone';

export interface LookoutItemRow {
  key: string;
  status: 'waiting' | 'fired' | 'gone';
  title: string | null;
  detail: string | null;
  docId: string | null;
  firstSeenAt: number;
  waitUntil: number | null;
  firedAt: number | null;
  goneAt: number | null;
  /** From the firing when it is still kept (90 days), else null. */
  told: 'push' | 'quiet' | 'pending' | 'could-not-tell' | null;
}

export interface LookoutCounts {
  told: number;
  waiting: number;
  alreadyThere: number;
  endedQuietly: number;
}

/** What the renderer and the AI tools send and read; the main process
 *  re-exports these from lookouts/service.ts. */
export type PreviewInput = {
  request: string;
  name?: string;
  display?: LookoutDisplay;
  /** Set to change a lookout that exists instead of making a new one. */
  lookoutId?: string;
  /** Epoch ms the lookout ends at. */
  endAt?: number | null;
} & (
  | { recipe: string; params: Record<string, unknown> }
  | { definition: unknown }
);

/** What a preview's sample means for the person. */
export type PreviewNote =
  | 'these already exist and will not be told'
  | 'these will be told'
  | 'Items already found are kept and are not told again. Items not found yet can be told.'
  | 'Items already found are kept and are not told again. Items not found yet are not told on the next check: they count as already there.';

export interface PreviewResult {
  problems: string[];
  draftId?: string;
  name?: string;
  description?: string;
  egress?: string[];
  steps?: LookoutStep[];
  display?: LookoutDisplay | null;
  /** The lookout this preview would change. */
  editOf?: string;
  sample?:
    | {
        count: number;
        items: LookoutItem[];
        note: PreviewNote;
      }
    | {
        unavailable: string;
        /** Only on a change: what it keeps, even when the source could not be asked. */
        note?: Extract<PreviewNote, `Items already found${string}`>;
      };
}

/** How a pass ended; what the runner recorded for the last one. */
export type LookoutCheckOutcome = 'nothing' | 'fired' | 'unavailable' | 'error';

/** One line of the check log: how a pass ended, and what it said. */
export type LookoutRecentCheck = { at: number; outcome: string; note: string };

export interface LookoutDetail {
  lookout: Lookout;
  version: LookoutVersion | null;
  firings: LookoutFiring[];
  /** Waiting, fired or gone keys, newest first, at most 30. */
  items: LookoutItemRow[];
  counts: LookoutCounts;
  /** Every version, newest first, at most 10. */
  versions: { version: number; createdAt: number; request: string }[];
  check:
    | {
        lastAt: number | null;
        result: string | null;
        /** null until a pass has been recorded. */
        lastOutcome: LookoutCheckOutcome | null;
        nextAt: number | null;
        /** The newest checks, newest first, at most 24. */
        recent: LookoutRecentCheck[];
      }
    | { onDevice: string };
}

export type LookoutListEntry = Lookout & {
  description: string;
  lastResult: string | null;
  /** How the last recorded check ended; null if it was never checked. */
  lastOutcome: LookoutCheckOutcome | null;
  lastToldAt: number | null;
};

export interface LookoutCatalog {
  blocks: (LookoutBlockDecl & { owner: string })[];
  recipes: (LookoutRecipeDecl & { owner: string })[];
}
