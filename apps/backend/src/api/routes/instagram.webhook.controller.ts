import {
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpException,
  Post,
  Query,
  RawBodyRequest,
  Req,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { createHmac } from 'crypto';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import {
  parseCommentEvents,
  verifyMetaSignature,
} from '@gitroom/nestjs-libraries/integrations/social/instagram.webhook';
import { traceHeaders } from '@gitroom/nestjs-libraries/trace/trace';

// Meta calls this for new comments; each one is passed on to SocialFlow, signed
// like the global publish webhook. A failed pass-on answers 502 so Meta redelivers
// (it retries for 36h); SocialFlow ignores comments it already has.
@ApiTags('Instagram Webhook')
@Controller('/webhooks-instagram')
export class InstagramWebhookController {
  constructor(private _integrationService: IntegrationService) {}

  @Get('/')
  verify(@Query() query: Record<string, string>) {
    const token = process.env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN;
    if (!token || query['hub.verify_token'] !== token) {
      throw new HttpException('Forbidden', 403);
    }
    return query['hub.challenge'];
  }

  @Post('/')
  @HttpCode(200)
  async receive(
    @Req() req: RawBodyRequest<Request>,
    @Headers('x-hub-signature-256') signature: string
  ) {
    // Standalone Instagram is signed with its own secret, Pages with the Facebook app's.
    const appSecrets = [
      process.env.INSTAGRAM_APP_SECRET,
      process.env.FACEBOOK_APP_SECRET,
    ].filter(Boolean) as string[];
    const rawBody = req.rawBody;
    if (
      !rawBody ||
      !appSecrets.some((s) => verifyMetaSignature(rawBody, signature, s))
    ) {
      console.warn(
        `[instagram-webhook] rejected: ${
          appSecrets.length
            ? 'signature matches neither INSTAGRAM_APP_SECRET nor FACEBOOK_APP_SECRET'
            : 'no Meta app secret is set'
        }`
      );
      throw new HttpException('Invalid signature', 401);
    }

    const url = process.env.SOCIALFLOW_INSTAGRAM_WEBHOOK_URL;
    const secret = process.env.SOCIALFLOW_WEBHOOK_SECRET;
    if (!url || !secret) {
      console.warn(
        '[instagram-webhook] dropped: SOCIALFLOW_INSTAGRAM_WEBHOOK_URL or SOCIALFLOW_WEBHOOK_SECRET is not set'
      );
      return { received: true };
    }

    const payload = JSON.parse(rawBody.toString('utf8'));
    const events = parseCommentEvents(payload);
    // Ids and field names only: no comment text or usernames in the logs.
    console.log(
      `[instagram-webhook] received ${
        events.length
      } comment(s) by others; accounts=${(payload?.entry || []).map(
        (e: any) => e?.id
      )} fields=${(payload?.entry || []).flatMap((e: any) =>
        (e?.changes || [])
          .map((c: any) => c?.field)
          .concat(e?.messaging ? ['messaging'] : [])
      )}`
    );

    for (const event of events) {
      const integrations = (
        await Promise.all(
          event.providers.map((provider) =>
            this._integrationService.getActiveByInternalId(
              provider,
              event.accountId
            )
          )
        )
      ).flat();
      if (!integrations.length) {
        console.warn(
          `[instagram-webhook] no active channel for account ${event.accountId}`
        );
      }
      for (const integration of integrations) {
        const body = JSON.stringify({
          postizOrgId: integration.organizationId,
          integrationId: integration.id,
          comment: event,
        });
        const ts = Math.floor(Date.now() / 1000);
        const v1 = createHmac('sha256', secret)
          .update(`${ts},${body}`)
          .digest('hex');
        const response = await fetch(url, {
          method: 'POST',
          headers: {
            ...traceHeaders(),
            'Content-Type': 'application/json',
            'X-SocialFlow-Signature': `t=${ts},v1=${v1}`,
          },
          body,
          signal: AbortSignal.timeout(10_000),
        }).catch(() => null);
        if (!response?.ok) {
          console.error(
            `[instagram-webhook] delivery failed for comment ${event.commentId}: HTTP ${response?.status}`
          );
          throw new HttpException('Delivery failed', 502);
        }
        console.log(
          `[instagram-webhook] comment ${event.commentId} on media ${event.mediaId} passed to SocialFlow`
        );
      }
    }
    return { received: true };
  }
}
