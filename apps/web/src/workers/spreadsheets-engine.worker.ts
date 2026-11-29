import { OpfsScratchManager } from '@purna/core';
import { createSpreadsheetsEngineApi } from '@purna/core/domains/spreadsheets';
import { expose } from 'comlink';

expose(createSpreadsheetsEngineApi(new OpfsScratchManager()));
