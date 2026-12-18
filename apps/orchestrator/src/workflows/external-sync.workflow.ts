import {
  condition,
  continueAsNew,
  defineSignal,
  proxyActivities,
  setHandler,
} from '@temporalio/workflow';
import type {
  ExternalSyncActivity,
  SyncArgs,
} from '@gitroom/orchestrator/activities/external-sync.activity';

// Reads of a channel's posts run on their own small queue, so they never compete with publishing for the platform's quota.
// No heartbeatTimeout (see post.workflow): the activity is safe to repeat instead.
const { syncChannel } = proxyActivities<ExternalSyncActivity>({
  startToCloseTimeout: '15 minute',
  taskQueue: 'sync',
  retry: {
    maximumAttempts: 3,
    initialInterval: '1 minute',
    backoffCoefficient: 3,
  },
});

/** Checks the channel now instead of waiting for the next interval (`tctl workflow signal -w external-sync-<id> -n syncNow`). */
export const syncNowSignal = defineSignal('syncNow');

// Starts a fresh history after this many checks, so a channel that lives for months does not grow one.
const CHECKS_PER_RUN = 200;

/** One channel: the first pull of its older posts, then a check for new ones every interval, until the channel is gone or cannot be read. */
export async function externalSyncWorkflowV1(
  args: SyncArgs & { delayMs?: number }
) {
  let nudged = false;
  setHandler(syncNowSignal, () => {
    nudged = true;
  });
  if (args.delayMs) await condition(() => nudged, args.delayMs);

  for (let check = 0; check < CHECKS_PER_RUN; check++) {
    nudged = false;
    const result = await syncChannel({
      organizationId: args.organizationId,
      integrationId: args.integrationId,
      days: args.days,
    });
    if (result.status === 'stop') return result;
    await condition(() => nudged, result.sleepMs);
  }
  return continueAsNew<typeof externalSyncWorkflowV1>({ ...args, delayMs: 0 });
}
