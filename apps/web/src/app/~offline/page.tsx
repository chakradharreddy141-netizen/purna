import Link from 'next/link';

export default function OfflinePage() {
  return (
    <div className="mx-auto flex max-w-lg flex-col items-start gap-4 px-4 py-16">
      <h1 className="font-display text-2xl font-semibold">You are currently offline</h1>
      <p className="text-sm leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
        Purna caches its local shell for offline work. Revisit any previously cached tool or
        reconnect to fetch uncached routes.
      </p>
      <Link
        href="/"
        className="inline-flex min-h-[44px] items-center rounded-md px-4 text-sm font-medium"
        style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-ink)' }}
      >
        Return to workbench
      </Link>
    </div>
  );
}
