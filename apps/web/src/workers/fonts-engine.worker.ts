import { OpfsScratchManager } from '@purna/core';
import { createFontsEngineApi } from '@purna/core/domains/fonts';
import { expose } from 'comlink';

expose(createFontsEngineApi(new OpfsScratchManager()));
