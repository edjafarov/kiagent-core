import type { LookoutRecipeDecl } from '../../shared/lookout-blocks';
import { QUERY_BLOCK_ID } from './blocks/query';
import type { BlockRegistry } from './registry';
import type { LookoutDefinition, LookoutStep } from './types';

const plural = (n: number, unit: string): string =>
  `${n} ${unit}${n === 1 ? '' : 's'}`;

function cadence(everyMin: number): string {
  if (everyMin === 1440) return 'once a day';
  if (everyMin === 60) return 'every hour';
  if (everyMin % 60 === 0 && everyMin >= 120)
    return `every ${everyMin / 60} hours`;
  return everyMin === 1 ? 'every minute' : `every ${everyMin} minutes`;
}

function duration(min: number): string {
  if (min % 1440 === 0) return plural(min / 1440, 'day');
  if (min % 60 === 0) return plural(min / 60, 'hour');
  return plural(min, 'minute');
}

const isScalar = (v: unknown): boolean =>
  typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';

export const PLACEHOLDER = /\{\{([A-Za-z0-9_]+)\}\}/g;

export function fill(summary: string, params: Record<string, unknown>): string {
  return summary.replace(PLACEHOLDER, (whole, name: string) => {
    if (!Object.prototype.hasOwnProperty.call(params, name)) return whole;
    const v = params[name];
    if (Array.isArray(v))
      return v.map((x) => (isScalar(x) ? String(x) : '')).join(', ');
    return isScalar(v) ? String(v) : '';
  });
}

export function describeLookout(
  def: LookoutDefinition,
  blocks: BlockRegistry,
): string {
  const found = blocks.block(def.source.block);
  const first = found
    ? fill(found.decl.summary, def.source.params)
    : `Uses ${def.source.block}, which is not available right now`;
  const parts = [first.replace(/\.+$/, '')];
  parts.push(
    `Checks ${cadence(def.when.everyMin)}${found?.decl.wakesOnCorpus ? ', and at once when your memory changes' : ''}`,
  );
  if (def.when.waitMin) {
    parts.push(`Waits ${duration(def.when.waitMin)} before telling you`);
  }
  if (def.when.stopWhenGone === true) {
    parts.push('Stops by itself when there is nothing left to wait for');
  }
  parts.push(
    def.tell.notify === 'push'
      ? 'Tells you once, on your phone and computer'
      : 'Tells you once, quietly on Home',
  );
  return `${parts.join('. ')}.`;
}

/** "24 December 2026" on the wall clock of `tz`. */
function dateWords(ms: number, tz?: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    ...(tz ? { timeZone: tz } : {}),
  }).format(new Date(ms));
}

/** The ways the engine ends a lookout (`finish` in pass.ts and the expiry). */
function endRules(
  def: LookoutDefinition,
  endAt: number | null,
  tz?: string,
): string[] {
  const rules: string[] = [];
  // `true` ends it at the first heads-up; unset waits for the rest first.
  if (def.when.stopAfterFirstFiring === true)
    rules.push('After the first heads-up');
  else if (def.when.stopAfterFirstFiring === undefined)
    rules.push('After a heads-up, once nothing else is waiting');
  if (def.when.stopWhenGone === true)
    rules.push('When nothing is left to wait for');
  if (endAt !== null) rules.push(`On ${dateWords(endAt, tz)}`);
  return rules.length > 0 ? rules : ['When you stop it'];
}

/** The steps a person reads before agreeing: always core's own words, from the
 *  definition and the block declarations. */
export function buildSteps(
  def: LookoutDefinition,
  endAt: number | null,
  blocks: BlockRegistry,
  tz?: string,
): LookoutStep[] {
  const found = blocks.block(def.source.block);
  const { params } = def.source;
  const { sql } = params;
  const technical: { label: string; value: string }[] = [
    { label: 'Block id', value: def.source.block },
  ];
  if (def.source.block === QUERY_BLOCK_ID && typeof sql === 'string') {
    technical.push({ label: 'SQL', value: sql });
    const { sql: _sql, ...rest } = params;
    if (Object.keys(rest).length > 0)
      technical.push({
        label: 'Parameters',
        value: JSON.stringify(rest, null, 2),
      });
  } else {
    technical.push({
      label: 'Parameters',
      value: JSON.stringify(params, null, 2),
    });
  }
  const steps: LookoutStep[] = [
    {
      kind: 'checks',
      say: found
        ? fill(found.decl.summary, params).replace(/\.+$/, '')
        : `Uses ${def.source.block}`,
      facts: [
        {
          label: 'How often',
          value: `${cadence(def.when.everyMin)}${found?.decl.wakesOnCorpus ? ', and at once when your memory changes' : ''}`,
        },
        ...(found
          ? [
              {
                label: 'Looks at',
                value: `${found.decl.title} (${found.owner})`,
              },
            ]
          : []),
        {
          label: 'Already there at the start',
          value:
            def.when.baseline === 'ignore_existing'
              ? 'Ignored'
              : 'Counted, and can be told',
        },
      ],
      technical,
    },
  ];
  if (def.when.waitMin) {
    steps.push({
      kind: 'waits',
      say: `Waits ${duration(def.when.waitMin)} before telling you.`,
      facts: [
        { label: 'How long', value: duration(def.when.waitMin) },
        { label: 'Counts from', value: 'When the lookout first saw it' },
      ],
    });
  }
  const push = def.tell.notify === 'push';
  steps.push({
    kind: 'tells',
    say: push
      ? 'Tells you once per item, on your phone and computer.'
      : 'Tells you once per item, quietly on Home.',
    facts: [
      {
        label: 'Where',
        value: push ? 'Your phone and computer' : 'Quietly on Home',
      },
      ...(push
        ? [
            {
              label: 'Daily limit',
              value: `At most ${plural(def.tell.capPerDay, 'notification')} a day, then quietly on Home`,
            },
          ]
        : []),
      ...(def.tell.cooldownMin
        ? [
            {
              label: 'After a heads-up',
              value: `Quiet for ${duration(def.tell.cooldownMin)}`,
            },
          ]
        : []),
    ],
  });
  const rules = endRules(def, endAt, tz);
  steps.push({
    kind: 'ends',
    say: `Ends ${rules.map((r) => r.charAt(0).toLowerCase() + r.slice(1)).join(' or ')}.`,
    facts: [{ label: 'Ends', value: rules.join(' or ') }],
  });
  return steps;
}

const DANGEROUS = ['__proto__', 'constructor', 'prototype'];
const REF = /^\{\{([A-Za-z0-9_]+)\}\}$/;

export function expandRecipe(
  recipe: LookoutRecipeDecl,
  params: Record<string, unknown>,
): unknown {
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') {
      const m = REF.exec(v);
      if (!m) return v;
      if (!Object.prototype.hasOwnProperty.call(params, m[1])) {
        throw new Error(
          `recipe ${recipe.id} refers to unknown parameter ${m[1]}`,
        );
      }
      const val = params[m[1]];
      return Array.isArray(val) ? [...val] : val;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (typeof v === 'object' && v !== null) {
      return Object.fromEntries(
        Object.entries(v)
          .filter(([k]) => !DANGEROUS.includes(k))
          .map(([k, x]) => [k, walk(x)]),
      );
    }
    return v;
  };
  return walk(recipe.definition);
}
