import type { ParamsSchema } from './params-schema';

export interface LookoutItem {
  key: string;
  at?: number;
  /** The one line the person is told (the heads-up title). At most 200 code
   *  points. When missing, the lookout's name is used. */
  title?: string;
  /** A second line under the title (the heads-up detail). At most 400 code
   *  points. When missing, there is none. */
  detail?: string;
  /** The item's current value, for a later slice's change comparison. It is
   *  never shown as text. */
  value?: string;
  docIds?: string[];
  data: Record<string, string | number | boolean | null>;
}

export interface LookoutBlockDecl {
  id: string;
  role: 'source' | 'step' | 'ending';
  title: string;
  description: string;
  params: ParamsSchema;
  /** One sentence; `{{param}}` is filled from the lookout's parameters. */
  summary: string;
  /** What leaves this device, in words; null when nothing does. */
  egress: string | null;
  cost: 'cheap' | 'model';
  minEveryMin?: number;
  wakesOnCorpus?: boolean;
  effect?: 'private' | 'draft';
}

export interface LookoutRecipeDecl {
  id: string;
  title: string;
  description: string;
  params: ParamsSchema;
  /** "{{name}}" string values are parameter references. */
  definition: unknown;
  /** Plain words for the person; "{{name}}" placeholders are filled from the
   *  recipe's params. */
  display?: { summary: string; assumptions?: string[] };
}

export type SourcePollInput = {
  params: Record<string, unknown>;
  /** The lookout's cadence in minutes (`when.everyMin`); not a block parameter. */
  everyMin: number;
  now: number;
  lookoutStartedAt: number;
  state: unknown;
};

export type SourcePollResult =
  | {
      status: 'ok';
      items: LookoutItem[];
      state?: unknown;
      /** When the data behind this answer was last known complete (epoch ms,
       *  a finite number). Optional: a source that cannot say leaves it out.
       *  A waiting key is told only when this is not before the end of its
       *  wait, so an answer that predates a reply cannot say "nobody
       *  replied". */
      asOf?: number;
    }
  | { status: 'unavailable'; reason: string };
