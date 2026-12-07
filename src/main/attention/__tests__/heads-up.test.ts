import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { openDb, type AppDb } from '../../db/app-db';
import { createHeadsUp, type HeadsUpInput } from '../heads-up';
import { createAttentionService, type AttentionService } from '../service';

describe('createHeadsUp', () => {
  let dir: string;
  let db: AppDb;
  let attention: AttentionService;
  const shown: Array<{ title: string; body: string }> = [];
  const emitted: Array<{ event: string; payload: unknown }> = [];

  const input = (overrides: Partial<HeadsUpInput> = {}): HeadsUpInput => ({
    id: 'core.heads-up:a',
    producer: 'core.heads-up',
    title: 'Parcel arrived',
    detail: 'Left at the door',
    from: 'Claude',
    notify: true,
    expiresAt: null,
    ...overrides,
  });

  const logged: string[] = [];
  const build = (over: Partial<Parameters<typeof createHeadsUp>[0]> = {}) =>
    createHeadsUp({
      attention,
      showDesktop: (n) => shown.push(n),
      emit: (event, payload) => emitted.push({ event, payload }),
      now: () => 1000,
      log: (m) => logged.push(m),
      ...over,
    });

  beforeEach(async () => {
    shown.length = 0;
    emitted.length = 0;
    logged.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'heads-up-'));
    db = await openDb(path.join(dir, 'test.db'));
    attention = createAttentionService({
      db,
      onChanged: jest.fn(),
      policy: { views: ['home'], paramKeys: [] },
    });
  });

  afterEach(async () => {
    await attention.dispose();
    await db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('a new heads-up with notify shows one desktop notification and emits once', async () => {
    await expect(build().add(input())).resolves.toEqual({ added: true });
    expect(shown).toEqual([
      { title: 'Claude', body: 'Parcel arrived — Left at the door' },
    ]);
    expect(emitted).toEqual([
      {
        event: 'attention.notify',
        payload: {
          id: 'core.heads-up:a',
          title: 'Parcel arrived',
          detail: 'Left at the door',
          from: 'Claude',
        },
      },
    ]);
    const [listed] = await attention.list();
    expect(listed).toMatchObject({
      id: 'core.heads-up:a',
      producer: 'core.heads-up',
      kind: 'happening',
      priority: 2,
      from: 'Claude',
    });
  });

  it('the same id again does neither', async () => {
    const headsUp = build();
    await headsUp.add(input());
    await expect(headsUp.add(input())).resolves.toEqual({ added: false });
    expect(shown).toHaveLength(1);
    expect(emitted).toHaveLength(1);
  });

  it('notify false does neither but the item is listed', async () => {
    await expect(build().add(input({ notify: false }))).resolves.toEqual({
      added: true,
    });
    expect(shown).toEqual([]);
    expect(emitted).toEqual([]);
    expect((await attention.list()).map((i) => i.id)).toEqual([
      'core.heads-up:a',
    ]);
  });

  it('a body without detail is just the title', async () => {
    await build().add(input({ detail: null }));
    expect(shown).toEqual([{ title: 'Claude', body: 'Parcel arrived' }]);
  });

  it('a throwing desktop notification still emits, resolves added and logs', async () => {
    const headsUp = build({
      showDesktop: () => {
        throw new Error('no notifications here');
      },
    });
    await expect(headsUp.add(input())).resolves.toEqual({ added: true });
    expect(emitted).toHaveLength(1);
    expect(logged).toEqual([
      'heads-up desktop notification failed: no notifications here',
    ]);
  });

  it('a throwing emit still resolves added, keeps the desktop notification and logs', async () => {
    const headsUp = build({
      emit: () => {
        throw new Error('bus down');
      },
    });
    await expect(headsUp.add(input())).resolves.toEqual({ added: true });
    expect(shown).toHaveLength(1);
    expect(logged).toEqual(['heads-up event failed: bus down']);
  });

  it('an action for a view the product does not allow is dropped, the item is still added', async () => {
    await expect(
      build().add(
        input({
          action: { id: 'open', label: 'Open', target: { view: 'secret' } },
        }),
      ),
    ).resolves.toEqual({ added: true });
    const [listed] = await attention.list();
    expect(listed.actions).toEqual([]);
  });

  it('an action for an allowed view is kept', async () => {
    await build().add(
      input({
        action: { id: 'open', label: 'Open', target: { view: 'home' } },
      }),
    );
    const [listed] = await attention.list();
    expect(listed.actions).toEqual([
      { id: 'open', label: 'Open', target: { view: 'home' } },
    ]);
  });
});
