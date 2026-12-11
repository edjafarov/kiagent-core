/** @jest-environment node */
import type { LookoutBlockDecl } from '../../../shared/lookout-blocks';
import { buildSteps } from '../describe';
import { createBlockRegistry } from '../registry';
import type { LookoutDefinition } from '../types';

const decl = (
  id: string,
  extra: Partial<LookoutBlockDecl> = {},
): LookoutBlockDecl => ({
  id,
  role: 'source',
  title: 'Your memory',
  description: 'D',
  params: { type: 'object', properties: { q: { type: 'string' } } },
  summary: 'Watches {{q}}.',
  egress: null,
  cost: 'cheap',
  ...extra,
});

const registry = createBlockRegistry();
registry.registerCore(
  decl('core/query', { wakesOnCorpus: true }),
  async () => ({
    status: 'ok',
    items: [],
  }),
);
registry.registerCore(decl('core/plain'), async () => ({
  status: 'ok',
  items: [],
}));

const def = (
  when: Partial<LookoutDefinition['when']> = {},
  tell: Partial<LookoutDefinition['tell']> = {},
  source: LookoutDefinition['source'] = {
    block: 'core/plain',
    params: { q: 'rent' },
  },
): LookoutDefinition => ({
  source,
  when: { fire: 'once', baseline: 'ignore_existing', everyMin: 60, ...when },
  steps: [],
  endings: [],
  tell: { notify: 'push', capPerDay: 3, ...tell },
});

const BERLIN = 'Europe/Berlin';
const kinds = (s: { kind: string }[]) => s.map((x) => x.kind);
const fact = (
  step: { facts: { label: string; value: string }[] },
  label: string,
) => step.facts.find((f) => f.label === label)?.value;

describe('buildSteps', () => {
  it('has no waiting step without a wait, and one with a wait', () => {
    expect(kinds(buildSteps(def(), null, registry))).toEqual([
      'checks',
      'tells',
      'ends',
    ]);
    const steps = buildSteps(def({ waitMin: 2880 }), null, registry);
    expect(kinds(steps)).toEqual(['checks', 'waits', 'tells', 'ends']);
    expect(steps[1]).toEqual({
      kind: 'waits',
      say: 'Waits 2 days before telling you.',
      facts: [
        { label: 'How long', value: '2 days' },
        { label: 'Counts from', value: 'When the lookout first saw it' },
      ],
    });
  });

  it('the checks step uses the filled summary, the cadence and where it looks', () => {
    const [checks] = buildSteps(def({ everyMin: 15 }), null, registry);
    expect(checks.say).toBe('Watches rent');
    expect(fact(checks, 'How often')).toBe('every 15 minutes');
    expect(fact(checks, 'Looks at')).toBe('Your memory (core)');
  });

  it('says what happens to what is already there', () => {
    const ignore = buildSteps(def(), null, registry)[0];
    expect(fact(ignore, 'Already there at the start')).toBe('Ignored');
    const include = buildSteps(
      def({ baseline: 'include_existing' }),
      null,
      registry,
    )[0];
    expect(fact(include, 'Already there at the start')).toBe(
      'Counted, and can be told',
    );
  });

  it('adds the memory-change wake-up only for a block that wakes on it', () => {
    const woken = buildSteps(
      def({}, {}, { block: 'core/query', params: { q: 'x' } }),
      null,
      registry,
    )[0];
    expect(fact(woken, 'How often')).toBe(
      'every hour, and at once when your memory changes',
    );
    expect(fact(buildSteps(def(), null, registry)[0], 'How often')).toBe(
      'every hour',
    );
  });

  it('tells on phone and computer with the daily limit, or quietly on Home', () => {
    const push = buildSteps(def({}, { capPerDay: 5 }), null, registry)[1];
    expect(push.say).toBe(
      'Tells you once per item, on your phone and computer.',
    );
    expect(fact(push, 'Daily limit')).toBe(
      'At most 5 notifications a day, then quietly on Home',
    );
    const quiet = buildSteps(def({}, { notify: 'quiet' }), null, registry)[1];
    expect(quiet.say).toBe('Tells you once per item, quietly on Home.');
    expect(fact(quiet, 'Daily limit')).toBeUndefined();
  });

  it('shows the quiet time after a heads-up only when a cooldown is set', () => {
    const tells = (cool?: number) =>
      buildSteps(def({}, cool ? { cooldownMin: cool } : {}), null, registry)[1];
    expect(fact(tells(180), 'After a heads-up')).toBe('Quiet for 3 hours');
    expect(fact(tells(), 'After a heads-up')).toBeUndefined();
  });

  describe('how it ends', () => {
    const ends = (
      when: Partial<LookoutDefinition['when']>,
      endAt: number | null = null,
    ) => {
      const step = buildSteps(def(when), endAt, registry, BERLIN).at(-1)!;
      return { say: step.say, ends: fact(step, 'Ends') };
    };
    // 23:30 UTC on the 24th is already the 25th in Berlin.
    const dec24 = Date.parse('2026-12-24T23:30:00.000Z');

    it('by default, after a heads-up once nothing else is waiting', () => {
      expect(ends({})).toEqual({
        say: 'Ends after a heads-up, once nothing else is waiting.',
        ends: 'After a heads-up, once nothing else is waiting',
      });
    });
    it('after the first heads-up when it is asked to stop at once', () => {
      expect(ends({ stopAfterFirstFiring: true })).toEqual({
        say: 'Ends after the first heads-up.',
        ends: 'After the first heads-up',
      });
    });
    it('when nothing is left to wait for', () => {
      expect(
        ends({ stopAfterFirstFiring: false, stopWhenGone: true, waitMin: 60 })
          .ends,
      ).toBe('When nothing is left to wait for');
    });
    it('on the end date, written on the wall clock of the zone', () => {
      expect(ends({ stopAfterFirstFiring: false }, dec24).ends).toBe(
        'On 25 December 2026',
      );
    });
    it('when the person stops it, when no rule applies', () => {
      expect(ends({ stopAfterFirstFiring: false })).toEqual({
        say: 'Ends when you stop it.',
        ends: 'When you stop it',
      });
    });
    it('joins several rules with " or "', () => {
      expect(ends({ stopWhenGone: true, waitMin: 60 }, dec24).ends).toBe(
        'After a heads-up, once nothing else is waiting or When nothing is left to wait for or On 25 December 2026',
      );
    });
  });

  describe('technical details', () => {
    it('lists the block id and the parameters as JSON', () => {
      const [checks] = buildSteps(def(), null, registry);
      expect(checks.technical).toEqual([
        { label: 'Block id', value: 'core/plain' },
        { label: 'Parameters', value: '{\n  "q": "rent"\n}' },
      ]);
    });
    it('shows the SQL of core/query as it was written', () => {
      const sql = 'SELECT id\nFROM documents\nWHERE title LIKE \'%"rent"%\'';
      const [checks] = buildSteps(
        def({}, {}, { block: 'core/query', params: { sql } }),
        null,
        registry,
      );
      expect(checks.technical).toEqual([
        { label: 'Block id', value: 'core/query' },
        { label: 'SQL', value: sql },
      ]);
    });
  });

  it('names a block that is not available instead of failing', () => {
    const steps = buildSteps(
      def({}, {}, { block: 'ext/gone', params: {} }),
      null,
      registry,
    );
    expect(steps[0].say).toBe('Uses ext/gone');
    expect(kinds(steps)).toEqual(['checks', 'tells', 'ends']);
  });
});
