// The real classes pull in every social provider (and their ESM-only SDKs); the activity only calls the methods mocked below.
jest.mock('@gitroom/nestjs-libraries/database/prisma/integrations/integration.service', () => ({ IntegrationService: class {} }));
jest.mock('@gitroom/nestjs-libraries/integrations/integration.manager', () => ({ IntegrationManager: class {} }));
jest.mock('nestjs-temporal-core', () => ({ Activity: () => () => undefined, ActivityMethod: () => () => undefined, TemporalService: class {} }));

import { ExternalSyncActivity, MAX_PAGES, MAX_POSTS } from './external-sync.activity';
import { ListAuthError, RateLimited, ExternalPostItem } from '@gitroom/nestjs-libraries/integrations/external-posts';
import { backfillDays, syncEnabledFor } from '@gitroom/nestjs-libraries/integrations/external-sync.service';

const post = (id: string, at = new Date('2026-12-01T00:00:00Z')): ExternalPostItem => ({ platformPostId: id, content: id, publishedAt: at });
const channel = (over: Record<string, unknown> = {}) => ({ id: 'ch1', internalId: 'ig1', token: 'tok', providerIdentifier: 'instagram', deletedAt: null as Date | null, disabled: false, refreshNeeded: false, inBetweenSteps: false, tokenExpiration: null as Date | null, ...over });

function setup(opts: { integration?: any; sync?: any; listPosts?: jest.Mock | null } = {}) {
  const listPosts = opts.listPosts === null ? undefined : opts.listPosts ?? jest.fn().mockResolvedValue({ posts: [post('a')] });
  const repo = { getSync: jest.fn().mockResolvedValue(opts.sync ?? null), saveSync: jest.fn(), upsertPosts: jest.fn(async (_o: string, _i: string, p: unknown[]) => p.length) };
  const integrations = { getIntegrationById: jest.fn().mockResolvedValue('integration' in opts ? opts.integration : channel()) };
  const manager = { getSocialIntegration: jest.fn().mockReturnValue({ listPosts }) };
  const activity = new ExternalSyncActivity(integrations as any, manager as any, repo as any);
  return { activity, repo, listPosts, run: (days = 90) => activity.backfill({ organizationId: 'org', integrationId: 'ch1', days }) };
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
