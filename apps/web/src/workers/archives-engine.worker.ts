import { OpfsScratchManager } from '@purna/core';
import { createArchivesEngineApi } from '@purna/core/domains/archives';
import { expose } from 'comlink';

expose(createArchivesEngineApi(new OpfsScratchManager()));
