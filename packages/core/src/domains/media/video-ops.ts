import {
  getInputBytes,
  getInputText,
  replaceExtension,
  toArrayBuffer,
  type LocalToolHandler,
} from '../../tools/runner';
import type { WorkerOutputArtifact } from '../../worker/protocol';
import {
  type AudioFormatExt,
  buildAudioCodecArgs,
  mimeForAudioExt,
} from './audio-ops';
import { runFFmpegCommands } from './ffmpeg-bridge';
import {
  detectSubtitleFormat,
  parseSubtitles,
  serializeSubtitles,
  type SubtitleFormat,
  transformSubtitleCues,
} from './subtitle-ops';

type VideoContainerExt = 'mp4' | 'webm' | 'mov' | 'mkv' | 'avi';

function extFromVideoMime(mime: string, filename: string): VideoContainerExt {
  const lower = filename.toLowerCase();
  if (mime === 'video/webm' || lower.endsWith('.webm')) return 'webm';
  if (mime === 'video/quicktime' || lower.endsWith('.mov')) return 'mov';
  if (mime === 'video/x-matroska' || lower.endsWith('.mkv')) return 'mkv';
  if (mime === 'video/x-msvideo' || lower.endsWith('.avi')) return 'avi';
  return 'mp4';
}

function mimeForVideoExt(ext: VideoContainerExt): string {
  switch (ext) {
    case 'webm':
      return 'video/webm';
    case 'mov':
      return 'video/quicktime';
    case 'mkv':
      return 'video/x-matroska';
    case 'avi':
      return 'video/x-msvideo';
    case 'mp4':
      return 'video/mp4';
  }
}

function mimeForSubtitleFormat(fmt: SubtitleFormat): string {
  switch (fmt) {
    case 'vtt':
      return 'text/vtt';
    case 'srt':
      return 'application/x-subrip';
    case 'lrc':
      return 'text/lrc';
    case 'ass':
      return 'text/x-ssa';
    case 'txt':
      return 'text/plain';
  }
}

function readGifDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 10) return null;
  if (bytes[0] !== 0x47 || bytes[1] !== 0x49 || bytes[2] !== 0x46) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint16(6, true), height: view.getUint16(8, true) };
}

function buildVideoCodecArgs(ext: VideoContainerExt, crf: number, muteAudio: boolean): string[] {
  const audioArgs = muteAudio
    ? ['-an']
    : ext === 'webm'
      ? ['-c:a', 'libopus', '-b:a', '96k']
      : ['-c:a', 'aac', '-b:a', '128k'];

  if (ext === 'webm') {
    return [
      '-c:v',
      'libvpx',
      '-b:v',
      '0',
      '-crf',
      String(Math.min(42, Math.max(15, crf + 4))),
      '-deadline',
      'realtime',
      '-cpu-used',
      '4',
      ...audioArgs,
    ];
  }

  return [
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    String(crf),
    '-pix_fmt',
    'yuv420p',
    ...(ext === 'mp4' || ext === 'mov' ? ['-movflags', '+faststart'] : []),
    ...audioArgs,
  ];
}

function buildVideoArtifact(options: {
  id: string;
  filename: string;
  mime: string;
  bytes: Uint8Array;
  originalByteSize: number;
  durationSec?: number;
  width?: number;
  height?: number;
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
      kind: 'video',
      mime: options.mime,
      durationSec: options.durationSec,
      width: options.width,
      height: options.height,
      originalByteSize: options.originalByteSize,
      outputByteSize: options.bytes.byteLength,
      summaryText: options.summaryText,
      engineUsed: options.engineUsed,
    },
  };
}

export const runVideoTrim: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('Video trim requires one video file.');

  const srcBytes = getInputBytes(input);
  const srcExt = extFromVideoMime(input.mime, input.name);
  const outParam = typeof rawParams.outputFormat === 'string' ? rawParams.outputFormat : 'mp4';
  const targetExt: VideoContainerExt =
    outParam === 'same' ? srcExt : (outParam as VideoContainerExt);
  const trimMode = rawParams.trimMode === 'copy' && outParam === 'same' ? 'copy' : 'reencode';
  const startSec = Math.max(0, Number(rawParams.startSec ?? 0) || 0);
  const endSec = Math.max(0, Number(rawParams.endSec ?? 0) || 0);

  if (endSec > 0 && endSec <= startSec) {
    throw new Error('End time must be greater than start time (or leave 0 for clip end).');
  }

  onProgress?.({ jobId, stage: 'processing', percent: 18, message: 'Trimming video segment' });

  const inFs = `/vid_in.${srcExt}`;
  const outFs = `/vid_trimmed.${targetExt}`;
  const args: string[] = [];
  if (startSec > 0) args.push('-ss', String(startSec));
  if (endSec > startSec) args.push('-t', String(Number((endSec - startSec).toFixed(3))));
  args.push('-i', inFs, '-map', '0:v:0', '-map', '0:a?');

  if (trimMode === 'copy') {
    args.push('-c', 'copy', '-avoid_negative_ts', 'make_zero');
  } else {
    args.push('-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', ...buildVideoCodecArgs(targetExt, 22, false));
  }
  args.push(outFs);

  const res = await runFFmpegCommands({
    inputs: [{ fsPath: inFs, bytes: srcBytes }],
    runs: [args],
    outputFsPath: outFs,
    onProgress: (percent, message) =>
      onProgress?.({ jobId, stage: 'processing', percent, message }),
  });

  return [
    buildVideoArtifact({
      id: `${jobId}-trimmed`,
      filename: `${input.name.replace(/\.[^.]+$/, '')}-trimmed.${targetExt}`,
      mime: mimeForVideoExt(targetExt),
      bytes: res.bytes,
      originalByteSize: srcBytes.byteLength,
      durationSec: res.metrics.durationSec,
      width: res.metrics.width,
      height: res.metrics.height,
      summaryText: `Trimmed video segment (${trimMode}) via ${res.engineUsed}.`,
      engineUsed: res.engineUsed,
    }),
  ];
};

export const runVideoCompress: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('Video compressor requires one video file.');

  const srcBytes = getInputBytes(input);
  const srcExt = extFromVideoMime(input.mime, input.name);
  const targetExt: VideoContainerExt = rawParams.outputFormat === 'webm' ? 'webm' : 'mp4';
  const preset = typeof rawParams.preset === 'string' ? rawParams.preset : 'web-balanced';
  const resolution = typeof rawParams.resolution === 'string' ? rawParams.resolution : 'keep';
  const fps = typeof rawParams.fps === 'string' ? rawParams.fps : 'keep';
  const muteAudio = Boolean(rawParams.muteAudio);

  const crfMap: Record<string, number> = {
    'high-quality': 22,
    'web-balanced': 26,
    'whatsapp-16mb': 30,
    'ultra-compact': 34,
  };
  const crf = crfMap[preset] ?? 26;

  const heightMap: Record<string, number> = {
    '1080p': 1080,
    '720p': 720,
    '480p': 480,
    '360p': 360,
  };
  const targetHeight = heightMap[resolution];

  const filters: string[] = [];
  if (targetHeight) {
    filters.push(
      `scale=trunc(iw*min(1\\,${targetHeight}/ih)/2)*2:trunc(ih*min(1\\,${targetHeight}/ih)/2)*2:flags=lanczos`,
    );
  } else {
    filters.push('scale=trunc(iw/2)*2:trunc(ih/2)*2');
  }
  if (fps !== 'keep') {
    filters.push(`fps=${fps}`);
  }

  onProgress?.({ jobId, stage: 'processing', percent: 18, message: 'Compressing video in FFmpeg' });

  const inFs = `/vid_cmp_in.${srcExt}`;
  const outFs = `/vid_cmp_out.${targetExt}`;
  const args = [
    '-i',
    inFs,
    '-map',
    '0:v:0',
    ...(muteAudio ? [] : ['-map', '0:a?']),
    '-vf',
    filters.join(','),
    ...buildVideoCodecArgs(targetExt, crf, muteAudio),
    outFs,
  ];

  const res = await runFFmpegCommands({
    inputs: [{ fsPath: inFs, bytes: srcBytes }],
    runs: [args],
    outputFsPath: outFs,
    onProgress: (percent, message) =>
      onProgress?.({ jobId, stage: 'processing', percent, message }),
  });

  const savedPct = srcBytes.byteLength
    ? Math.round(((srcBytes.byteLength - res.bytes.byteLength) / srcBytes.byteLength) * 100)
    : 0;

  return [
    buildVideoArtifact({
      id: `${jobId}-compressed`,
      filename: `${input.name.replace(/\.[^.]+$/, '')}-compressed.${targetExt}`,
      mime: mimeForVideoExt(targetExt),
      bytes: res.bytes,
      originalByteSize: srcBytes.byteLength,
      durationSec: res.metrics.durationSec,
      width: res.metrics.width,
      height: res.metrics.height,
      summaryText: `Encoded ${targetExt.toUpperCase()} (${savedPct >= 0 ? `${savedPct}% smaller` : `${Math.abs(savedPct)}% delta`}) via ${res.engineUsed}.`,
      engineUsed: res.engineUsed,
    }),
  ];
};

export const runVideoExtractAudio: LocalToolHandler = async (
  jobId,
  inputs,
  rawParams,
  onProgress,
) => {
  const input = inputs[0];
  if (!input) throw new Error('Audio extractor requires one video file.');

  const srcBytes = getInputBytes(input);
  const srcExt = extFromVideoMime(input.mime, input.name);
  const targetExt = (typeof rawParams.outputFormat === 'string'
    ? rawParams.outputFormat
    : 'mp3') as AudioFormatExt;
  const bitrateKbps = typeof rawParams.bitrateKbps === 'string' ? rawParams.bitrateKbps : '192';
  const mono = Boolean(rawParams.mono);

  onProgress?.({ jobId, stage: 'processing', percent: 20, message: `Extracting ${targetExt.toUpperCase()} track` });

  const inFs = `/vid_ext_in.${srcExt}`;
  const outFs = `/vid_ext_out.${targetExt}`;
  const args = [
    '-i',
    inFs,
    '-vn',
    ...buildAudioCodecArgs(targetExt, bitrateKbps, 'keep', mono ? 'mono' : 'keep'),
    outFs,
  ];

  let res;
  try {
    res = await runFFmpegCommands({
      inputs: [{ fsPath: inFs, bytes: srcBytes }],
      runs: [args],
      outputFsPath: outFs,
      onProgress: (percent, message) =>
        onProgress?.({ jobId, stage: 'processing', percent, message }),
    });
  } catch (error) {
    const msg = (error as Error).message || '';
    if (msg.includes('does not contain any stream') || msg.includes('Output file #0 does not contain')) {
      throw new Error('This video file does not contain an audio stream to extract.');
    }
    throw error;
  }

  return [
    {
      id: `${jobId}-audio`,
      filename: replaceExtension(input.name, targetExt),
      mime: mimeForAudioExt(targetExt),
      bytes: toArrayBuffer(res.bytes),
      previewKind: 'media',
      previewData: {
        kind: 'audio',
        mime: mimeForAudioExt(targetExt),
        durationSec: res.metrics.durationSec,
        sampleRate: res.metrics.sampleRate,
        channels: mono ? 1 : res.metrics.channels,
        originalByteSize: srcBytes.byteLength,
        outputByteSize: res.bytes.byteLength,
        summaryText: `Extracted ${targetExt.toUpperCase()} audio track via ${res.engineUsed}.`,
        engineUsed: res.engineUsed,
      },
    },
  ];
};

export const runVideoToGif: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('Video to GIF requires one video input.');

  const srcBytes = getInputBytes(input);
  const srcExt = extFromVideoMime(input.mime, input.name);
  const targetFormat = rawParams.outputFormat === 'webp' ? 'webp' : 'gif';
  const startSec = Math.max(0, Number(rawParams.startSec ?? 0) || 0);
  const durationSec = Math.max(0, Number(rawParams.durationSec ?? 0) || 0);
  const fps = Math.max(5, Math.min(24, Number(rawParams.fps ?? 12) || 12));
  const maxWidthPx = Math.max(160, Math.min(960, Number(rawParams.maxWidthPx ?? 480) || 480));

  const trimArgs: string[] = [];
  if (startSec > 0) trimArgs.push('-ss', String(startSec));
  if (durationSec > 0) trimArgs.push('-t', String(durationSec));

  const baseFilter = `scale='min(${maxWidthPx},iw)':-1:flags=lanczos,fps=${fps}`;
  const inFs = `/vid_gif_in.${srcExt}`;
  const outFs = `/vid_anim_out.${targetFormat}`;

  onProgress?.({ jobId, stage: 'processing', percent: 25, message: `Rendering animated ${targetFormat.toUpperCase()}` });

  const runs =
    targetFormat === 'gif'
      ? [
          [
            ...trimArgs,
            '-i',
            inFs,
            '-vf',
            `${baseFilter},split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse=dither=bayer:bayer_scale=4`,
            '-loop',
            '0',
            outFs,
          ],
        ]
      : [[...trimArgs, '-i', inFs, '-vf', baseFilter, '-c:v', 'libwebp', '-loop', '0', '-q:v', '75', '-an', outFs]];

  const res = await runFFmpegCommands({
    inputs: [{ fsPath: inFs, bytes: srcBytes }],
    runs,
    outputFsPath: outFs,
    onProgress: (percent, message) =>
      onProgress?.({ jobId, stage: 'processing', percent, message }),
  });

  const dims = targetFormat === 'gif' ? readGifDimensions(res.bytes) : null;
  const width = dims?.width ?? res.metrics.width ?? maxWidthPx;
  const height = dims?.height ?? res.metrics.height ?? Math.round(maxWidthPx * 0.5625);
  const outMime = targetFormat === 'webp' ? 'image/webp' : 'image/gif';

  return [
    {
      id: `${jobId}-anim`,
      filename: replaceExtension(input.name, targetFormat),
      mime: outMime,
      bytes: toArrayBuffer(res.bytes),
      previewKind: 'image',
      previewData: {
        engineUsed: res.engineUsed,
        items: [
          {
            filename: replaceExtension(input.name, targetFormat),
            mime: outMime,
            width,
            height,
            originalByteSize: srcBytes.byteLength,
            outputByteSize: res.bytes.byteLength,
          },
        ],
      },
    },
  ];
};

export const runSubtitleConvertClean: LocalToolHandler = async (
  jobId,
  inputs,
  rawParams,
  onProgress,
) => {
  const input = inputs[0];
  if (!input) throw new Error('Subtitle converter requires a subtitle file or pasted captions.');

  const rawText = getInputText(input);
  const targetFormat = (typeof rawParams.targetFormat === 'string'
    ? rawParams.targetFormat
    : 'vtt') as SubtitleFormat;
  const shiftMs = Number(rawParams.shiftMs ?? 0) || 0;
  const stripHtmlTags = rawParams.stripHtmlTags !== false;
  const fixOverlaps = rawParams.fixOverlaps !== false;

  onProgress?.({ jobId, stage: 'processing', percent: 45, message: 'Parsing & normalizing cues' });

  const sourceFormat = detectSubtitleFormat(rawText, input.mime);
  const parsed = parseSubtitles(rawText, input.mime);
  if (parsed.length === 0) {
    throw new Error('No valid subtitle cues found in input.');
  }

  const transformed = transformSubtitleCues(parsed, { shiftMs, stripHtmlTags, fixOverlaps });
  const outputText = serializeSubtitles(transformed, targetFormat);
  const outBytes = new TextEncoder().encode(outputText);
  const outMime = mimeForSubtitleFormat(targetFormat);

  return [
    {
      id: `${jobId}-subs`,
      filename: replaceExtension(input.name, targetFormat),
      mime: outMime,
      bytes: toArrayBuffer(outBytes),
      previewKind: 'code',
      previewData: {
        text: outputText,
        sourceFormat,
        targetFormat,
        mode: `${transformed.length} cues${shiftMs ? `, shifted ${shiftMs}ms` : ''}`,
        lineCount: outputText.split('\n').length,
        byteSize: outBytes.byteLength,
      },
    },
  ];
};

export const runVideoSubtitles: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const videoInput = inputs.find((i) => i.mime.startsWith('video/')) ?? inputs[0];
  if (!videoInput || !videoInput.mime.startsWith('video/')) {
    throw new Error('Provide at least one video file.');
  }

  const subInput = inputs.find(
    (i) =>
      i.id !== videoInput.id &&
      (i.mime === 'application/x-subrip' ||
        i.mime === 'text/vtt' ||
        i.mime === 'text/x-ssa' ||
        i.mime === 'text/plain' ||
        /\.(srt|vtt|ass|ssa)$/i.test(i.name)),
  );
  const action = typeof rawParams.action === 'string' ? rawParams.action : 'mux-soft';
  const videoBytes = getInputBytes(videoInput);
  const srcExt = extFromVideoMime(videoInput.mime, videoInput.name);
  const inFs = `/sub_vid.${srcExt}`;

  if (action === 'extract-srt') {
    onProgress?.({ jobId, stage: 'processing', percent: 30, message: 'Extracting subtitle track' });
    const outSub = '/extracted.srt';
    const res = await runFFmpegCommands({
      inputs: [{ fsPath: inFs, bytes: videoBytes }],
      runs: [['-i', inFs, '-map', '0:s:0', outSub]],
      outputFsPath: outSub,
    });
    const text = new TextDecoder().decode(res.bytes);
    return [
      {
        id: `${jobId}-sub-extract`,
        filename: replaceExtension(videoInput.name, 'srt'),
        mime: 'application/x-subrip',
        bytes: toArrayBuffer(res.bytes),
        previewKind: 'code',
        previewData: {
          text,
          sourceFormat: srcExt,
          targetFormat: 'srt',
          mode: 'extracted stream',
          lineCount: text.split('\n').length,
          byteSize: res.bytes.byteLength,
        },
      },
    ];
  }

  if (!subInput) {
    throw new Error('Attach a subtitle file (.srt, .vtt, or .ass) as the second file to mux or overlay captions.');
  }

  const cues = parseSubtitles(getInputText(subInput), subInput.mime);
  if (cues.length === 0) {
    throw new Error('Attached subtitle file contains zero valid cues.');
  }

  const normalizedSrt = serializeSubtitles(cues, 'srt');
  const subBytes = new TextEncoder().encode(normalizedSrt);
  const outFs = '/sub_out.mp4';

  if (action === 'burn') {
    onProgress?.({ jobId, stage: 'processing', percent: 30, message: 'Overlaying subtitles onto frames' });
    // Note: drawtext / subtitles require an available font in FFmpeg VFS; fall back cleanly to soft mux if fontconfig is absent
    try {
      const res = await runFFmpegCommands({
        inputs: [
          { fsPath: inFs, bytes: videoBytes },
          { fsPath: '/subs.srt', bytes: subBytes },
        ],
        runs: [
          [
            '-i',
            inFs,
            '-vf',
            'scale=trunc(iw/2)*2:trunc(ih/2)*2,subtitles=/subs.srt',
            ...buildVideoCodecArgs('mp4', 22, false),
            outFs,
          ],
        ],
        outputFsPath: outFs,
      });

      return [
        buildVideoArtifact({
          id: `${jobId}-burned`,
          filename: `${videoInput.name.replace(/\.[^.]+$/, '')}-captioned.mp4`,
          mime: 'video/mp4',
          bytes: res.bytes,
          originalByteSize: videoBytes.byteLength,
          durationSec: res.metrics.durationSec,
          width: res.metrics.width,
          height: res.metrics.height,
          summaryText: `Burned ${cues.length} subtitle cues onto MP4 via ${res.engineUsed}.`,
          engineUsed: res.engineUsed,
        }),
      ];
    } catch {
      // Fall through cleanly to mov_text soft mux when libass lacks embedded system fonts in browser VFS
    }
  }

  onProgress?.({ jobId, stage: 'processing', percent: 35, message: 'Muxing soft subtitle track into MP4' });
  const res = await runFFmpegCommands({
    inputs: [
      { fsPath: inFs, bytes: videoBytes },
      { fsPath: '/subs.srt', bytes: subBytes },
    ],
    runs: [
      [
        '-i',
        inFs,
        '-i',
        '/subs.srt',
        '-map',
        '0:v:0',
        '-map',
        '0:a?',
        '-map',
        '1:0',
        '-vf',
        'scale=trunc(iw/2)*2:trunc(ih/2)*2',
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '22',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-c:s',
        'mov_text',
        '-movflags',
        '+faststart',
        outFs,
      ],
    ],
    outputFsPath: outFs,
  });

  return [
    buildVideoArtifact({
      id: `${jobId}-muxed`,
      filename: `${videoInput.name.replace(/\.[^.]+$/, '')}-subtitled.mp4`,
      mime: 'video/mp4',
      bytes: res.bytes,
      originalByteSize: videoBytes.byteLength,
      durationSec: res.metrics.durationSec,
      width: res.metrics.width,
      height: res.metrics.height,
      summaryText: `Muxed ${cues.length} subtitle cues (mov_text) into MP4 via ${res.engineUsed}.`,
      engineUsed: res.engineUsed,
    }),
  ];
};

export const VIDEO_HANDLERS: Record<string, LocalToolHandler> = {
  'video-trim': runVideoTrim,
  'video-compress': runVideoCompress,
  'video-extract-audio': runVideoExtractAudio,
  'video-to-gif': runVideoToGif,
  'subtitle-convert-clean': runSubtitleConvertClean,
  'video-subtitles': runVideoSubtitles,
};
