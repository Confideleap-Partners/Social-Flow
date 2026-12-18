import { Global, Injectable, Module, OnModuleInit } from '@nestjs/common';
import { TemporalService } from 'nestjs-temporal-core';

@Injectable()
export class InfiniteWorkflowRegister implements OnModuleInit {
  constructor(private _temporalService: TemporalService) {}

  async onModuleInit(): Promise<void> {
    if (!!process.env.RUN_CRON) {
      try {
        await this._temporalService.client
          ?.getRawClient()
          ?.workflow?.start('missingPostWorkflow', {
            workflowId: 'missing-post-workflow',
            taskQueue: 'main',
          });
      } catch (err) {}

      // Keeps every channel's post sync running (see externalSyncReconcileWorkflow). Off unless a provider is switched on.
      if (process.env.EXTERNAL_SYNC_PROVIDERS) {
        try {
          await this._temporalService.client
            ?.getRawClient()
            ?.workflow?.start('externalSyncReconcileWorkflow', {
              workflowId: 'external-sync-reconcile',
              taskQueue: 'main',
            });
        } catch (err) {}
      }
    }
  }
}

@Global()
@Module({
  imports: [],
  controllers: [],
  providers: [InfiniteWorkflowRegister],
  get exports() {
    return this.providers;
  },
})
export class InfiniteWorkflowRegisterModule {}
