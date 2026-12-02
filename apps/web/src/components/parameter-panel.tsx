'use client';

import type { ParameterField } from '@purna/core';

interface ParameterPanelProps {
  fields: ParameterField[];
  values: Record<string, unknown>;
  onChange: (key: string, value: unknown) => void;
  idPrefix?: string;
}

export function ParameterPanel({
  fields,
  values,
  onChange,
  idPrefix = 'param',
}: ParameterPanelProps) {
  const visibleFields = fields.filter((field) => {
    if ((field.key === 'customWidth' || field.key === 'customHeight') && values.preset !== undefined) {
      return values.preset === 'custom';
    }
    if (field.key === 'quality' && (values.format === 'png' || values.targetFormat === 'png')) {
      return false;
    }
    return true;
  });

  if (visibleFields.length === 0) {
    return (
      <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
        No configurable options required for this tool.
      </p>
    );
  }

  return (
    <div className="space-y-4">
      {visibleFields.map((field) => {
        const currentValue = values[field.key] ?? field.defaultValue;
        const fieldId = `${idPrefix}-${field.key}`;

        if (field.type === 'select') {
          return (
            <div key={field.key} className="space-y-1.5">
              <label
                htmlFor={fieldId}
                className="block text-xs font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {field.label}
              </label>
              <select
                id={fieldId}
                value={String(currentValue)}
                onChange={(e) => onChange(field.key, e.target.value)}
                className="min-h-[40px] w-full rounded-md border px-2.5 text-sm"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border)',
                  color: 'var(--ink-primary)',
                }}
              >
                {field.options.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              {field.description && (
                <p className="text-xs leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
                  {field.description}
                </p>
              )}
            </div>
          );
        }

        if (field.type === 'slider') {
          const numVal = typeof currentValue === 'number' ? currentValue : field.defaultValue;
          return (
            <div key={field.key} className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor={fieldId}
                  className="text-xs font-medium"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  {field.label}
                </label>
                <span
                  className="font-mono text-xs tabular-nums"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {numVal}
                  {field.unit ? ` ${field.unit}` : ''}
                </span>
              </div>
              <input
                id={fieldId}
                type="range"
                min={field.min}
                max={field.max}
                step={field.step}
                value={numVal}
                onChange={(e) => onChange(field.key, Number(e.target.value))}
                className="range-touch w-full accent-[var(--accent)]"
              />
              {field.description && (
                <p className="text-xs leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
                  {field.description}
                </p>
              )}
            </div>
          );
        }

        if (field.type === 'toggle') {
          const checked = Boolean(currentValue);
          return (
            <div key={field.key} className="space-y-1.5">
              <label
                htmlFor={fieldId}
                className="flex cursor-pointer items-center justify-between gap-3 rounded-md border px-3 py-2.5"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border)',
                }}
              >
                <span className="text-xs font-medium" style={{ color: 'var(--ink-primary)' }}>
                  {field.label}
                </span>
                <input
                  id={fieldId}
                  type="checkbox"
                  checked={checked}
                  onChange={(e) => onChange(field.key, e.target.checked)}
                  className="h-4 w-4 rounded accent-[var(--accent)]"
                />
              </label>
              {field.description && (
                <p className="text-xs leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
                  {field.description}
                </p>
              )}
            </div>
          );
        }

        if (field.type === 'textarea') {
          return (
            <div key={field.key} className="space-y-1.5">
              <label
                htmlFor={fieldId}
                className="block text-xs font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {field.label}
              </label>
              <textarea
                id={fieldId}
                rows={field.rows ?? 4}
                value={String(currentValue ?? '')}
                placeholder={field.placeholder}
                onChange={(e) => onChange(field.key, e.target.value)}
                className="w-full rounded-md border p-2.5 font-mono text-xs leading-relaxed"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border)',
                  color: 'var(--ink-primary)',
                }}
              />
              {field.description && (
                <p className="text-xs leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
                  {field.description}
                </p>
              )}
            </div>
          );
        }

        return (
          <div key={field.key} className="space-y-1.5">
            <label
              htmlFor={fieldId}
              className="block text-xs font-medium"
              style={{ color: 'var(--ink-secondary)' }}
            >
              {field.label}
            </label>
            <input
              id={fieldId}
              type="text"
              value={String(currentValue ?? '')}
              placeholder={field.placeholder}
              onChange={(e) => onChange(field.key, e.target.value)}
              className="min-h-[40px] w-full rounded-md border px-3 font-mono text-xs"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border)',
                color: 'var(--ink-primary)',
              }}
            />
            {field.description && (
              <p className="text-xs leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
                {field.description}
              </p>
            )}
          </div>
        );
      })}
    </div>
  );
}
