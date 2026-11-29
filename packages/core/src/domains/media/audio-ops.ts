import {
  getInputBytes,
  replaceExtension,
  toArrayBuffer,
  type LocalToolHandler,
} from '../../tools/runner';
import type { WorkerOutputArtifact } from '../../worker/protocol';
import { isNodeEnvironment, runFFmpegCommands } from './ffmpeg-bridge';
import {
  adjustWavGainAndSpeed,
  encodeWavPcm,
  getWavDurationSec,
  mergeWavPcm,
  parseWavPcm,
  trimWavPcm,
} from './wav-pcm';

export type AudioFormatExt = 'mp3' | 'wav' | 'm4a' | 'aac' | 'ogg' | 'flac';

export function mimeForAudioExt(ext: AudioFormatExt): string {
  switch (ext) {
    case 'mp3':
      return 'audio/mpeg';
    case 'wav':
      return 'audio/wav';
    case 'm4a':
      return 'audio/mp4';
    case 'aac':
      return 'audio/aac';
    case 'ogg':
      return 'audio/ogg';
    case 'flac':
      return 'audio/flac';
  }
}

export function extFromAudioMime(mime: string, filename: string): AudioFormatExt {
  const lower = filename.toLowerCase();
  if (mime === 'audio/wav' || lower.endsWith('.wav')) return 'wav';
  if (mime === 'audio/mp4' || lower.endsWith('.m4a')) return 'm4a';
  if (mime === 'audio/aac' || lower.endsWith('.aac')) return 'aac';
  if (mime === 'audio/ogg' || lower.endsWith('.ogg') || lower.endsWith('.oga')) return 'ogg';
  if (mime === 'audio/flac' || lower.endsWith('.flac')) return 'flac';
  return 'mp3';
}

export function buildAudioCodecArgs(
  targetExt: AudioFormatExt,
  bitrateKbps = '192',
  sampleRate = 'keep',
  channels = 'keep',
): string[] {
  const args: string[] = [];
  if (sampleRate !== 'keep') {
    args.push('-ar', sampleRate);
  }
  if (channels === 'mono') {
    args.push('-ac', '1');
  } else if (channels === 'stereo') {
    args.push('-ac', '2');
  }

  switch (targetExt) {
    case 'wav':
      args.push('-c:a', 'pcm_s16le');
      break;
    case 'mp3':
      args.push('-c:a', 'libmp3lame', '-b:a', `${bitrateKbps}k`);
      break;
    case 'm4a':
      args.push('-c:a', 'aac', '-b:a', `${bitrateKbps}k`, '-movflags', '+faststart');
      break;
    case 'aac':
      args.push('-c:a', 'aac', '-b:a', `${bitrateKbps}k`, '-f', 'adts');
      break;
    case 'ogg':
      args.push('-c:a', 'libvorbis', '-b:a', `${bitrateKbps}k`);
      break;
    case 'flac':
      args.push('-c:a', 'flac');
      break;
  }
  return args;
}

function buildAudioArtifact(options: {
  id: string;
  filename: string;
  mime: string;
  bytes: Uint8Array;
  originalByteSize: number;
  durationSec?: number;
  sampleRate?: number;
  channels?: number;
  summaryText: string;
  engineUsed: string;
}): WorkerOutputArtifact {
  return {
    id: options.id,
    filename: options.filename,
    mime: options.mime,
    bytes: toArrayBuffer(options.bytes),
    previewKind: 'media',
    previewData: {
      kind: 'audio',
      mime: options.mime,
      durationSec: options.durationSec,
      sampleRate: options.sampleRate,
      channels: options.channels,
      originalByteSize: options.originalByteSize,
      outputByteSize: options.bytes.byteLength,
      summaryText: options.summaryText,
      engineUsed: options.engineUsed,
    },
  };
}

export const runAudioTrim: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('Audio trim requires one audio file.');

  const srcBytes = getInputBytes(input);
  const srcExt = extFromAudioMime(input.mime, input.name);
  const targetParam = typeof rawParams.outputFormat === 'string' ? rawParams.outputFormat : 'auto';
  const targetExt: AudioFormatExt =
    targetParam === 'auto' ? srcExt : (targetParam as AudioFormatExt);
  const startSec = Math.max(0, Number(rawParams.startSec ?? 0) || 0);
  const endSec = Math.max(0, Number(rawParams.endSec ?? 0) || 0);
  const fadeInSec = Math.max(0, Number(rawParams.fadeInSec ?? 0) || 0);
  const fadeOutSec = Math.max(0, Number(rawParams.fadeOutSec ?? 0) || 0);

  if (endSec > 0 && endSec <= startSec) {
    throw new Error('End time must be greater than start time (or leave 0 for track end).');
  }

  onProgress?.({ jobId, stage: 'processing', percent: 20, message: 'Trimming audio' });

  // Ultra-fast lossless pure-TS RIFF/PCM path when both source & target are WAV
  if (srcExt === 'wav' && targetExt === 'wav') {
    const wav = parseWavPcm(srcBytes);
    const trimmed = trimWavPcm(wav, { startSec, endSec, fadeInSec, fadeOutSec });
    const outBytes = encodeWavPcm(trimmed);
    const dur = Number(getWavDurationSec(trimmed).toFixed(2));
    return [
      buildAudioArtifact({
        id: `${jobId}-trimmed`,
        filename: `${input.name.replace(/\.[^.]+$/, '')}-trimmed.wav`,
        mime: 'audio/wav',
        bytes: outBytes,
        originalByteSize: srcBytes.byteLength,
        durationSec: dur,
        sampleRate: trimmed.sampleRate,
        channels: trimmed.channels,
        summaryText: `Trimmed WAV to ${dur}s (${trimmed.sampleRate} Hz, ${trimmed.channels}ch).`,
        engineUsed: 'pure-ts WAV PCM',
      }),
    ];
  }

  if (isNodeEnvironment()) {
    throw new Error('Compressed audio trimming requires FFmpeg Wasm inside the browser worker.');
  }

  const inFs = `/in_trim.${srcExt}`;
  const outFs = `/out_trim.${targetExt}`;
  const filters: string[] = [];
  if (fadeInSec > 0) filters.push(`afade=t=in:st=0:d=${fadeInSec}`);
  if (fadeOutSec > 0) {
    if (endSec > startSec) {
      const fadeStart = Math.max(0, endSec - startSec - fadeOutSec);
      filters.push(`afade=t=out:st=${fadeStart.toFixed(3)}:d=${fadeOutSec}`);
    } else {
      filters.push(`areverse,afade=t=in:st=0:d=${fadeOutSec},areverse`);
    }
  }

  const args: string[] = [];
  if (startSec > 0) args.push('-ss', String(startSec));
  if (endSec > startSec) args.push('-t', String(Number((endSec - startSec).toFixed(3))));
  args.push('-i', inFs);
  if (filters.length > 0) args.push('-af', filters.join(','));
  args.push(...buildAudioCodecArgs(targetExt), outFs);

  const res = await runFFmpegCommands({
    inputs: [{ fsPath: inFs, bytes: srcBytes }],
    runs: [args],
    outputFsPath: outFs,
    onProgress: (percent, message) =>
      onProgress?.({ jobId, stage: 'processing', percent, message }),
  });

  return [
    buildAudioArtifact({
      id: `${jobId}-trimmed`,
      filename: `${input.name.replace(/\.[^.]+$/, '')}-trimmed.${targetExt}`,
      mime: mimeForAudioExt(targetExt),
      bytes: res.bytes,
      originalByteSize: srcBytes.byteLength,
      durationSec: res.metrics.durationSec,
      sampleRate: res.metrics.sampleRate,
      channels: res.metrics.channels,
      summaryText: `Trimmed audio clip (${targetExt.toUpperCase()}) locally via ${res.engineUsed}.`,
      engineUsed: res.engineUsed,
    }),
  ];
};

export const runAudioMerge: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  if (inputs.length < 2) {
    throw new Error('Merging requires at least 2 audio tracks.');
  }

  const targetExt = (typeof rawParams.outputFormat === 'string'
    ? rawParams.outputFormat
    : 'mp3') as AudioFormatExt;
  const crossfadeSec = Math.max(0, Number(rawParams.crossfadeSec ?? 0) || 0);
  const normalizeMix = rawParams.normalizeMix !== false;

  const byteList = inputs.map((item) => getInputBytes(item));
  const totalInputBytes = byteList.reduce((acc, b) => acc + b.byteLength, 0);
  const allWav = inputs.every((item) => extFromAudioMime(item.mime, item.name) === 'wav');

  onProgress?.({ jobId, stage: 'processing', percent: 25, message: `Merging ${inputs.length} tracks` });

  if (allWav && targetExt === 'wav') {
    const parsed = byteList.map((b) => parseWavPcm(b));
    const merged = mergeWavPcm(parsed, { crossfadeSec, normalizeMix });
    const outBytes = encodeWavPcm(merged);
    const dur = Number(getWavDurationSec(merged).toFixed(2));
    return [
      buildAudioArtifact({
        id: `${jobId}-merged`,
        filename: 'merged-audio.wav',
        mime: 'audio/wav',
        bytes: outBytes,
        originalByteSize: totalInputBytes,
        durationSec: dur,
        sampleRate: merged.sampleRate,
        channels: merged.channels,
        summaryText: `Joined ${inputs.length} WAV tracks (${dur}s${crossfadeSec > 0 ? `, ${crossfadeSec}s crossfade` : ''}).`,
        engineUsed: 'pure-ts WAV PCM',
      }),
    ];
  }

  if (isNodeEnvironment()) {
    throw new Error('FFmpeg Wasm worker is required to merge compressed audio tracks.');
  }

  const fsInputs = inputs.map((item, idx) => ({
    fsPath: `/mix_${idx}.${extFromAudioMime(item.mime, item.name)}`,
    bytes: byteList[idx]!,
  }));
  const outFs = `/merged.${targetExt}`;

  const args: string[] = [];
  for (const inp of fsInputs) {
    args.push('-i', inp.fsPath);
  }

  const normStage = fsInputs.map(
    (_, idx) => `[${idx}:a]aresample=44100,aformat=channel_layouts=stereo[a${idx}]`,
  );

  let finalLabel = `a0`;
  if (crossfadeSec > 0) {
    for (let idx = 1; idx < fsInputs.length; idx += 1) {
      const nextLabel = idx === fsInputs.length - 1 && !normalizeMix ? 'outa' : `m${idx}`;
      normStage.push(`[${finalLabel}][a${idx}]acrossfade=d=${crossfadeSec}:c1=tri:c2=tri[${nextLabel}]`);
      finalLabel = nextLabel;
    }
  } else {
    const inputsChain = fsInputs.map((_, idx) => `[a${idx}]`).join('');
    const concatOut = normalizeMix ? 'joined' : 'outa';
    normStage.push(`${inputsChain}concat=n=${fsInputs.length}:v=0:a=1[${concatOut}]`);
    finalLabel = concatOut;
  }

  if (normalizeMix) {
    normStage.push(`[${finalLabel}]loudnorm=I=-16:LRA=11:TP=-1.5[outa]`);
  }

  args.push(
    '-filter_complex',
    normStage.join(';'),
    '-map',
    '[outa]',
    ...buildAudioCodecArgs(targetExt),
    outFs,
  );

  const res = await runFFmpegCommands({
    inputs: fsInputs,
    runs: [args],
    outputFsPath: outFs,
    onProgress: (percent, message) =>
      onProgress?.({ jobId, stage: 'processing', percent, message }),
  });

  return [
    buildAudioArtifact({
      id: `${jobId}-merged`,
      filename: `merged-audio.${targetExt}`,
      mime: mimeForAudioExt(targetExt),
      bytes: res.bytes,
      originalByteSize: totalInputBytes,
      durationSec: res.metrics.durationSec,
      sampleRate: res.metrics.sampleRate,
      channels: res.metrics.channels,
      summaryText: `Merged ${inputs.length} audio tracks into ${targetExt.toUpperCase()}.`,
      engineUsed: res.engineUsed,
    }),
  ];
};

export const runAudioConvert: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('Audio converter requires one audio file.');

  const srcBytes = getInputBytes(input);
  const srcExt = extFromAudioMime(input.mime, input.name);
  const targetExt = (typeof rawParams.outputFormat === 'string'
    ? rawParams.outputFormat
    : 'mp3') as AudioFormatExt;
  const bitrateKbps = typeof rawParams.bitrateKbps === 'string' ? rawParams.bitrateKbps : '192';
  const sampleRate = typeof rawParams.sampleRate === 'string' ? rawParams.sampleRate : 'keep';
  const channels = typeof rawParams.channels === 'string' ? rawParams.channels : 'keep';

  onProgress?.({ jobId, stage: 'processing', percent: 20, message: `Converting to ${targetExt.toUpperCase()}` });

  const inFs = `/in_conv.${srcExt}`;
  const outFs = `/out_conv.${targetExt}`;
  const args = ['-i', inFs, ...buildAudioCodecArgs(targetExt, bitrateKbps, sampleRate, channels), outFs];

  const res = await runFFmpegCommands({
    inputs: [{ fsPath: inFs, bytes: srcBytes }],
    runs: [args],
    outputFsPath: outFs,
    onProgress: (percent, message) =>
      onProgress?.({ jobId, stage: 'processing', percent, message }),
  });

  return [
    buildAudioArtifact({
      id: `${jobId}-converted`,
      filename: replaceExtension(input.name, targetExt),
      mime: mimeForAudioExt(targetExt),
      bytes: res.bytes,
      originalByteSize: srcBytes.byteLength,
      durationSec: res.metrics.durationSec,
      sampleRate: res.metrics.sampleRate,
      channels: res.metrics.channels,
      summaryText: `Transcoded ${srcExt.toUpperCase()} -> ${targetExt.toUpperCase()} via ${res.engineUsed}.`,
      engineUsed: res.engineUsed,
    }),
  ];
};

export const runAudioNormalizeEffects: LocalToolHandler = async (
  jobId,
  inputs,
  rawParams,
  onProgress,
) => {
  const input = inputs[0];
  if (!input) throw new Error('Audio processor requires one audio input.');

  const srcBytes = getInputBytes(input);
  const srcExt = extFromAudioMime(input.mime, input.name);
  const targetParam = typeof rawParams.outputFormat === 'string' ? rawParams.outputFormat : 'auto';
  const targetExt: AudioFormatExt =
    targetParam === 'auto' ? srcExt : (targetParam as AudioFormatExt);
  const targetLufs = typeof rawParams.targetLufs === 'string' ? rawParams.targetLufs : '-16';
  const gainDb = Number(rawParams.gainDb ?? 0) || 0;
  const tempo = Math.max(0.5, Math.min(2, Number(rawParams.tempo ?? 1) || 1));

  onProgress?.({ jobId, stage: 'processing', percent: 20, message: 'Normalizing & adjusting audio' });

  if (srcExt === 'wav' && targetExt === 'wav' && isNodeEnvironment()) {
    const wav = parseWavPcm(srcBytes);
    const out = adjustWavGainAndSpeed(wav, { targetLufs, gainDb, tempo });
    const outBytes = encodeWavPcm(out);
    const dur = Number(getWavDurationSec(out).toFixed(2));
    return [
      buildAudioArtifact({
        id: `${jobId}-normalized`,
        filename: `${input.name.replace(/\.[^.]+$/, '')}-processed.wav`,
        mime: 'audio/wav',
        bytes: outBytes,
        originalByteSize: srcBytes.byteLength,
        durationSec: dur,
        sampleRate: out.sampleRate,
        channels: out.channels,
        summaryText: `Processed WAV audio (gain ${gainDb}dB, speed ${tempo}x).`,
        engineUsed: 'pure-ts WAV PCM',
      }),
    ];
  }

  const filters: string[] = [];
  if (targetLufs !== '0') {
    filters.push(`loudnorm=I=${targetLufs}:LRA=11:TP=-1.5`);
  }
  if (gainDb !== 0) {
    filters.push(`volume=${gainDb}dB`);
  }
  if (Math.abs(tempo - 1) > 0.01) {
    filters.push(`atempo=${tempo.toFixed(2)}`);
  }

  const inFs = `/in_fx.${srcExt}`;
  const outFs = `/out_fx.${targetExt}`;
  const args = ['-i', inFs];
  if (filters.length > 0) args.push('-af', filters.join(','));
  args.push(...buildAudioCodecArgs(targetExt), outFs);

  const res = await runFFmpegCommands({
    inputs: [{ fsPath: inFs, bytes: srcBytes }],
    runs: [args],
    outputFsPath: outFs,
    onProgress: (percent, message) =>
      onProgress?.({ jobId, stage: 'processing', percent, message }),
  });

  return [
    buildAudioArtifact({
      id: `${jobId}-normalized`,
      filename: `${input.name.replace(/\.[^.]+$/, '')}-processed.${targetExt}`,
      mime: mimeForAudioExt(targetExt),
      bytes: res.bytes,
      originalByteSize: srcBytes.byteLength,
      durationSec: res.metrics.durationSec,
      sampleRate: res.metrics.sampleRate,
      channels: res.metrics.channels,
      summaryText: `Applied loudness/tempo processing via ${res.engineUsed}.`,
      engineUsed: res.engineUsed,
    }),
  ];
};

export const AUDIO_HANDLERS: Record<string, LocalToolHandler> = {
  'audio-trim': runAudioTrim,
  'audio-merge': runAudioMerge,
  'audio-convert': runAudioConvert,
  'audio-normalize-effects': runAudioNormalizeEffects,
};
