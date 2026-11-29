import { OpfsScratchManager } from '@purna/core';
import { createEbooksEngineApi } from '@purna/core/domains/ebooks';
import { expose } from 'comlink';

expose(createEbooksEngineApi(new OpfsScratchManager()));
