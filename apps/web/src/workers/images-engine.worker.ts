import { OpfsScratchManager } from '@purna/core';
import { createImagesEngineApi } from '@purna/core/domains/images';
import { expose } from 'comlink';

expose(createImagesEngineApi(new OpfsScratchManager()));
