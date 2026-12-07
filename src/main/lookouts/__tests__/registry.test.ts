/** @jest-environment node */
import { createBlockRegistry, BlockMissing } from '../registry';
import { describeLookout, expandRecipe } from '../describe';
import type {
  LookoutBlockDecl,
  LookoutRecipeDecl,
} from '../../../shared/lookout-blocks';
import type { LookoutDefinition } from '../types';

const params = {
  type: 'object' as const,
  properties: { q: { type: 'string' as const } },
};
const decl = (
  id: string,
  extra: Partial<LookoutBlockDecl> = {},
): LookoutBlockDecl => ({
  id,
  role: 'source',
  title: 'T',
  description: 'D',
  params,
  summary: 'Watches {{q}}',
  egress: null,
  cost: 'cheap',
  ...extra,
});
const input = { params: {}, now: 1, lookoutStartedAt: 1, state: null };
const noCall = async () => null;

describe('registry', () => {
  it('refuses by reason', () => {
    const r = createBlockRegistry();
    const bad = [
      decl('other/x'),
      decl('ext/Bad Name'),
      decl('ext/step', { role: 'step' }),
      decl('ext/eff', { effect: 'public' as never }),
      decl('ext/schema', {
        params: { type: 'object', properties: { a: { oneOf: [] } } } as never,
      }),
      decl('ext/net', { egress: null }),
    ];
    const { refused } = r.setExtension(
      'ext',
      { title: 'Ext', hasNet: true },
      bad,
      [],
      noCall,
    );
    expect(refused.map((x) => x.name)).toEqual([
      'other/x',
      'ext/Bad Name',
      'ext/step',
      'ext/eff',
      'ext/schema',
      'ext/net',
    ]);
    expect(refused[0].why).toMatch(/must start with ext\//);
    expect(refused[2].why).toMatch(/source/);
    expect(refused[4].why).toBe('"oneOf" is not supported in block parameters');
    expect(refused[5].why).toMatch(/egress/);
    expect(r.catalog().blocks).toEqual([]);
  });

  it('removing an extension removes its blocks from the catalog', () => {
    const r = createBlockRegistry();
    r.setExtension(
      'ext',
      { title: 'Ext', hasNet: false },
      [decl('ext/a')],
      [],
      noCall,
    );
    expect(r.catalog().blocks.map((b) => [b.id, b.owner])).toEqual([
      ['ext/a', 'Ext'],
    ]);
    r.setExtension('ext', null, [], [], noCall);
    expect(r.catalog().blocks).toEqual([]);
    expect(r.block('ext/a')).toBeNull();
  });

  it('setExtension replaces rather than duplicates', () => {
    const r = createBlockRegistry();
    r.setExtension(
      'ext',
      { title: 'Ext', hasNet: false },
      [decl('ext/a')],
      [],
      noCall,
    );
    r.setExtension(
      'ext',
      { title: 'Ext', hasNet: false },
      [decl('ext/b')],
      [],
      noCall,
    );
    expect(r.catalog().blocks.map((b) => b.id)).toEqual(['ext/b']);
  });

  it('core registration needs the core/ prefix', () => {
    const r = createBlockRegistry();
    expect(() =>
      r.registerCore(decl('x/y'), async () => ({ status: 'ok', items: [] })),
    ).toThrow();
    r.registerCore(decl('core/query'), async () => ({
      status: 'ok',
      items: [],
    }));
    expect(r.block('core/query')?.decl.id).toBe('core/query');
  });

  it('polls core blocks and validates the answer', async () => {
    const r = createBlockRegistry();
    r.registerCore(decl('core/ok'), async () => ({
      status: 'ok',
      items: [{ key: 'k', data: { a: 1 } }],
    }));
    r.registerCore(
      decl('core/bad'),
      async () => ({ status: 'ok', items: [{ key: '' }] }) as never,
    );
    r.registerCore(decl('core/un'), async () => ({
      status: 'unavailable',
      reason: 'no',
    }));
    expect(await r.poll('core/ok', input)).toEqual({
      status: 'ok',
      items: [{ key: 'k', data: { a: 1 } }],
    });
    await expect(r.poll('core/bad', input)).rejects.toThrow(
      /^block core\/bad returned a malformed answer: /,
    );
    expect(await r.poll('core/un', input)).toEqual({
      status: 'unavailable',
      reason: 'no',
    });
  });

  it('rejects a malformed extension answer and passes the name and timeout', async () => {
    const r = createBlockRegistry({ extensionTimeoutMs: 1234 });
    const calls: unknown[][] = [];
    r.setExtension(
      'ext',
      { title: 'Ext', hasNet: false },
      [decl('ext/a')],
      [],
      async (...a) => {
        calls.push(a);
        return { status: 'weird' };
      },
    );
    await expect(r.poll('ext/a', input)).rejects.toThrow(
      /block ext\/a returned a malformed answer/,
    );
    expect(calls[0]).toEqual(['a', input, { timeoutMs: 1234 }]);
  });

  it('throws BlockMissing for an unknown block', async () => {
    const r = createBlockRegistry();
    const err = await r.poll('ext/zzz', input).catch((e) => e);
    expect(err).toBeInstanceOf(BlockMissing);
    expect(err.name).toBe('BlockMissing');
  });

  it('times out a core block that never answers and aborts its signal', async () => {
    const r = createBlockRegistry({ coreTimeoutMs: 5 });
    let aborted = false;
    r.registerCore(decl('core/slow'), (_i, signal) => {
      signal.addEventListener('abort', () => {
        aborted = true;
      });
      return new Promise(() => {});
    });
    await expect(r.poll('core/slow', input)).rejects.toThrow(/timed out/);
    expect(aborted).toBe(true);
  });

  it('caps items at 500 and keys at 300 characters', async () => {
    const r = createBlockRegistry();
    r.registerCore(decl('core/many'), async () => ({
      status: 'ok',
      items: Array.from({ length: 501 }, (_, i) => ({
        key: `k${i}`,
        data: {},
      })),
    }));
    r.registerCore(decl('core/long'), async () => ({
      status: 'ok',
      items: [{ key: 'x'.repeat(301), data: {} }],
    }));
    await expect(r.poll('core/many', input)).rejects.toThrow(
      /malformed answer/,
    );
    await expect(r.poll('core/long', input)).rejects.toThrow(
      /malformed answer/,
    );
  });

  it('refuses recipes with a wrong id', () => {
    const r = createBlockRegistry();
    const rec: LookoutRecipeDecl = {
      id: 'nope',
      title: 't',
      description: 'd',
      params,
      definition: {},
    };
    const { refused } = r.setExtension(
      'ext',
      { title: 'Ext', hasNet: false },
      [],
      [rec, { ...rec, id: 'ext/r' }],
      noCall,
    );
    expect(refused.map((x) => x.name)).toEqual(['nope']);
    expect(r.recipe('ext/r')?.id).toBe('ext/r');
    expect(r.recipe('nope')).toBeNull();
  });
});

const def = (
  over: Partial<LookoutDefinition['when']> = {},
  notify: 'push' | 'quiet' = 'push',
  src: Record<string, unknown> = { q: 'x' },
): LookoutDefinition => ({
  source: { block: 'core/query', params: src },
  when: { fire: 'once', baseline: 'ignore_existing', everyMin: 60, ...over },
  steps: [],
  endings: [],
  tell: { notify, capPerDay: 3 },
});

describe('describeLookout', () => {
  const r = createBlockRegistry();
  r.registerCore(decl('core/query', { wakesOnCorpus: true }), async () => ({
    status: 'ok',
    items: [],
  }));
  r.registerCore(
    decl('core/plain', { summary: 'Watches {{q}}' }),
    async () => ({ status: 'ok', items: [] }),
  );

  it('renders the block summary and "Tells you once"', () => {
    expect(describeLookout(def({ waitMin: 2880 }), r)).toBe(
      'Watches x. Checks every hour, and at once when your memory changes. Waits 2 days before telling you. Tells you once, on your phone and computer.',
    );
    expect(describeLookout(def({ everyMin: 15 }, 'quiet'), r)).toBe(
      'Watches x. Checks every 15 minutes, and at once when your memory changes. Tells you once, quietly on Home.',
    );
  });
  it('joins arrays and words the cadence', () => {
    const d = def({ everyMin: 1440 }, 'push', { q: ['a', 'b'] });
    d.source.block = 'core/plain';
    expect(describeLookout(d, r)).toBe(
      'Watches a, b. Checks once a day. Tells you once, on your phone and computer.',
    );
    const d2 = def({ everyMin: 180 });
    d2.source.block = 'core/plain';
    expect(describeLookout(d2, r)).toMatch(/Checks every 3 hours\./);
  });
  it('says so when the block is not registered', () => {
    const d = def();
    d.source.block = 'ext/gone';
    expect(describeLookout(d, r)).toBe(
      'Uses ext/gone, which is not available right now. Checks every hour. Tells you once, on your phone and computer.',
    );
  });
});

describe('expandRecipe', () => {
  const rec = (definition: unknown): LookoutRecipeDecl => ({
    id: 'ext/r',
    title: 't',
    description: 'd',
    params,
    definition,
  });
  it('a recipe parameter is inserted as a value, also when it contains {{ and quotes', () => {
    expect(
      expandRecipe(
        rec({ a: { q: '{{q}}', list: ['{{n}}', 'keep {{q}} here'] } }),
        {
          q: 'he said "{{x}}" \\',
          n: 7,
        },
      ),
    ).toEqual({ a: { q: 'he said "{{x}}" \\', list: [7, 'keep {{q}} here'] } });
  });
  it('throws on an unknown parameter', () => {
    expect(() => expandRecipe(rec({ a: '{{nope}}' }), {})).toThrow(/nope/);
  });
});
