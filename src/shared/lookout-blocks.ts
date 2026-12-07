import type { ParamsSchema } from './params-schema';

export interface LookoutItem {
  key: string;
  at?: number;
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
  | { status: 'ok'; items: LookoutItem[]; state?: unknown }
  | { status: 'unavailable'; reason: string };
