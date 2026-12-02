import Link from 'next/link';

export default function NotFound() {
  return (
    <div className="mx-auto max-w-xl py-12">
      <section
        className="space-y-5 rounded-lg border p-6 sm:p-8"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border)',
          boxShadow: 'var(--shadow-subtle)',
        }}
      >
        <div className="space-y-2">
          <span
            className="inline-block rounded border px-2 py-0.5 font-mono text-xs font-medium"
            style={{
              backgroundColor: 'var(--bg-muted)',
              borderColor: 'var(--border)',
              color: 'var(--ink-secondary)',
            }}
          >
            404
          </span>
          <h1 className="font-display text-2xl font-semibold" style={{ color: 'var(--ink-primary)' }}>
            Tool or page not found
          </h1>
          <p className="text-sm leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
            That route does not match any registered workbench tool or workflow view.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Link
            href="/"
            className="inline-flex min-h-[44px] items-center rounded-md px-4 text-sm font-medium transition-opacity hover:opacity-90"
            style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-ink)' }}
          >
            Return to workbench
          </Link>
          <Link
            href="/workflows"
            className="inline-flex min-h-[44px] items-center rounded-md border px-4 text-sm font-medium transition-colors hover:bg-[var(--bg-muted)]"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border)',
              color: 'var(--ink-primary)',
            }}
          >
            Open Workflows
          </Link>
        </div>
      </section>
    </div>
  );
}
