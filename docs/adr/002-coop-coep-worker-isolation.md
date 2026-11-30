# ADR 002: COOP and COEP Header Strategy with Domain Web Worker Isolation

## Status

Accepted

## Context

Modern client-side engines such as `ffmpeg.wasm` (`@ffmpeg/core-mt`) and `wasm-vips` require `SharedArrayBuffer` and Pthreads to perform responsive transcoding in the browser. Browsers gate `SharedArrayBuffer` behind cross-origin isolation headers (`Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: credentialless`), while single-threaded JavaScript bundling in Next.js server components cannot absorb 20 MB WebAssembly runtimes directly.

## Decision

Purna isolates the main React UI thread from compute engines using dedicated browser Web Workers per domain (`/workers/pdf-engine.js`, `/workers/docs-engine.js`, `/workers/images-engine.js`, `/workers/spreadsheets-engine.js`, `/workers/archives-engine.js`, `/workers/media-engine.js`, `/workers/ai-engine.js`, and `/workers/dev-text-engine.js`) wrapped in Comlink RPC proxies. Both [next.config.ts](../../apps/web/next.config.ts) and [vercel.json](../../apps/web/vercel.json) apply COOP and COEP headers globally, while [sw.ts](../../apps/web/src/app/sw.ts) applies a `NetworkFirst` policy with worker URL revision parameters so browser PWA caches pick up worker logic updates immediately while keeping immutable WASM binaries fast.

## Consequences

Heavy format conversions stay non-blocking on 60 FPS mobile and desktop viewports, Web Workers initialize lazily only when invoked, and stale service-worker logic cannot pin users to outdated converters after a deploy.
