import { OpfsScratchManager } from '@purna/core';
import { createMediaEngineApi } from '@purna/core/domains/media';
import { expose } from 'comlink';

expose(createMediaEngineApi(new OpfsScratchManager()));
