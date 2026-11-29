import { OpfsScratchManager } from '@purna/core';
import { createDocsEngineApi } from '@purna/core/domains/docs';
import { expose } from 'comlink';

expose(createDocsEngineApi(new OpfsScratchManager()));
