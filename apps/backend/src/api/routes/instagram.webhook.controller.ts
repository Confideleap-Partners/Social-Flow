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
    const appSecret = process.env.INSTAGRAM_APP_SECRET;
    if (
      !appSecret ||
      !req.rawBody ||
      !verifyMetaSignature(req.rawBody, signature, appSecret)
    ) {
      throw new HttpException('Invalid signature', 401);
    }

    const url = process.env.SOCIALFLOW_INSTAGRAM_WEBHOOK_URL;
    const secret = process.env.SOCIALFLOW_WEBHOOK_SECRET;
    if (!url || !secret) {
      return { received: true };
    }

    for (const event of parseCommentEvents(
      JSON.parse(req.rawBody.toString('utf8'))
    )) {
      const integrations =
        await this._integrationService.getActiveByInternalId(
          'instagram-standalone',
          event.accountId
        );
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
      }
    }
    return { received: true };
  }
}
