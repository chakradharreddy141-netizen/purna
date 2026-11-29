export interface SubtitleCue {
  id: number;
  startMs: number;
  endMs: number;
  text: string;
}

export type SubtitleFormat = 'srt' | 'vtt' | 'lrc' | 'ass' | 'txt';

export function stripSubtitleTags(text: string): string {
  return text
    .replace(/\{\\[^}]*\}/g, '')
    .replace(/<[^>]+>/g, '')
    .replace(/\\N/g, '\n')
    .trim();
}

export function formatTimestampMs(ms: number, format: 'srt' | 'vtt' | 'ass' | 'lrc'): string {
  const clamped = Math.max(0, Math.round(ms));
  const hours = Math.floor(clamped / 3_600_000);
  const minutes = Math.floor((clamped % 3_600_000) / 60_000);
  const seconds = Math.floor((clamped % 60_000) / 1000);
  const millis = clamped % 1000;

  const pad2 = (n: number) => String(n).padStart(2, '0');
  const pad3 = (n: number) => String(n).padStart(3, '0');

  if (format === 'lrc') {
    const totalMins = Math.floor(clamped / 60_000);
    const centis = Math.floor((clamped % 1000) / 10);
    return `${pad2(totalMins)}:${pad2(seconds)}.${pad2(centis)}`;
  }

  if (format === 'ass') {
    const centis = Math.floor((clamped % 1000) / 10);
    return `${hours}:${pad2(minutes)}:${pad2(seconds)}.${pad2(centis)}`;
  }

  const sep = format === 'vtt' ? '.' : ',';
  return `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}${sep}${pad3(millis)}`;
}

export function parseTimestampToMs(raw: string): number {
  const clean = raw.trim().replace(',', '.');
  const parts = clean.split(':');
  if (parts.length === 2) {
    const mins = Number.parseInt(parts[0] ?? '0', 10);
    const secs = Number.parseFloat(parts[1] ?? '0');
    return Math.round((mins * 60 + secs) * 1000);
  }
  if (parts.length === 3) {
    const hours = Number.parseInt(parts[0] ?? '0', 10);
    const mins = Number.parseInt(parts[1] ?? '0', 10);
    const secs = Number.parseFloat(parts[2] ?? '0');
    return Math.round((hours * 3600 + mins * 60 + secs) * 1000);
  }
  throw new Error(`Invalid subtitle timestamp: "${raw}"`);
}

function parseSrtOrVtt(rawText: string): SubtitleCue[] {
  const normalized = rawText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const blocks = normalized.split(/\n{2,}/);
  const cues: SubtitleCue[] = [];
  let idx = 1;

  for (const block of blocks) {
    const lines = block
      .split('\n')
      .map((l) => l.trimEnd())
      .filter((l) => l.length > 0);
    if (lines.length === 0) continue;

    // Skip WEBVTT header / NOTE / STYLE blocks
    const firstUpper = lines[0]!.trim().toUpperCase();
    if (
      firstUpper.startsWith('WEBVTT') ||
      firstUpper.startsWith('NOTE') ||
      firstUpper.startsWith('STYLE') ||
      firstUpper.startsWith('REGION')
    ) {
      continue;
    }

    const timingLineIdx = lines.findIndex((line) => line.includes('-->'));
    if (timingLineIdx === -1) continue;

    const timingLine = lines[timingLineIdx]!;
    const match = timingLine.match(
      /((?:\d{1,2}:)?\d{2}:\d{2}(?:[.,]\d{1,3})?)\s*-->\s*((?:\d{1,2}:)?\d{2}:\d{2}(?:[.,]\d{1,3})?)/,
    );
    if (!match) continue;

    const startMs = parseTimestampToMs(match[1]!);
    const endMs = parseTimestampToMs(match[2]!);
    const body = lines.slice(timingLineIdx + 1).join('\n').trim();
    cues.push({
      id: idx++,
      startMs,
      endMs: Math.max(startMs + 200, endMs),
      text: body,
    });
  }
  return cues;
}

function parseAss(rawText: string): SubtitleCue[] {
  const cues: SubtitleCue[] = [];
  const lines = rawText.replace(/\r\n/g, '\n').split('\n');
  let formatCols: string[] = [];
  let idx = 1;

  for (const line of lines) {
    const trimmed = line.trim();
    if (/^Format:/i.test(trimmed) && formatCols.length === 0) {
      formatCols = trimmed
        .slice(7)
        .split(',')
        .map((c) => c.trim().toLowerCase());
      continue;
    }
    if (!/^Dialogue:/i.test(trimmed)) continue;

    const payload = trimmed.slice(9).trimStart();
    const colCount = formatCols.length > 0 ? formatCols.length : 10;
    const parts: string[] = [];
    let cursor = 0;
    for (let i = 0; i < colCount - 1; i += 1) {
      const comma = payload.indexOf(',', cursor);
      if (comma === -1) break;
      parts.push(payload.slice(cursor, comma).trim());
      cursor = comma + 1;
    }
    parts.push(payload.slice(cursor).trim());

    const startIdx = formatCols.indexOf('start');
    const endIdx = formatCols.indexOf('end');
    const textIdx = formatCols.indexOf('text');
    const startRaw = parts[startIdx >= 0 ? startIdx : 1];
    const endRaw = parts[endIdx >= 0 ? endIdx : 2];
    const textRaw = parts[textIdx >= 0 ? textIdx : 9] ?? '';
    if (!startRaw || !endRaw) continue;

    cues.push({
      id: idx++,
      startMs: parseTimestampToMs(startRaw),
      endMs: parseTimestampToMs(endRaw),
      text: textRaw.replace(/\\N/g, '\n'),
    });
  }
  return cues;
}

function parseLrc(rawText: string): SubtitleCue[] {
  const entries: Array<{ startMs: number; text: string }> = [];
  const lines = rawText.replace(/\r\n/g, '\n').split('\n');

  for (const line of lines) {
    const matches = [...line.matchAll(/\[(\d{1,3}:\d{2}(?:\.\d{1,3})?)\]/g)];
    if (matches.length === 0) continue;
    const text = line.replace(/\[(\d{1,3}:\d{2}(?:\.\d{1,3})?)\]/g, '').trim();
    if (!text) continue;
    for (const m of matches) {
      entries.push({ startMs: parseTimestampToMs(m[1]!), text });
    }
  }

  entries.sort((a, b) => a.startMs - b.startMs);
  return entries.map((entry, idx) => {
    const next = entries[idx + 1];
    const defaultEnd = entry.startMs + 3500;
    const endMs = next ? Math.min(defaultEnd, Math.max(entry.startMs + 400, next.startMs - 50)) : defaultEnd;
    return { id: idx + 1, startMs: entry.startMs, endMs, text: entry.text };
  });
}

export function detectSubtitleFormat(rawText: string, mime?: string): SubtitleFormat {
  if (mime === 'text/vtt' || /^\uFEFF?WEBVTT(?:\s|$)/i.test(rawText.trim())) return 'vtt';
  if (mime === 'text/x-ssa' || /^\[Script Info\]/im.test(rawText)) return 'ass';
  if (mime === 'text/lrc' || /^\[(?:\d{1,3}:\d{2}(?:\.\d{1,3})?)\]/m.test(rawText)) return 'lrc';
  return 'srt';
}

export function parseSubtitles(rawText: string, sourceMime?: string): SubtitleCue[] {
  const fmt = detectSubtitleFormat(rawText, sourceMime);
  if (fmt === 'ass') return parseAss(rawText);
  if (fmt === 'lrc') return parseLrc(rawText);
  return parseSrtOrVtt(rawText);
}

export function transformSubtitleCues(
  cues: SubtitleCue[],
  options: { shiftMs?: number; stripHtmlTags?: boolean; fixOverlaps?: boolean },
): SubtitleCue[] {
  const shiftMs = options.shiftMs ?? 0;
  const shifted = cues
    .map((cue, idx) => {
      const startMs = Math.max(0, cue.startMs + shiftMs);
      const minDur = Math.max(200, cue.endMs - cue.startMs);
      const endMs = Math.max(startMs + minDur, cue.endMs + shiftMs);
      const rawText = options.stripHtmlTags ? stripSubtitleTags(cue.text) : cue.text.trim();
      return {
        id: idx + 1,
        startMs,
        endMs,
        text: rawText,
      };
    })
    .filter((cue) => cue.text.length > 0)
    .sort((a, b) => a.startMs - b.startMs);

  if (options.fixOverlaps) {
    for (let i = 0; i < shifted.length - 1; i += 1) {
      const curr = shifted[i]!;
      const next = shifted[i + 1]!;
      if (curr.endMs > next.startMs) {
        curr.endMs = Math.max(curr.startMs + 200, next.startMs - 10);
      }
    }
  }

  return shifted.map((cue, idx) => ({ ...cue, id: idx + 1 }));
}

export function serializeSubtitles(cues: SubtitleCue[], targetFormat: SubtitleFormat): string {
  if (targetFormat === 'txt') {
    return cues.map((c) => c.text).join('\n');
  }

  if (targetFormat === 'lrc') {
    return cues
      .map((c) => `[${formatTimestampMs(c.startMs, 'lrc')}]${c.text.replace(/\n+/g, ' ')}`)
      .join('\n');
  }

  if (targetFormat === 'ass') {
    const header = [
      '[Script Info]',
      'Title: Converted by Purna',
      'ScriptType: v4.00+',
      'WrapStyle: 0',
      'ScaledBorderAndShadow: yes',
      'PlayResX: 1920',
      'PlayResY: 1080',
      '',
      '[V4+ Styles]',
      'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
      'Style: Default,Arial,54,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,2,1,2,40,40,48,1',
      '',
      '[Events]',
      'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ];
    const events = cues.map(
      (c) =>
        `Dialogue: 0,${formatTimestampMs(c.startMs, 'ass')},${formatTimestampMs(c.endMs, 'ass')},Default,,0,0,0,,${c.text.replace(/\r?\n/g, '\\N')}`,
    );
    return [...header, ...events].join('\n');
  }

  if (targetFormat === 'vtt') {
    const body = cues
      .map(
        (c) =>
          `${formatTimestampMs(c.startMs, 'vtt')} --> ${formatTimestampMs(c.endMs, 'vtt')}\n${c.text}`,
      )
      .join('\n\n');
    return `WEBVTT\n\n${body}\n`;
  }

  // SRT default
  return `${cues
    .map(
      (c, i) =>
        `${i + 1}\n${formatTimestampMs(c.startMs, 'srt')} --> ${formatTimestampMs(c.endMs, 'srt')}\n${c.text}`,
    )
    .join('\n\n')}\n`;
}
