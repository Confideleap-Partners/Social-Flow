import { ExternalPostsService } from '@gitroom/nestjs-libraries/database/prisma/external-posts/external-posts.service';
import { GetExternalPostsDto } from '@gitroom/nestjs-libraries/dtos/external-posts/get.external.posts.dto';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpException,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
  UploadedFile,
  UseGuards,
  UseInterceptors,
  UsePipes,
} from '@nestjs/common';
import {
  CustomFileValidationPipe,
  getMaxSize,
} from '@gitroom/nestjs-libraries/upload/custom.upload.validation';
import { ApiTags } from '@nestjs/swagger';
import { GetOrgFromRequest } from '@gitroom/nestjs-libraries/user/org.from.request';
import { Organization } from '@prisma/client';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { CheckPolicies } from '@gitroom/backend/services/auth/permissions/permissions.ability';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { CreateTagDto } from '@gitroom/nestjs-libraries/dtos/posts/create.tag.dto';
import { SaveMediaInformationDto } from '@gitroom/nestjs-libraries/dtos/media/save.media.information.dto';
import { SetsService } from '@gitroom/nestjs-libraries/database/prisma/sets/sets.service';
import { SetsDto } from '@gitroom/nestjs-libraries/dtos/sets/sets.dto';
import { FileInterceptor } from '@nestjs/platform-express';
import { UploadFactory } from '@gitroom/nestjs-libraries/upload/upload.factory';
import { MediaService } from '@gitroom/nestjs-libraries/database/prisma/media/media.service';
import { GetPostsDto } from '@gitroom/nestjs-libraries/dtos/posts/get.posts.dto';
import { ChangePostStatusDto } from '@gitroom/nestjs-libraries/dtos/posts/change.post.status.dto';
import { UpdatePostSettingsDto } from '@gitroom/nestjs-libraries/dtos/posts/update.post.settings.dto';
import {
  AuthorizationActions,
  Sections,
} from '@gitroom/backend/services/auth/permissions/permission.exception.class';
import { VideoDto } from '@gitroom/nestjs-libraries/dtos/videos/video.dto';
import { VideoFunctionDto } from '@gitroom/nestjs-libraries/dtos/videos/video.function.dto';
import { UploadDto } from '@gitroom/nestjs-libraries/dtos/media/upload.dto';
import { NotificationService } from '@gitroom/nestjs-libraries/database/prisma/notifications/notification.service';
import { GetNotificationsDto } from '@gitroom/nestjs-libraries/dtos/notifications/get.notifications.dto';
import { Readable } from 'stream';
import { ssrfSafeDispatcher } from '@gitroom/nestjs-libraries/dtos/webhooks/ssrf.safe.dispatcher';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { fileTypeFromBuffer } = require('file-type');

const PUBLIC_API_ALLOWED_MIME = new Set<string>([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/bmp',
  'image/tiff',
  'video/mp4',
]);
import * as Sentry from '@sentry/nestjs';
import {
  isDmProvider,
  metaDm,
} from '@gitroom/nestjs-libraries/integrations/social/meta.dm';
import {
  isPolledProvider,
  polledDm,
} from '@gitroom/nestjs-libraries/integrations/social/polled.dm';
import {
  isXDmInbox,
  xDmInbox,
} from '@gitroom/nestjs-libraries/integrations/social/x.dm.inbox';
import { DmSendDto } from '@gitroom/nestjs-libraries/dtos/integrations/dm.send.dto';
import { InstagramReplyDto } from '@gitroom/nestjs-libraries/dtos/integrations/instagram.reply.dto';
import {
  socialIntegrationList,
  IntegrationManager,
} from '@gitroom/nestjs-libraries/integrations/integration.manager';
import { getValidationSchemas } from '@gitroom/nestjs-libraries/chat/validation.schemas.helper';
import { RefreshIntegrationService } from '@gitroom/nestjs-libraries/integrations/refresh.integration.service';
import { RefreshToken } from '@gitroom/nestjs-libraries/integrations/social.abstract';
import { PostValidationException } from '@gitroom/backend/api/routes/posts.validation.exception';
import { UsersService } from '@gitroom/nestjs-libraries/database/prisma/users/users.service';
import { SuperAdminGuard } from '@gitroom/backend/services/auth/super.admin.guard';
import { timer } from '@gitroom/helpers/utils/timer';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';

@ApiTags('Public API')
@Controller('/public/v1')
export class PublicIntegrationsController {
  /** Prisma stores post settings as a JSON string — parse defensively. */
  private parsePostSettings(settings: unknown): Record<string, unknown> | undefined {
    if (typeof settings !== 'string' || !settings.trim()) return undefined;
    try {
      const parsed: unknown = JSON.parse(settings);
      return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : undefined;
    } catch {
      return undefined;
    }
  }

  private storage = UploadFactory.createStorage();

  constructor(
    private _integrationService: IntegrationService,
    private _postsService: PostsService,
    private _mediaService: MediaService,
    private _setsService: SetsService,
    private _notificationService: NotificationService,
    private _integrationManager: IntegrationManager,
    private _refreshIntegrationService: RefreshIntegrationService,
    private _usersService: UsersService,
    private _externalPostsService: ExternalPostsService
  ) {}

  @Post('/upload')
  @UseInterceptors(FileInterceptor('file'))
  @UsePipes(new CustomFileValidationPipe())
  async uploadSimple(
    @GetOrgFromRequest() org: Organization,
    @UploadedFile('file') file: Express.Multer.File
  ) {
    Sentry.metrics.count('public_api-request', 1);
    if (!file) {
      throw new HttpException({ msg: 'No file provided' }, 400);
    }

    const getFile = await this.storage.uploadFile(file);
    return this._mediaService.saveFile(
      org.id,
      getFile.originalname,
      getFile.path
    );
  }

  @Post('/upload-from-url')
  async uploadsFromUrl(
    @GetOrgFromRequest() org: Organization,
    @Body() body: UploadDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    let response: globalThis.Response;
    try {
      response = await fetch(body.url, {
        // @ts-ignore — undici option, not in lib.dom fetch types
        dispatcher: ssrfSafeDispatcher,
      });
    } catch {
      // Network-level failure (DNS, connection refused, SSRF block, etc.) —
      // fetch rejects rather than returning a non-ok response.
      throw new HttpException({ msg: 'Failed to fetch URL' }, 400);
    }
    if (!response.ok) {
      throw new HttpException({ msg: 'Failed to fetch URL' }, 400);
    }

    // Guard against OOM: bail out before buffering the whole body into memory.
    // Content-Length may be absent or wrong, so we re-check the real size after
    // download too. The type isn't known yet (sniffed below), so the pre-check
    // uses the largest allowed cap (video).
    const maxDownloadSize = getMaxSize('video/mp4');
    const declaredSize = Number(response.headers.get('content-length'));
    if (declaredSize && declaredSize > maxDownloadSize) {
      throw new HttpException({ msg: 'File is too large.' }, 400);
    }

    const buffer = Buffer.from(await response.arrayBuffer());
    const detected = await fileTypeFromBuffer(buffer);
    if (!detected || !PUBLIC_API_ALLOWED_MIME.has(detected.mime)) {
      throw new HttpException({ msg: 'Unsupported file type.' }, 400);
    }

    if (buffer.length > getMaxSize(detected.mime)) {
      throw new HttpException({ msg: 'File is too large.' }, 400);
    }

    const mimetype = detected.mime;
    const ext = detected.ext;

    const getFile = await this.storage.uploadFile({
      buffer,
      mimetype,
      size: buffer.length,
      path: '',
      fieldname: '',
      destination: '',
      stream: new Readable(),
      filename: '',
      originalname: `upload.${ext}`,
      encoding: '',
    });

    return this._mediaService.saveFile(
      org.id,
      getFile.originalname,
      getFile.path
    );
  }

  @Get('/find-slot/:id')
  async findSlotIntegration(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id?: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return { date: await this._postsService.findFreeDateTime(org.id, id) };
  }

  @Get('/posts')
  async getPosts(
    @GetOrgFromRequest() org: Organization,
    @Query() query: GetPostsDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    const posts = await this._postsService.getPosts(org.id, query);
    return {
      posts,
      // comments,
    };
  }

  // Posts a channel already had on its platform (synced when it was connected), marked as made through Postiz or outside it.
  @Get('/external-posts')
  async getExternalPosts(
    @GetOrgFromRequest() org: Organization,
    @Query() query: GetExternalPostsDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._externalPostsService.getExternalPosts(org.id, query);
  }

  @Post('/posts')
  @CheckPolicies([AuthorizationActions.Create, Sections.POSTS_PER_MONTH])
  async createPost(
    @GetOrgFromRequest() org: Organization,
    @Body() rawBody: any
  ) {
    Sentry.metrics.count('public_api-request', 1);
    const body = await this._postsService.mapTypeToPost(
      rawBody,
      org.id,
      rawBody?.type === 'draft' || true
    );
    body.type = rawBody.type;

    if (
      process.env.RESTRICT_UPLOAD_DOMAINS &&
      body.posts.some((p) =>
        p.value.some((a) =>
          a.image.some(
            (i) => i.path.indexOf(process.env.RESTRICT_UPLOAD_DOMAINS) === -1
          )
        )
      )
    ) {
      throw new HttpException(
        {
          msg: `All media must be uploaded through our upload API route and contain the domain: ${process.env.RESTRICT_UPLOAD_DOMAINS}`,
        },
        400
      );
    }

    // Server-side validation — same rules as the dashboard, surfaced as a
    // readable 400 (see PostValidationExceptionFilter).
    const validation = await this._postsService.validatePosts(
      org.id,
      body.posts
    );

    const fail = (item: (typeof validation)[number], error: string) => {
      throw new PostValidationException({
        provider: item.identifier,
        name: item.name,
        error,
      });
    };

    for (const item of validation) {
      if (item.emptyContent) {
        fail(
          item,
          'Your post should have at least one character or one image.'
        );
      }
    }

    if (body.type !== 'draft') {
      for (const item of validation) {
        if (!item.valid) {
          fail(item, item.settingsError || 'Please fix your settings');
        }
        if (item.errors !== true) {
          fail(item, item.errors as string);
        }
        if (item.tooLong) {
          fail(item, 'post is too long, please fix it');
        }
      }
    }

    const allowedCreationMethods = ['CLI', 'API'] as const;
    const creationMethod = allowedCreationMethods.includes(
      rawBody.creationMethod
    )
      ? (rawBody.creationMethod as 'CLI' | 'API')
      : 'API';

    return this._postsService.createPost(org.id, body, creationMethod);
  }

  @Get('/posts/tags')
  async listTags(@GetOrgFromRequest() org: Organization) {
    Sentry.metrics.count('public_api-request', 1);
    return this._postsService.getTags(org.id);
  }

  @Post('/posts/tags')
  async createTag(
    @GetOrgFromRequest() org: Organization,
    @Body() body: CreateTagDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._postsService.createTag(org.id, body);
  }

  @Put('/posts/tags/:id')
  async editTag(
    @GetOrgFromRequest() org: Organization,
    @Body() body: CreateTagDto,
    @Param('id') id: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._postsService.editTag(id, org.id, body);
  }

  @Delete('/posts/tags/:id')
  async deleteTag(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._postsService.deleteTag(id, org.id);
  }

  @Get('/posts/sets')
  async listSets(@GetOrgFromRequest() org: Organization) {
    Sentry.metrics.count('public_api-request', 1);
    return this._setsService.getSets(org.id);
  }

  @Post('/posts/sets')
  async createSet(
    @GetOrgFromRequest() org: Organization,
    @Body() body: SetsDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._setsService.createSet(org.id, body);
  }

  @Delete('/posts/sets/:id')
  async deleteSet(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._setsService.deleteSet(org.id, id);
  }

  @Get('/media')
  async listMedia(
    @GetOrgFromRequest() org: Organization,
    @Query('page') page: number,
    @Query('search') search?: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._mediaService.getMedia(org.id, Math.max(1, Number(page) || 1), search);
  }

  @Post('/media/information')
  async updateMediaInformation(
    @GetOrgFromRequest() org: Organization,
    @Body() body: { mediaId: string; alt?: string; caption?: string }
  ) {
    Sentry.metrics.count('public_api-request', 1);
    if (!body?.mediaId) {
      throw new HttpException({ msg: 'mediaId is required' }, 400);
    }
    return this._mediaService.saveMediaInformation(org.id, {
      id: body.mediaId,
      alt: body.alt ?? '',
    } as SaveMediaInformationDto);
  }

  @Delete('/media/:id')
  async deleteMedia(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._mediaService.deleteMedia(org.id, id);
  }

  @Get('/posts/:id')
  async getPostById(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    const post = await this._postsService.getPost(org.id, id);
    if (!post?.posts?.length) {
      throw new HttpException({ msg: 'Post not found' }, 404);
    }
    return post;
  }

  // Comment-to-DM. The path says instagram for every platform.
  // SocialFlow decides what to send; this only holds the token.
  @Post('/integrations/:id/instagram/subscribe')
  subscribeInstagram(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    // Polled platforms have nothing to subscribe to.
    return this.commentDm(org.id, id, async (dm) =>
      'subscribe' in dm ? dm.subscribe() : undefined
    );
  }

  // New comments on one post, for platforms that send no webhook. Empty for the others.
  @Get('/integrations/:id/instagram/comments')
  async dmComments(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Query('mediaId') mediaId: string
  ) {
    let comments: unknown[] = [];
    await this.commentDm(org.id, id, async (dm) => {
      if ('comments' in dm && mediaId) comments = await dm.comments(mediaId);
    });
    return { comments };
  }

  @Post('/integrations/:id/instagram/private-reply')
  instagramPrivateReply(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: InstagramReplyDto
  ) {
    // Only the inbox switch yields a client without the reply calls.
    return this.commentDm(org.id, id, async (dm) => {
      if ('privateReply' in dm) {
        await dm.privateReply(body.commentId, body.message, body.commenterId);
      }
    });
  }

  @Post('/integrations/:id/instagram/comment-reply')
  instagramCommentReply(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: InstagramReplyDto
  ) {
    return this.commentDm(org.id, id, async (dm) => {
      if ('publicReply' in dm) {
        await dm.publicReply(body.commentId, body.message);
      }
    });
  }

  // Direct messages for the SocialFlow inbox. Read live, nothing is stored.
  @Get('/integrations/:id/conversations')
  async conversations(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    let conversations: unknown[] = [];
    await this.commentDm(org.id, id, async (dm) => {
      if ('conversations' in dm) conversations = await dm.conversations();
    }, true);
    return { conversations };
  }

  @Post('/integrations/:id/messages')
  sendMessage(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: DmSendDto
  ) {
    return this.commentDm(org.id, id, async (dm) => {
      if (!('send' in dm)) {
        throw Object.assign(new Error('This channel has no direct messages'), {
          status: 400,
        });
      }
      await dm.send(body.recipientId, body.message);
    }, true);
  }

  private async commentDm(
    orgId: string,
    id: string,
    call: (
      dm:
        | ReturnType<typeof metaDm>
        | ReturnType<typeof polledDm>
        | ReturnType<typeof xDmInbox>
    ) => Promise<unknown>,
    // The inbox reads X on its own switch, separate from comment automation.
    inbox = false
  ) {
    Sentry.metrics.count('public_api-request', 1);
    const integration = await this._integrationService.getIntegrationById(
      orgId,
      id
    );
    const providerIdentifier = integration?.providerIdentifier;
    const channel = integration && {
      internalId: integration.internalId,
      token: integration.token,
      profile: integration.profile,
    };
    const dm = !channel
      ? undefined
      : isDmProvider(providerIdentifier)
      ? metaDm({ ...channel, providerIdentifier })
      : inbox && isXDmInbox(providerIdentifier)
      ? xDmInbox(channel)
      : isPolledProvider(providerIdentifier)
      ? polledDm({ ...channel, providerIdentifier })
      : undefined;
    if (!dm) {
      throw new HttpException({ msg: 'This channel cannot auto-reply to comments' }, 404);
    }
    try {
      await call(dm);
    } catch (err: any) {
      throw new HttpException(
        { msg: err?.message || 'Platform request failed' },
        err?.status === 429 ? 429 : err?.status < 500 ? 422 : 502
      );
    }
    return { success: true };
  }

  // Pure proxy for the platform comments of a published post: the stored
  // releaseId (platform post id) is looked up and the provider integration
  // fetches the live comments. Nothing is persisted here.
  @Get('/posts/:id/comments')
  async getPostComments(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    const post = await this._postsService.getPost(org.id, id);
    const [root] = post?.posts || [];
    if (!root) {
      throw new HttpException({ msg: 'Post not found' }, 404);
    }

    const provider = this._integrationManager.getSocialIntegration(
      root.integration.providerIdentifier
    );

    if (!provider?.getComments) {
      throw new HttpException(
        { msg: 'Comments are not supported for this platform' },
        400
      );
    }

    if (!root.releaseId) {
      throw new HttpException(
        { msg: 'Comments are only available for published posts' },
        400
      );
    }

    try {
      return await provider.getComments(
        root.integration.token,
        root.releaseId,
        root.integration
      );
    } catch (err: any) {
      throw new HttpException(
        { msg: err?.message || 'Failed to fetch comments' },
        502
      );
    }
  }

  @Put('/posts/:id')
  async updatePost(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() rawBody: any
  ) {
    Sentry.metrics.count('public_api-request', 1);

    // Simplified body (content/integrations/media) is expanded into the native
    // posts payload from the existing group so every channel is updated in place.
    if (!rawBody?.posts) {
      const existing = await this._postsService.getPost(org.id, id);
      if (!existing?.posts?.length) {
        throw new HttpException({ msg: 'Post not found' }, 404);
      }
      rawBody = {
        type: rawBody?.type || 'schedule',
        date:
          rawBody?.date ||
          new Date(existing.posts[0].publishDate).toISOString(),
        shortLink: rawBody?.shortLink ?? false,
        tags: rawBody?.tags || [],
        posts: existing.posts.map((p) => ({
          integration: { id: p.integration?.id },
          // Preserve per-post settings (e.g. X's required who_can_reply_post).
          // Prisma stores settings as a JSON string — spreading a string
          // produces garbage keys, so parse before mapping.
          settings: this.parsePostSettings(p.settings),
          value: [
            {
              id: p.id,
              content: rawBody?.content ?? p.content ?? '',
              delay: p.delay ?? 0,
              image: rawBody?.media ?? p.image ?? [],
            },
          ],
        })),
      };
    }

    if (!rawBody.date) {
      const existing = await this._postsService
        .getPost(org.id, id)
        .catch(() => null);
      rawBody.date = existing?.posts?.[0]?.publishDate
        ? new Date(existing.posts[0].publishDate).toISOString()
        : new Date().toISOString();
    }

    const body = await this._postsService.mapTypeToPost(rawBody, org.id, true);
    body.type = rawBody.type || 'schedule';

    const validation = await this._postsService.validatePosts(
      org.id,
      body.posts
    );

    const fail = (item: (typeof validation)[number], error: string) => {
      throw new PostValidationException({
        provider: item.identifier,
        name: item.name,
        error,
      });
    };

    for (const item of validation) {
      if (item.emptyContent) {
        fail(
          item,
          'Your post should have at least one character or one image.'
        );
      }
    }

    for (const item of validation) {
      if (!item.valid) {
        fail(item, item.settingsError || 'Please fix your settings');
      }
      if (item.errors !== true) {
        fail(item, item.errors as string);
      }
      if (item.tooLong) {
        fail(item, 'post is too long, please fix it');
      }
    }

    return this._postsService.createPost(org.id, body, 'API');
  }

  @Delete('/posts/:id')
  async deletePost(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    const getPostById = await this._postsService.getPost(org.id, id);
    return this._postsService.deletePost(org.id, getPostById.group);
  }

  @Delete('/posts/group/:group')
  deletePostByGroup(
    @GetOrgFromRequest() org: Organization,
    @Param('group') group: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._postsService.deletePost(org.id, group);
  }

  @Get('/is-connected')
  async getActiveIntegrations(@GetOrgFromRequest() org: Organization) {
    Sentry.metrics.count('public_api-request', 1);
    return { connected: true };
  }

  @Get('/groups')
  async listGroups(@GetOrgFromRequest() org: Organization) {
    Sentry.metrics.count('public_api-request', 1);
    return (await this._integrationService.customers(org.id)).map(
      (customer) => ({
        id: customer.id,
        name: customer.name,
      })
    );
  }

  @Get('/integrations')
  async listIntegration(
    @GetOrgFromRequest() org: Organization,
    @Query('group') group?: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return (await this._integrationService.getIntegrationsList(org.id))
      .filter((integration) => !group || integration.customer?.id === group)
      .map((integration) => ({
        id: integration.id,
        name: integration.name,
        identifier: integration.providerIdentifier,
        picture: integration.picture,
        // disabled: switched off (by hand, or because a subscription shrank). refreshNeeded: the token could not be refreshed.
        disabled: integration.disabled,
        profile: integration.profile,
        customer: integration.customer
          ? {
              id: integration.customer.id,
              name: integration.customer.name,
            }
          : undefined,
        refreshNeeded: integration.refreshNeeded,
        inBetweenSteps: integration.inBetweenSteps,
        connectedAt: integration.createdAt,
        ...this._integrationService.getAccessInfo(integration),
        capabilities: this._integrationService.getCapabilities(
          integration.providerIdentifier
        ),
        // Whether the SocialFlow inbox may read this channel's direct messages.
        dmInbox:
          isDmProvider(integration.providerIdentifier) ||
          isXDmInbox(integration.providerIdentifier),
      }));
  }

  // Org-owned platform rules (char limit computed by the provider's own
  // maxLength logic + the org's additionalSettings). Consumed by SocialFlow's
  // AI context assembly so generations respect the real connected channel.
  @Get('/integrations/:id/settings')
  async integrationSettings(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    const settings = await this._integrationService.getIntegrationSettings(
      org.id,
      id
    );
    if (!settings) {
      throw new NotFoundException('Integration not found');
    }
    return settings;
  }

  @Get('/providers')
  providers() {
    Sentry.metrics.count('public_api-request', 1);
    return this._integrationService.getProviders();
  }

  @Get('/integrations/:id/followers')
  async integrationFollowers(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    const followers = await this._integrationService.getFollowers(org, id);
    if (followers === undefined) {
      throw new NotFoundException('Integration not found');
    }
    return { followers };
  }

  @Get('/social/:integration')
  @CheckPolicies([AuthorizationActions.Create, Sections.CHANNEL])
  async getIntegrationUrl(
    @Param('integration') integration: string,
    @Query('refresh') refresh: string,
    @GetOrgFromRequest() org: Organization
  ) {
    Sentry.metrics.count('public_api-request', 1);
    if (
      !this._integrationManager
        .getAllowedSocialsIntegrations()
        .includes(integration)
    ) {
      throw new HttpException({ msg: 'Integration not allowed' }, 400);
    }

    // A provider migrated via MIGRATE_PROVIDERS reconnects through its target
    // provider's OAuth: the callback lands on the target and the channel is
    // migrated in place (see migrateIntegration).
    const migrateTo = refresh
      ? this._integrationManager.getMigrationTarget(integration)
      : undefined;

    const integrationProvider = this._integrationManager.getSocialIntegration(
      migrateTo || integration
    );

    if (integrationProvider.externalUrl) {
      throw new HttpException(
        {
          msg: 'This integration requires an external URL and is not supported via the public API',
        },
        400
      );
    }

    try {
      const { codeVerifier, state, url } =
        await integrationProvider.generateAuthUrl();

      if (refresh) {
        await ioRedis.set(`refresh:${state}`, refresh, 'EX', 3600);
      }

      await ioRedis.set(`organization:${state}`, org.id, 'EX', 3600);
      await ioRedis.set(`login:${state}`, codeVerifier, 'EX', 3600);

      return { url };
    } catch (err) {
      throw new HttpException({ msg: 'Failed to generate auth URL' }, 500);
    }
  }

  @Get('/users')
  @UseGuards(SuperAdminGuard)
  async listUsers(
    @GetOrgFromRequest() org: Organization,
    @Query('name') name: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._usersService.getImpersonateUser(name);
  }

  @Get('/notifications')
  async getNotifications(
    @GetOrgFromRequest() org: Organization,
    @Query() query: GetNotificationsDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._notificationService.getNotificationsPaginated(
      org.id,
      query.page ?? 0
    );
  }

  @Post('/generate-video')
  generateVideo(
    @GetOrgFromRequest() org: Organization,
    @Body() body: VideoDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._mediaService.generateVideo(org, body);
  }

  @Post('/video/function')
  videoFunction(@Body() body: VideoFunctionDto) {
    Sentry.metrics.count('public_api-request', 1);
    return this._mediaService.videoFunction(
      body.identifier,
      body.functionName,
      body.params
    );
  }

  @Delete('/integrations/:id')
  async deleteChannel(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    const isTherePosts = await this._integrationService.getPostsForChannel(
      org.id,
      id
    );
    if (isTherePosts.length) {
      for (const post of isTherePosts) {
        this._postsService.deletePost(org.id, post.group).catch(() => {});
      }
    }

    return this._integrationService.deleteChannel(org.id, id);
  }

  @Get('/integration-settings/:id')
  async getIntegrationSettings(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    const loadIntegration = await this._integrationService.getIntegrationById(
      org.id,
      id
    );

    if (!loadIntegration) {
      throw new HttpException({ msg: 'Integration not found' }, 404);
    }

    const verified =
      JSON.parse(loadIntegration.additionalSettings || '[]')?.find(
        (p: any) => p?.title === 'Verified'
      )?.value || false;

    const integration = socialIntegrationList.find(
      (p) => p.identifier === loadIntegration.providerIdentifier
    )!;

    if (!integration) {
      return {
        output: { rules: '', maxLength: 0, settings: {}, tools: [] as any[] },
      };
    }

    const maxLength = integration.maxLength(verified);
    const schemas = !integration.dto
      ? false
      : getValidationSchemas()[integration.dto.name];
    const tools = this._integrationManager.getAllTools();
    const rules = this._integrationManager.getAllRulesDescription();

    return {
      output: {
        rules: rules[integration.identifier],
        maxLength,
        settings: !schemas ? 'No additional settings required' : schemas,
        tools: tools[integration.identifier],
      },
    };
  }

  @Get('/posts/:id/missing')
  async getMissingContent(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._postsService.getMissingContent(org.id, id);
  }

  @Put('/posts/:id/settings')
  async updatePostSettings(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: UpdatePostSettingsDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._postsService.updatePostSettings(
      org.id,
      id,
      body.settings,
      'API'
    );
  }

  @Put('/posts/:id/status')
  async changePostStatus(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: ChangePostStatusDto
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._postsService.changePostStatus(org.id, id, body.status);
  }

  @Put('/posts/:id/release-id')
  async updateReleaseId(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body('releaseId') releaseId: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._postsService.updateReleaseId(org.id, id, releaseId);
  }

  @Get('/analytics/:integration')
  async getAnalytics(
    @GetOrgFromRequest() org: Organization,
    @Param('integration') integration: string,
    @Query('date') date: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._integrationService.checkAnalytics(org, integration, date);
  }

  @Get('/analytics/post/:postId')
  async getPostAnalytics(
    @GetOrgFromRequest() org: Organization,
    @Param('postId') postId: string,
    @Query('date') date: string
  ) {
    Sentry.metrics.count('public_api-request', 1);
    return this._postsService.checkPostAnalytics(org.id, postId, +date);
  }

  @Post('/integration-trigger/:id')
  async triggerIntegrationTool(
    @GetOrgFromRequest() org: Organization,
    @Param('id') id: string,
    @Body() body: { methodName: string; data: Record<string, string> }
  ) {
    Sentry.metrics.count('public_api-request', 1);
    const getIntegration = await this._integrationService.getIntegrationById(
      org.id,
      id
    );

    if (!getIntegration) {
      throw new HttpException({ msg: 'Integration not found' }, 404);
    }

    const integrationProvider = socialIntegrationList.find(
      (p) => p.identifier === getIntegration.providerIdentifier
    )!;

    if (!integrationProvider) {
      throw new HttpException({ msg: 'Integration provider not found' }, 404);
    }

    const tools = this._integrationManager.getAllTools();
    if (
      // @ts-ignore
      !tools[integrationProvider.identifier]?.some(
        (p: any) => p.methodName === body.methodName
      ) ||
      // @ts-ignore
      !integrationProvider[body.methodName]
    ) {
      throw new HttpException({ msg: 'Tool not found' }, 404);
    }

    while (true) {
      try {
        // @ts-ignore
        const result = await integrationProvider[body.methodName](
          getIntegration.token,
          body.data || {},
          getIntegration.internalId,
          getIntegration
        );

        return { output: result };
      } catch (err) {
        if (err instanceof RefreshToken) {
          const data = await this._refreshIntegrationService.refresh(
            getIntegration
          );

          if (!data) {
            await this._integrationService.disconnectChannel(
              org.id,
              getIntegration
            );
            throw new HttpException(
              { msg: 'Channel disconnected due to expired token' },
              401
            );
          }

          const { accessToken } = data;

          if (accessToken) {
            getIntegration.token = accessToken;

            if (integrationProvider.refreshWait) {
              await timer(10000);
            }

            continue;
          }
        }
        throw new HttpException({ msg: 'Unexpected error' }, 500);
      }
    }
  }
}
