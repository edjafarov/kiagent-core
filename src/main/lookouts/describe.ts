import type { LookoutRecipeDecl } from '../../shared/lookout-blocks';
import type { BlockRegistry } from './registry';
import type { LookoutDefinition } from './types';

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

function fill(summary: string, params: Record<string, unknown>): string {
  return summary.replace(/\{\{([A-Za-z0-9_]+)\}\}/g, (whole, name: string) => {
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
