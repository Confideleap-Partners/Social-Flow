import { InstagramProvider } from './instagram.provider';
import { FacebookProvider } from './facebook.provider';
import { InstagramStandaloneProvider } from './instagram.standalone.provider';
import { ListAuthError, RateLimited } from '../external-posts';

const reply = (body: unknown, status = 200) =>
  jest.fn().mockResolvedValue({ status, json: async () => body });
const since = new Date('2026-09-15T00:00:00Z');

afterEach(() => jest.restoreAllMocks());

describe('Instagram listPosts', () => {
  const page = {
    data: [
      {
        id: '3',
        caption: 'new',
        media_type: 'IMAGE',
        permalink: 'https://instagram.com/p/3',
        media_url: 'u3',
        timestamp: '2026-12-01T10:00:00+0000',
        like_count: 5,
        comments_count: 2,
      },
      {
        id: '2',
        media_type: 'CAROUSEL_ALBUM',
        permalink: 'https://instagram.com/p/2',
        media_url: 'u2',
        timestamp: '2026-10-01T10:00:00+0000',
      },
      {
        id: '1',
        caption: 'old',
        media_type: 'VIDEO',
        permalink: 'https://instagram.com/p/1',
        thumbnail_url: 't1',
        timestamp: '2026-08-01T10:00:00+0000',
      },
    ],
    paging: { cursors: { after: 'CUR' }, next: 'https://next' },
  };

  it('maps posts and stops at the first one older than `since`', async () => {
    global.fetch = reply(page) as any;
    const r = await new InstagramProvider().listPosts(
      'ig1',
      'tok___user',
      since
    );
    expect(r.posts.map((p) => p.platformPostId)).toEqual(['3', '2']);
    expect(r.posts[0]).toMatchObject({
      content: 'new',
      mediaType: 'image',
      url: 'https://instagram.com/p/3',
      publishedAt: new Date('2026-12-01T10:00:00Z'),
    });
    expect(r.posts[1].mediaType).toBe('carousel');
    expect(r.next).toBeUndefined(); // an older post was on the page, so the next page is older too
    expect((global.fetch as jest.Mock).mock.calls[0][0]).toMatch(
      /access_token=tok$/
    );
  });

  it('asks for the next page while every post is still in range', async () => {
    global.fetch = reply({ ...page, data: page.data.slice(0, 2) }) as any;
    expect(
      (await new InstagramProvider().listPosts('ig1', 'tok', since)).next
    ).toBe('CUR');
  });

  it('standalone uses the instagram host', async () => {
    global.fetch = reply({ data: [] }) as any;
    await new InstagramStandaloneProvider().listPosts('ig1', 'tok', since);
    expect((global.fetch as jest.Mock).mock.calls[0][0]).toContain(
      'https://graph.instagram.com/'
    );
  });

  it.each([
    [{ error: { code: 4, message: 'limit' } }, 400, RateLimited],
    [{}, 429, RateLimited],
    [{ error: { code: 190, message: 'expired' } }, 400, ListAuthError],
    [{ error: { code: 10, message: 'permission' } }, 403, ListAuthError],
  ])(
    'throws a typed error instead of an empty list (%j, %i)',
    async (body, status, type) => {
      global.fetch = reply(body, status) as any;
      await expect(
        new InstagramProvider().listPosts('ig1', 'tok', since)
      ).rejects.toBeInstanceOf(type);
    }
  );

  it('throws on other failures', async () => {
    global.fetch = reply({ error: { code: 1, message: 'boom' } }, 500) as any;
    const e = await new InstagramProvider()
      .listPosts('ig1', 'tok', since)
      .catch((x) => x);
    expect(e).toBeInstanceOf(Error);
    expect(e).not.toBeInstanceOf(RateLimited);
  });
});

describe('Facebook listPosts', () => {
  it('returns the ids a Reel or photo may be saved under', async () => {
    global.fetch = reply({
      data: [
        {
          id: '99_555',
          message: 'reel',
          created_time: '2026-12-02T08:00:00+0000',
          permalink_url: 'https://fb/555',
          attachments: {
            data: [{ media_type: 'video', target: { id: '777' } }],
          },
        },
        {
          id: '99_556',
          created_time: '2026-12-01T08:00:00+0000',
          permalink_url: 'https://fb/556',
        },
      ],
      paging: { cursors: { after: 'C2' }, next: 'https://next' },
    }) as any;
    const r = await new FacebookProvider().listPosts('99', 'tok', since);
    expect(r.posts[0]).toMatchObject({
      platformPostId: '99_555',
      mediaType: 'video',
      content: 'reel',
    });
    expect(r.posts[0].altIds).toEqual(expect.arrayContaining(['777', '555']));
    expect(r.posts[1].mediaType).toBe('text');
    expect(r.next).toBe('C2');
    expect((global.fetch as jest.Mock).mock.calls[0][0]).toContain(
      `since=${Math.floor(+since / 1000)}`
    );
  });
});
