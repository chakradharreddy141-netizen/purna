'use client';

import type { TablePreviewData } from '@purna/core';

export function TablePreview({ data }: { data: TablePreviewData }) {
  return (
    <div
      className="overflow-hidden rounded-lg border"
      style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border)' }}
      data-testid="table-preview"
    >
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5 text-xs"
        style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-muted)' }}
      >
        <span style={{ color: 'var(--ink-primary)' }}>
          {data.summaryText ?? `${data.totalRowCount} row(s) x ${data.columns.length} column(s)`}
        </span>
        <div className="flex items-center gap-2 font-mono tabular-nums" style={{ color: 'var(--ink-muted)' }}>
          {data.truncated && <span>Showing first {data.rows.length} rows</span>}
          {data.sheetNames && data.sheetNames.length > 0 && (
            <span>Sheets: {data.sheetNames.join(', ')}</span>
          )}
        </div>
      </div>

      {data.executedSql && (
        <div
          className="border-b px-4 py-2 font-mono text-xs"
          style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-canvas)', color: 'var(--ink-secondary)' }}
        >
          {data.executedSql}
        </div>
      )}

      {data.columns.length === 0 ? (
        <div className="px-4 py-8 text-center text-sm" style={{ color: 'var(--ink-muted)' }}>
          Query produced an empty result set.
        </div>
      ) : (
        <div className="max-h-[420px] overflow-auto">
          <table
            className="w-full border-collapse text-left text-xs"
            aria-label={
              data.summaryText ??
              `Data table preview with ${data.columns.length} column(s) and ${data.totalRowCount} row(s)`
            }
          >
            <thead>
              <tr
                className="sticky top-0 border-b"
                style={{ backgroundColor: 'var(--bg-muted)', borderColor: 'var(--border)' }}
              >
                {data.columns.map((col) => (
                  <th
                    key={col}
                    scope="col"
                    className="whitespace-nowrap px-3.5 py-2 font-mono font-medium"
                    style={{ color: 'var(--ink-secondary)' }}
                  >
                    {col}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y" style={{ borderColor: 'var(--border)' }}>
              {data.rows.map((row, rIdx) => (
                <tr key={rIdx} style={{ borderColor: 'var(--border)' }}>
                  {data.columns.map((col) => {
                    const val = row[col];
                    return (
                      <td
                        key={col}
                        className="max-w-[260px] truncate whitespace-nowrap px-3.5 py-2 font-mono tabular-nums"
                        style={{ color: val === null ? 'var(--ink-muted)' : 'var(--ink-primary)' }}
                      >
                        {val === null ? 'null' : String(val)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
