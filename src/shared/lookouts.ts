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

export interface LookoutVersion {
  lookoutId: string;
  version: number;
  createdAt: number;
  definition: LookoutDefinition;
  description: string;
  blocks: { id: string; owner: string; title: string }[];
  egress: string[];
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

/** What the renderer and the AI tools send and read; the main process
 *  re-exports these from lookouts/service.ts. */
export type PreviewInput = { request: string; name?: string } & (
  | { recipe: string; params: Record<string, unknown> }
  | { definition: unknown }
);

export interface PreviewResult {
  problems: string[];
  draftId?: string;
  name?: string;
  description?: string;
  egress?: string[];
  sample?:
    | {
        count: number;
        items: LookoutItem[];
        note: 'these already exist and will not be told' | 'these will be told';
      }
    | { unavailable: string };
}

/** How a pass ended; what the runner recorded for the last one. */
export type LookoutCheckOutcome = 'nothing' | 'fired' | 'unavailable' | 'error';

export interface LookoutDetail {
  lookout: Lookout;
  version: LookoutVersion | null;
  firings: LookoutFiring[];
  check:
    | {
        lastAt: number | null;
        result: string | null;
        /** null until a pass has been recorded. */
        lastOutcome: LookoutCheckOutcome | null;
        nextAt: number | null;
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
