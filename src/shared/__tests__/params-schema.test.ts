import { checkParams, checkSchema } from '../params-schema';
import type { ParamsSchema } from '../params-schema';

const schema: ParamsSchema = {
  type: 'object',
  properties: {
    subject: { type: 'string', maxLength: 10, title: 'Subject' },
    mode: { type: 'string', enum: ['a', 'b'] },
    days: { type: 'integer', minimum: 1, maximum: 60 },
    ratio: { type: 'number' },
    flag: { type: 'boolean' },
    tags: {
      type: 'array',
      items: { type: 'string', maxLength: 3 },
      maxItems: 2,
    },
  },
  required: ['subject'],
  additionalProperties: false,
};

describe('checkSchema', () => {
  it('accepts the subset', () => {
    expect(checkSchema(schema)).toBeNull();
  });
  it('names the first unsupported keyword', () => {
    expect(
      checkSchema({ type: 'object', properties: { a: { oneOf: [] } } }),
    ).toBe('"oneOf" is not supported in block parameters');
    expect(
      checkSchema({
        type: 'object',
        properties: { a: { type: 'string', pattern: 'x' } },
      }),
    ).toBe('"pattern" is not supported in block parameters');
  });
  it('names an unsupported type', () => {
    expect(
      checkSchema({ type: 'object', properties: { a: { type: 'object' } } }),
    ).toBe('type "object" is not supported in block parameters');
  });
  it('a flat object of plain values is a core-only parameter type', () => {
    const objSchema = {
      type: 'object' as const,
      properties: { bind: { type: 'object' as const, maxProperties: 2 } },
    };
    expect(checkSchema(objSchema, { core: true })).toBeNull();
    expect(
      checkSchema({ type: 'object', properties: { bind: { type: 'object' } } }),
    ).toBe('type "object" is not supported in block parameters');
    expect(checkParams(objSchema, { bind: { a: 'x', b: null } })).toEqual([]);
    expect(checkParams(objSchema, { bind: 'x' })).toEqual([
      'bind must be an object',
    ]);
    expect(checkParams(objSchema, { bind: { a: 1, b: 2, c: 3 } })).toEqual([
      'bind must have at most 2 entries',
    ]);
    expect(checkParams(objSchema, { bind: { a: { deep: 1 } } })).toEqual([
      'bind.a must be text, a number, true/false or null',
    ]);
  });
  it('refuses a non-object root and additionalProperties: true', () => {
    expect(checkSchema({ type: 'string' })).toMatch(/not supported/);
    expect(
      checkSchema({
        type: 'object',
        properties: {},
        additionalProperties: true,
      }),
    ).toMatch(/additionalProperties/);
  });
});

describe('checkParams', () => {
  it('accepts valid values', () => {
    expect(
      checkParams(schema, {
        subject: 'hi',
        mode: 'a',
        days: 5,
        flag: true,
        tags: ['x'],
      }),
    ).toEqual([]);
  });
  it('reports required, unknown and bounds', () => {
    expect(checkParams(schema, {})).toEqual(['subject is required']);
    expect(checkParams(schema, { subject: 's', foo: 1 })).toEqual([
      'unknown parameter "foo"',
    ]);
    expect(checkParams(schema, { subject: 's', days: 61 })).toEqual([
      'days must be at most 60',
    ]);
    expect(checkParams(schema, { subject: 's', days: 0 })).toEqual([
      'days must be at least 1',
    ]);
  });
  it('refuses unknown parameters without additionalProperties: false', () => {
    const loose: ParamsSchema = { type: 'object', properties: {} };
    expect(checkParams(loose, { x: 1 })).toEqual(['unknown parameter "x"']);
  });
  it('separates integer from number', () => {
    expect(checkParams(schema, { subject: 's', days: 1.5 })).toEqual([
      'days must be a whole number',
    ]);
    expect(checkParams(schema, { subject: 's', ratio: 1.5 })).toEqual([]);
  });
  it('checks maxLength, enum and arrays', () => {
    expect(checkParams(schema, { subject: 'x'.repeat(11) })).toEqual([
      'subject must be at most 10 characters',
    ]);
    expect(checkParams(schema, { subject: 's', mode: 'c' })).toEqual([
      'mode must be one of a, b',
    ]);
    expect(
      checkParams(schema, { subject: 's', tags: ['a', 'b', 'c'] }),
    ).toEqual(['tags must have at most 2 items']);
    expect(checkParams(schema, { subject: 's', tags: [1] })).toEqual([
      'tags must be a list of text',
    ]);
  });
});

describe('hostile or sloppy schemas', () => {
  const root = (prop: unknown) => ({ type: 'object', properties: { a: prop } });
  it('refuses prototype-named types and required names with a sentence', () => {
    for (const t of ['constructor', 'toString', '__proto__']) {
      expect(typeof checkSchema(root({ type: t }))).toBe('string');
    }
    expect(
      checkSchema({ type: 'object', properties: {}, required: ['toString'] }),
    ).toBe('required parameter toString is not declared');
    expect(
      checkSchema({
        type: 'object',
        properties: {},
        required: ['constructor'],
      }),
    ).toBe('required parameter constructor is not declared');
  });
  it('treats constructor and __proto__ keys as unknown parameters', () => {
    const s: ParamsSchema = { type: 'object', properties: {} };
    expect(checkParams(s, { constructor: 1 })).toEqual([
      'unknown parameter "constructor"',
    ]);
    expect(checkParams(s, JSON.parse('{"__proto__": 1}'))).toEqual([
      'unknown parameter "__proto__"',
    ]);
  });
  it.each([
    [
      { type: 'string', maxLength: -1 },
      'maxLength of a must be a whole number of at least 0',
    ],
    [
      { type: 'string', maxLength: 1.5 },
      'maxLength of a must be a whole number of at least 0',
    ],
    [
      { type: 'array', items: { type: 'string' }, maxItems: -2 },
      'maxItems of a must be a whole number of at least 0',
    ],
    [
      { type: 'array', items: { type: 'string', maxLength: -1 } },
      'maxLength of a items must be a whole number of at least 0',
    ],
    [
      { type: 'number', minimum: 5, maximum: 1 },
      'minimum of a is larger than its maximum',
    ],
    [{ type: 'string', enum: [] }, 'enum of a must not be empty'],
  ])('refuses %j', (prop, why) => {
    expect(checkSchema(root(prop))).toBe(why);
  });
});
