import { Injectable } from '@nestjs/common';
import { TemporalService } from 'nestjs-temporal-core';
import { IntegrationManager } from '@gitroom/nestjs-libraries/integrations/integration.manager';

const DEFAULT_DAYS = 90;
const MAX_DAYS = 365;

/** How many days of a new channel's posts to pull. EXTERNAL_SYNC_BACKFILL_DAYS, default 90, between 1 and 365. */
export const backfillDays = (value = process.env.EXTERNAL_SYNC_BACKFILL_DAYS) => {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n > 0 ? Math.min(n, MAX_DAYS) : DEFAULT_DAYS;
};

/** The providers the sync is switched on for. EXTERNAL_SYNC_PROVIDERS=instagram,facebook; empty means off for all. */
export const syncEnabledFor = (identifier: string, value = process.env.EXTERNAL_SYNC_PROVIDERS) =>
  (value || '').split(',').map((s) => s.trim()).filter(Boolean).includes(identifier);

@Injectable()
export class ExternalSyncService {
  constructor(private _temporalService: TemporalService, private _integrationManager: IntegrationManager) {}

  /** Starts the one-off backfill for a channel. Does nothing when the provider is off or cannot list posts. Never throws. */
  async startBackfill(organizationId: string, integrationId: string, providerIdentifier: string, days = backfillDays()) {
    try {
      if (!syncEnabledFor(providerIdentifier)) return false;
      if (!this._integrationManager.getSocialIntegration(providerIdentifier)?.listPosts) return false;
      await this._temporalService.client?.getRawClient()?.workflow.start('externalBackfillWorkflow', {
        workflowId: `external-backfill-${integrationId}`,
        taskQueue: 'main',
        args: [{ organizationId, integrationId, days }],
        // A second connect event while it runs joins the running one.
        workflowIdConflictPolicy: 'USE_EXISTING',
      });
      return true;
    } catch (err) {
      console.log('external backfill could not start', integrationId, err);
      return false;
    }
  }
}
