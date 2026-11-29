'use client';

import type { DiffLineEntry, DiffPreviewData } from '@purna/core';

interface SplitRow {
  left: DiffLineEntry | null;
  right: DiffLineEntry | null;
}

function pairHunkForSplit(lines: DiffLineEntry[]): SplitRow[] {
  const rows: SplitRow[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    if (line.type === 'context') {
      rows.push({ left: line, right: line });
      i += 1;
      continue;
    }

    const removes: DiffLineEntry[] = [];
    const adds: DiffLineEntry[] = [];
    while (i < lines.length && lines[i]!.type === 'remove') {
      removes.push(lines[i]!);
      i += 1;
    }
    while (i < lines.length && lines[i]!.type === 'add') {
      adds.push(lines[i]!);
      i += 1;
    }

    const maxLen = Math.max(removes.length, adds.length);
    for (let j = 0; j < maxLen; j += 1) {
      rows.push({ left: removes[j] ?? null, right: adds[j] ?? null });
    }
  }

  return rows;
}

export function DiffPreview({ data }: { data: DiffPreviewData }) {
  return (
    <div
      className="overflow-hidden rounded-lg border"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border)',
      }}
    >
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5 text-xs"
        style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-muted)' }}
      >
        <span className="font-mono truncate" style={{ color: 'var(--ink-secondary)' }}>
          {data.leftName} -&gt; {data.rightName}
        </span>

        <div className="flex items-center gap-3 font-mono tabular-nums">
          <span style={{ color: 'var(--diff-add-ink)' }}>+{data.additions}</span>
          <span style={{ color: 'var(--diff-del-ink)' }}>-{data.deletions}</span>
        </div>
      </div>

      {data.identical ? (
        <div className="px-4 py-8 text-center text-sm" style={{ color: 'var(--ink-muted)' }}>
          Both inputs are identical under the current diff options.
        </div>
      ) : (
        <div className="max-h-[460px] overflow-auto font-mono text-xs">
          {data.hunks.map((hunk, hunkIdx) => (
            <div key={`${hunk.header}-${hunkIdx}`}>
              <div
                className="border-y px-3 py-1 text-[11px]"
                style={{
                  borderColor: 'var(--border)',
                  backgroundColor: 'var(--bg-muted)',
                  color: 'var(--ink-muted)',
                }}
              >
                {hunk.header}
              </div>

              {data.viewMode === 'split' ? (
                <div className="divide-y" style={{ borderColor: 'var(--border)' }}>
                  {pairHunkForSplit(hunk.lines).map((row, rowIdx) => (
                    <div
                      key={rowIdx}
                      className="grid grid-cols-1 sm:grid-cols-2"
                      style={{ borderColor: 'var(--border)' }}
                    >
                      <div
                        className="flex gap-2 border-b sm:border-b-0 sm:border-r px-3 py-1"
                        style={{
                          borderColor: 'var(--border)',
                          backgroundColor:
                            row.left?.type === 'remove' ? 'var(--diff-del-bg)' : undefined,
                          color:
                            row.left?.type === 'remove'
                              ? 'var(--diff-del-ink)'
                              : 'var(--ink-primary)',
                        }}
                      >
                        <span
                          className="w-8 shrink-0 select-none text-right tabular-nums"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          {row.left?.oldLineNumber ?? ''}
                        </span>
                        <span className="whitespace-pre-wrap break-all">
                          {row.left ? row.left.content : ''}
                        </span>
                      </div>

                      <div
                        className="flex gap-2 px-3 py-1"
                        style={{
                          backgroundColor:
                            row.right?.type === 'add' ? 'var(--diff-add-bg)' : undefined,
                          color:
                            row.right?.type === 'add'
                              ? 'var(--diff-add-ink)'
                              : 'var(--ink-primary)',
                        }}
                      >
                        <span
                          className="w-8 shrink-0 select-none text-right tabular-nums"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          {row.right?.newLineNumber ?? ''}
                        </span>
                        <span className="whitespace-pre-wrap break-all">
                          {row.right ? row.right.content : ''}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div>
                  {hunk.lines.map((line, lineIdx) => {
                    const bg =
                      line.type === 'add'
                        ? 'var(--diff-add-bg)'
                        : line.type === 'remove'
                          ? 'var(--diff-del-bg)'
                          : undefined;
                    const ink =
                      line.type === 'add'
                        ? 'var(--diff-add-ink)'
                        : line.type === 'remove'
                          ? 'var(--diff-del-ink)'
                          : 'var(--ink-primary)';
                    const prefix =
                      line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' ';

                    return (
                      <div
                        key={lineIdx}
                        className="flex gap-2 px-3 py-0.5"
                        style={{ backgroundColor: bg, color: ink }}
                      >
                        <span
                          className="w-7 shrink-0 select-none text-right tabular-nums"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          {line.oldLineNumber ?? ''}
                        </span>
                        <span
                          className="w-7 shrink-0 select-none text-right tabular-nums"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          {line.newLineNumber ?? ''}
                        </span>
                        <span className="w-3 shrink-0 select-none">{prefix}</span>
                        <span className="whitespace-pre-wrap break-all">{line.content}</span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
