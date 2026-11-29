# Purna Universal File Workbench

Purna is a privacy-first, local-first universal file conversion, editing, inspection, archival, and media workbench built around a single intelligent workspace. Rather than organizing separate tool microsites, Purna detects true binary formats with magic-byte sniffing and routes files across browser Web Workers, lazy-loaded WebAssembly toolchains, an optional Docker cloud queue for heavyweight native conversions, and multi-hop graph pipelines stored locally in IndexedDB. Zero third-party SaaS API keys are needed to run the core workbench offline.

## Architecture Overview

The repository is structured as an npm monorepo paired with isolated Python worker services and native platform wrappers. Core domain logic lives in `packages/core`, which defines `90` tools across `11` domains covering documents, books and EPUBs, images, PDFs, audio, video, spreadsheets, archives, developer/data utilities, security and forensics, and subtitles. It also implements Dijkstra shortest-hop pathfinding in `ConversionGraph`, parameter serialization for multi-hop graph edges, Zod workflow recipe validation, and a unified sequential step pipeline runner (`executeWorkflowSteps`).

The frontend in `apps/web` runs Next.js (`@purna/web`) configured with `@serwist/turbopack` for offline service-worker precaching and Cross-Origin Isolation headers (`Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: credentialless`) so multithreaded WebAssembly tools such as `@ffmpeg/ffmpeg` run directly inside browser Web Workers with `SharedArrayBuffer`. The OmniBox accepts arbitrary drops, inspects magic bytes, surfaces matching tools immediately, or resolves multi-hop target conversions (`Convert to target format`) and runs them client-side or across hybrid cloud queues. Tool outputs pass downstream via `<ChainingBar />` and an OPFS scratch workspace (`apps/web/src/lib/opfs.ts`) so multi-step sessions can be saved directly as reusable JSON recipes and batch-replayed on `/workflows`.

Heavyweight and system-native operations run in `apps/api` (FastAPI) and isolated container queues under `workers/`. The docs queue (`workers/docs-books-archives`) runs LibreOffice, Pandoc, Calibre, Ghostscript, `7z`, and `pymupdf` in memory-capped containers; the media queue (`workers/media-transcode`) executes native `ffmpeg`, `ffprobe`, and ImageMagick; and the optional GPU AI service (`workers/ai`) enables Whisper subtitle transcription, PaddleOCR table extraction, and provider-agnostic LLM document tasks when `AI_WORKER_URL`, `GEMINI_API_KEY`, or `OPENAI_API_KEY` is configured. Native desktop and mobile wrappers live in `apps/desktop` (Tauri v2 Rust command bridge for local `ffmpeg`, `7z`, and folder batch execution) and `apps/mobile` (Capacitor Android/iOS Share Sheet receivers and Capacitor `Share` / `Filesystem` export support).

## Monorepo Map

| Path | Role |
| :--- | :--- |
| `packages/core` | `90`-tool registry, magic-byte detector, Dijkstra graph router, Zod workflow schemas, multi-hop pipeline runner |
| `apps/web` | Next.js App Router workbench, lazy Web Workers (`@ffmpeg/ffmpeg`, `tesseract.js`, DuckDB/Arrow/Parquet, Sharp/Canvas/PDF), `/workflows` builder, Serwist offline PWA |
| `apps/api` | FastAPI gateway (`/v1/files/presign`, `/v1/jobs`, SSE job status stream, `/v1/ai/status`, `/v1/ai/document`, local HMAC object store) |
| `workers/docs-books-archives` | Isolated Celery worker (`docs_books_archives` queue, 2 GB limit) for Office, EPUB/MOBI, PDF compression, and 7z/RAR |
| `workers/media-transcode` | Isolated Celery worker (`media_transcode` queue, 4 GB limit) for native H.265/AV1, audio stems/transcode, RAW/TIFF/SVG |
| `workers/ai` | Optional GPU AI service (`faster-whisper`, `paddleocr`, Gemini or OpenAI-compatible LLM endpoints) |
| `infra/docker-compose.yml` | Full local stack: `redis`, `minio`, `bucket-init`, `api`, `worker-docs`, `worker-media`, `janitor`, and profile-gated `ai-worker` |
| `infra/scripts/configure_bucket_ttl.py` | Idempotent MinIO / Cloudflare R2 / S3 bucket creation with 1-day lifecycle safety rule and stale multipart cleanup |
| `infra/supabase/workflows.sql` | Optional RLS-protected Postgres table (`purna_workflow_recipes`) for cross-device workflow synchronization |
| `apps/mobile` | Capacitor Android & iOS project with OS Share Sheet intent filters (`AndroidManifest.xml`, `Info.plist`) |
| `apps/desktop` | Tauri v2 desktop wrapper exposing `detect_native_binaries`, `run_native_ffmpeg`, `run_native_7z`, and `batch_convert_folder` |

## Local Development Setup

Install Node.js dependencies from the repository root and create a Python virtual environment for the API service. All workspace commands run cleanly without Redis, MinIO, Docker, or cloud keys by using browser workers plus the FastAPI HMAC local fallback.

```bash
# 1. Install JS monorepo packages and build Web Workers
npm install
npm run build --workspace=@purna/core

# 2. Set up FastAPI Python environment (optional cloud fallback API)
cd apps/api
python -m venv .venv
# Linux / macOS:
source .venv/bin/activate
# Windows PowerShell:
# .\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
```

Start the Next.js workbench and optional local FastAPI gateway in separate terminals from the repository root (`c:\Users\chakr\Projects\Antigravity\purna` on Windows).

```bash
# Terminal 1: Web workbench (http://localhost:3000)
npm run dev

# Terminal 2: Optional local FastAPI cloud gateway (http://127.0.0.1:8000)
# Uses local HMAC disk presign and in-process dispatcher automatically when Redis/S3 are unset
cd apps/api
.venv/Scripts/python -m uvicorn apps.api.src.main:app --host 127.0.0.1 --port 8000
```

On Windows, run `uvicorn` from the repository root with `PYTHONPATH=.` so both `apps.api` and `workers` packages resolve cleanly (`apps\api\.venv\Scripts\python.exe -m uvicorn apps.api.src.main:app --host 127.0.0.1 --port 8000`).

## Environment Variables Reference

Copy `.env.example` to `.env` before customizing cloud storage, Redis queues, AI keys, or workflow syncing.

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `NEXT_PUBLIC_API_URL` | `http://localhost:8000` | Base URL used by `apps/web` for cloud job creation and `/v1/ai` status probes |
| `CORS_ORIGINS` | `http://localhost:3000,http://localhost:3456` | Comma-separated origins allowed by FastAPI CORS middleware |
| `STORAGE_MODE` | `auto` | `auto` switches to S3/R2 when `S3_ACCESS_KEY_ID` is set, otherwise uses HMAC signed local disk storage |
| `DISPATCH_MODE` | `auto` | `auto` switches to Celery when `CELERY_BROKER_URL` is set, otherwise uses the in-process worker runner |
| `S3_ENDPOINT` / `S3_PUBLIC_ENDPOINT` | `http://localhost:9000` | Internal container endpoint and browser-reachable presign endpoint for MinIO, R2, or AWS S3 |
| `S3_BUCKET` / `S3_REGION` | `purna-ephemeral` / `us-east-1` | Ephemeral bucket name and signing region (`auto` is supported for Cloudflare R2) |
| `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` | empty | Object storage credentials used by `apps/api`, Celery workers, and `configure_bucket_ttl.py` |
| `OBJECT_TTL_SEC` | `3600` | Maximum cloud object retention in seconds before Celery janitor sweeps delete uploaded artifacts |
| `MAX_UPLOAD_MB` / `RATE_LIMIT_PER_MIN` | `500` / `120` | Upload size limit and per-IP rate cap enforced by `apps/api` |
| `SIGNING_SECRET` | dev fallback | HMAC secret signing ephemeral upload/download URLs in local storage mode |
| `AI_WORKER_URL` | empty | Optional URL to `workers/ai` for Whisper, PaddleOCR, and remote LLM execution |
| `OPENAI_API_KEY` / `OPENAI_BASE_URL` | empty / OpenAI URL | Optional OpenAI-compatible API key and base URL (supports Ollama, LM Studio, vLLM) |
| `GEMINI_API_KEY` | empty | Optional Google Gemini API key for `/v1/ai/document` tasks |
| `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` | empty | Optional Supabase credentials enabling remote sync for workflow recipes saved in IndexedDB |
| `CAPACITOR_SERVER_URL` | empty | Hosted origin URL loaded by `apps/mobile` Capacitor wrapper |

## Docker Production Stack & Cloudflare R2 60-Minute Cleanup

Docker Compose provisions Redis, MinIO, automatic bucket lifecycle creation (`bucket-init`), FastAPI (`api`), both specialized workers (`worker-docs` with `2g` limit and `worker-media` with `4g` limit), and the Celery Beat `janitor` container. Add `--profile ai` whenever you also want the standalone GPU AI container listening on port `8010`.

```bash
# Core hybrid cloud stack (API, Redis, MinIO, docs/media workers, 60-min janitor)
docker compose -f infra/docker-compose.yml up --build

# Include optional GPU AI service on port 8010
docker compose -f infra/docker-compose.yml --profile ai up --build
```

Standard S3 and Cloudflare R2 lifecycle policies enforce a 24-hour (`1` day) minimum expiration granularity at the bucket rule level. To enforce strict 60-minute ephemeral deletion, run `infra/scripts/configure_bucket_ttl.py` during deployment (or let `bucket-init` execute it automatically) to configure the 1-day lifecycle backstop plus 1-day incomplete multipart upload abortion, while the `janitor` Celery Beat schedule sweeps S3/R2 and local temporary storage every `5` minutes and deletes all objects whose age exceeds `OBJECT_TTL_SEC` (`3600` seconds).

## Production Deployment (Vercel + Docker VPS / Cloudflare R2)

The recommended cross-device topology deploys `@purna/web` on Vercel for global HTTPS delivery across desktop, mobile PWA, and native wrappers while running the FastAPI gateway, Redis, isolated Celery workers (`worker-docs` and `worker-media`), janitor beat cleanup, and Caddy automatic TLS behind `infra/docker-compose.prod.yml` paired with Cloudflare R2. For `@purna/web` on Vercel, create a Vercel project pointing Root Directory to `apps/web` (governed by `apps/web/vercel.json`, which builds `@purna/core` first and preserves `Cross-Origin-Opener-Policy` and `Cross-Origin-Embedder-Policy` headers on static `/wasm/` and `/workers/` assets) and set `NEXT_PUBLIC_API_URL` to your HTTPS API domain (`https://api.yourdomain.com`).

For the backend cloud workers and API gateway on a Linux host, copy `infra/.env.prod.example` to `infra/.env.prod`, fill in `PURNA_API_SITE`, `CORS_ORIGINS` (including your Vercel domain and mobile/desktop origins), `CORS_ORIGIN_REGEX`, a random `SIGNING_SECRET`, and your Cloudflare R2 credentials (`S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_REGION=auto`), then launch the production containers with Docker Compose. Adding `--profile fullstack` also builds and serves `apps/web/Dockerfile` (`NEXT_STANDALONE=1`), adding `--profile selfhosted-s3` launches an internal MinIO instance instead of R2, and adding `--profile ai` enables the optional GPU AI container.

```bash
# 1. Start production API, heavy workers, Redis, janitor, and Caddy Auto-HTTPS (R2 storage)
docker compose --env-file infra/.env.prod -f infra/docker-compose.prod.yml up -d --build

# 2. Deploy Purna Web cleanly from apps/web to Vercel
vercel --prod --cwd apps/web
```

GitHub Actions validation in `.github/workflows/ci.yml` automatically runs `@purna/core` builds, `typecheck`, `lint`, `vitest`, `next build`, and `pytest` on pushes and pull requests to `main`.

## Optional Supabase Sync & Mobile / Desktop Wrappers

Saved multi-hop workflows always persist locally inside IndexedDB (`purna-workflows-v1`) with `localStorage` fallback and JSON import/export on `/workflows`. To add optional cross-device cloud backup without authentication lock-in, execute `infra/supabase/workflows.sql` inside your Supabase SQL Editor and configure `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY`.

For iOS and Android packaging under `apps/mobile`, set `CAPACITOR_SERVER_URL` to your HTTPS workbench origin (ensuring COOP/COEP headers are served cleanly for `SharedArrayBuffer`), install `@capacitor/*` dependencies inside `apps/mobile`, and run `npm run cap:sync`, `npm run cap:open:android`, or `npm run cap:open:ios`. Share intents (`ACTION_SEND`, `ACTION_SEND_MULTIPLE`, `ACTION_VIEW`) and iOS `CFBundleDocumentTypes` are preconfigured in `AndroidManifest.xml` and `Info.plist`, and artifacts export through `shareOrDownloadArtifact` in `apps/web/src/lib/native-bridge.ts`.

For desktop acceleration under `apps/desktop`, Tauri v2 pairs the Purna UI with sandboxed Rust `#[tauri::command]` invocations (`detect_native_binaries`, `run_native_ffmpeg`, `run_native_7z`, and `batch_convert_folder`) using explicit process argument arrays without invoking a shell. Install the Rust toolchain (`rustup`), install workspace dependencies inside `apps/desktop`, and launch `npm run tauri:dev --workspace=@purna/desktop` or build installers with `npm run tauri:build --workspace=@purna/desktop`.

## Verification Suite

Run core TypeScript checks, ESLint, Vitest unit and multi-hop pipeline tests, production Next.js compilation, and FastAPI Pytest validation from the repository root.

```bash
npm run typecheck
npm run lint
npm run test
npm run build
# FastAPI + optional AI route tests:
PYTHONPATH=. apps/api/.venv/Scripts/pytest.exe apps/api/tests -v
```
