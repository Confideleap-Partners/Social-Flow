import { AnalyticsData } from '@gitroom/nestjs-libraries/integrations/social/social.integrations.interface';

/* Posts a channel already has on its platform, listed so they can be synced next to the ones Postiz published. */

export interface ExternalPostItem {
  platformPostId: string;
  /** Other IDs the same post may have been saved under in Post.releaseId. */
  altIds?: string[];
  url?: string;
  content: string;
  mediaType?: 'image' | 'video' | 'carousel' | 'text' | 'link';
  thumbnail?: string;
  publishedAt: Date;
  /** Only what the listing returns for free; full metrics come from postAnalytics. */
  metrics?: AnalyticsData[];
}

export interface ListPostsResult {
  posts: ExternalPostItem[];
  /** Absent = no more pages (or the next page is older than `since`). */
  next?: string;
}

/** The platform asked us to slow down. The sync pauses the whole provider; it never touches the channel. */
export class RateLimited extends Error {}
/** The platform refused the token or the permission. The sync records it; it never flags the channel for reconnect. */
export class ListAuthError extends Error {}
