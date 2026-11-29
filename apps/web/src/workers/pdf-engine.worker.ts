import { OpfsScratchManager } from '@purna/core';
import { createPdfEngineApi } from '@purna/core/domains/pdf';
import { expose } from 'comlink';

expose(createPdfEngineApi(new OpfsScratchManager()));
