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
const input = {
  params: {},
  everyMin: 15,
  now: 1,
  lookoutStartedAt: 1,
  state: null,
};
const noCall = async () => null;

const okItem = { key: 'k', data: {} };
const answerWith = (over: Record<string, unknown>) => ({
  status: 'ok',
  items: [{ ...okItem, ...over }],
});

describe('answer caps', () => {
  const cases: [string, unknown, RegExp][] = [
    ['value', answerWith({ value: 'x'.repeat(501) }), /500/],
    ['title', answerWith({ title: 'x'.repeat(201) }), /title.*200/],
    ['detail', answerWith({ detail: 'x'.repeat(401) }), /detail.*400/],
    ['title that is not text', answerWith({ title: 5 }), /bad "title"/],
    ['detail that is not text', answerWith({ detail: {} }), /bad "detail"/],
    [
      'data entries',
      answerWith({
        data: Object.fromEntries(
          Array.from({ length: 31 }, (_, i) => [`k${i}`, 1]),
        ),
      }),
      /30/,
    ],
    ['data string', answerWith({ data: { a: 'x'.repeat(1001) } }), /1000/],
    ['data key', answerWith({ data: { ['k'.repeat(61)]: 1 } }), /60/],
    [
      'docIds count',
      answerWith({ docIds: Array.from({ length: 21 }, () => 'd') }),
      /20/,
    ],
    ['docIds length', answerWith({ docIds: ['d'.repeat(121)] }), /120/],
    ['reason', { status: 'unavailable', reason: 'r'.repeat(301) }, /300/],
    [
      'state size',
      { status: 'ok', items: [], state: 'x'.repeat(65_537) },
      /64 KB/,
    ],
    ['state not JSON', { status: 'ok', items: [], state: () => 1 }, /state/],
    [
      'asOf that is not a number',
      { status: 'ok', items: [], asOf: '2026-12-07' },
      /asOf/,
    ],
    ['asOf that is not finite', { status: 'ok', items: [], asOf: NaN }, /asOf/],
  ];
  it.each(cases)('refuses an oversized %s', async (_n, answer, re) => {
    const r = createBlockRegistry();
    r.registerCore(decl('core/x'), async () => answer as never);
    await expect(r.poll('core/x', input)).rejects.toThrow(re);
    await expect(r.poll('core/x', input)).rejects.toThrow(/malformed answer/);
  });
  it('counts title and detail in code points and keeps them', async () => {
    const r = createBlockRegistry();
    const title = '\u{1F600}'.repeat(200);
    const detail = '\u{1F600}'.repeat(400);
    r.registerCore(
      decl('core/x'),
      async () => answerWith({ title, detail }) as never,
    );
    await expect(r.poll('core/x', input)).resolves.toEqual({
      status: 'ok',
      items: [{ key: 'k', title, detail, data: {} }],
    });
  });

  it('keeps a finite asOf, with or without state', async () => {
    const r = createBlockRegistry();
    r.registerCore(decl('core/x'), async () => ({
      status: 'ok',
      items: [],
      asOf: 5,
    }));
    r.registerCore(decl('core/y'), async () => ({
      status: 'ok',
      items: [],
      state: { a: 1 },
      asOf: 6,
    }));
    expect(await r.poll('core/x', input)).toEqual({
      status: 'ok',
      items: [],
      asOf: 5,
    });
    expect(await r.poll('core/y', input)).toEqual({
      status: 'ok',
      items: [],
      state: { a: 1 },
      asOf: 6,
    });
  });

  it('stores plain JSON for state', async () => {
    const r = createBlockRegistry();
    r.registerCore(decl('core/x'), async () => ({
      status: 'ok',
      items: [],
      state: { d: new Date(0), u: undefined },
    }));
    expect(await r.poll('core/x', input)).toEqual({
      status: 'ok',
      items: [],
      state: { d: '1970-01-01T00:00:00.000Z' },
    });
  });
});

describe('extension time-out', () => {
  it('rejects and never returns a late answer', async () => {
    const r = createBlockRegistry({ extensionTimeoutMs: 5 });
    let release!: () => void;
    const late = new Promise<unknown>((res) => {
      release = () => res({ status: 'ok', items: [] });
    });
    r.setExtension(
      'ext',
      { title: 'E', hasNet: false },
      [decl('ext/a')],
      [],
      () => late,
    );
    await expect(r.poll('ext/a', input)).rejects.toThrow(
      /timed out after 5 ms/,
    );
    release();
    await late;
  });
  it('a late rejection after the time-out is not unhandled', async () => {
    const seen: unknown[] = [];
    const onUnhandled = (e: unknown) => seen.push(e);
    process.on('unhandledRejection', onUnhandled);
    try {
      const r = createBlockRegistry({ extensionTimeoutMs: 5 });
      let fail!: () => void;
      const late = new Promise<unknown>((_res, rej) => {
        fail = () => rej(new Error('late boom'));
      });
      r.setExtension(
        'ext',
        { title: 'E', hasNet: false },
        [decl('ext/a')],
        [],
        () => late,
      );
      await expect(r.poll('ext/a', input)).rejects.toThrow(/timed out/);
      fail();
      await new Promise((res) => setImmediate(res));
      await new Promise((res) => setImmediate(res));
      expect(seen).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});

describe('registration sanity', () => {
  it('registerCore throws on a bad schema', () => {
    const r = createBlockRegistry();
    expect(() =>
      r.registerCore(
        decl('core/bad', {
          params: { type: 'object', properties: { a: { oneOf: [] } } } as never,
        }),
        async () => ({ status: 'ok', items: [] }),
      ),
    ).toThrow(/oneOf/);
  });
  it('refuses a duplicate id within one call', () => {
    const r = createBlockRegistry();
    const { refused } = r.setExtension(
      'ext',
      { title: 'E', hasNet: false },
      [decl('ext/a'), decl('ext/a')],
      [],
      noCall,
    );
    expect(refused).toEqual([
      { name: 'ext/a', why: 'ext/a is declared twice' },
    ]);
    expect(r.catalog().blocks.length).toBe(1);
  });
  it('refuses a recipe that uses an undeclared parameter or a dangerous key', () => {
    const r = createBlockRegistry();
    const rec = (id: string, definition: unknown): LookoutRecipeDecl => ({
      id,
      title: 't',
      description: 'd',
      params: { ...params, required: ['q'] },
      definition,
    });
    const { refused } = r.setExtension(
      'ext',
      { title: 'E', hasNet: false },
      [],
      [
        rec('ext/a', { x: '{{zzz}}' }),
        rec('ext/b', JSON.parse('{"__proto__": 1}')),
        rec('ext/c', { constructor: 1 }),
        rec('ext/ok', { x: '{{q}}' }),
      ],
      noCall,
    );
    expect(refused).toEqual([
      {
        name: 'ext/a',
        why: 'recipe ext/a uses {{zzz}}, which is not one of its parameters',
      },
      {
        name: 'ext/b',
        why: 'recipe ext/b uses the key "__proto__", which is not allowed',
      },
      {
        name: 'ext/c',
        why: 'recipe ext/c uses the key "constructor", which is not allowed',
      },
    ]);
  });
});

describe('what an extension may contribute', () => {
  const ext = { title: 'E', hasNet: false };
  const reasons = (
    blocks: LookoutBlockDecl[],
    recipes: LookoutRecipeDecl[] = [],
  ) => {
    const r = createBlockRegistry();
    const { refused } = r.setExtension('ext', ext, blocks, recipes, noCall);
    return { r, refused };
  };
  const recipe = (
    definition: unknown,
    over: Partial<LookoutRecipeDecl> = {},
  ): LookoutRecipeDecl => ({
    id: 'ext/r',
    title: 't',
    description: 'd',
    params: { ...params, required: ['q'] },
    definition,
    ...over,
  });

  it('a block that is not a source is refused with the one sentence', () => {
    const { refused } = reasons([
      decl('ext/step', { role: 'step' }),
      decl('ext/end', { role: 'ending' }),
    ]);
    expect(refused).toEqual([
      {
        name: 'ext/step',
        why: 'only source blocks can be contributed in this version',
      },
      {
        name: 'ext/end',
        why: 'only source blocks can be contributed in this version',
      },
    ]);
  });

  it('core can still register what it likes: the rule is for extensions', () => {
    const r = createBlockRegistry();
    r.registerCore(decl('core/x'), async () => ({ status: 'ok', items: [] }));
    expect(r.block('core/x')).not.toBeNull();
  });

  describe('recipe display', () => {
    const def0 = {
      source: { block: 'core/x', params: { q: '{{q}}' } },
      when: {},
    };
    const refusedFor = (display: unknown, over = {}) =>
      reasons([], [recipe(def0, { display, ...over } as never)]).refused;

    it('accepts placeholders that are required parameters of the recipe', () => {
      expect(
        refusedFor({ summary: 'About {{q}}', assumptions: ['Only {{q}}.'] }),
      ).toEqual([]);
    });
    it('refuses a placeholder that is not a parameter, in summary or assumptions', () => {
      const why =
        'recipe ext/r display uses {{nope}}, which is not one of its parameters';
      expect(refusedFor({ summary: 'About {{nope}}' })).toEqual([
        { name: 'ext/r', why },
      ]);
      expect(
        refusedFor({ summary: 's', assumptions: ['fine', 'Of {{nope}}'] }),
      ).toEqual([{ name: 'ext/r', why }]);
    });
    it('refuses a placeholder that is only an optional parameter', () => {
      expect(
        reasons(
          [],
          [
            recipe(
              { source: { block: 'core/x', params: {} }, when: {} },
              {
                display: { summary: 'About {{q}}' },
                params: { ...params, required: [] },
              },
            ),
          ],
        ).refused,
      ).toEqual([
        {
          name: 'ext/r',
          why: 'recipe ext/r display uses optional parameter "q"',
        },
      ]);
    });
    it('refuses a display that is not text', () => {
      expect(refusedFor({ summary: 5 })).toHaveLength(1);
      expect(refusedFor({ summary: 's', assumptions: 'x' })).toHaveLength(1);
    });
  });

  it('a recipe with steps or endings is refused the same way', () => {
    const base = {
      source: { block: 'ext/a', params: {} },
      when: { fire: 'once', baseline: 'ignore_existing', everyMin: 15 },
      tell: { notify: 'push', capPerDay: 1 },
    };
    const { refused, r } = reasons(
      [],
      [
        recipe(
          { ...base, steps: [{ block: 'x' }], endings: [] },
          { id: 'ext/s' },
        ),
        recipe(
          { ...base, steps: [], endings: [{ block: 'x' }] },
          { id: 'ext/e' },
        ),
        recipe({ ...base, steps: [], endings: [] }, { id: 'ext/fine' }),
      ],
    );
    expect(refused).toEqual([
      {
        name: 'ext/s',
        why: 'only source blocks can be contributed in this version',
      },
      {
        name: 'ext/e',
        why: 'only source blocks can be contributed in this version',
      },
    ]);
    expect(r.recipe('ext/fine')).not.toBeNull();
  });

  it.each([
    ['title', { title: '' }, /title must be 1 to 80 characters/],
    ['title', { title: 'x'.repeat(81) }, /title must be 1 to 80 characters/],
    ['title', { title: 7 as never }, /title must be 1 to 80 characters/],
    [
      'description',
      { description: '' },
      /description must be 1 to 1000 characters/,
    ],
    [
      'description',
      { description: 'x'.repeat(1001) },
      /description must be 1 to 1000 characters/,
    ],
    [
      'summary',
      { summary: undefined as never },
      /summary must be 1 to 200 characters/,
    ],
    [
      'summary',
      { summary: 'x'.repeat(201) },
      /summary must be 1 to 200 characters/,
    ],
    ['cost', { cost: 'free' as never }, /cost must be cheap or model/],
    ['egress', { egress: 5 as never }, /egress must be text or null/],
  ])('a block with a bad %s is refused at registration', (_n, over, why) => {
    const { refused, r } = reasons([decl('ext/a', over)]);
    expect(refused).toHaveLength(1);
    expect(refused[0].why).toMatch(why);
    expect(r.block('ext/a')).toBeNull();
  });

  it('counts characters, not UTF-16 units, for the caps', () => {
    const { refused } = reasons([
      decl('ext/a', { title: '😀'.repeat(80), summary: '😀'.repeat(200) }),
    ]);
    expect(refused).toEqual([]);
  });

  it('a block without a summary never reaches describeLookout', () => {
    const { r, refused } = reasons([
      decl('ext/nosum', { summary: undefined as never }),
    ]);
    expect(refused).toHaveLength(1);
    const d = def();
    d.source.block = 'ext/nosum';
    expect(() => describeLookout(d, r)).not.toThrow();
  });

  it('a recipe that fills a parameter that is not required is refused', () => {
    const { refused } = reasons(
      [],
      [
        recipe({ x: '{{q}}' }, { id: 'ext/opt', params }),
        recipe({ x: '{{q}}' }, { id: 'ext/req' }),
      ],
    );
    expect(refused).toEqual([
      {
        name: 'ext/opt',
        why: 'recipe references optional parameter "q"',
      },
    ]);
  });
});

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

  it('checks the parameters against the current declaration before calling the block', async () => {
    const r = createBlockRegistry();
    const poll = jest.fn(async () => ({ status: 'ok' as const, items: [] }));
    r.registerCore(decl('core/checked'), poll);
    await expect(
      r.poll('core/checked', { ...input, params: { q: 5 } }),
    ).rejects.toThrow('block core/checked: q must be text');
    await expect(
      r.poll('core/checked', { ...input, params: { other: 1 } }),
    ).rejects.toThrow('block core/checked: unknown parameter "other"');
    expect(poll).not.toHaveBeenCalled();
    await expect(
      r.poll('core/checked', { ...input, params: { q: 'ok' } }),
    ).resolves.toEqual({ status: 'ok', items: [] });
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

  describe('a core block that reports when its work starts', () => {
    const sleep = (ms: number) =>
      new Promise<void>((res) => setTimeout(res, ms));

    it('the wait before it starts does not count toward the time-out', async () => {
      const r = createBlockRegistry({ coreTimeoutMs: 20, coreWaitMs: 1_000 });
      r.registerCore(
        decl('core/queued'),
        async (_i, _signal, started) => {
          await sleep(60); // queued behind other work
          started();
          await sleep(5);
          return { status: 'ok', items: [] };
        },
        { reportsStart: true },
      );
      await expect(r.poll('core/queued', input)).resolves.toEqual({
        status: 'ok',
        items: [],
      });
    });

    it('still waiting at the wait limit: busy, not timed out, and its signal aborts', async () => {
      const r = createBlockRegistry({ coreTimeoutMs: 1_000, coreWaitMs: 10 });
      let aborted = false;
      r.registerCore(
        decl('core/queued'),
        (_i, signal) => {
          signal.addEventListener('abort', () => {
            aborted = true;
          });
          return new Promise(() => {});
        },
        { reportsStart: true },
      );
      const err = (await r.poll('core/queued', input).catch((e) => e)) as Error;
      expect(err.name).toBe('BlockBusy');
      expect(err.message).toBe(
        'KIAgent was too busy to start this check within 0.01 s',
      );
      expect(aborted).toBe(true);
    });

    it('once started, it times out the run limit after the start', async () => {
      const r = createBlockRegistry({ coreTimeoutMs: 5, coreWaitMs: 1_000 });
      let aborted = false;
      r.registerCore(
        decl('core/queued'),
        async (_i, signal, started) => {
          signal.addEventListener('abort', () => {
            aborted = true;
          });
          started();
          return new Promise(() => {});
        },
        { reportsStart: true },
      );
      const err = (await r.poll('core/queued', input).catch((e) => e)) as Error;
      expect(err.name).toBe('BlockTimeout');
      expect(err.message).toBe('block core/queued timed out after 5 ms');
      expect(aborted).toBe(true);
    });

    it('a block that does not report its start is timed from the call', async () => {
      const r = createBlockRegistry({ coreTimeoutMs: 5, coreWaitMs: 1_000 });
      r.registerCore(decl('core/plain'), () => new Promise(() => {}));
      const err = (await r.poll('core/plain', input).catch((e) => e)) as Error;
      expect(err.name).toBe('BlockTimeout');
    });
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
  it('says so when the lookout stops by itself', () => {
    expect(describeLookout(def({ waitMin: 2880, stopWhenGone: true }), r)).toBe(
      'Watches x. Checks every hour, and at once when your memory changes. Waits 2 days before telling you. Stops by itself when there is nothing left to wait for. Tells you once, on your phone and computer.',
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
  it('never prints [object Object]', () => {
    const d = def({}, 'push', { q: { a: 1 } });
    d.source.block = 'core/plain';
    expect(describeLookout(d, r)).toMatch(/^Watches \. Checks/);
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
  it('two expansions do not share an array', () => {
    const list = ['a'];
    const one = expandRecipe(rec({ l: '{{l}}' }), { l: list }) as {
      l: string[];
    };
    const two = expandRecipe(rec({ l: '{{l}}' }), { l: list }) as {
      l: string[];
    };
    one.l.push('b');
    expect(two.l).toEqual(['a']);
    expect(list).toEqual(['a']);
  });
  it('throws on an unknown parameter', () => {
    expect(() => expandRecipe(rec({ a: '{{nope}}' }), {})).toThrow(/nope/);
  });
});
