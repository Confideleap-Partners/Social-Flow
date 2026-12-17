import { proxyActivities } from '@temporalio/workflow';
import type { ExternalSyncActivity, BackfillArgs } from '@gitroom/orchestrator/activities/external-sync.activity';

// Its own queue with a small worker limit, so reading history never competes with publishing for the platform's quota.
// No heartbeatTimeout: heartbeats proved unreliable here (see post.workflow). The activity is safe to repeat instead.
const { backfill } = proxyActivities<ExternalSyncActivity>({
  startToCloseTimeout: '15 minute',
  taskQueue: 'sync',
  retry: {
    maximumAttempts: 5,
    initialInterval: '5 minutes',
    backoffCoefficient: 3,
    maximumInterval: '6 hours',
  },
});

export async function externalBackfillWorkflow(args: BackfillArgs) {
  return backfill(args);
}
