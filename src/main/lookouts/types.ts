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
  };
  steps: [];
  endings: [];
  tell: { notify: 'push' | 'quiet'; cooldownMin?: number; capPerDay: number };
}

export interface LookoutItem {
  key: string;
  at?: number;
  value?: string;
  docIds?: string[];
  data: Record<string, string | number | boolean | null>;
}

export interface Lookout {
  id: string;
  name: string;
  request: string;
  state: LookoutState;
  stateReason: string | null;
  endAt: number | null;
  createdBy: { client: string | null; transport: string };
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
