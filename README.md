# Purna (पूर्ण)

**A local-first, privacy-preserving universal file workbench built for zero-setup browser execution, multi-hop format conversion graphs, offline PWA reliability, and optional hybrid cloud compute.**

Live Web Workbench: https://purna-phi.vercel.app

Purna replaces single-purpose upload-first file utilities with one unified workspace capable of executing **90 tools across 11 domains**. Every dropped file is identified via header magic-byte inspection rather than trusting file extensions, then automatically routed to either lazy-loaded WebAssembly and Web Worker engines on your device or an optional Docker cloud queue for heavyweight system conversions such as LibreOffice, Calibre, Ghostscript, 7-Zip, and native FFmpeg. Zero API keys are required to run client tools, multi-hop graph pipelines, or local IndexedDB workflow automation.

```mermaid
flowchart LR
    Input["File Drop or Paste (OmniBox / Share Sheet)"] --> Detect["Magic-Byte Detector + ConversionGraph (Dijkstra)"]
    Detect -->|"Local WASM / Web Worker Route"| Browser["Isolated Browser Workers (COOP/COEP + OPFS + IndexedDB)"]
    Detect -->|"Heavy Native Route (Hybrid)"| API["FastAPI Gateway (/v1/files/presign, /v1/jobs, SSE)"]
    API -->|"Direct Presigned PUT"| Storage["Cloudflare R2 / MinIO (60-Min TTL Janitor)"]
    API -->|"Celery / Redis"| Workers["Isolated Worker Pools (docs_books_archives / media_transcode)"]
    Browser --> Chain["ChainingBar + Saved JSON Recipes (/workflows)"]
    Workers --> Chain
```

## Core Architecture & Engineering Highlights

At the center of the monorepo, `packages/core` houses the tool registry, binary signature sniffer, weighted shortest-hop router (`ConversionGraph`), edge parameter registry, Zod workflow recipe schemas, and sequential step executor (`executeWorkflowSteps`). Output bytes from any step pass cleanly in memory or through Origin Private File System (OPFS) scratch directories into downstream tools via `<ChainingBar />`, and multi-step chains can be exported as portable JSON recipes or replayed in batch mode on `/workflows`.

To unlock multithreaded WebAssembly tools including `@ffmpeg/ffmpeg` (`SharedArrayBuffer`) across modern desktop and mobile browsers, `apps/web` serves strict Cross-Origin Isolation headers (`Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: credentialless`) paired with `Cross-Origin-Resource-Policy: same-origin` on `/wasm/` and `/workers/`. Offline precaching and installable PWA behavior run through `@serwist/turbopack`, while initial JS payload transfers on `/` stay lean by compiling all heavy worker runtimes (`pdf-engine`, `images-engine`, `spreadsheets-engine`, `docs-engine`, `archives-engine`, `ebooks-engine`, `fonts-engine`, `media-engine`, `ai-engine`, and `local-engine`) as lazily loaded Web Workers.

For operations that exceed browser memory or require full OS binaries, `apps/api` orchestrates presigned direct-to-object-store uploads and Server-Sent Events (SSE) progress updates into memory-capped Celery containers under `workers/`. Standard S3 and Cloudflare R2 lifecycle policies enforce a 24-hour (`1` day) minimum expiration window at the bucket rule layer, so `infra/scripts/configure_bucket_ttl.py` provisions that 1-day lifecycle backstop plus incomplete multipart cleanup while the `janitor` Celery Beat schedule sweeps S3/R2 and temporary disk buffers every `5` minutes to permanently delete objects older than `OBJECT_TTL_SEC` (`3600` seconds).

## Capabilities Across 11 Domains

| Domain | Sample Capabilities & Formats | Primary Execution |
| :--- | :--- | :--- |
| **Documents & Office** | DOCX inspector, metadata sanitizer, merge/split/compare, Markdown/HTML/PDF conversion, PPTX extractor/builder, ODT/RTF/EML/ICS utilities, LibreOffice Pro PDF export | Browser Workers + Cloud `docs_books_archives` |
| **PDF Workbench** | Merge, split, rotate, watermark, Bates numbering, N-up imposition, AcroForm fill/flatten, irreversible redaction, comparison, PDF encryption/unlock, Office export Pro | Browser (`pdf-lib` / `pdfjs-dist`) + PyMuPDF/Ghostscript Pro |
| **Images & Vectors** | Bulk PNG/JPEG/WebP/AVIF transcoding, resize/crop/aspect padding, SVGO optimizer, EXIF inspector/stripper, `.ico` favicon packs, palette & QR studio, HEIC/PSD/Camera RAW Pro | Browser (`wasm-vips` / Canvas) + ImageMagick Pro |
| **Spreadsheets & Data** | XLSX/CSV/TSV/JSON/Apache Parquet cross-conversion, row cleaning & deduplication, workbook merge/split, PII masking, browser SQL analytics (`@duckdb/duckdb-wasm`), Polars Pro | Browser (`SheetJS` + DuckDB-WASM) + Polars Cloud |
| **Archives & Packages** | Archive inspector, ZIP/TAR/TAR.GZ (`tgz`)/GZIP compression, selective extraction, ZIP diffing & OS junk removal, 7z/RAR AES-256 Pro | Browser (`fflate`) + `py7zr` / `7z` Cloud |
| **E-Books & Fonts** | EPUB inspector & chapter extractor, Markdown/HTML to EPUB 3 builder, CBZ comic archive converter, Calibre MOBI/AZW3/EPUB Pro, TTF/OTF/WOFF2 font inspector & SVG text vectorizer | Browser (`opentype.js`) + Calibre Cloud |
| **Audio & Video** | Trim, cut, fade, crossfade merge, format/bitrate conversion, loudness normalization, video compression/resize, audio extraction, animated GIF/WebP generation | Browser (`@ffmpeg/ffmpeg` WASM) + Native FFmpeg Cloud |
| **Subtitles & Local OCR** | SRT, WebVTT, ASS, and LRC subtitle conversion, time-shifting, cleaning, track burn/muxing, offline optical character recognition | Browser (`tesseract.js`) + Optional GPU AI Worker |
| **Dev, Crypto & Forensics** | JSON/YAML/XML/TOML/INI formatter, SHA-256/512 checksum verifier, text diff, Base64/Base32/Hex codec, JWT decoder, AES-256-GCM encryption, X.509 inspector, SQL formatter, HAR scrubber | Browser Web Crypto & Pure TS Workers |

## Repository Structure

| Path | Responsibility |
| :--- | :--- |
| `packages/core` | `90`-tool registry, magic-byte signatures, Dijkstra `ConversionGraph`, parameter serialization, Zod workflow schemas, multi-hop pipeline runner |
| `apps/web` | Next.js App Router workbench, lazy esbuild Web Workers, `/workflows` visual builder and batch runner, Serwist PWA, standalone Docker & Vercel configs |
| `apps/api` | FastAPI compute gateway (`/v1/health`, `/v1/files/presign`, `/v1/jobs`, SSE status streams, `/v1/ai/status`, `/v1/ai/document`), rate limiter, HMAC local disk fallback |
| `workers/docs-books-archives` | Memory-capped Celery worker (`2g` limit) bundling LibreOffice Writer/Calc/Impress, Pandoc, Calibre, Poppler, `qpdf`, Ghostscript, `p7zip-full`, and PyMuPDF |
| `workers/media-transcode` | Memory-capped Celery worker (`4g` limit) bundling native `ffmpeg`, ImageMagick, `libvips`, and `libheif` |
| `workers/ai` | Opt-in GPU AI microservice (`/ai/v1/whisper`, `/ai/v1/ocr`, `/ai/v1/document`) supporting `faster-whisper`, `paddleocr`, Gemini, and OpenAI-compatible endpoints |
| `infra/` | Local and production Compose definitions (`docker-compose.yml`, `docker-compose.prod.yml`), Caddy TLS reverse proxy (`caddy/Caddyfile`), R2/MinIO TTL initializer, optional Supabase schema |
| `apps/mobile` | Capacitor iOS & Android shell preconfigured for OS Share Sheet file intents (`AndroidManifest.xml`, `Info.plist`) and native sharing |
| `apps/desktop` | Tauri v2 desktop wrapper exposing shell-free Rust commands (`detect_native_binaries`, `run_native_ffmpeg`, `run_native_7z`, `batch_convert_folder`) |
| `.github/workflows/ci.yml` | GitHub Actions workflow automating TypeScript, ESLint, Vitest, Next.js production builds, and FastAPI Pytest validation |

## Local Development Quick Start

All local browser tools, multi-hop graph execution, and IndexedDB workflows run with zero external infrastructure. Adding the FastAPI process locally in HMAC disk-presign mode also exercises PyMuPDF, Polars, `py7zr`, and local `ffmpeg` without requiring Redis or Docker.

```bash
# 1. Install JavaScript dependencies and build core package
npm install
npm run build --workspace=@purna/core

# 2. Launch the Next.js workbench (http://localhost:3000)
npm run dev
```

For optional cloud-queue execution locally alongside the web server, create a Python virtual environment inside `apps/api` and launch Uvicorn from the repository root with `PYTHONPATH=.` so both `apps.api` and `workers` packages resolve cleanly.

```bash
cd apps/api
python -m venv .venv
# Linux / macOS:
source .venv/bin/activate
# Windows PowerShell:
# .\.venv\Scripts\Activate.ps1
pip install -r requirements.txt

# From repository root (c:\Users\chakr\Projects\Antigravity\purna on Windows):
PYTHONPATH=. apps/api/.venv/Scripts/python.exe -m uvicorn apps.api.src.main:app --host 127.0.0.1 --port 8000
```

To test the complete Linux container stack locally (`redis`, `minio`, `bucket-init`, `api`, `worker-docs`, `worker-media`, `janitor`, and optional `ai-worker`), run Docker Compose from the repository root.

```bash
docker compose -f infra/docker-compose.yml up --build
# Include optional GPU AI service on port 8010:
docker compose -f infra/docker-compose.yml --profile ai up --build
```

## Production Deployment Architecture

The recommended cross-device production topology hosts `@purna/web` on Vercel (`apps/web/vercel.json`) for global edge latency and automatic HTTPS across desktop, mobile PWA, and native shells, paired with `infra/docker-compose.prod.yml` and Caddy Auto-HTTPS (`infra/caddy/Caddyfile`) running the API gateway, Redis, isolated workers, and 60-minute janitor against Cloudflare R2 ephemeral storage. Set Root Directory to `apps/web` in Vercel (which installs workspace dependencies from the monorepo root, builds `@purna/core` cleanly first, and sets strict COOP/COEP/CORP headers on static assets) and point `NEXT_PUBLIC_API_URL` to your HTTPS API domain.

```bash
# 1. Prepare backend production environment (Cloudflare R2 + Caddy Auto-HTTPS)
cp infra/.env.prod.example infra/.env.prod
# Configure PURNA_API_SITE, CORS_ORIGINS, CORS_ORIGIN_REGEX, SIGNING_SECRET, and R2 keys

# 2. Launch production API, workers, Redis, janitor, and Caddy reverse proxy
docker compose --env-file infra/.env.prod -f infra/docker-compose.prod.yml up -d --build
```

Optional Docker profiles inside `infra/docker-compose.prod.yml` let you adapt the stack to single-server or custom environments cleanly: `--profile fullstack` builds and starts `apps/web/Dockerfile` (`NEXT_STANDALONE=1`), `--profile selfhosted-s3` launches an internal MinIO server when Cloudflare R2 is not used, and `--profile ai` enables `workers/ai`.

## Environment Configuration Reference

Copy `.env.example` to `.env` for local hybrid overrides or `infra/.env.prod.example` to `infra/.env.prod` for container production. All external AI and database sync keys are strictly opt-in.

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `NEXT_PUBLIC_API_URL` | `http://localhost:8000` | Base URL used by `apps/web` for cloud job dispatch and `/v1/ai` status queries |
| `CORS_ORIGINS` | `http://localhost:3000,http://localhost:3456` | Comma-separated exact origins permitted by FastAPI CORS middleware |
| `CORS_ORIGIN_REGEX` | empty | Optional regex pattern allowing dynamic preview origins such as `^https://[a-zA-Z0-9-]+\.vercel\.app$` |
| `STORAGE_MODE` | `auto` | Selects `s3` automatically when `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` are set, else local HMAC disk store |
| `DISPATCH_MODE` | `auto` | Selects `celery` automatically when `CELERY_BROKER_URL` is set, else local in-process async runner |
| `S3_ENDPOINT` / `S3_PUBLIC_ENDPOINT` | `http://localhost:9000` | Server-to-storage endpoint and browser-facing presign URL endpoint for R2, MinIO, or S3 |
| `S3_BUCKET` / `S3_REGION` | `purna-ephemeral` / `us-east-1` | Ephemeral storage bucket name and signing region (use `auto` for Cloudflare R2) |
| `OBJECT_TTL_SEC` | `3600` | Object retention horizon in seconds enforced by the Celery Beat janitor sweep |
| `MAX_UPLOAD_MB` / `RATE_LIMIT_PER_MIN` | `500` / `120` | Upload payload cap and sliding-window IP rate limit enforced by `apps/api` |
| `SIGNING_SECRET` | dev fallback | Cryptographic secret used to sign local presigned upload and download URLs |
| `AI_WORKER_URL` | empty | Optional URL to standalone `workers/ai` GPU container for Whisper, PaddleOCR, and LLM tasks |
| `OPENAI_API_KEY` / `OPENAI_BASE_URL` | empty / OpenAI URL | Optional OpenAI-compatible key and endpoint (works with Ollama, LM Studio, and vLLM) |
| `GEMINI_API_KEY` | empty | Optional Google Gemini API key for `/v1/ai/document` summarization and schema extraction |
| `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` | empty | Optional Supabase credentials for remote recipe backup via `infra/supabase/workflows.sql` |
| `CAPACITOR_SERVER_URL` | empty | Hosted HTTPS origin URL loaded by Capacitor mobile builds (`apps/mobile`) |

## Mobile & Desktop Native Shells

Under `apps/mobile`, Capacitor configures OS Share Sheet receivers (`ACTION_SEND`, `ACTION_SEND_MULTIPLE`, `ACTION_VIEW` in `AndroidManifest.xml` and `CFBundleDocumentTypes` in `Info.plist`) along with native share export hooks (`shareOrDownloadArtifact` in `apps/web/src/lib/native-bridge.ts`). Set `CAPACITOR_SERVER_URL` to your HTTPS deployment URL (such as `https://purna-phi.vercel.app`), install dependencies inside `apps/mobile`, and run `npm run cap:sync`, `npm run cap:open:android`, or `npm run cap:open:ios`.

Under `apps/desktop`, Tauri v2 wraps Purna with sandboxed Rust commands (`detect_native_binaries`, `run_native_ffmpeg`, `run_native_7z`, and `batch_convert_folder` in `apps/desktop/src-tauri/src/main.rs`) using explicit argument arrays without shell invocation, paired with standalone builds (`npm run build:standalone --workspace=@purna/web`). On a host with Rust (`rustup`) installed, run `npm run tauri:dev --workspace=@purna/desktop` or `npm run tauri:build --workspace=@purna/desktop`.

## Verification & Quality Gates

All workspace validation suites are mirrored in `.github/workflows/ci.yml` and run cleanly from the repository root.

```bash
npm run build --workspace=@purna/core
npm run typecheck
npm run lint
npm run test
npm run build --workspace=@purna/web
# Optional standalone server bundle check:
npm run build:standalone --workspace=@purna/web
# FastAPI, security, worker, AI & CORS tests:
PYTHONPATH=. apps/api/.venv/Scripts/pytest.exe apps/api/tests -v
```
