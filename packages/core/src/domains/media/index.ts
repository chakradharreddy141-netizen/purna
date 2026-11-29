import type { ScratchStorage } from '../../storage/opfs';
import { createDomainEngineApi, type LocalToolHandler } from '../../tools/runner';
import { AUDIO_HANDLERS } from './audio-ops';
import { VIDEO_HANDLERS } from './video-ops';

export * from './audio-ops';
export * from './ffmpeg-bridge';
export * from './subtitle-ops';
export * from './video-ops';
export * from './wav-pcm';

export const MEDIA_HANDLERS: Record<string, LocalToolHandler> = {
  ...AUDIO_HANDLERS,
  ...VIDEO_HANDLERS,
};

export function createMediaEngineApi(scratch?: ScratchStorage) {
  return createDomainEngineApi(MEDIA_HANDLERS, scratch);
}
