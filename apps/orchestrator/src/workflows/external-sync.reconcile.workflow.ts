import { continueAsNew, proxyActivities, sleep } from '@temporalio/workflow';
import type { ExternalSyncActivity } from '@gitroom/orchestrator/activities/external-sync.activity';

// Runs on the default queue on purpose: it only starts workflows, it does not read from a platform (those reads run on `sync`).
const { startMissingSyncs } = proxyActivities<ExternalSyncActivity>({
  startToCloseTimeout: '10 minute',
  retry: {
    maximumAttempts: 3,
    backoffCoefficient: 1,
    initialInterval: '2 minutes',
  },
});

/** Every hour, makes sure each channel that should be synced has its workflow: channels connected before this existed, and lost starts. */
export async function externalSyncReconcileWorkflow() {
  for (let i = 0; i < 24; i++) {
    await startMissingSyncs();
    await sleep('1 hour');
  }
  return continueAsNew<typeof externalSyncReconcileWorkflow>();
}
