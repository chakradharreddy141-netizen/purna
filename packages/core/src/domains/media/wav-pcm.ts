export interface WavData {
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  samples: Float32Array[];
}

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  let s = '';
  for (let i = 0; i < length; i += 1) {
    s += String.fromCharCode(bytes[offset + i] ?? 0);
  }
  return s;
}

/** Decode standard uncompressed PCM or IEEE-float RIFF WAVE bytes into normalized [-1, 1] channel arrays. */
export function parseWavPcm(bytes: Uint8Array): WavData {
  if (bytes.length < 44 || readAscii(bytes, 0, 4) !== 'RIFF' || readAscii(bytes, 8, 4) !== 'WAVE') {
    throw new Error('Input is not a valid RIFF/WAVE container.');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 12;
  let audioFormat = 1;
  let channels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataStart = -1;
  let dataLength = 0;

  while (offset + 8 <= bytes.length) {
    const chunkId = readAscii(bytes, offset, 4);
    const chunkSize = view.getUint32(offset + 4, true);
    const bodyOffset = offset + 8;

    if (chunkId === 'fmt ' && chunkSize >= 16 && bodyOffset + 16 <= bytes.length) {
      audioFormat = view.getUint16(bodyOffset, true);
      channels = view.getUint16(bodyOffset + 2, true);
      sampleRate = view.getUint32(bodyOffset + 4, true);
      bitsPerSample = view.getUint16(bodyOffset + 14, true);
    } else if (chunkId === 'data') {
      dataStart = bodyOffset;
      dataLength = Math.min(chunkSize, Math.max(0, bytes.length - bodyOffset));
      break;
    }

    offset = bodyOffset + chunkSize + (chunkSize % 2);
  }

  if (channels <= 0 || sampleRate <= 0 || dataStart < 0) {
    throw new Error('WAV container is missing fmt or data chunks.');
  }
  if (audioFormat !== 1 && audioFormat !== 3) {
    throw new Error(`Compressed WAV format tag (${audioFormat}) requires FFmpeg transcoding.`);
  }

  const bytesPerSample = Math.max(1, Math.floor(bitsPerSample / 8));
  const blockAlign = bytesPerSample * channels;
  const frameCount = Math.floor(dataLength / blockAlign);
  const samples = Array.from({ length: channels }, () => new Float32Array(frameCount));

  for (let frame = 0; frame < frameCount; frame += 1) {
    for (let ch = 0; ch < channels; ch += 1) {
      const pos = dataStart + frame * blockAlign + ch * bytesPerSample;
      let val = 0;
      if (audioFormat === 3 && bitsPerSample === 32) {
        val = view.getFloat32(pos, true);
      } else if (bitsPerSample === 8) {
        val = ((bytes[pos] ?? 128) - 128) / 128;
      } else if (bitsPerSample === 16) {
        val = view.getInt16(pos, true) / 32768;
      } else if (bitsPerSample === 24) {
        let int24 = (bytes[pos] ?? 0) | ((bytes[pos + 1] ?? 0) << 8) | ((bytes[pos + 2] ?? 0) << 16);
        if (int24 & 0x800000) int24 |= ~0xffffff;
        val = int24 / 8388608;
      } else if (bitsPerSample === 32) {
        val = view.getInt32(pos, true) / 2147483648;
      }
      samples[ch]![frame] = Math.max(-1, Math.min(1, val));
    }
  }

  return { sampleRate, channels, bitsPerSample: 16, samples };
}

/** Encode normalized [-1, 1] channel arrays as 16-bit PCM RIFF WAV. */
export function encodeWavPcm(wav: WavData): Uint8Array {
  const channels = Math.max(1, wav.samples.length);
  const frameCount = wav.samples[0]?.length ?? 0;
  const bytesPerSample = 2;
  const blockAlign = channels * bytesPerSample;
  const dataSize = frameCount * blockAlign;
  const out = new Uint8Array(44 + dataSize);
  const view = new DataView(out.buffer);

  const writeStr = (pos: number, str: string) => {
    for (let i = 0; i < str.length; i += 1) out[pos + i] = str.charCodeAt(i);
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, channels, true);
  view.setUint32(24, wav.sampleRate, true);
  view.setUint32(28, wav.sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  for (let frame = 0; frame < frameCount; frame += 1) {
    for (let ch = 0; ch < channels; ch += 1) {
      const clamped = Math.max(-1, Math.min(1, wav.samples[ch]![frame] ?? 0));
      const pcm = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
      view.setInt16(44 + frame * blockAlign + ch * 2, Math.max(-32768, Math.min(32767, pcm)), true);
    }
  }

  return out;
}

export function getWavDurationSec(wav: WavData): number {
  const frames = wav.samples[0]?.length ?? 0;
  return wav.sampleRate > 0 ? frames / wav.sampleRate : 0;
}

function resampleChannel(input: Float32Array, srcRate: number, dstRate: number): Float32Array {
  if (srcRate === dstRate || input.length === 0) return new Float32Array(input);
  const targetLen = Math.max(1, Math.round((input.length * dstRate) / srcRate));
  const out = new Float32Array(targetLen);
  const ratio = (input.length - 1) / Math.max(1, targetLen - 1);
  for (let i = 0; i < targetLen; i += 1) {
    const pos = i * ratio;
    const lo = Math.floor(pos);
    const hi = Math.min(input.length - 1, lo + 1);
    const frac = pos - lo;
    out[i] = input[lo]! * (1 - frac) + input[hi]! * frac;
  }
  return out;
}

export function trimWavPcm(
  wav: WavData,
  options: { startSec: number; endSec: number; fadeInSec: number; fadeOutSec: number },
): WavData {
  const totalFrames = wav.samples[0]?.length ?? 0;
  const startFrame = Math.max(0, Math.min(totalFrames, Math.floor(options.startSec * wav.sampleRate)));
  const rawEndFrame =
    options.endSec > 0 ? Math.floor(options.endSec * wav.sampleRate) : totalFrames;
  const endFrame = Math.max(startFrame + 1, Math.min(totalFrames, rawEndFrame));
  const sliceLen = endFrame - startFrame;

  const fadeInFrames = Math.min(
    Math.floor(sliceLen / 2),
    Math.max(0, Math.round(options.fadeInSec * wav.sampleRate)),
  );
  const fadeOutFrames = Math.min(
    Math.floor(sliceLen / 2),
    Math.max(0, Math.round(options.fadeOutSec * wav.sampleRate)),
  );

  const sliced = wav.samples.map((channel) => {
    const copy = channel.slice(startFrame, endFrame);
    for (let i = 0; i < fadeInFrames; i += 1) {
      copy[i] = copy[i]! * (i / Math.max(1, fadeInFrames));
    }
    for (let i = 0; i < fadeOutFrames; i += 1) {
      const idx = copy.length - 1 - i;
      if (idx >= 0) {
        copy[idx] = copy[idx]! * (i / Math.max(1, fadeOutFrames));
      }
    }
    return copy;
  });

  return {
    sampleRate: wav.sampleRate,
    channels: wav.channels,
    bitsPerSample: 16,
    samples: sliced,
  };
}

export function mergeWavPcm(
  tracks: WavData[],
  options: { crossfadeSec: number; normalizeMix: boolean },
): WavData {
  if (tracks.length === 0) throw new Error('At least one audio track is required.');
  const targetRate = tracks[0]!.sampleRate;
  const targetChannels = Math.max(...tracks.map((t) => t.channels));

  const aligned = tracks.map((track) => {
    const normalizedChannels: Float32Array[] = [];
    for (let ch = 0; ch < targetChannels; ch += 1) {
      const src = track.samples[Math.min(ch, track.samples.length - 1)]!;
      const resampled = resampleChannel(src, track.sampleRate, targetRate);
      if (options.normalizeMix) {
        let peak = 0;
        for (let i = 0; i < resampled.length; i += 1) {
          const abs = Math.abs(resampled[i]!);
          if (abs > peak) peak = abs;
        }
        if (peak > 0.01) {
          const scale = 0.89 / peak;
          for (let i = 0; i < resampled.length; i += 1) {
            resampled[i] = Math.max(-1, Math.min(1, resampled[i]! * scale));
          }
        }
      }
      normalizedChannels.push(resampled);
    }
    return normalizedChannels;
  });

  const requestedXfade = Math.max(0, Math.round(options.crossfadeSec * targetRate));
  let current = aligned[0]!;

  for (let t = 1; t < aligned.length; t += 1) {
    const next = aligned[t]!;
    const currLen = current[0]!.length;
    const nextLen = next[0]!.length;
    const xfade = Math.min(requestedXfade, Math.floor(currLen / 2), Math.floor(nextLen / 2));
    const mergedLen = currLen + nextLen - xfade;
    const combined: Float32Array[] = [];

    for (let ch = 0; ch < targetChannels; ch += 1) {
      const out = new Float32Array(mergedLen);
      const a = current[ch]!;
      const b = next[ch]!;
      out.set(a.subarray(0, currLen - xfade), 0);
      for (let i = 0; i < xfade; i += 1) {
        const alpha = i / Math.max(1, xfade);
        out[currLen - xfade + i] = a[currLen - xfade + i]! * (1 - alpha) + b[i]! * alpha;
      }
      out.set(b.subarray(xfade), currLen);
      combined.push(out);
    }
    current = combined;
  }

  return {
    sampleRate: targetRate,
    channels: targetChannels,
    bitsPerSample: 16,
    samples: current,
  };
}

export function adjustWavGainAndSpeed(
  wav: WavData,
  options: { targetLufs: string; gainDb: number; tempo: number },
): WavData {
  const tempo = Math.max(0.5, Math.min(2, options.tempo || 1));
  const linearGain = Math.pow(10, (options.gainDb || 0) / 20);
  const normalizePeak = options.targetLufs !== '0' ? 0.89 : 1;

  const processed = wav.samples.map((channel) => {
    const targetLen =
      tempo === 1 ? channel.length : Math.max(1, Math.round(channel.length / tempo));
    const stretched = new Float32Array(targetLen);
    if (tempo === 1) {
      stretched.set(channel);
    } else {
      const ratio = (channel.length - 1) / Math.max(1, targetLen - 1);
      for (let i = 0; i < targetLen; i += 1) {
        const pos = i * ratio;
        const lo = Math.floor(pos);
        const hi = Math.min(channel.length - 1, lo + 1);
        const frac = pos - lo;
        stretched[i] = channel[lo]! * (1 - frac) + channel[hi]! * frac;
      }
    }

    let peak = 0;
    for (let i = 0; i < stretched.length; i += 1) {
      const abs = Math.abs(stretched[i]!);
      if (abs > peak) peak = abs;
    }
    const normFactor = options.targetLufs !== '0' && peak > 0.005 ? normalizePeak / peak : 1;
    const totalGain = normFactor * linearGain;

    for (let i = 0; i < stretched.length; i += 1) {
      stretched[i] = Math.max(-1, Math.min(1, stretched[i]! * totalGain));
    }
    return stretched;
  });

  return {
    sampleRate: wav.sampleRate,
    channels: wav.channels,
    bitsPerSample: 16,
    samples: processed,
  };
}
