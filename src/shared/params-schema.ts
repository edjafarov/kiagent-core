// The small subset of JSON Schema that block parameters may use. Core has no
// JSON Schema library; this file is the whole checker.

interface Described {
  title?: string;
  description?: string;
}

export type ParamsProperty = Described &
  (
    | { type: 'string'; enum?: string[]; maxLength?: number }
    | {
        type: 'number' | 'integer';
        minimum?: number;
        maximum?: number;
        enum?: number[];
      }
    | { type: 'boolean' }
    | { type: 'object'; maxProperties?: number }
    | {
        type: 'array';
        items: { type: 'string'; maxLength?: number };
        maxItems?: number;
      }
  );

export interface ParamsSchema {
  type: 'object';
  properties: Record<string, ParamsProperty>;
  required?: string[];
  additionalProperties?: false;
  title?: string;
  description?: string;
}

const COMMON = ['type', 'title', 'description'];
const ALLOWED: Record<string, string[]> = {
  string: [...COMMON, 'enum', 'maxLength'],
  number: [...COMMON, 'minimum', 'maximum', 'enum'],
  integer: [...COMMON, 'minimum', 'maximum', 'enum'],
  boolean: [...COMMON],
  array: [...COMMON, 'items', 'maxItems'],
};

/** Core's own blocks may also declare a flat object of plain values (the
 *  query's `bind`); extension blocks may not. */
const CORE_ONLY: Record<string, string[]> = {
  object: [...COMMON, 'maxProperties'],
};

const has = (o: object, k: string): boolean =>
  Object.prototype.hasOwnProperty.call(o, k);
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isCount = (v: unknown): boolean =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0;
const isNum = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v);

const unsupportedKeyword = (k: string): string =>
  `"${k}" is not supported in block parameters`;

function checkProperty(name: string, p: unknown, core: boolean): string | null {
  if (!isObj(p)) return `parameter ${name} must be an object`;
  const { type } = p;
  const allowed: Record<string, string[]> = core
    ? { ...ALLOWED, ...CORE_ONLY }
    : ALLOWED;
  if (typeof type !== 'string' || !has(allowed, type)) {
    const known = new Set(Object.values(ALLOWED).flat());
    const stray = Object.keys(p).find((k) => !known.has(k));
    if (stray) return unsupportedKeyword(stray);
    return `type ${JSON.stringify(type)} is not supported in block parameters`;
  }
  for (const k of Object.keys(p)) {
    if (!allowed[type].includes(k)) return unsupportedKeyword(k);
  }
  for (const k of ['title', 'description']) {
    if (k in p && typeof p[k] !== 'string') {
      return `${k} of ${name} must be a string`;
    }
  }
  for (const k of ['minimum', 'maximum']) {
    if (k in p && !isNum(p[k])) return `${k} of ${name} must be a number`;
  }
  for (const k of ['maxLength', 'maxItems', 'maxProperties']) {
    if (k in p && !isCount(p[k]))
      return `${k} of ${name} must be a whole number of at least 0`;
  }
  if (isNum(p.minimum) && isNum(p.maximum) && p.minimum > p.maximum) {
    return `minimum of ${name} is larger than its maximum`;
  }
  if ('enum' in p) {
    const e = p.enum;
    if (Array.isArray(e) && e.length === 0)
      return `enum of ${name} must not be empty`;
    const ok =
      Array.isArray(e) &&
      e.every((x) => (type === 'string' ? typeof x === 'string' : isNum(x)));
    if (!ok)
      return `enum of ${name} must be a list of ${type === 'string' ? 'strings' : 'numbers'}`;
  }
  if (type === 'array') {
    const { items } = p;
    if (!isObj(items)) return `items of ${name} must be an object`;
    if (items.type !== 'string') {
      return `type ${JSON.stringify(items.type)} is not supported in block parameters`;
    }
    for (const k of Object.keys(items)) {
      if (k !== 'type' && k !== 'maxLength') return unsupportedKeyword(k);
    }
    if ('maxLength' in items && !isCount(items.maxLength)) {
      return `maxLength of ${name} items must be a whole number of at least 0`;
    }
  }
  return null;
}

/** null = usable; otherwise one sentence naming the first unsupported thing. */
export function checkSchema(
  schema: unknown,
  opts: { core?: boolean } = {},
): string | null {
  if (!isObj(schema)) return 'the schema must be an object';
  if (schema.type !== 'object') {
    return `type ${JSON.stringify(schema.type)} is not supported at the top of block parameters`;
  }
  for (const k of Object.keys(schema)) {
    if (
      ![
        'type',
        'properties',
        'required',
        'additionalProperties',
        'title',
        'description',
      ].includes(k)
    ) {
      return unsupportedKeyword(k);
    }
  }
  if (!isObj(schema.properties)) return 'the schema needs "properties"';
  if (
    'additionalProperties' in schema &&
    schema.additionalProperties !== false
  ) {
    return 'additionalProperties may only be false in block parameters';
  }
  for (const [name, p] of Object.entries(schema.properties)) {
    const bad = checkProperty(name, p, opts.core === true);
    if (bad) return bad;
  }
  if ('required' in schema) {
    const r = schema.required;
    if (!Array.isArray(r) || !r.every((x) => typeof x === 'string')) {
      return '"required" must be a list of names';
    }
    for (const n of r as string[]) {
      if (!has(schema.properties, n))
        return `required parameter ${n} is not declared`;
    }
  }
  return null;
}

function checkValue(name: string, p: ParamsProperty, v: unknown): string[] {
  switch (p.type) {
    case 'string': {
      if (typeof v !== 'string') return [`${name} must be text`];
      const out: string[] = [];
      if (p.enum && !p.enum.includes(v)) {
        out.push(`${name} must be one of ${p.enum.join(', ')}`);
      }
      if (p.maxLength !== undefined && v.length > p.maxLength) {
        out.push(`${name} must be at most ${p.maxLength} characters`);
      }
      return out;
    }
    case 'number':
    case 'integer': {
      if (!isNum(v)) return [`${name} must be a number`];
      if (p.type === 'integer' && !Number.isInteger(v)) {
        return [`${name} must be a whole number`];
      }
      const out: string[] = [];
      if (p.enum && !p.enum.includes(v)) {
        out.push(`${name} must be one of ${p.enum.join(', ')}`);
      }
      if (p.minimum !== undefined && v < p.minimum) {
        out.push(`${name} must be at least ${p.minimum}`);
      }
      if (p.maximum !== undefined && v > p.maximum) {
        out.push(`${name} must be at most ${p.maximum}`);
      }
      return out;
    }
    case 'object': {
      // Values are scalars: text, a finite number, true/false or null.
      if (!isObj(v)) return [`${name} must be an object`];
      const out: string[] = [];
      const entries = Object.entries(v);
      if (p.maxProperties !== undefined && entries.length > p.maxProperties) {
        out.push(`${name} must have at most ${p.maxProperties} entries`);
      }
      for (const [k, x] of entries) {
        const scalar =
          x === null ||
          typeof x === 'string' ||
          typeof x === 'boolean' ||
          (typeof x === 'number' && Number.isFinite(x));
        if (!scalar) {
          out.push(`${name}.${k} must be text, a number, true/false or null`);
          break;
        }
      }
      return out;
    }
    case 'boolean':
      return typeof v === 'boolean' ? [] : [`${name} must be true or false`];
    case 'array': {
      if (!Array.isArray(v)) return [`${name} must be a list`];
      const out: string[] = [];
      if (p.maxItems !== undefined && v.length > p.maxItems) {
        out.push(`${name} must have at most ${p.maxItems} items`);
      }
      const max = p.items.maxLength;
      for (const item of v) {
        if (typeof item !== 'string') {
          out.push(`${name} must be a list of text`);
          break;
        }
        if (max !== undefined && item.length > max) {
          out.push(`each item of ${name} must be at most ${max} characters`);
          break;
        }
      }
      return out;
    }
    default:
      return [`${name} has an unsupported type`];
  }
}

/** Problems with `value` against `schema`; empty = valid. Unknown parameters are always refused. */
export function checkParams(schema: ParamsSchema, value: unknown): string[] {
  if (!isObj(value)) return ['parameters must be an object'];
  const out: string[] = [];
  for (const n of schema.required ?? []) {
    if (value[n] === undefined) out.push(`${n} is required`);
  }
  for (const [n, v] of Object.entries(value)) {
    const p = Object.prototype.hasOwnProperty.call(schema.properties, n)
      ? schema.properties[n]
      : undefined;
    if (!p) {
      out.push(`unknown parameter "${n}"`);
      continue;
    }
    if (v === undefined) continue;
    out.push(...checkValue(n, p, v));
  }
  return out;
}
