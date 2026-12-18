import { Injectable } from '@nestjs/common';
import { TemporalService } from 'nestjs-temporal-core';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';

const DEFAULT_DAYS = 90;
const MAX_DAYS = 365;

/** How many days of a new channel's posts to pull. EXTERNAL_SYNC_BACKFILL_DAYS, default 90, between 1 and 365. */
export const backfillDays = (
  value = process.env.EXTERNAL_SYNC_BACKFILL_DAYS
) => {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n > 0 ? Math.min(n, MAX_DAYS) : DEFAULT_DAYS;
};

/** The providers the sync is switched on for. EXTERNAL_SYNC_PROVIDERS=instagram,facebook; empty means off for all. */
export const enabledProviders = (value = process.env.EXTERNAL_SYNC_PROVIDERS) =>
  (value || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

export const syncEnabledFor = (
  identifier: string,
  value = process.env.EXTERNAL_SYNC_PROVIDERS
) => enabledProviders(value).includes(identifier);

/** How long to wait between two checks for new posts: the provider's own interval (60 minutes when it gives none), or EXTERNAL_SYNC_INTERVAL_MINUTES for every provider (for testing). Never under 30 seconds. */
export const syncIntervalMs = (
  provider: { syncIntervalMinutes?: number },
  value = process.env.EXTERNAL_SYNC_INTERVAL_MINUTES
) => {
  const override = Number(value);
  const minutes =
    Number.isFinite(override) && override > 0
      ? override
      : provider.syncIntervalMinutes ?? 60;
  return Math.max(30_000, Math.round(minutes * 60_000));
};

@Injectable()
export class ExternalSyncService {
  constructor(
    private _temporalService: TemporalService,
    private _integrationManager: IntegrationManager
  ) {}

  /**
   * Starts the sync of a channel: its first pull of older posts, then a check for new ones every interval. One workflow per channel,
   * so a second start (a reconnect, the hourly check for missing ones) joins the running one. Does nothing when the provider is off or
   * cannot list posts. Never throws.
   */
  async startSync(
    organizationId: string,
    integrationId: string,
    providerIdentifier: string,
    options: { days?: number; delayMs?: number } = {}
  ) {
    try {
      if (!syncEnabledFor(providerIdentifier)) return false;
      if (
        !this._integrationManager.getSocialIntegration(providerIdentifier)
          ?.listPosts
      )
        return false;
      await this._temporalService.client
        ?.getRawClient()
        ?.workflow.start('externalSyncWorkflowV1', {
          workflowId: `external-sync-${integrationId}`,
          taskQueue: 'main',
          args: [
            {
              organizationId,
              integrationId,
              days: options.days ?? backfillDays(),
              delayMs: options.delayMs ?? 0,
            },
          ],
          workflowIdConflictPolicy: 'USE_EXISTING',
        });
      return true;
    } catch (err) {
      console.log('external sync could not start', integrationId, err);
      return false;
    }
  }
}
