import { OpfsScratchManager } from '@purna/core';
import { createAiEngineApi } from '@purna/core/domains/ai';
import { expose } from 'comlink';

expose(createAiEngineApi(new OpfsScratchManager()));
