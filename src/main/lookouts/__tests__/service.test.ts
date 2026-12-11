/** @jest-environment node */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';

import { openDb, type AppDb } from '../../db/app-db';
import { createHeadsUp, type HeadsUp } from '../../attention/heads-up';
import { createAttentionService } from '../../attention/service';
import { createCoreOps, type CoreOpCaller, type CoreOps } from '../../core/ops';
import { SyncReadOnly } from '../../core/sync/role';
import { migrate } from '../../core/store/schema';
import type {
  LookoutBlockDecl,
  SourcePollInput,
  SourcePollResult,
} from '../../../shared/lookout-blocks';
import { createEvaluator } from '../evaluate';
import { createLookoutPassClient } from '../pass-client';
import { registerLookoutOps } from '../ops';
import { createBlockRegistry } from '../registry';
import { createLookoutsService, type LookoutsService } from '../service';
import { createLookoutStore, type LookoutStore } from '../store';
import {
  createLookoutStoreClient,
  type LookoutStoreClient,
} from '../store-client';
import type { LookoutDefinition, LookoutDisplay, LookoutItem } from '../types';

const MIN = 60_000;
const HOUR = 60 * MIN;
const T0 = Date.parse('2026-12-07T08:00:00.000Z');

const decl: LookoutBlockDecl = {
  id: 'core/test',
  role: 'source',
  title: 'Test source',
  description: 'A source the test controls',
  params: {
    type: 'object',
    properties: { q: { type: 'string' } },
    required: ['q'],
  },
  summary: 'Watches {{q}}',
  egress: null,
  cost: 'cheap',
  minEveryMin: 5,
};

const item = (key: string): LookoutItem => ({ key, data: {} });

const definition = (
  over: {
    when?: Partial<LookoutDefinition['when']>;
    tell?: Partial<LookoutDefinition['tell']>;
    params?: Record<string, unknown>;
    block?: string;
  } = {},
): LookoutDefinition => ({
  source: {
    block: over.block ?? 'core/test',
    params: over.params ?? { q: 'x' },
  },
  when: {
    fire: 'once',
    baseline: 'ignore_existing',
    everyMin: 15,
    ...over.when,
  },
  steps: [],
  endings: [],
  tell: { notify: 'push', capPerDay: 5, ...over.tell },
});

const AI = { client: 'Claude Desktop', transport: 'remote' } as const;
const APP = { client: null, transport: 'app' } as const;

describe('lookouts service', () => {
  let dir: string;
  let appDb: AppDb;
  let db: Database.Database;
  let store: LookoutStore;
  let client: LookoutStoreClient;
  let now: number;
  let opSeq: number;
  let answer: SourcePollResult | Error | 'never';
  let polls: SourcePollInput[];
  let attention: ReturnType<typeof createAttentionService>;
  let headsUp: HeadsUp;
  let registry: ReturnType<typeof createBlockRegistry>;
  let service: LookoutsService;
  let ops: CoreOps;
  let timers: (() => void)[];
  const emitted: unknown[] = [];

  const ok = (...keys: string[]): SourcePollResult => ({
    status: 'ok',
    items: keys.map(item),
  });

  const build = (
    c: LookoutStoreClient,
    over: { maxLive?: number; checksOn?: () => string | null } = {},
  ) =>
    createLookoutsService({
      store: c,
      blocks: registry,
      headsUp,
      attention,
      now: () => now,
      checksOn: over.checksOn ?? (() => null),
      timeZone: 'Europe/Berlin',
      limits: { maxLive: over.maxLive ?? 20 },
      after: (fn) => {
        timers.push(fn);
        return () => {
          const i = timers.indexOf(fn);
          if (i >= 0) timers.splice(i, 1);
        };
      },
    });

  /** What the op layer does for a call: the same caller, a fresh op id. */
  const ctx = (caller: CoreOpCaller) => {
    opSeq += 1;
    return { ...caller, opId: `op${opSeq}` };
  };
  const ids = async () => (await attention.list()).map((i) => i.id);

  beforeEach(async () => {
    now = T0;
    opSeq = 0;
    answer = ok();
    polls = [];
    timers = [];
    emitted.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lookouts-service-'));
    appDb = await openDb(path.join(dir, 'attention.db'));
    attention = createAttentionService({
      db: appDb,
      onChanged: jest.fn(),
      policy: { views: ['lookouts'], paramKeys: ['lookoutId', 'firingId'] },
    });
    headsUp = createHeadsUp({
      attention,
      showDesktop: jest.fn(),
      emit: (e, p) => emitted.push({ e, p }),
      now: () => now,
    });
    db = new Database(':memory:');
    migrate(db);
    store = createLookoutStore(db, { readOnly: () => false, now: () => now });
    client = createLookoutStoreClient({ _conn: db }, { now: () => now });
    registry = createBlockRegistry();
    registry.registerCore(decl, async (input) => {
      polls.push(input);
      if (answer === 'never') return new Promise<never>(() => {});
      if (answer instanceof Error) throw answer;
      return answer;
    });
    registry.setExtension(
      'ext',
      { title: 'Example', hasNet: false },
      [],
      [
        {
          id: 'ext/watch',
          title: 'Watch a thing',
          description: 'Watches a thing',
          params: {
            type: 'object',
            properties: { q: { type: 'string' } },
            required: ['q'],
          },
          definition: {
            source: { block: 'core/test', params: { q: '{{q}}' } },
            when: { fire: 'once', baseline: 'include_existing', everyMin: 30 },
            steps: [],
            endings: [],
            tell: { notify: 'quiet', capPerDay: 3 },
          },
        },
      ],
      async () => ({}),
    );
    service = build(client);
    ops = createCoreOps({
      readOnly: () => false,
      forward: async () => ({ ok: false, code: 'no-master', message: 'x' }),
      masterName: () => null,
    });
    registerLookoutOps(ops, service);
  });

  afterEach(async () => {
    await service.stop();
    await attention.dispose();
    await appDb.close();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  describe('stopWhenGone', () => {
    it('is accepted by preview and kept in the saved definition', async () => {
      answer = ok();
      const r = await service.preview(
        {
          request: 'r',
          definition: definition({ when: { stopWhenGone: true, waitMin: 60 } }),
        },
        ctx(AI),
      );
      expect(r.problems).toEqual([]);
      await service.create(r.draftId!, ctx(AI));
      const detail = await service.get((await service.list())[0].id, ctx(AI));
      expect(detail?.version?.definition.when.stopWhenGone).toBe(true);
    });
  });

  describe('preview: words, steps and end date', () => {
    const viaRecipe = {
      request: 'watch my thing',
      recipe: 'ext/watch',
      params: { q: 'rent' },
    };
    const saved = () => {
      const v = store.version('op1', 1);
      if (!v) throw new Error('no draft version');
      return v;
    };

    beforeEach(() => {
      registry.setExtension(
        'disp',
        { title: 'Disp', hasNet: false },
        [],
        [
          {
            id: 'disp/watch',
            title: 'W',
            description: 'd',
            params: {
              type: 'object',
              properties: { subject: { type: 'string' } },
              required: ['subject'],
            },
            definition: {
              source: { block: 'core/test', params: { q: 'fixed' } },
              when: { fire: 'once', baseline: 'ignore_existing', everyMin: 30 },
              steps: [],
              endings: [],
              tell: { notify: 'quiet', capPerDay: 3 },
            },
            display: {
              summary: 'Tells you when {{subject}} answers.',
              assumptions: ['Looks at {{subject}} only.'],
            },
          },
        ],
        async () => ({}),
      );
    });

    it('stores the steps and recipe id on the draft version and returns the steps', async () => {
      const r = await service.preview(viaRecipe, ctx(AI));
      expect(saved().steps).toEqual(r.steps);
      expect(saved().recipe).toBe('ext/watch');
      expect(saved().display).toBeNull();
    });

    it('a definition preview stores no recipe', async () => {
      await service.preview(
        { request: 'r', definition: definition() },
        ctx(AI),
      );
      expect(saved().recipe).toBeNull();
    });

    it('fills the recipe display from the recipe parameters', async () => {
      const r = await service.preview(
        {
          request: 'r',
          recipe: 'disp/watch',
          params: { subject: 'the landlord' },
        },
        ctx(AI),
      );
      expect(r.display).toEqual({
        summary: 'Tells you when the landlord answers.',
        assumptions: ['Looks at the landlord only.'],
      });
      expect(saved().display).toEqual(r.display);
    });

    it('an explicit display wins over the recipe one, is trimmed and loses empty assumptions', async () => {
      const r = await service.preview(
        {
          request: 'r',
          recipe: 'disp/watch',
          params: { subject: 'rent' },
          display: {
            summary: '  Rent news  ',
            assumptions: [' a ', '  ', '', 'a', 'b ', 'b'],
          },
        },
        ctx(AI),
      );
      expect(r.display).toEqual({
        summary: 'Rent news',
        assumptions: ['a', 'b'],
      });
    });

    it('refuses a display over the caps, in words, and saves nothing', async () => {
      const long = (n: number) => 'x'.repeat(n);
      const tooMany = Array.from({ length: 7 }, (_, i) => `a${i}`);
      const cases: [LookoutDisplay, string][] = [
        [
          { summary: long(401), assumptions: [] },
          'The summary must be 1 to 400 characters.',
        ],
        [
          { summary: '  ', assumptions: [] },
          'The summary must be 1 to 400 characters.',
        ],
        [
          { summary: 's', assumptions: [long(301)] },
          'Each assumption must be at most 300 characters.',
        ],
        [{ summary: 's', assumptions: tooMany }, 'Give at most 6 assumptions.'],
      ];
      for (const [display, problem] of cases) {
        const r = await service.preview({ ...viaRecipe, display }, ctx(AI));
        expect(r).toEqual({ problems: [problem] });
      }
      expect(store.list()).toEqual([]);
      expect(store.get('op1')).toBeNull();
    });

    it('accepts a summary of exactly 400 characters and 6 assumptions of 300', async () => {
      const r = await service.preview(
        {
          ...viaRecipe,
          display: {
            summary: 'x'.repeat(400),
            assumptions: Array.from({ length: 6 }, () => 'y'.repeat(300)),
          },
        },
        ctx(AI),
      );
      expect(r.problems).toEqual([]);
    });

    it('stores the end date on the draft and says it in the ends step', async () => {
      const endAt = Date.parse('2026-12-24T23:30:00.000Z');
      const r = await service.preview({ ...viaRecipe, endAt }, ctx(AI));
      expect(r.problems).toEqual([]);
      expect(store.get('op1')?.endAt).toBe(endAt);
      expect(r.steps?.at(-1)?.facts).toEqual([
        {
          label: 'Ends',
          value:
            'After a heads-up, once nothing else is waiting or On 25 December 2026',
        },
      ]);
    });

    it('refuses an end date that is past, now, over a year ahead or not a moment', async () => {
      const year = 365 * 24 * HOUR;
      const cases: [unknown, string][] = [
        [T0 - 1, 'The end date must be in the future.'],
        [T0, 'The end date must be in the future.'],
        [T0 + year + 1, 'The end date must be within a year from now.'],
        ['2027-01-01', 'The end date must be a moment in time.'],
        [1.5, 'The end date must be a moment in time.'],
      ];
      for (const [endAt, problem] of cases) {
        const r = await service.preview(
          { ...viaRecipe, endAt } as never,
          ctx(AI),
        );
        expect(r).toEqual({ problems: [problem] });
      }
      const edge = await service.preview(
        { ...viaRecipe, endAt: T0 + year },
        ctx(AI),
      );
      expect(edge.problems).toEqual([]);
    });

    it('get() works out steps for a version saved without them', async () => {
      // A lookout from before steps were kept: the draft is written with none.
      await client.saveDraft({
        id: 'old',
        name: 'Old',
        request: 'r',
        createdBy: AI,
        endAt: null,
        version: {
          definition: definition(),
          description: 'd',
          blocks: [],
          egress: [],
        },
      });
      await service.create('old', AI);
      const detail = await service.get('old');
      expect(detail?.version?.steps?.map((x) => x.kind)).toEqual([
        'checks',
        'tells',
        'ends',
      ]);
      expect(detail?.version?.steps?.[0].say).toBe('Watches x');
    });
  });

  describe('preview', () => {
    it('a recipe preview returns the rendered description, a sample and a draft id', async () => {
      answer = ok('a', 'b', 'c', 'd', 'e', 'f', 'g');
      const r = await service.preview(
        {
          request: 'watch my thing',
          recipe: 'ext/watch',
          params: { q: 'rent' },
        },
        ctx(AI),
      );
      expect(r).toEqual({
        problems: [],
        draftId: 'op1',
        name: 'Watch a thing',
        description:
          'Watches rent. Checks every 30 minutes. Tells you once, quietly on Home.',
        egress: [],
        sample: {
          count: 7,
          items: ['a', 'b', 'c', 'd', 'e'].map(item),
          note: 'these will be told',
        },
        display: null,
        steps: [
          expect.objectContaining({ kind: 'checks', say: 'Watches rent' }),
          expect.objectContaining({
            kind: 'tells',
            say: 'Tells you once per item, quietly on Home.',
          }),
          expect.objectContaining({
            kind: 'ends',
            say: 'Ends after a heads-up, once nothing else is waiting.',
          }),
        ],
      });
      expect(polls).toEqual([
        {
          params: { q: 'rent' },
          everyMin: 30,
          now: T0,
          lookoutStartedAt: T0,
          state: null,
        },
      ]);
      expect(store.get('op1')).toMatchObject({
        name: 'Watch a thing',
        request: 'watch my thing',
        activeVersion: null,
        createdBy: { client: 'Claude Desktop', transport: 'remote' },
      });
      expect(store.list()).toEqual([]);
    });

    it('an ignore_existing definition says the sample already exists and will not be told, and the name defaults to the request cut to 40', async () => {
      answer = ok('a');
      const request =
        'tell me when the landlord answers about the broken heating';
      const r = await service.preview(
        { request, definition: definition() },
        ctx(AI),
      );
      expect(r.name).toBe('tell me when the landlord answers about');
      expect(r.sample).toEqual({
        count: 1,
        items: [item('a')],
        note: 'these already exist and will not be told',
      });
    });

    it('a sample touches nothing: no ledger, no keys, no source state, no heads-up', async () => {
      answer = ok('a');
      await service.preview(
        { request: 'r', definition: definition() },
        ctx(AI),
      );
      expect(store.keys('op1')).toEqual([]);
      expect(store.sourceState('op1')).toBeNull();
      expect(store.runtime('op1')).toBeNull();
      expect(await ids()).toEqual([]);
    });

    it('problems come back as sentences, in order, and no draft is saved', async () => {
      const bad = definition({
        when: { everyMin: 2 },
        tell: { capPerDay: 25 },
      });
      const r = await service.preview(
        { request: '', definition: bad },
        ctx(AI),
      );
      expect(r).toEqual({
        problems: [
          'The request must be 1 to 500 characters.',
          'everyMin must be at least 5 minutes for Test source.',
          'capPerDay must be 1 to 20.',
        ],
      });
      expect(store.get('op1')).toBeNull();
      expect(polls).toEqual([]);
    });

    it.each([
      [
        'a definition that is not an object',
        'nope',
        ['The definition must be an object.'],
      ],
      [
        'fire other than once',
        { ...definition(), when: { ...definition().when, fire: 'always' } },
        ['when.fire must be "once".'],
      ],
      [
        'steps',
        { ...definition(), steps: [{ block: 'x' }] },
        ['steps must be empty: this version has no steps.'],
      ],
      [
        'endings',
        { ...definition(), endings: [{ block: 'x' }] },
        ['endings must be empty: this version has no endings.'],
      ],
      [
        'an unknown block',
        definition({ block: 'ext/nothing' }),
        ['There is no block called "ext/nothing".'],
      ],
      ['bad source parameters', definition({ params: {} }), ['q is required']],
      [
        'everyMin over a day',
        definition({ when: { everyMin: 1441 } }),
        ['everyMin must be at most 1440 minutes (once a day).'],
      ],
      [
        'an unknown key',
        { ...definition(), extra: 1 },
        ['The definition has a part it does not know: "extra".'],
      ],
      [
        'a stopWhenGone that is not a boolean',
        definition({ when: { stopWhenGone: 'yes' as never } }),
        ['when.stopWhenGone must be true or false.'],
      ],
      [
        'stopWhenGone without a wait',
        definition({ when: { stopWhenGone: true } }),
        ['stopWhenGone needs a wait (waitMin).'],
      ],
      [
        'a baseline that is neither choice',
        definition({ when: { baseline: 'x' as never } }),
        ['when.baseline must be "ignore_existing" or "include_existing".'],
      ],
    ])('refuses %s', async (_name, def, problems) => {
      const r = await service.preview(
        { request: 'r', definition: def },
        ctx(AI),
      );
      expect(r).toEqual({ problems });
    });

    it('refuses an unknown recipe, recipe parameters that do not fit, and both or neither being given', async () => {
      expect(
        await service.preview(
          { request: 'r', recipe: 'ext/none', params: {} },
          ctx(AI),
        ),
      ).toEqual({ problems: ['There is no recipe called "ext/none".'] });
      expect(
        await service.preview(
          { request: 'r', recipe: 'ext/watch', params: {} },
          ctx(AI),
        ),
      ).toEqual({ problems: ['q is required'] });
      expect(
        await service.preview(
          {
            request: 'r',
            recipe: 'ext/watch',
            params: { q: 'x' },
            definition: definition(),
          } as never,
          ctx(AI),
        ),
      ).toEqual({
        problems: ['Give either a recipe or a definition, not both.'],
      });
      expect(await service.preview({ request: 'r' } as never, ctx(AI))).toEqual(
        {
          problems: ['Give a recipe with params, or a definition.'],
        },
      );
    });

    it('a core/query source without dependsOn is refused', async () => {
      registry.registerCore(
        {
          ...decl,
          id: 'core/query',
          params: {
            type: 'object',
            properties: {
              sql: { type: 'string' },
              dependsOn: { type: 'array', items: { type: 'string' } },
            },
            required: ['sql', 'dependsOn'],
          },
        },
        async () => ok(),
      );
      const r = await service.preview(
        {
          request: 'r',
          definition: definition({
            block: 'core/query',
            params: { sql: 'SELECT 1 AS key', dependsOn: [] },
          }),
        },
        ctx(AI),
      );
      expect(r.problems).toEqual([
        'core/query needs dependsOn: the accounts the answer depends on, or ["none"]',
      ]);
      expect(r.draftId).toBeUndefined();
    });

    it('polls with the 10 second limit; on time-out the sample is unavailable and the draft is still saved', async () => {
      answer = 'never';
      const pending = service.preview(
        { request: 'r', definition: definition() },
        ctx(AI),
      );
      await waitFor(() => timers.length === 1);
      timers[0]();
      const r = await pending;
      expect(r.sample).toEqual({ unavailable: 'could not check in time' });
      expect(r.draftId).toBe('op1');
      expect(store.get('op1')?.activeVersion).toBeNull();
    });

    it('asks the timer for 10 seconds', async () => {
      const asked: number[] = [];
      const s = createLookoutsService({
        store: client,
        blocks: registry,
        headsUp,
        attention,
        now: () => now,
        checksOn: () => null,
        after: (fn, ms) => {
          asked.push(ms);
          return () => undefined;
        },
      });
      await s.preview({ request: 'r', definition: definition() }, ctx(AI));
      expect(asked).toEqual([10_000]);
    });

    it('an unavailable source gives the note as the sample, and the draft is saved', async () => {
      answer = { status: 'unavailable', reason: 'Gmail is still syncing' };
      const r = await service.preview(
        { request: 'r', definition: definition() },
        ctx(AI),
      );
      expect(r.sample).toEqual({ unavailable: 'Gmail is still syncing' });
      expect(r.draftId).toBe('op1');
    });

    it('a source that fails reports the failure as a problem and saves nothing', async () => {
      answer = new Error('near "SELEC": syntax error');
      const r = await service.preview(
        { request: 'r', definition: definition() },
        ctx(AI),
      );
      expect(r).toEqual({
        problems: ['The check failed: near "SELEC": syntax error'],
      });
      expect(store.get('op1')).toBeNull();
    });

    it('a read-only device cannot save a draft', async () => {
      const ro = createLookoutStoreClient(
        { _conn: db },
        { readOnly: () => true },
      );
      await expect(
        build(ro).preview({ request: 'r', definition: definition() }, ctx(AI)),
      ).rejects.toBeInstanceOf(SyncReadOnly);
    });
  });

  describe('a preview made on a follower', () => {
    it('can be activated at once: the lookout exists on the leader', async () => {
      answer = ok('a');
      const followerDb = new Database(':memory:');
      migrate(followerDb);
      const followerService = createLookoutsService({
        store: createLookoutStoreClient(
          { _conn: followerDb },
          { readOnly: () => true },
        ),
        blocks: registry,
        headsUp,
        attention,
        now: () => now,
        checksOn: () => 'Desktop',
      });
      const followerOps = createCoreOps({
        readOnly: () => true,
        forward: async (req) => {
          try {
            return {
              ok: true,
              value: await ops.runForwarded(req.payload),
            };
          } catch (e) {
            return {
              ok: false,
              code: 'handler',
              message: e instanceof Error ? e.message : String(e),
            };
          }
        },
        masterName: () => 'Desktop',
      });
      registerLookoutOps(followerOps, followerService);

      const previewed = (await followerOps.run(
        'lookouts.preview',
        { request: 'watch', definition: definition() },
        AI,
      )) as { draftId: string; problems: string[] };
      expect(previewed.problems).toEqual([]);
      const created = (await followerOps.run(
        'lookouts.create',
        { draftId: previewed.draftId },
        AI,
      )) as { id: string; state: string };
      expect(created).toMatchObject({ id: previewed.draftId, state: 'active' });
      expect(store.list().map((l) => l.id)).toEqual([previewed.draftId]);
      expect(
        followerDb.prepare('SELECT count(*) n FROM lookouts').get(),
      ).toEqual({
        n: 0,
      });
      followerDb.close();
    });

    it('lists and gets from its own copy and says where the checks run; a here op is never forwarded', async () => {
      const forward = jest.fn(async () => ({
        ok: false as const,
        code: 'no-master' as const,
        message: 'x',
      }));
      const followerOps = createCoreOps({
        readOnly: () => true,
        forward,
        masterName: () => 'Desktop',
      });
      registerLookoutOps(
        followerOps,
        createLookoutsService({
          store: client,
          blocks: registry,
          headsUp,
          attention,
          now: () => now,
          checksOn: () => 'Desktop',
        }),
      );
      const id = await makeLive();
      await expect(followerOps.run('lookouts.list', {}, APP)).resolves.toEqual([
        expect.objectContaining({ id }),
      ]);
      await expect(
        followerOps.run('lookouts.get', { id }, APP),
      ).resolves.toMatchObject({ check: { onDevice: 'Desktop' } });
      const got = (await followerOps.run('lookouts.get', { id }, APP)) as {
        check: unknown;
      };
      expect(got.check).toEqual({ onDevice: 'Desktop' });
      expect(forward).not.toHaveBeenCalled();
      await expect(
        followerOps.run('lookouts.catalog', {}, APP),
      ).rejects.toThrow('Desktop');
      expect(forward).toHaveBeenCalledTimes(1);
    });
  });

  describe('changes are new versions of the same lookout', () => {
    const extA: CoreOpCaller = {
      client: 'Same Name',
      transport: 'local',
      ext: { id: 'ext.a', all: false },
    };
    const bundled: CoreOpCaller = {
      client: 'Bundled thing',
      transport: 'app',
      ext: { id: 'ext.core-thing', all: true },
    };
    const ENDED = 'This lookout has ended. Set up a new one.';
    const SWITCH =
      'A change cannot switch what it checks. Stop this one and set up a new lookout.';
    const RACE = 'This lookout changed since the preview. Preview it again.';
    const DELIVERING =
      'A heads-up from this lookout is still being delivered. Try again in a minute.';

    const runner = () =>
      createEvaluator({
        pass: createLookoutPassClient({ _conn: db }, { now: () => now }),
        blocks: registry,
        headsUp,
        emitFired: () => {},
        now: () => now,
      });
    const live = new AbortController().signal;

    /** Previews a change and returns the preview. */
    const change = async (
      id: string,
      over: Partial<Parameters<LookoutsService['preview']>[0]> = {},
      caller: CoreOpCaller = APP,
    ) =>
      service.preview(
        {
          request: 'make it hourly',
          lookoutId: id,
          definition: definition({ when: { everyMin: 60 } }),
          ...over,
        },
        ctx(caller),
      );
    const apply = async (
      id: string,
      over: Partial<Parameters<LookoutsService['preview']>[0]> = {},
      caller: CoreOpCaller = APP,
    ) => {
      const p = await change(id, over, caller);
      if (!p.draftId) throw new Error(p.problems.join('; '));
      const l = await service.create(p.draftId, ctx(caller));
      expect(l.id).toBe(id);
      return l;
    };
    const seed = (
      id: string,
      key: string,
      status: 'baseline' | 'waiting' | 'fired',
      extra: { waitUntil?: number; firedAt?: number } = {},
    ) =>
      store.commitPass({
        lookoutId: id,
        keyChanges: [{ key, status, firstSeenAt: T0, ...extra }],
        sourceState: { cursor: 1 },
      });
    const keyRow = (id: string, key: string) =>
      db
        .prepare(
          `SELECT status, wait_until, fired_at FROM lookout_keys WHERE lookout_id = ? AND key = ?`,
        )
        .get(id, key);

    it('a change to a live lookout is version 2 of it; the ask stays, the version carries the change sentence', async () => {
      const id = await makeLive('original ask');
      const p = await change(id);
      expect(p.problems).toEqual([]);
      expect(p.editOf).toBe(id);
      expect(p.sample).toMatchObject({
        note: expect.stringContaining(
          'Items already found are kept and are not told again.',
        ),
      });
      // the draft is not a live lookout
      expect(store.countLive()).toBe(1);
      const l = await service.create(p.draftId as string, ctx(APP));
      expect(l).toMatchObject({
        id,
        activeVersion: 2,
        request: 'original ask',
      });
      expect(store.list().map((x) => x.id)).toEqual([id]);
      const detail = await service.get(id, ctx(APP));
      expect(detail?.version).toMatchObject({
        version: 2,
        request: 'make it hourly',
      });
      expect(detail?.version?.definition.when.everyMin).toBe(60);
      expect(detail?.versions.map((v) => v.version)).toEqual([2, 1]);
      expect(detail?.lookout.name).toBe('original ask');
    });

    it('get returns the newest 24 checks, newest first, split into outcome and note', async () => {
      const id = await makeLive();
      for (let i = 1; i <= 30; i++) {
        now = T0 + i * 1000;
        store.logRun(id, `nothing: check ${i}`);
      }
      now = T0 + 31 * 1000;
      store.logRun(id, 'error: block core/query timed out after 5000 ms');
      const detail = await service.get(id, ctx(APP));
      const check = detail?.check as { recent: unknown[] };
      expect(check.recent).toHaveLength(24);
      expect(check.recent[0]).toEqual({
        at: T0 + 31 * 1000,
        outcome: 'error',
        note: 'block core/query timed out after 5000 ms',
      });
      expect(check.recent[1]).toMatchObject({ note: 'check 30' });
    });

    it('a check line without an outcome keeps the whole line as the note', async () => {
      const id = await makeLive();
      now = T0 + 5000;
      store.logRun(id, 'odd line');
      const detail = await service.get(id, ctx(APP));
      const check = detail?.check as { recent: unknown[] };
      expect(check.recent[0]).toEqual({
        at: T0 + 5000,
        outcome: '',
        note: 'odd line',
      });
    });

    it('the name changes only when the preview gives one', async () => {
      const id = await makeLive('original ask');
      const was = store.get(id)?.name;
      await apply(id);
      expect(store.get(id)?.name).toBe(was);
      await apply(id, { name: 'Hourly watch' });
      expect(store.get(id)?.name).toBe('Hourly watch');
    });

    it('the end date of the new version replaces the old one', async () => {
      const id = await makeLive();
      await apply(id, { endAt: T0 + 30 * 24 * HOUR });
      expect(store.get(id)?.endAt).toBe(T0 + 30 * 24 * HOUR);
    });

    it('refuses a lookout that has ended, at preview and at create', async () => {
      const id = await makeLive();
      const p = await change(id);
      await service.manage(id, 'stop', ctx(APP));
      await expect(
        service.create(p.draftId as string, ctx(APP)),
      ).rejects.toThrow(ENDED);
      expect((await change(id)).problems).toEqual([ENDED]);
      const other = await makeLive();
      store.setState(other, 'expired', 'It reached its end date');
      expect((await change(other)).problems).toEqual([ENDED]);
      expect(store.get(id)?.activeVersion).toBe(1);
    });

    it('refuses a lookout that is deleted or unknown', async () => {
      const id = await makeLive();
      await service.manage(id, 'delete', ctx(APP));
      expect((await change(id)).problems).toEqual([
        'There is no such lookout.',
      ]);
      expect((await change('ghost')).problems).toEqual([
        'There is no such lookout.',
      ]);
    });

    it('refuses a change to another block or another recipe', async () => {
      registry.registerCore({ ...decl, id: 'core/other' }, async () => ok());
      const id = await makeLive();
      expect(
        (
          await change(id, {
            definition: definition({ block: 'core/other' }),
          })
        ).problems,
      ).toEqual([SWITCH]);
      // a version with no recipe on record (made before recipes were kept, or
      // from a definition) may be changed through any recipe on the same block
      expect(
        (
          await change(id, {
            recipe: 'ext/watch',
            params: { q: 'x' },
            definition: undefined,
          })
        ).problems,
      ).toEqual([]);
      expect(store.get(id)?.activeVersion).toBe(1);
      // and the reverse: made from a recipe, changed to a bare definition
      const p = await service.preview(
        { request: 'r', recipe: 'ext/watch', params: { q: 'x' } },
        ctx(APP),
      );
      await service.create(p.draftId as string, ctx(APP));
      expect((await change(p.draftId as string, {})).problems).toEqual([
        SWITCH,
      ]);
      // another recipe than the one it was made from is not
      registry.setExtension(
        'ext2',
        { title: 'Example 2', hasNet: false },
        [],
        [
          {
            id: 'ext2/watch',
            title: 'Watch another thing',
            description: 'Watches another thing',
            params: {
              type: 'object',
              properties: { q: { type: 'string' } },
              required: ['q'],
            },
            definition: {
              source: { block: 'core/test', params: { q: '{{q}}' } },
              when: { fire: 'once', baseline: 'ignore_existing', everyMin: 30 },
              steps: [],
              endings: [],
              tell: { notify: 'quiet', capPerDay: 3 },
            },
          },
        ],
        async () => ({}),
      );
      expect(
        (
          await change(p.draftId as string, {
            recipe: 'ext2/watch',
            params: { q: 'y' },
            definition: undefined,
          })
        ).problems,
      ).toEqual([SWITCH]);
      // the same recipe is fine
      expect(
        (
          await change(p.draftId as string, {
            recipe: 'ext/watch',
            params: { q: 'y' },
            definition: undefined,
          })
        ).problems,
      ).toEqual([]);
    });

    it('a scoped extension cannot change another extension’s or the app’s lookout', async () => {
      registry.setExtension(
        'ext.a',
        { title: 'A', hasNet: false },
        [{ ...decl, id: 'ext.a/t' }],
        [],
        async () => ({ status: 'ok', items: [] }),
      );
      const app = await makeLive('the app’s');
      const mine = await makeLive('mine', extA);
      const notYours = 'This lookout was not set up by Same Name.';
      const mineDef = definition({ block: 'ext.a/t', when: { everyMin: 60 } });
      expect(
        (await change(app, { definition: mineDef }, extA)).problems,
      ).toEqual([notYours]);
      expect(
        (await change('ghost', { definition: mineDef }, extA)).problems,
      ).toEqual([notYours]);
      // its own is fine; and a bundled extension may change any
      expect(
        (await change(mine, { definition: mineDef }, extA)).problems,
      ).toEqual([]);
      expect((await change(app, {}, bundled)).problems).toEqual([]);
    });

    it('a draft made for a lookout the caller may not manage is refused at create', async () => {
      const app = await makeLive('the app’s');
      store.saveDraft({
        id: 'sneaky',
        name: '',
        request: 'take over',
        createdBy: { client: 'Same Name', transport: 'local', ext: 'ext.a' },
        endAt: null,
        editOf: app,
        baseVersion: 1,
        version: {
          definition: definition({ when: { everyMin: 60 } }),
          description: 'd',
          blocks: [],
          egress: [],
        },
      });
      await expect(service.create('sneaky', ctx(extA))).rejects.toThrow(
        'This lookout was not set up by Same Name.',
      );
      expect(store.get(app)?.activeVersion).toBe(1);
    });

    it('refuses when the lookout changed since the preview', async () => {
      const id = await makeLive();
      const first = await change(id);
      const second = await change(id, { request: 'and again' });
      await service.create(second.draftId as string, ctx(APP));
      await expect(
        service.create(first.draftId as string, ctx(APP)),
      ).rejects.toThrow(RACE);
      expect(store.get(id)?.activeVersion).toBe(2);
    });

    it('refuses while a heads-up from the lookout is still being delivered', async () => {
      const id = await makeLive();
      store.commitPass({
        lookoutId: id,
        keyChanges: [
          { key: 'a', status: 'fired', firedAt: T0, firstSeenAt: T0 },
        ],
        firing: {
          id: 'f-pending',
          lookoutId: id,
          version: 1,
          at: T0,
          status: 'pending',
          told: 'push',
          items: [item('a')],
          title: 't',
          body: null,
        },
      });
      const p = await change(id);
      await expect(
        service.create(p.draftId as string, ctx(APP)),
      ).rejects.toThrow(DELIVERING);
      expect(store.get(id)?.activeVersion).toBe(1);
      store.finishFiring('f-pending', { status: 'told' });
      await expect(
        service.create(p.draftId as string, ctx(APP)),
      ).resolves.toMatchObject({ activeVersion: 2 });
    });

    it('a change is allowed when 20 of 20 are live', async () => {
      for (let i = 0; i < 20; i += 1) await makeLive(`r${i}`);
      expect(store.countLive()).toBe(20);
      await expect(apply('op1')).resolves.toMatchObject({ activeVersion: 2 });
      expect(store.countLive()).toBe(20);
    });

    it('a retried create of a consumed edit draft returns the lookout', async () => {
      const id = await makeLive();
      const p = await change(id);
      const first = await service.create(p.draftId as string, ctx(APP));
      await expect(
        service.create(p.draftId as string, ctx(APP)),
      ).resolves.toEqual(first);
      expect(store.get(id)?.activeVersion).toBe(2);
      // the retry does not announce or change anything again
      expect(
        db
          .prepare(
            'SELECT count(*) n FROM lookout_versions WHERE lookout_id = ?',
          )
          .get(id),
      ).toEqual({ n: 2 });
    });

    it('keeps every key: the one already told is not told again after the SQL changed', async () => {
      const id = await makeLive();
      seed(id, 'a', 'fired', { firedAt: T0 });
      await apply(id, {
        definition: definition({ params: { q: 'changed' } }),
      });
      answer = ok('a');
      now = T0 + HOUR;
      await runner().pass(id, live);
      now = T0 + 2 * HOUR;
      await runner().pass(id, live);
      expect(store.firings(id, 10)).toEqual([]);
      expect(keyRow(id, 'a')).toMatchObject({ status: 'fired' });
    });

    it('a changed source parameter makes the next pass a baseline pass for keys not yet known (ignore_existing)', async () => {
      const id = await makeLive();
      seed(id, 'a', 'fired', { firedAt: T0 });
      await apply(id, { definition: definition({ params: { q: 'changed' } }) });
      expect(store.sourceState(id)).toBeNull();
      answer = ok('a', 'b');
      now = T0 + HOUR;
      await runner().pass(id, live);
      expect(keyRow(id, 'b')).toMatchObject({ status: 'baseline' });
      expect(store.firings(id, 10)).toEqual([]);
      answer = ok('a', 'b', 'c');
      now = T0 + 2 * HOUR;
      await runner().pass(id, live);
      expect(
        store.firings(id, 10).flatMap((f) => f.items.map((i) => i.key)),
      ).toEqual(['c']);
    });

    it('a changed source parameter with include_existing tells keys not yet known', async () => {
      const id = await makeLive(
        'r',
        APP,
        definition({ when: { baseline: 'include_existing' } }),
      );
      seed(id, 'a', 'fired', { firedAt: T0 });
      await apply(id, {
        definition: definition({
          when: { baseline: 'include_existing', everyMin: 60 },
          params: { q: 'changed' },
        }),
      });
      answer = ok('a', 'z');
      now = T0 + HOUR;
      await runner().pass(id, live);
      expect(
        store.firings(id, 10).flatMap((f) => f.items.map((i) => i.key)),
      ).toEqual(['z']);
    });

    it('unchanged source parameters keep the source state', async () => {
      const id = await makeLive();
      seed(id, 'a', 'baseline');
      await apply(id);
      expect(store.sourceState(id)).toEqual({ state: { cursor: 1 } });
      await apply(id, { definition: definition({ params: { q: 'other' } }) });
      expect(store.sourceState(id)).toBeNull();
    });

    it('a waiting key gets the new wait counted from when it was first seen; with no wait it is told on the next pass', async () => {
      const id = await makeLive(
        'r',
        APP,
        definition({ when: { waitMin: 60 } }),
      );
      seed(id, 'w', 'waiting', { waitUntil: T0 + 60 * MIN });
      await apply(id, {
        definition: definition({ when: { waitMin: 120 } }),
      });
      expect(keyRow(id, 'w')).toMatchObject({ wait_until: T0 + 120 * MIN });
      await apply(id, { definition: definition() });
      expect(keyRow(id, 'w')).toMatchObject({ wait_until: null });
      answer = ok('w');
      now = T0 + HOUR;
      await runner().pass(id, live);
      expect(
        store.firings(id, 10).flatMap((f) => f.items.map((i) => i.key)),
      ).toEqual(['w']);
    });

    it('a waiting key whose reply arrives after an edit ends quietly, never a heads-up', async () => {
      const id = await makeLive(
        'r',
        APP,
        definition({ when: { waitMin: 60, stopWhenGone: true } }),
      );
      seed(id, 'w', 'waiting', { waitUntil: T0 + 60 * MIN });
      await apply(id, {
        definition: definition({ when: { waitMin: 120, stopWhenGone: true } }),
      });
      answer = ok();
      now = T0 + HOUR;
      await runner().pass(id, live);
      expect(store.firings(id, 10)).toEqual([]);
      expect(keyRow(id, 'w')).toMatchObject({ status: 'gone' });
    });

    it('a broken lookout becomes active again with its errors reset and its broken heads-up resolved', async () => {
      const id = await makeLive();
      store.setState(id, 'broken', 'it failed');
      store.setRuntime(id, { errors: 3 });
      await headsUp.add({
        id: `core.lookouts:broken:${id}:1`,
        producer: 'core.lookouts',
        title: 'x stopped working',
        detail: null,
        from: 'Lookout: x',
        notify: false,
        expiresAt: null,
      });
      now = T0 + 5 * MIN;
      await apply(id);
      expect(store.get(id)?.state).toBe('active');
      expect(store.runtime(id)).toMatchObject({ errors: 0, nextRunAt: now });
      expect(await ids()).toEqual([]);
    });

    it('a paused lookout stays paused', async () => {
      const id = await makeLive();
      await service.manage(id, 'pause', ctx(APP));
      await apply(id);
      expect(store.get(id)).toMatchObject({
        state: 'paused',
        activeVersion: 2,
      });
    });

    it('an edit by an AI client adds a quiet "changed" item; the app adds none', async () => {
      const id = await makeLive('r', AI);
      await service.manage(id, 'pause', ctx(APP));
      await attention.resolve('core.lookouts', `core.lookouts:added:${id}`);
      await apply(id, {}, AI);
      const items = await attention.list();
      expect(items.map((i) => i.id)).toEqual([`core.lookouts:changed:${id}:2`]);
      expect(items[0]).toMatchObject({
        title: expect.stringContaining('changed a lookout'),
      });
      await apply(id, { request: 'again' }, APP);
      expect((await ids()).length).toBe(1);
    });

    it('an edit without an end date keeps the lookout’s; null clears it; the stored steps say so', async () => {
      const id = await makeLive();
      const end = T0 + 30 * 24 * HOUR;
      await apply(id, { endAt: end });
      const kept = await change(id);
      expect(kept.steps?.at(-1)?.facts[0].value).toMatch(
        /On \d+ \w+ 2027|On \d+ \w+ 2026/,
      );
      await service.create(kept.draftId as string, ctx(APP));
      expect(store.get(id)?.endAt).toBe(end);
      const cleared = await change(id, { endAt: null });
      expect(cleared.problems).toEqual([]);
      expect(cleared.steps?.at(-1)?.facts[0].value).not.toMatch(/On /);
      await service.create(cleared.draftId as string, ctx(APP));
      expect(store.get(id)?.endAt).toBeNull();
      const detail = await service.get(id, ctx(APP));
      expect(detail?.version?.steps?.at(-1)?.facts[0].value).not.toMatch(/On /);
    });

    it('a pass that began before an edit writes nothing when it settles', async () => {
      const id = await makeLive();
      const pass = createLookoutPassClient({ _conn: db }, { now: () => now });
      const begun = await pass.begin({ lookoutId: id, now });
      if ('skip' in begun) throw new Error('should begin');
      now = T0 + 5 * MIN;
      await apply(id, { definition: definition({ params: { q: 'changed' } }) });
      const settled = await pass.settle({
        lookoutId: id,
        version: begun.version.version,
        result: { kind: 'answer', items: [item('late')], state: { s: 1 } },
        now,
        firingId: 'late-firing',
      });
      expect(settled.outcome).toBe('nothing');
      expect(keyRow(id, 'late')).toBeUndefined();
      expect(store.firings(id, 10)).toEqual([]);
      expect(store.sourceState(id)).toBeNull();
      expect(store.runtime(id)?.nextRunAt).toBe(now);
    });

    it('the edit’s sample note says what happens to items not found yet, per case', async () => {
      const KEPT = 'Items already found are kept and are not told again.';
      const id = await makeLive();
      answer = ok('a');
      const unchanged = await change(id);
      expect(unchanged.sample).toMatchObject({
        note: `${KEPT} Items not found yet can be told.`,
      });
      const changedIgnore = await change(id, {
        definition: definition({ params: { q: 'other' } }),
      });
      expect(changedIgnore.sample).toMatchObject({
        note: `${KEPT} Items not found yet are not told on the next check: they count as already there.`,
      });
      const changedInclude = await change(id, {
        definition: definition({
          params: { q: 'other' },
          when: { baseline: 'include_existing' },
        }),
      });
      expect(changedInclude.sample).toMatchObject({
        note: `${KEPT} Items not found yet can be told.`,
      });
    });

    it('a change to a lookout deleted after the preview is refused', async () => {
      const id = await makeLive();
      const p = await change(id);
      await service.manage(id, 'delete', ctx(APP));
      await expect(
        service.create(p.draftId as string, ctx(APP)),
      ).rejects.toThrow('There is no such lookout.');
    });

    it('a consumed edit draft is pruned with other drafts after the draft lifetime', async () => {
      const id = await makeLive();
      const p = await change(id);
      await service.create(p.draftId as string, ctx(APP));
      const marker = () =>
        db
          .prepare('SELECT count(*) n FROM lookouts WHERE id = ?')
          .get(p.draftId);
      expect(marker()).toEqual({ n: 1 });
      store.prune({ firingsBefore: 0, runsBefore: 0, draftsBefore: T0 - 1 });
      expect(marker()).toEqual({ n: 1 });
      store.prune({ firingsBefore: 0, runsBefore: 0, draftsBefore: T0 + 1 });
      expect(marker()).toEqual({ n: 0 });
      expect(store.get(id)?.activeVersion).toBe(2);
    });

    it('an edit whose kept end date has passed is refused at preview and at create; omitting keeps, null clears', async () => {
      const id = await makeLive();
      await apply(id, { endAt: T0 + 2 * HOUR });
      const aged = await change(id);
      expect(aged.problems).toEqual([]);
      now = T0 + 3 * HOUR;
      const PASSED = 'The end date has passed. Choose a later one or clear it.';
      await expect(
        service.create(aged.draftId as string, ctx(APP)),
      ).rejects.toThrow(PASSED);
      expect((await change(id)).problems).toEqual([PASSED]);
      const cleared = await change(id, { endAt: null });
      expect(cleared.problems).toEqual([]);
      await expect(
        service.create(cleared.draftId as string, ctx(APP)),
      ).resolves.toMatchObject({ endAt: null });
    });

    it('a new lookout whose preview aged past its end date is refused at create', async () => {
      const p = await service.preview(
        {
          request: 'r',
          definition: definition(),
          endAt: T0 + HOUR,
        },
        ctx(APP),
      );
      now = T0 + 2 * HOUR;
      await expect(
        service.create(p.draftId as string, ctx(APP)),
      ).rejects.toThrow(
        'The end date has passed. Choose a later one or clear it.',
      );
    });

    it('an edit preview whose sample is unavailable still says what is kept', async () => {
      const id = await makeLive();
      answer = { status: 'unavailable', reason: 'Gmail is still syncing' };
      const r = await change(id);
      expect(r.sample).toEqual({
        unavailable: 'Gmail is still syncing',
        note: 'Items already found are kept and are not told again. Items not found yet can be told.',
      });
      answer = 'never';
      const timed = service.preview(
        {
          request: 'x',
          lookoutId: id,
          definition: definition({ params: { q: 'other' } }),
        },
        ctx(APP),
      );
      await waitFor(() => timers.length > 0);
      timers.shift()?.();
      expect((await timed).sample).toEqual({
        unavailable: 'could not check in time',
        note: 'Items already found are kept and are not told again. Items not found yet are not told on the next check: they count as already there.',
      });
    });

    it('delete resolves the lookout’s added and changed items, not another lookout’s; stop leaves them', async () => {
      const a = await makeLive('a', AI);
      const b = await makeLive('b', AI);
      await apply(a, {}, AI);
      const mine = (await ids()).filter((i) => i.includes(a));
      expect(mine).toEqual(
        expect.arrayContaining([
          `core.lookouts:added:${a}`,
          `core.lookouts:changed:${a}:2`,
        ]),
      );
      await service.manage(b, 'stop', ctx(APP));
      expect(await ids()).toContain(`core.lookouts:added:${b}`);
      await service.manage(a, 'delete', ctx(APP));
      expect(await ids()).toEqual([`core.lookouts:added:${b}`]);
    });

    it('listeners hear about a change', async () => {
      const id = await makeLive();
      const seen = jest.fn();
      service.onChanged(seen);
      await apply(id);
      expect(seen).toHaveBeenCalledTimes(1);
    });

    it('a change previewed and created on a follower runs on the leader', async () => {
      answer = ok();
      const id = await makeLive();
      const followerDb = new Database(':memory:');
      migrate(followerDb);
      const followerOps = createCoreOps({
        readOnly: () => true,
        forward: async (req) => {
          try {
            return { ok: true, value: await ops.runForwarded(req.payload) };
          } catch (e) {
            return {
              ok: false,
              code: 'handler',
              message: e instanceof Error ? e.message : String(e),
            };
          }
        },
        masterName: () => 'Desktop',
      });
      registerLookoutOps(
        followerOps,
        createLookoutsService({
          store: createLookoutStoreClient(
            { _conn: followerDb },
            { readOnly: () => true },
          ),
          blocks: registry,
          headsUp,
          attention,
          now: () => now,
          checksOn: () => 'Desktop',
        }),
      );
      const previewed = (await followerOps.run(
        'lookouts.preview',
        {
          request: 'hourly',
          lookoutId: id,
          definition: definition({ when: { everyMin: 60 } }),
        },
        AI,
      )) as { draftId: string; problems: string[] };
      expect(previewed.problems).toEqual([]);
      await followerOps.run(
        'lookouts.create',
        { draftId: previewed.draftId },
        AI,
      );
      expect(store.get(id)?.activeVersion).toBe(2);
      followerDb.close();
    });

    it('stop and delete resolve the lookout’s open heads-ups: the broken one and the ones it raised', async () => {
      for (const action of ['stop', 'delete'] as const) {
        const id = await makeLive(action);
        store.commitPass({
          lookoutId: id,
          keyChanges: [
            { key: 'a', status: 'fired', firedAt: T0, firstSeenAt: T0 },
          ],
          firing: {
            id: `fire-${action}`,
            lookoutId: id,
            version: 1,
            at: T0,
            status: 'told',
            told: 'push',
            items: [item('a')],
            title: 'told',
            body: null,
          },
        });
        store.finishFiring(`fire-${action}`, {
          status: 'told',
          attentionId: `core.lookouts:fire-${action}`,
        });
        for (const hid of [
          `core.lookouts:fire-${action}`,
          `core.lookouts:broken:${id}:7`,
        ]) {
          await headsUp.add({
            id: hid,
            producer: 'core.lookouts',
            title: 'x',
            detail: null,
            from: 'Lookout: x',
            notify: false,
            expiresAt: null,
          });
        }
        const unrelated = `core.lookouts:unrelated-${action}`;
        await headsUp.add({
          id: unrelated,
          producer: 'core.lookouts',
          title: 'other',
          detail: null,
          from: 'Lookout: y',
          notify: false,
          expiresAt: null,
        });
        await service.manage(id, action, ctx(APP));
        expect(await ids()).toEqual([unrelated]);
        await attention.resolve('core.lookouts', unrelated);
      }
    });
  });

  async function makeLive(
    request = 'watch',
    caller: CoreOpCaller = APP,
    given: LookoutDefinition | undefined = undefined,
  ): Promise<string> {
    // An outside extension may only use its own source.
    const scoped =
      caller.ext && !caller.ext.all ? `${caller.ext.id}/t` : undefined;
    const def = given ?? definition(scoped ? { block: scoped } : {});
    const p = await service.preview({ request, definition: def }, ctx(caller));
    if (!p.draftId) throw new Error(p.problems.join('; '));
    await service.create(p.draftId, ctx(caller));
    return p.draftId;
  }

  describe('create', () => {
    it('activates the draft and returns the lookout; asking again returns it as it is', async () => {
      const p = await service.preview(
        { request: 'r', definition: definition() },
        ctx(APP),
      );
      const l = await service.create(p.draftId as string, ctx(APP));
      expect(l).toMatchObject({ id: 'op1', state: 'active', activeVersion: 1 });
      await expect(service.create('op1', ctx(APP))).resolves.toEqual(l);
    });

    it('refuses an unknown or expired draft in words', async () => {
      await expect(service.create('nope', ctx(AI))).rejects.toThrow(
        'This preview has expired. Preview it again.',
      );
      const p = await service.preview(
        { request: 'r', definition: definition() },
        ctx(AI),
      );
      now = T0 + 24 * HOUR + 1;
      await expect(
        service.create(p.draftId as string, ctx(AI)),
      ).rejects.toThrow('This preview has expired. Preview it again.');
    });

    it('the 21st live lookout is refused', async () => {
      for (let i = 0; i < 20; i += 1) await makeLive(`r${i}`);
      const p = await service.preview(
        { request: 'one too many', definition: definition() },
        ctx(APP),
      );
      await expect(
        service.create(p.draftId as string, ctx(APP)),
      ).rejects.toThrow('You have 20 lookouts. Stop one first.');
      expect(store.countLive()).toBe(20);
      // a stopped one makes room
      await service.manage('op1', 'stop', ctx(APP));
      await expect(
        service.create(p.draftId as string, ctx(APP)),
      ).resolves.toMatchObject({ state: 'active' });
    });

    it('create by an AI client adds one quiet item that opens it; create from the app adds none', async () => {
      const long = `${'x'.repeat(200)}`;
      const ai = await makeLive(long, AI);
      const app = await makeLive('mine', APP);
      const items = await attention.list();
      expect(items.map((i) => i.id)).toEqual([`core.lookouts:added:${ai}`]);
      const [added] = items;
      expect(added).toMatchObject({
        producer: 'core.lookouts',
        title: `Claude Desktop added a lookout · ${'x'.repeat(40)}`,
        detail: `"${'x'.repeat(158)}"`,
        from: 'Claude Desktop',
        actions: [
          {
            id: 'open',
            label: 'Open',
            target: { view: 'lookouts', params: { lookoutId: ai } },
          },
        ],
      });
      expect(emitted).toEqual([]);
      expect(app).not.toBe(ai);
    });

    it('an AI client with no name is "An AI app" and a name with control characters is cleaned', async () => {
      const a = await makeLive('r', { client: null, transport: 'remote' });
      const b = await makeLive('r', {
        client: 'Evil\nApp\u0007',
        transport: 'remote',
      });
      const titles = (await attention.list()).map((i) => i.title).sort();
      expect(titles).toEqual(
        [
          'Evil App added a lookout · r',
          'An AI app added a lookout · r',
        ].sort(),
      );
      expect(a).not.toBe(b);
    });

    it('asking again for an active lookout adds no second item', async () => {
      const id = await makeLive('r', AI);
      await service.create(id, ctx(AI));
      expect(await ids()).toEqual([`core.lookouts:added:${id}`]);
    });
  });

  describe('manage', () => {
    it('pause stops checking, resume checks at once', async () => {
      const id = await makeLive();
      await service.manage(id, 'pause', ctx(APP));
      expect(store.get(id)?.state).toBe('paused');
      expect(store.earliestDue()).toBeNull();
      now = T0 + 3 * HOUR;
      const resumed = await service.manage(id, 'resume', ctx(APP));
      expect(resumed.state).toBe('active');
      expect(store.runtime(id)?.nextRunAt).toBe(now);
      expect(store.earliestDue()).toBe(now);
    });

    it('resuming a broken lookout resolves its broken heads-up so a second break can tell again', async () => {
      const id = await makeLive();
      store.setState(id, 'broken', 'it failed');
      await headsUp.add({
        id: `core.lookouts:broken:${id}`,
        producer: 'core.lookouts',
        title: 'Lookout "x" stopped working',
        detail: null,
        from: 'Lookout: x',
        notify: false,
        expiresAt: null,
      });
      expect(await ids()).toEqual([`core.lookouts:broken:${id}`]);
      await service.manage(id, 'resume', ctx(APP));
      expect(await ids()).toEqual([]);
      expect(store.runtime(id)?.errors).toBe(0);
    });

    it('a lookout that breaks, is resumed and breaks again tells both times', async () => {
      const id = await makeLive();
      answer = new Error('the source is gone');
      const runner = () =>
        createEvaluator({
          pass: createLookoutPassClient({ _conn: db }, { now: () => now }),
          blocks: registry,
          headsUp,
          emitFired: () => {},
          now: () => now,
        });
      const live = new AbortController().signal;
      const breakIt = async () => {
        for (let i = 0; i < 3; i += 1) {
          now += HOUR;
          await runner().pass(id, live);
        }
      };
      await breakIt();
      expect(store.get(id)?.state).toBe('broken');
      const first = (await ids()).filter((i) => i.includes(':broken:'));
      expect(first).toHaveLength(1);
      expect(first[0].startsWith(`core.lookouts:broken:${id}`)).toBe(true);

      await service.manage(id, 'resume', ctx(APP));
      expect((await ids()).filter((i) => i.includes(':broken:'))).toEqual([]);

      await breakIt();
      expect(store.get(id)?.state).toBe('broken');
      const second = (await ids()).filter((i) => i.includes(':broken:'));
      expect(second).toHaveLength(1);
      expect(second[0].startsWith(`core.lookouts:broken:${id}`)).toBe(true);
    });

    it('delete removes it from the list and its open heads-ups stay', async () => {
      const id = await makeLive();
      await headsUp.add({
        id: 'core.lookouts:f1',
        producer: 'core.lookouts',
        title: 'Something happened',
        detail: null,
        from: 'Lookout: x',
        notify: false,
        expiresAt: null,
      });
      await service.manage(id, 'delete', ctx(APP));
      expect(await service.list()).toEqual([]);
      expect(await service.get(id)).toBeNull();
      expect(await ids()).toEqual(['core.lookouts:f1']);
    });

    it('says why it cannot, in words', async () => {
      const id = await makeLive();
      await expect(service.manage(id, 'resume', ctx(APP))).rejects.toThrow(
        'Only a paused or broken lookout can be resumed.',
      );
      await expect(service.manage('ghost', 'stop', ctx(APP))).rejects.toThrow(
        'There is no such lookout.',
      );
    });

    it('tells listeners that something changed after a create and after a manage, not after a preview', async () => {
      const seen = jest.fn();
      const off = service.onChanged(seen);
      const p = await service.preview(
        { request: 'r', definition: definition() },
        ctx(APP),
      );
      expect(seen).not.toHaveBeenCalled();
      await service.create(p.draftId as string, ctx(APP));
      expect(seen).toHaveBeenCalledTimes(1);
      await service.manage('op1', 'pause', ctx(APP));
      expect(seen).toHaveBeenCalledTimes(2);
      off();
      await service.manage('op1', 'resume', ctx(APP));
      expect(seen).toHaveBeenCalledTimes(2);
    });
  });

  describe('list and get', () => {
    it('lists live lookouts with description, last result and when it last told', async () => {
      const id = await makeLive('watch the rent', APP);
      store.setRuntime(id, { lastResult: 'nothing new' });
      expect(await service.list()).toEqual([
        expect.objectContaining({
          id,
          name: 'watch the rent',
          state: 'active',
          description:
            'Watches x. Checks every 15 minutes. Tells you once, on your phone and computer.',
          lastResult: 'nothing new',
          lastOutcome: null,
          lastToldAt: null,
        }),
      ]);
    });

    it('says how the last check ended as data: unavailable, error, or never checked', async () => {
      const a = await makeLive('one', APP);
      expect((await service.list())[0].lastOutcome).toBeNull();
      expect(
        (await service.get(a))?.check as { lastOutcome: unknown },
      ).toMatchObject({
        lastOutcome: null,
      });
      store.recordRun(a, {
        nextRunAt: T0 + 15 * MIN,
        lastCheckAt: T0,
        lastResult: 'mail from me@example.com has not finished syncing',
        lastOutcome: 'unavailable',
        line: 'unavailable: x',
      });
      expect(await service.list()).toEqual([
        expect.objectContaining({
          lastResult: 'mail from me@example.com has not finished syncing',
          lastOutcome: 'unavailable',
        }),
      ]);
      store.recordRun(a, {
        nextRunAt: T0 + 30 * MIN,
        lastCheckAt: T0 + 15 * MIN,
        lastResult: 'no such table: x',
        lastOutcome: 'error',
        line: 'error: x',
      });
      expect((await service.list())[0]).toMatchObject({ lastOutcome: 'error' });
      expect((await service.get(a))?.check).toMatchObject({
        result: 'no such table: x',
        lastOutcome: 'error',
      });
    });

    it('gets the detail with version, firings and the check bookkeeping', async () => {
      const id = await makeLive();
      store.recordRun(id, {
        nextRunAt: T0 + 15 * MIN,
        lastCheckAt: T0,
        lastResult: 'nothing new',
        lastOutcome: 'nothing',
        line: 'nothing new',
      });
      const d = await service.get(id);
      expect(d?.lookout.id).toBe(id);
      expect(d?.version?.version).toBe(1);
      expect(d?.firings).toEqual([]);
      expect(d?.check).toEqual({
        lastAt: T0,
        result: 'nothing new',
        lastOutcome: 'nothing',
        nextAt: T0 + 15 * MIN,
        recent: [{ at: T0, outcome: '', note: 'nothing new' }],
      });
      expect(await service.get('ghost')).toBeNull();
    });

    it('a draft is neither listed nor gettable', async () => {
      await service.preview(
        { request: 'r', definition: definition() },
        ctx(APP),
      );
      expect(await service.list()).toEqual([]);
      expect(await service.get('op1')).toBeNull();
    });
  });

  describe('an outside extension previews only its own sources', () => {
    const outside: CoreOpCaller = {
      client: 'Outside Thing',
      transport: 'local',
      ext: { id: 'ext', all: false },
    };
    const other: CoreOpCaller = {
      client: 'Other Thing',
      transport: 'local',
      ext: { id: 'ext.other', all: false },
    };
    const bundled: CoreOpCaller = {
      client: 'Bundled thing',
      transport: 'app',
      ext: { id: 'ext.core-thing', all: true },
    };
    const refusal = 'Outside Thing can only use its own lookout sources.';

    beforeEach(() => {
      registry.setExtension(
        'ext',
        { title: 'Example', hasNet: false },
        [{ ...decl, id: 'ext/own', title: 'Own source' }],
        [
          {
            id: 'ext/watch',
            title: 'Watch a thing',
            description: 'Watches a thing',
            params: {
              type: 'object',
              properties: { q: { type: 'string' } },
              required: ['q'],
            },
            definition: {
              source: { block: 'core/test', params: { q: '{{q}}' } },
              when: {
                fire: 'once',
                baseline: 'include_existing',
                everyMin: 30,
              },
              steps: [],
              endings: [],
              tell: { notify: 'quiet', capPerDay: 3 },
            },
          },
        ],
        async () => ({ status: 'ok', items: [item('own')] }),
      );
    });

    it('refuses a core block given in a definition', async () => {
      const r = await service.preview(
        { request: 'r', definition: definition() },
        ctx(outside),
      );
      expect(r.problems).toEqual([refusal]);
      expect(polls).toEqual([]);
    });

    it('refuses a recipe that expands to a core block, and another extension’s block', async () => {
      const viaRecipe = await service.preview(
        { request: 'r', recipe: 'ext/watch', params: { q: 'x' } },
        ctx(outside),
      );
      expect(viaRecipe.problems).toEqual([refusal]);
      const foreign = await service.preview(
        { request: 'r', definition: definition({ block: 'ext/own' }) },
        ctx(other),
      );
      expect(foreign.problems).toEqual([
        'Other Thing can only use its own lookout sources.',
      ]);
      expect(polls).toEqual([]);
    });

    it('still previews its own block, and everyone else may use core blocks', async () => {
      const own = await service.preview(
        { request: 'r', definition: definition({ block: 'ext/own' }) },
        ctx(outside),
      );
      expect(own.problems).toEqual([]);
      for (const caller of [APP, AI, bundled]) {
        const r = await service.preview(
          { request: 'r', definition: definition() },
          ctx(caller),
        );
        expect(r.problems).toEqual([]);
      }
    });
  });

  describe('ownership by extension id', () => {
    const extA: CoreOpCaller = {
      client: 'Same Name',
      transport: 'local',
      ext: { id: 'ext.a', all: false },
    };
    const extB: CoreOpCaller = {
      client: 'Same Name',
      transport: 'local',
      ext: { id: 'ext.b', all: false },
    };
    const bundled: CoreOpCaller = {
      client: 'Bundled thing',
      transport: 'app',
      ext: { id: 'ext.core-thing', all: true },
    };
    const McpSameName: CoreOpCaller = {
      client: 'Same Name',
      transport: 'local',
    };
    const notYours = 'This lookout was not set up by Same Name.';

    beforeEach(() => {
      for (const id of ['ext.a', 'ext.b']) {
        registry.setExtension(
          id,
          { title: id, hasNet: false },
          [{ ...decl, id: `${id}/t` }],
          [],
          async () => ({ status: 'ok', items: [] }),
        );
      }
    });

    it('two extensions with the same name cannot see or manage each other’s lookouts', async () => {
      const a = await makeLive('a watches', extA);
      expect((await service.list(ctx(extB))).map((l) => l.id)).toEqual([]);
      expect(await service.get(a, ctx(extB))).toBeNull();
      await expect(service.manage(a, 'pause', ctx(extB))).rejects.toThrow(
        notYours,
      );
      expect(store.get(a)?.state).toBe('active');
      expect((await service.list(ctx(extA))).map((l) => l.id)).toEqual([a]);
      expect(await service.get(a, ctx(extA))).toMatchObject({
        lookout: { id: a, createdBy: { ext: 'ext.a', client: 'Same Name' } },
      });
      await expect(
        service.manage(a, 'pause', ctx(extA)),
      ).resolves.toMatchObject({
        state: 'paused',
      });
    });

    it('an MCP client named like the extension is not the extension’s', async () => {
      const mcp = await makeLive('the client watches', McpSameName);
      expect((await service.list(ctx(extA))).map((l) => l.id)).toEqual([]);
      expect(await service.get(mcp, ctx(extA))).toBeNull();
      await expect(service.manage(mcp, 'stop', ctx(extA))).rejects.toThrow(
        notYours,
      );
    });

    it('a missing id is refused with the same sentence', async () => {
      await expect(service.manage('nope', 'pause', ctx(extA))).rejects.toThrow(
        notYours,
      );
    });

    it('a draft previewed by the app cannot be activated by an extension that is not bundled', async () => {
      const p = await service.preview(
        { request: 'r', definition: definition() },
        ctx(APP),
      );
      await expect(
        service.create(p.draftId as string, ctx(extA)),
      ).rejects.toThrow('This preview has expired. Preview it again.');
      expect(store.get(p.draftId as string)?.activeVersion).toBeNull();
      await expect(
        service.create(p.draftId as string, ctx(APP)),
      ).resolves.toMatchObject({ state: 'active' });
    });

    it('a bundled extension and a caller without ext see and manage everything', async () => {
      const a = await makeLive('a watches', extA);
      const app = await makeLive('the app watches', APP);
      for (const caller of [bundled, APP, AI]) {
        expect(
          (await service.list(ctx(caller))).map((l) => l.id).sort(),
        ).toEqual([a, app].sort());
        expect(await service.get(a, ctx(caller))).not.toBeNull();
      }
      await expect(
        service.manage(a, 'pause', ctx(bundled)),
      ).resolves.toMatchObject({ state: 'paused' });
    });

    it('holds when manage is forwarded from a follower to the leader', async () => {
      const a = await makeLive('a watches', extA);
      const followerDb = new Database(':memory:');
      migrate(followerDb);
      const followerOps = createCoreOps({
        readOnly: () => true,
        forward: async (req) => {
          try {
            return { ok: true, value: await ops.runForwarded(req.payload) };
          } catch (e) {
            return {
              ok: false,
              code: 'handler',
              message: e instanceof Error ? e.message : String(e),
            };
          }
        },
        masterName: () => 'Desktop',
      });
      registerLookoutOps(
        followerOps,
        createLookoutsService({
          store: createLookoutStoreClient(
            { _conn: followerDb },
            { readOnly: () => true },
          ),
          blocks: registry,
          headsUp,
          attention,
          now: () => now,
          checksOn: () => 'Desktop',
        }),
      );
      await expect(
        followerOps.run('lookouts.manage', { id: a, action: 'stop' }, extB),
      ).rejects.toThrow(notYours);
      expect(store.get(a)?.state).toBe('active');
      await expect(
        followerOps.run('lookouts.manage', { id: a, action: 'pause' }, extA),
      ).resolves.toMatchObject({ state: 'paused' });
      followerDb.close();
    });
  });

  describe('the ops', () => {
    it('lists the catalog with blocks and recipes', async () => {
      const c = (await ops.run('lookouts.catalog', {}, APP)) as ReturnType<
        LookoutsService['catalog']
      >;
      expect(c.blocks.map((b) => b.id)).toEqual(['core/test']);
      expect(c.recipes.map((r) => r.id)).toEqual(['ext/watch']);
    });

    it('answers a repeated delivery of a preview once: one poll, one draft, the same answer', async () => {
      answer = ok('a');
      const delivery = {
        op: 'lookouts.preview',
        args: { request: 'r', definition: definition() },
        opId: 'same-op',
        client: 'Claude Desktop',
        transport: 'remote',
      };
      const first = await ops.runForwarded(delivery);
      const second = await ops.runForwarded(delivery);
      expect(second).toEqual(first);
      expect(polls).toHaveLength(1);
      expect(store.get('same-op')).not.toBeNull();
    });

    it('refuses malformed op arguments with a sentence', async () => {
      await expect(ops.run('lookouts.create', {}, AI)).rejects.toThrow(
        'lookouts.create needs { draftId }.',
      );
      await expect(ops.run('lookouts.manage', { id: 'a' }, AI)).rejects.toThrow(
        'lookouts.manage needs { id, action }, with action pause, resume, stop or delete.',
      );
      await expect(ops.run('lookouts.get', null, AI)).rejects.toThrow(
        'lookouts.get needs { id }.',
      );
    });
  });
});

/** Waits until `ok()`, by yielding to the event loop (no fixed delay). */
async function waitFor(ok: () => boolean): Promise<void> {
  for (let i = 0; i < 1000 && !ok(); i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await new Promise<void>((r) => {
      setImmediate(r);
    });
  }
  if (!ok()) throw new Error('condition never held');
}
