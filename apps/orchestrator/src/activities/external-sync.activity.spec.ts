// The real classes pull in every social provider (and their ESM-only SDKs); the activity only calls the methods mocked below.
jest.mock('@gitroom/nestjs-libraries/database/prisma/integrations/integration.service', () => ({ IntegrationService: class {} }));
jest.mock('@gitroom/nestjs-libraries/integrations/integration.manager', () => ({ IntegrationManager: class {} }));
jest.mock('nestjs-temporal-core', () => ({ Activity: () => () => undefined, ActivityMethod: () => () => undefined, TemporalService: class {} }));

import { ExternalSyncActivity, MAX_PAGES, MAX_POSTS } from './external-sync.activity';
import { ListAuthError, RateLimited, ExternalPostItem } from '@gitroom/nestjs-libraries/integrations/external-posts';
import { backfillDays, enabledProviders, syncEnabledFor, syncIntervalMs } from '@gitroom/nestjs-libraries/integrations/external-sync.service';
import { OVERLAP_MS } from './external-sync.activity';

const post = (id: string, at = new Date('2026-12-01T00:00:00Z')): ExternalPostItem => ({ platformPostId: id, content: id, publishedAt: at });
const channel = (over: Record<string, unknown> = {}) => ({ id: 'ch1', internalId: 'ig1', token: 'tok', providerIdentifier: 'instagram', deletedAt: null as Date | null, disabled: false, refreshNeeded: false, inBetweenSteps: false, tokenExpiration: null as Date | null, ...over });

function setup(opts: { integration?: any; sync?: any; listPosts?: jest.Mock | null; interval?: number; refreshToken?: jest.Mock } = {}) {
  const listPosts = opts.listPosts === null ? undefined : opts.listPosts ?? jest.fn().mockResolvedValue({ posts: [post('a')] });
  const repo = { getSync: jest.fn().mockResolvedValue(opts.sync ?? null), saveSync: jest.fn(), listSyncCandidates: jest.fn().mockResolvedValue([]), upsertPosts: jest.fn(async (_o: string, _i: string, p: unknown[]) => p.length) };
  const integrations = { getIntegrationById: jest.fn().mockResolvedValue('integration' in opts ? opts.integration : channel()), createOrUpdateIntegration: jest.fn().mockResolvedValue({}) };
  const manager = { getSocialIntegration: jest.fn().mockReturnValue({ listPosts, syncIntervalMinutes: opts.interval, refreshToken: opts.refreshToken, oneTimeToken: false }) };
  const sync = { startSync: jest.fn().mockResolvedValue(true) };
  const activity = new ExternalSyncActivity(integrations as any, manager as any, repo as any, sync as any);
  return { activity, repo, listPosts, manager, sync, integrations, check: () => activity.syncChannel({ organizationId: 'org', integrationId: 'ch1', days: 90 }), run: (days = 90) => activity.backfill({ organizationId: 'org', integrationId: 'ch1', days }) };
}
const lastSync = (repo: { saveSync: jest.Mock }) => repo.saveSync.mock.calls.at(-1)![1];

describe('backfill', () => {
  it.each([
    ['channel is gone', { integration: null }],
    ['deleted', { integration: channel({ deletedAt: new Date() }) }],
    ['disabled', { integration: channel({ disabled: true }) }],
    ['needs reconnecting', { integration: channel({ refreshNeeded: true }) }],
    ['waiting for a page choice', { integration: channel({ inBetweenSteps: true }) }],
  ])('skips a channel that is %s', async (_n, o) => {
    const t = setup(o);
    expect(await t.run()).toMatchObject({ status: 'skipped' });
    expect(t.listPosts).not.toHaveBeenCalled();
  });

  it('does nothing when it already ran', async () => {
    const t = setup({ sync: { backfilledAt: new Date() } });
    expect((await t.run()).status).toBe('already_done');
    expect(t.listPosts).not.toHaveBeenCalled();
  });

  it('marks a provider that cannot list as unsupported', async () => {
    const t = setup({ listPosts: null });
    expect((await t.run()).status).toBe('unsupported');
    expect(lastSync(t.repo).status).toBe('unsupported');
  });

  it('does not refresh an expired token and says so', async () => {
    const t = setup({ integration: channel({ tokenExpiration: new Date(Date.now() - 1000) }) });
    expect(await t.run()).toMatchObject({ status: 'skipped', note: 'token expired' });
    expect(lastSync(t.repo).status).toBe('token_expired');
  });

  it('asks for exactly the days given and records the result', async () => {
    const t = setup();
    const before = Date.now();
    expect(await t.run(30)).toEqual({ status: 'ok', saved: 1 });
    const since = t.listPosts!.mock.calls[0][2] as Date;
    expect(Math.round((before - +since) / 864e5)).toBe(30);
    expect(lastSync(t.repo)).toMatchObject({ status: 'ok', failures: 0, error: null });
    expect(lastSync(t.repo).backfilledAt).toBeInstanceOf(Date);
    expect(t.repo.saveSync.mock.calls[0][1]).toMatchObject({ status: 'running', backfillDays: 30 });
  });

  it('follows pages and remembers the newest post', async () => {
    const listPosts = jest.fn()
      .mockResolvedValueOnce({ posts: [post('a', new Date('2026-12-05T00:00:00Z'))], next: 'c2' })
      .mockResolvedValueOnce({ posts: [post('b', new Date('2026-11-01T00:00:00Z'))] });
    const t = setup({ listPosts });
    expect(await t.run()).toEqual({ status: 'ok', saved: 2 });
    expect(listPosts.mock.calls[1][3]).toBe('c2');
    expect(lastSync(t.repo).newestSeenAt).toEqual(new Date('2026-12-05T00:00:00Z'));
  });

  it('stops at the cap and says older posts were not fetched', async () => {
    const listPosts = jest.fn().mockResolvedValue({ posts: Array.from({ length: 50 }, (_, i) => post(String(i))), next: 'more' });
    const t = setup({ listPosts });
    const r = await t.run();
    expect(listPosts.mock.calls.length).toBe(Math.min(MAX_PAGES, Math.ceil(MAX_POSTS / 50)));
    expect(r).toMatchObject({ status: 'ok', note: 'capped' });
    expect(lastSync(t.repo).error).toContain('older posts were not fetched');
  });

  it('records a rate limit and throws so the workflow retries', async () => {
    const t = setup({ listPosts: jest.fn().mockRejectedValue(new RateLimited('slow down')) });
    await expect(t.run()).rejects.toBeInstanceOf(RateLimited);
    expect(lastSync(t.repo)).toMatchObject({ status: 'rate_limited', error: 'slow down', failures: { increment: 1 } });
    expect(lastSync(t.repo).backfilledAt).toBeUndefined();
  });

  it('records a refused permission and does not retry', async () => {
    const t = setup({ listPosts: jest.fn().mockRejectedValue(new ListAuthError('no access')) });
    expect(await t.run()).toMatchObject({ status: 'failed', note: 'no access' });
    expect(lastSync(t.repo).status).toBe('failed');
  });

  it('throws other failures for retry without marking it done', async () => {
    const t = setup({ listPosts: jest.fn().mockRejectedValue(new Error('boom')) });
    await expect(t.run()).rejects.toThrow('boom');
    expect(lastSync(t.repo)).toMatchObject({ status: 'failed' });
    expect(lastSync(t.repo).backfilledAt).toBeUndefined();
  });
});

describe('settings', () => {
  it('days: default 90, clamped to 1..365', () => {
    expect([undefined, '', 'x', '0', '-5'].map((v) => backfillDays(v))).toEqual([90, 90, 90, 90, 90]);
    expect([backfillDays('30'), backfillDays('365'), backfillDays('9999'), backfillDays('7.9')]).toEqual([30, 365, 365, 7]);
  });
  it('providers: off unless listed', () => {
    expect(syncEnabledFor('instagram', '')).toBe(false);
    expect(syncEnabledFor('instagram', undefined)).toBe(false);
    expect(syncEnabledFor('instagram', ' instagram , facebook ')).toBe(true);
    expect(syncEnabledFor('x', 'instagram,facebook')).toBe(false);
  });
});

describe('syncChannel (the recurring check)', () => {
  beforeEach(() => { process.env.EXTERNAL_SYNC_PROVIDERS = 'instagram'; });
  afterEach(() => { delete process.env.EXTERNAL_SYNC_PROVIDERS; });

  it('ends the workflow when the provider has been taken out of EXTERNAL_SYNC_PROVIDERS', async () => {
    process.env.EXTERNAL_SYNC_PROVIDERS = 'facebook';
    const t = setup();
    expect(await t.check()).toEqual({ status: 'stop', sleepMs: 0, saved: 0 });
    expect(t.listPosts).not.toHaveBeenCalled();
    process.env.EXTERNAL_SYNC_PROVIDERS = '';
    expect((await t.check()).status).toBe('stop');
  });

  const MIN = 60_000;
  const done = {
    backfilledAt: new Date('2026-12-01T00:00:00Z'),
    newestSeenAt: new Date('2026-12-10T12:00:00Z'),
    failures: 0,
  };

  it.each([
    ['the channel is gone', { integration: null }],
    ['deleted', { integration: channel({ deletedAt: new Date() }) }],
    ['disabled', { integration: channel({ disabled: true }) }],
    ['needs reconnecting', { integration: channel({ refreshNeeded: true }) }],
    [
      'waiting for a page choice',
      { integration: channel({ inBetweenSteps: true }) },
    ],
  ])('ends the workflow when the channel is %s', async (_n, o) => {
    const t = setup(o);
    expect(await t.check()).toEqual({ status: 'stop', sleepMs: 0, saved: 0 });
    expect(t.listPosts).not.toHaveBeenCalled();
  });

  it('ends the workflow for a provider that cannot list posts', async () => {
    const t = setup({ listPosts: null });
    expect((await t.check()).status).toBe('stop');
    expect(lastSync(t.repo).status).toBe('unsupported');
  });

  it('does the first pull of older posts when none has happened, for the days given', async () => {
    const t = setup({ interval: 30 });
    const before = Date.now();
    expect(await t.check()).toEqual({
      status: 'ok',
      sleepMs: 30 * MIN,
      saved: 1,
    });
    expect(
      Math.round((before - +(t.listPosts!.mock.calls[0][2] as Date)) / 864e5)
    ).toBe(90);
    expect(lastSync(t.repo)).toMatchObject({ status: 'ok', failures: 0 });
    expect(lastSync(t.repo).backfilledAt).toBeInstanceOf(Date);
    expect(t.repo.saveSync.mock.calls[0][1]).toMatchObject({
      status: 'running',
      backfillDays: 90,
    });
  });

  it("afterwards reads only from a day before the newest post seen, and keeps the first pull's date", async () => {
    const t = setup({
      sync: done,
      listPosts: jest.fn().mockResolvedValue({
        posts: [post('new', new Date('2026-12-11T09:00:00Z'))],
      }),
    });
    await t.check();
    expect(t.listPosts!.mock.calls[0][2]).toEqual(
      new Date(+done.newestSeenAt - OVERLAP_MS)
    );
    expect(lastSync(t.repo).newestSeenAt).toEqual(
      new Date('2026-12-11T09:00:00Z')
    );
    expect('backfilledAt' in lastSync(t.repo)).toBe(false);
    expect(t.repo.saveSync.mock.calls[0][1]).toEqual({ status: 'running' });
  });

  it('never moves the newest post seen backwards', async () => {
    const t = setup({
      sync: done,
      listPosts: jest.fn().mockResolvedValue({
        posts: [post('old', new Date('2026-12-05T00:00:00Z'))],
      }),
    });
    await t.check();
    expect(lastSync(t.repo).newestSeenAt).toEqual(done.newestSeenAt);
  });

  it('with nothing new, keeps what it had and says ok', async () => {
    const t = setup({
      sync: done,
      listPosts: jest.fn().mockResolvedValue({ posts: [] }),
    });
    expect(await t.check()).toMatchObject({ status: 'ok', saved: 0 });
    expect(lastSync(t.repo).newestSeenAt).toEqual(done.newestSeenAt);
  });

  it('reads at most a few pages for new posts', async () => {
    const listPosts = jest
      .fn()
      .mockResolvedValue({ posts: [post('a')], next: 'more' });
    await setup({ sync: done, listPosts }).check();
    expect(listPosts).toHaveBeenCalledTimes(5);
  });

  it('does not refresh an expired token: it records it and looks again next time', async () => {
    const t = setup({
      sync: done,
      interval: 30,
      integration: channel({ tokenExpiration: new Date(Date.now() - 1000) }),
    });
    expect(await t.check()).toMatchObject({
      status: 'waiting',
      sleepMs: 30 * MIN,
      note: 'token expired',
    });
    expect(lastSync(t.repo).status).toBe('token_expired');
    expect(t.listPosts).not.toHaveBeenCalled();
  });

  it.each([
    ['a rate limit', new RateLimited('slow down'), 'rate_limited', 0, 60 * MIN],
    [
      'a rate limit, again',
      new RateLimited('slow down'),
      'rate_limited',
      1,
      6 * 60 * MIN,
    ],
    [
      'other failures, a third time',
      new Error('boom'),
      'failed',
      5,
      24 * 60 * MIN,
    ],
  ])(
    'records %s and waits longer, without throwing',
    async (_n, err, status, failures, wait) => {
      const t = setup({
        sync: { ...done, failures },
        interval: 30,
        listPosts: jest.fn().mockRejectedValue(err),
      });
      const r = await t.check();
      expect(r).toMatchObject({ status: 'waiting', sleepMs: wait });
      expect(lastSync(t.repo)).toMatchObject({
        status,
        error: (err as Error).message,
        failures: { increment: 1 },
      });
    }
  );

  it('waits at least 6 hours after a refused permission, and never less than the interval', async () => {
    const t = setup({
      sync: done,
      interval: 30,
      listPosts: jest.fn().mockRejectedValue(new ListAuthError('no access')),
    });
    expect((await t.check()).sleepMs).toBe(6 * 60 * MIN);
    expect(lastSync(t.repo).status).toBe('failed');
    const slow = setup({
      sync: done,
      interval: 24 * 60 * 2,
      listPosts: jest.fn().mockRejectedValue(new Error('x')),
    });
    expect((await slow.check()).sleepMs).toBe(24 * 60 * 2 * MIN);
  });
});

describe('syncChannel with an expired token', () => {
  beforeEach(() => { process.env.EXTERNAL_SYNC_PROVIDERS = 'instagram'; });
  afterEach(() => { delete process.env.EXTERNAL_SYNC_PROVIDERS; });

  const expired = (over: Record<string, unknown> = {}) => channel({ tokenExpiration: new Date(Date.now() - 1000), refreshToken: 'refresh-1', name: 'Brand', picture: 'p.jpg', organizationId: 'org', ...over });
  const fresh = { accessToken: 'new-token', refreshToken: 'refresh-2', expiresIn: 3600 };

  it('asks the provider for a new token, keeps it as a normal refresh does, and reads with it', async () => {
    const refreshToken = jest.fn().mockResolvedValue(fresh);
    const t = setup({ integration: expired(), refreshToken });
    expect(await t.check()).toMatchObject({ status: 'ok', saved: 1 });
    expect(refreshToken).toHaveBeenCalledWith('refresh-1');
    expect(t.integrations.createOrUpdateIntegration).toHaveBeenCalledWith(undefined, false, 'org', 'Brand', 'p.jpg', 'social', 'ig1', 'instagram', 'new-token', 'refresh-2', 3600);
    expect(t.listPosts!.mock.calls[0][1]).toBe('new-token');
    expect(lastSync(t.repo).status).toBe('ok');
  });

  it('keeps the stored refresh token when the provider gives none back', async () => {
    const t = setup({ integration: expired(), refreshToken: jest.fn().mockResolvedValue({ accessToken: 'new-token', refreshToken: '', expiresIn: 3600 }) });
    await t.check();
    expect(t.integrations.createOrUpdateIntegration.mock.calls[0][9]).toBe('refresh-1');
  });

  it.each([
    ['the provider cannot refresh it', { refreshToken: jest.fn().mockResolvedValue(false) }, {}],
    ['the provider returns no token', { refreshToken: jest.fn().mockResolvedValue({ accessToken: '' }) }, {}],
    ['the provider throws', { refreshToken: jest.fn().mockRejectedValue(new Error('invalid_grant')) }, {}],
    ['there is no refresh token to use', { refreshToken: jest.fn() }, { refreshToken: '' }],
  ])('changes nothing and records it when %s', async (_n, opts, integration) => {
    const t = setup({ ...opts, interval: 30, integration: expired(integration) });
    expect(await t.check()).toMatchObject({ status: 'waiting', sleepMs: 30 * 60_000, note: 'token expired' });
    expect(lastSync(t.repo).status).toBe('token_expired');
    expect(t.integrations.createOrUpdateIntegration).not.toHaveBeenCalled();
    expect(t.listPosts).not.toHaveBeenCalled();
  });

  it('does not touch the token while it is still valid', async () => {
    const refreshToken = jest.fn();
    const t = setup({ integration: expired({ tokenExpiration: new Date(Date.now() + 3600_000) }), refreshToken });
    await t.check();
    expect(refreshToken).not.toHaveBeenCalled();
    expect(t.listPosts!.mock.calls[0][1]).toBe('tok');
  });
});

describe('startMissingSyncs', () => {
  const channels = [
    { id: 'a', organizationId: 'org1', providerIdentifier: 'instagram' },
    { id: 'b', organizationId: 'org2', providerIdentifier: 'facebook' },
  ];

  afterEach(() => {
    delete process.env.EXTERNAL_SYNC_PROVIDERS;
  });

  it('does nothing when no provider is switched on', async () => {
    const t = setup();
    expect(await t.activity.startMissingSyncs()).toBe(0);
    expect(t.repo.listSyncCandidates).not.toHaveBeenCalled();
  });

  it('starts every channel of the providers that are on and can list posts, spreading the first checks', async () => {
    process.env.EXTERNAL_SYNC_PROVIDERS = 'instagram,facebook,x';
    const t = setup();
    t.manager.getSocialIntegration.mockImplementation((id: string) =>
      id === 'x' ? {} : { listPosts: jest.fn() }
    );
    t.repo.listSyncCandidates.mockResolvedValue(channels);
    expect(await t.activity.startMissingSyncs()).toBe(2);
    expect(t.repo.listSyncCandidates).toHaveBeenCalledWith([
      'instagram',
      'facebook',
    ]);
    expect(t.sync.startSync).toHaveBeenCalledWith('org1', 'a', 'instagram', {
      delayMs: expect.any(Number),
    });
    for (const [, , , options] of t.sync.startSync.mock.calls)
      expect(options.delayMs).toBeLessThan(5 * 60_000);
  });

  it('counts only the ones it could start', async () => {
    process.env.EXTERNAL_SYNC_PROVIDERS = 'instagram';
    const t = setup();
    t.repo.listSyncCandidates.mockResolvedValue(channels);
    t.sync.startSync.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect(await t.activity.startMissingSyncs()).toBe(1);
  });
});

describe('interval and provider settings', () => {
  it("interval: the provider's own, 60 minutes without one, or the override for every provider; never under 30 seconds", () => {
    expect(syncIntervalMs({ syncIntervalMinutes: 30 }, undefined)).toBe(
      30 * 60_000
    );
    expect(syncIntervalMs({}, undefined)).toBe(60 * 60_000);
    expect(syncIntervalMs({ syncIntervalMinutes: 30 }, '2')).toBe(2 * 60_000);
    expect(syncIntervalMs({ syncIntervalMinutes: 30 }, 'x')).toBe(30 * 60_000);
    expect(syncIntervalMs({ syncIntervalMinutes: 30 }, '0')).toBe(30 * 60_000);
    expect(syncIntervalMs({}, '0.1')).toBe(30_000);
  });

  it('providers: split, trimmed, empty means none', () => {
    expect(enabledProviders(' instagram , facebook ,')).toEqual([
      'instagram',
      'facebook',
    ]);
    expect(enabledProviders('')).toEqual([]);
    expect(enabledProviders(undefined)).toEqual([]);
  });
});
