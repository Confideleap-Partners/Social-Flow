import { ListAuthError, RateLimited, listErrorFrom } from '../external-posts';

const mockUserTimeline = jest.fn();
jest.mock('twitter-api-v2', () => ({
  ...jest.requireActual('twitter-api-v2'),
  TwitterApi: jest.fn().mockImplementation(() => ({ v2: { userTimeline: mockUserTimeline } })),
}));
const youtubeApi = { playlistItems: { list: jest.fn() }, videos: { list: jest.fn() }, channels: { list: jest.fn() } };
jest.mock('googleapis', () => ({
  ...jest.requireActual('googleapis'),
  google: {
    ...jest.requireActual('googleapis').google,
    auth: { OAuth2: jest.fn().mockImplementation(() => ({ setCredentials: jest.fn() })) },
    youtube: jest.fn(() => youtubeApi),
  },
}));

import { LinkedinPageProvider } from './linkedin.page.provider';
import { XProvider } from './x.provider';
import { YoutubeProvider } from './youtube.provider';
import { ThreadsProvider } from './threads.provider';
import { PinterestProvider } from './pinterest.provider';

const reply = (body: unknown, status = 200) => jest.fn().mockResolvedValue({ status, ok: status < 400, json: async () => body });
const since = new Date('2026-09-15T00:00:00Z');
const ms = (iso: string) => +new Date(iso);

beforeEach(() => {
  jest.clearAllMocks();
  delete process.env.DISABLE_X_ANALYTICS;
});

describe('generic list errors', () => {
  it.each([
    [429, false, RateLimited],
    [200, true, RateLimited],
    [401, false, ListAuthError],
    [403, false, ListAuthError],
    [402, false, ListAuthError],
  ])('status %i (rate limited: %s)', (status, limited, type) => {
    expect(listErrorFrom(status, 'x', limited)).toBeInstanceOf(type);
  });
  it('says what a 402 means', () => {
    expect(listErrorFrom(402, 'Request failed with code 402').message).toMatch(/Payment required \(402\).*plan or credits.*code 402/);
  });
  it('anything else is a plain error', () => {
    const e = listErrorFrom(500, 'boom');
    expect(e).not.toBeInstanceOf(RateLimited);
    expect(e).not.toBeInstanceOf(ListAuthError);
  });
});

describe('LinkedIn page listPosts', () => {
  const page = {
    elements: [
      { id: 'urn:li:share:3', lifecycleState: 'PUBLISHED', commentary: 'with video', publishedAt: ms('2026-12-01T10:00:00Z'), content: { media: { id: 'urn:li:video:9' } } },
      { id: 'urn:li:ugcPost:2', lifecycleState: 'PUBLISHED', commentary: 'article', createdAt: ms('2026-10-01T10:00:00Z'), content: { article: { source: 'https://x' } } },
      { id: 'urn:li:share:9', lifecycleState: 'DRAFT', publishedAt: ms('2026-11-01T10:00:00Z') },
      { id: 'urn:li:share:1', lifecycleState: 'PUBLISHED', commentary: 'old', publishedAt: ms('2026-08-01T10:00:00Z') },
    ],
  };

  it('asks for the organization with the version headers and keeps published posts in range', async () => {
    global.fetch = reply(page) as any;
    const r = await new LinkedinPageProvider().listPosts('123', 'tok', since);
    const [url, init] = (global.fetch as jest.Mock).mock.calls[0];
    expect(url).toContain(`author=${encodeURIComponent('urn:li:organization:123')}`);
    expect(url).toContain('q=author');
    expect(init.headers).toMatchObject({ Authorization: 'Bearer tok', 'LinkedIn-Version': '202601' });
    expect(r.posts.map((p) => p.platformPostId)).toEqual(['urn:li:share:3', 'urn:li:ugcPost:2']);
    expect(r.posts[0]).toMatchObject({ mediaType: 'video', content: 'with video', url: 'https://www.linkedin.com/feed/update/urn:li:share:3' });
    expect(r.posts[1].mediaType).toBe('link');
    expect(r.next).toBeUndefined(); // the page was not full
  });

  it('also knows the post under its other URN form', async () => {
    global.fetch = reply(page) as any;
    const r = await new LinkedinPageProvider().listPosts('123', 'tok', since);
    expect(r.posts[0].altIds).toEqual(['urn:li:ugcPost:3']);
    expect(r.posts[1].altIds).toEqual(['urn:li:share:2']);
  });

  it('keeps going past a full page of drafts while it has anything in range, and stops on one with nothing', async () => {
    const drafts = { elements: Array.from({ length: 50 }, (_, i) => ({ id: `urn:li:share:${i}`, lifecycleState: 'DRAFT', createdAt: ms('2026-12-01T00:00:00Z') })) };
    global.fetch = reply(drafts) as any;
    expect((await new LinkedinPageProvider().listPosts('123', 'tok', since)).next).toBe('50');
    global.fetch = reply({ elements: Array.from({ length: 50 }, (_, i) => ({ id: `urn:li:share:${i}`, lifecycleState: 'PUBLISHED', publishedAt: ms('2026-01-01T00:00:00Z') })) }) as any;
    expect((await new LinkedinPageProvider().listPosts('123', 'tok', since)).next).toBeUndefined();
  });

  it('asks for the next offset while a full page still has posts in range', async () => {
    const full = { elements: Array.from({ length: 50 }, (_, i) => ({ id: `urn:li:share:${i}`, lifecycleState: 'PUBLISHED', publishedAt: ms('2026-12-01T00:00:00Z') })) };
    global.fetch = reply(full) as any;
    expect((await new LinkedinPageProvider().listPosts('123', 'tok', since)).next).toBe('50');
    expect((global.fetch as jest.Mock).mock.calls[0][0]).toContain('start=0');
    await new LinkedinPageProvider().listPosts('123', 'tok', since, '50');
    expect((global.fetch as jest.Mock).mock.calls[1][0]).toContain('start=50');
  });

  it.each([[429, RateLimited], [401, ListAuthError], [403, ListAuthError]])('answers %i with a typed error', async (status, type) => {
    global.fetch = reply({ message: 'no' }, status) as any;
    await expect(new LinkedinPageProvider().listPosts('123', 'tok', since)).rejects.toBeInstanceOf(type);
  });
});

describe('X listPosts', () => {
  const answer = {
    data: {
      data: [
        { id: '30', text: 'photo post', created_at: '2026-12-02T08:00:00.000Z', attachments: { media_keys: ['m1'] }, public_metrics: { like_count: 7, reply_count: 1, retweet_count: 2, impression_count: 900, bookmark_count: 3 } },
        { id: '20', text: 'text only', created_at: '2026-11-02T08:00:00.000Z', public_metrics: { like_count: 0 } },
      ],
      includes: { media: [{ media_key: 'm1', type: 'photo', url: 'https://pbs/photo.jpg' }] },
    },
    meta: { next_token: 'NEXT' },
  };

  it('reads the timeline without replies or reposts, from `since`, and maps posts and counts', async () => {
    mockUserTimeline.mockResolvedValue(answer);
    const r = await new XProvider().listPosts('u1', 'a:b', since, 'CUR');
    expect(mockUserTimeline).toHaveBeenCalledWith('u1', expect.objectContaining({ exclude: ['replies', 'retweets'], start_time: since.toISOString(), max_results: 100, pagination_token: 'CUR' }));
    expect(r.posts[0]).toMatchObject({ platformPostId: '30', mediaType: 'image', thumbnail: 'https://pbs/photo.jpg', url: 'https://x.com/i/status/30', content: 'photo post' });
    expect(r.posts[0].metrics!.map((m) => [m.label, m.data[0].total])).toEqual([['Likes', '7'], ['Replies', '1'], ['Retweets', '2'], ['Impressions', '900'], ['Bookmarks', '3']]);
    expect(r.posts[1]).toMatchObject({ mediaType: 'text', thumbnail: undefined });
    expect(r.next).toBe('NEXT');
  });

  it('handles an empty answer', async () => {
    mockUserTimeline.mockResolvedValue({ data: {}, meta: {} });
    expect(await new XProvider().listPosts('u1', 'a:b', since)).toEqual({ posts: [], next: undefined });
  });

  it.each([
    [{ code: 429, message: 'too many' }, RateLimited],
    [{ code: 200, rateLimitError: true, message: 'limit' }, RateLimited],
    [{ code: 401, message: 'bad token' }, ListAuthError],
    [{ code: 403, message: 'not allowed' }, ListAuthError],
  ])('turns %j into a typed error', async (err, type) => {
    mockUserTimeline.mockRejectedValue(err);
    await expect(new XProvider().listPosts('u1', 'a:b', since)).rejects.toBeInstanceOf(type);
  });

  it('says so when X reads are switched off, instead of returning nothing', async () => {
    process.env.DISABLE_X_ANALYTICS = '1';
    await expect(new XProvider().listPosts('u1', 'a:b', since)).rejects.toThrow(ListAuthError);
    expect(mockUserTimeline).not.toHaveBeenCalled();
  });
});

describe('YouTube listPosts', () => {
  const items = [
    { contentDetails: { videoId: 'v3', videoPublishedAt: '2026-12-01T10:00:00Z' }, snippet: { title: 'New video', description: 'About it', thumbnails: { high: { url: 'https://i/v3.jpg' } } } },
    { contentDetails: { videoId: 'v2', videoPublishedAt: '2026-10-01T10:00:00Z' }, snippet: { title: 'Older', thumbnails: { medium: { url: 'https://i/v2.jpg' } } } },
    { contentDetails: { videoId: 'v1', videoPublishedAt: '2026-08-01T10:00:00Z' }, snippet: { title: 'Too old' } },
    { contentDetails: { videoId: 'vp' }, snippet: { title: 'Private video' } },
  ];

  it('reads the uploads playlist of the channel and attaches the counts', async () => {
    youtubeApi.playlistItems.list.mockResolvedValue({ data: { items, nextPageToken: 'TOK' } });
    youtubeApi.videos.list.mockResolvedValue({ data: { items: [{ id: 'v3', statistics: { viewCount: '1200', likeCount: '40', commentCount: '5' } }, { id: 'v2', statistics: {} }] } });
    const r = await new YoutubeProvider().listPosts('UCabc', 'tok', since);
    expect(youtubeApi.playlistItems.list).toHaveBeenCalledWith(expect.objectContaining({ playlistId: 'UUabc', maxResults: 50 }));
    expect(youtubeApi.videos.list).toHaveBeenCalledWith(expect.objectContaining({ id: ['v3', 'v2'] }));
    expect(r.posts.map((p) => p.platformPostId)).toEqual(['v3', 'v2']);
    expect(r.posts[0]).toMatchObject({ mediaType: 'video', url: 'https://www.youtube.com/watch?v=v3', content: 'New video\n\nAbout it', thumbnail: 'https://i/v3.jpg' });
    expect(r.posts[0].metrics!.map((m) => [m.label, m.data[0].total])).toEqual([['Views', '1200'], ['Likes', '40'], ['Comments', '5']]);
    expect(r.posts[1].metrics).toEqual([]);
    expect(r.next).toBe('TOK'); // the playlist is not in publish order, so a page with anything in range asks for the next one
  });

  it('asks for the next page while every video is in range', async () => {
    youtubeApi.playlistItems.list.mockResolvedValue({ data: { items: items.slice(0, 2), nextPageToken: 'TOK' } });
    youtubeApi.videos.list.mockResolvedValue({ data: { items: [] } });
    expect((await new YoutubeProvider().listPosts('UCabc', 'tok', since, 'PREV')).next).toBe('TOK');
    expect(youtubeApi.playlistItems.list).toHaveBeenCalledWith(expect.objectContaining({ pageToken: 'PREV' }));
  });

  it('does not ask for counts when nothing is in range, and ends the listing', async () => {
    youtubeApi.playlistItems.list.mockResolvedValue({ data: { items: [items[2]], nextPageToken: 'TOK' } });
    expect(await new YoutubeProvider().listPosts('UCabc', 'tok', since)).toEqual({ posts: [], next: undefined });
    expect(youtubeApi.videos.list).not.toHaveBeenCalled();
  });

  it('finds the uploads playlist when the channel id is not in the usual form', async () => {
    youtubeApi.channels.list.mockResolvedValue({ data: { items: [{ contentDetails: { relatedPlaylists: { uploads: 'PLuploads' } } }] } });
    youtubeApi.playlistItems.list.mockResolvedValue({ data: { items: [] } });
    await new YoutubeProvider().listPosts('other-id', 'tok', since);
    expect(youtubeApi.playlistItems.list).toHaveBeenCalledWith(expect.objectContaining({ playlistId: 'PLuploads' }));
  });

  it.each([
    [{ code: 403, errors: [{ reason: 'quotaExceeded' }], message: 'quota' }, RateLimited],
    [{ code: 429, message: 'slow' }, RateLimited],
    [{ code: 401, message: 'bad token' }, ListAuthError],
    [{ code: 403, errors: [{ reason: 'insufficientPermissions' }], message: 'no scope' }, ListAuthError],
    [{ code: 403, response: { data: { error: { errors: [{ reason: 'rateLimitExceeded' }] } } }, message: 'slow' }, RateLimited],
  ])('turns %j into a typed error', async (err, type) => {
    youtubeApi.playlistItems.list.mockRejectedValue(err);
    await expect(new YoutubeProvider().listPosts('UCabc', 'tok', since)).rejects.toBeInstanceOf(type);
  });
});

describe('Threads listPosts', () => {
  const data = [
    { id: '3', text: 'hello', timestamp: '2026-12-01T10:00:00+0000', permalink: 'https://threads.net/@a/post/3', media_type: 'TEXT_POST' },
    { id: '2', text: 'pic', timestamp: '2026-11-01T10:00:00+0000', permalink: 'https://threads.net/@a/post/2', media_type: 'IMAGE', media_url: 'https://m/2.jpg' },
    { id: '9', text: 'not mine', timestamp: '2026-11-05T10:00:00+0000', media_type: 'REPOST_FACADE' },
    { id: '1', text: 'album', timestamp: '2026-10-01T10:00:00+0000', permalink: 'https://threads.net/@a/post/1', media_type: 'CAROUSEL_ALBUM', thumbnail_url: 'https://m/1.jpg' },
  ];

  it('lists the account threads since the date, leaves reposts out, and maps types', async () => {
    global.fetch = reply({ data, paging: { cursors: { after: 'AFTER' }, next: 'https://next' } }) as any;
    const r = await new ThreadsProvider().listPosts('u1', 'tok', since, 'PREV');
    const url = (global.fetch as jest.Mock).mock.calls[0][0] as string;
    expect(url).toContain('graph.threads.net/v1.0/u1/threads');
    expect(url).toContain(`since=${Math.floor(+since / 1000)}`);
    expect(url).toContain('after=PREV');
    expect(r.posts.map((p) => [p.platformPostId, p.mediaType])).toEqual([['3', 'text'], ['2', 'image'], ['1', 'carousel']]);
    expect(r.posts[0].publishedAt).toEqual(new Date('2026-12-01T10:00:00Z'));
    expect(r.posts[2].thumbnail).toBe('https://m/1.jpg');
    expect(r.next).toBe('AFTER');
  });

  it('ends when there is no next page', async () => {
    global.fetch = reply({ data: [data[0]] }) as any;
    expect((await new ThreadsProvider().listPosts('u1', 'tok', since)).next).toBeUndefined();
  });

  it.each([[{ error: { code: 4, message: 'limit' } }, 400, RateLimited], [{ error: { code: 190, message: 'expired' } }, 400, ListAuthError]])('turns %j into a typed error', async (body, status, type) => {
    global.fetch = reply(body, status) as any;
    await expect(new ThreadsProvider().listPosts('u1', 'tok', since)).rejects.toBeInstanceOf(type);
  });
});

describe('Pinterest listPosts', () => {
  const items = [
    { id: 'p3', created_at: '2026-12-01T10:00:00', title: 'Pin', description: 'About', media: { media_type: 'image', images: { '600x': { url: 'https://i/p3.jpg' } } } },
    { id: 'p2', created_at: '2026-10-01T10:00:00', title: 'Vid', media: { media_type: 'video', cover_image_url: 'https://i/p2.jpg' } },
    { id: 'p1', created_at: '2026-08-01T10:00:00', title: 'Old', media: { media_type: 'multiple_images' } },
  ];

  it('lists the pins in range with the bearer token and the bookmark', async () => {
    global.fetch = reply({ items, bookmark: 'BM' }) as any;
    const r = await new PinterestProvider().listPosts('me', 'tok', since, 'PREV');
    const [url, init] = (global.fetch as jest.Mock).mock.calls[0];
    expect(url).toContain('https://api.pinterest.com/v5/pins?page_size=100&bookmark=PREV');
    expect(init.headers).toEqual({ Authorization: 'Bearer tok' });
    expect(r.posts.map((p) => [p.platformPostId, p.mediaType])).toEqual([['p3', 'image'], ['p2', 'video']]);
    expect(r.posts[0]).toMatchObject({ url: 'https://www.pinterest.com/pin/p3/', content: 'Pin\n\nAbout', thumbnail: 'https://i/p3.jpg' });
    expect(r.posts[1].thumbnail).toBe('https://i/p2.jpg');
    expect(r.next).toBe('BM'); // a page with anything in range asks for the next one
  });

  it('ends the listing on a page with nothing in range', async () => {
    global.fetch = reply({ items: [items[2]], bookmark: 'BM' }) as any;
    expect(await new PinterestProvider().listPosts('me', 'tok', since)).toEqual({ posts: [], next: undefined });
  });

  it.each([[429, RateLimited], [401, ListAuthError]])('answers %i with a typed error', async (status, type) => {
    global.fetch = reply({ message: 'no' }, status) as any;
    await expect(new PinterestProvider().listPosts('me', 'tok', since)).rejects.toBeInstanceOf(type);
  });
});

describe('sync intervals', () => {
  it('are set per provider in its own file', () => {
    expect([new LinkedinPageProvider().syncIntervalMinutes, new XProvider().syncIntervalMinutes, new YoutubeProvider().syncIntervalMinutes, new ThreadsProvider().syncIntervalMinutes, new PinterestProvider().syncIntervalMinutes]).toEqual([360, 1440, 360, 60, 360]);
  });
});
