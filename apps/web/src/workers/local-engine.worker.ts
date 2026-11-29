import { createDevTextEngineApi } from '@purna/core/domains/dev-text';
import { OpfsScratchManager } from '@purna/core';
import { expose } from 'comlink';

const scratch = new OpfsScratchManager();
void scratch.sweepStaleJobs().catch(() => {
  // Ignore startup sweep errors in restricted contexts
});

expose(createDevTextEngineApi(scratch));
