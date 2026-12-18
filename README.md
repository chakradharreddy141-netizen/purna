# Purna (पूर्ण)

[![Purna CI](https://github.com/chakradharreddy141-netizen/purna/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/chakradharreddy141-netizen/purna/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/License-MIT-teal.svg)](LICENSE) [![Security Policy](https://img.shields.io/badge/Security-Hardened-blue.svg)](SECURITY.md)

**A local-first, privacy-preserving universal file workbench built for zero-setup browser execution, multi-hop format conversion graphs, offline PWA reliability, headless Node CLI pipelines, and optional hybrid cloud compute.**

Live Web Workbench: https://purna-phi.vercel.app

Purna replaces single-purpose upload-first file utilities with one unified workspace capable of executing **90 tools across 11 domains**. Every dropped file is identified via header magic-byte inspection rather than trusting file extensions, then automatically routed to either lazy-loaded WebAssembly and Web Worker engines on your device or an optional hardened Docker cloud queue for heavyweight native conversions such as LibreOffice, Calibre, Ghostscript, 7-Zip, and native FFmpeg. Zero API keys are required to run client tools, multi-hop graph pipelines, or local IndexedDB workflow automation.

```mermaid
flowchart LR
    Input["File Drop or Paste (OmniBox / Share Sheet)"] --> Detect["Magic-Byte Detector + ConversionGraph (Dijkstra)"]
    Detect -->|"Local WASM / Web Worker Route"| Browser["Isolated Browser Workers (COOP/COEP + OPFS + IndexedDB)"]
    Detect -->|"Heavy Native Route (Hybrid)"| API["FastAPI Gateway (/v1/uploads/presign, /v1/jobs, SSE)"]
    API -->|"Direct Presigned PUT"| Storage["Cloudflare R2 / MinIO (60-Min TTL Janitor)"]
    API -->|"Celery / Redis"| Workers["Isolated Worker Pools (docs_books_archives / media_transcode)"]
    Browser --> Chain["ChainingBar + Saved JSON Recipes (/workflows)"]
    Workers --> Chain
```

## Prepare images for repeat deliveries

1. Open [Workflows](https://purna-phi.vercel.app/workflows#images) or select images on the home page and choose **Resize and compare**.
2. Start with website images (1600 px WebP), social posts (1080 px JPEG) or thumbnails (640 px WebP). Use **Options** to adjust encoding, size and quality. Save a named workflow to reuse its settings in this browser.
3. Add your files and run the batch. Open **Compare** to move the divider by touch, mouse or arrow keys. Retry individual failures or download the successful results as a ZIP. Duplicate names receive numbered suffixes.

The image presets run on device. A saved workflow stores the recipe. For a simple conversion, **Pin** remembers a local format pair without retaining a filename or file contents.

## Core Architecture & Engineering Highlights

At the center of the monorepo, `packages/core` houses the tool registry with honest `Core` and `Beta` stability tiers, binary signature sniffer, weighted shortest-hop router (`ConversionGraph`), edge parameter registry, Zod workflow recipe schemas, sequential step executor (`executeWorkflowSteps`), and a bundled headless CLI (`purna`). Output bytes from any step pass cleanly in memory or through Origin Private File System (OPFS) scratch directories into downstream tools via `<ChainingBar />`, and multi-step chains can be exported as portable JSON recipes or replayed in batch mode on `/workflows` or from a terminal. Architectural rationales are documented in [ADR 001](docs/adr/001-dijkstra-conversion-graph.md), [ADR 002](docs/adr/002-coop-coep-worker-isolation.md), and [ADR 003](docs/adr/003-dual-layer-ephemeral-ttl.md).

To unlock multithreaded WebAssembly tools including `@ffmpeg/ffmpeg` (`SharedArrayBuffer`) across desktop and iOS Safari browsers, `apps/web` serves strict Cross-Origin Isolation headers (`Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`) paired with `Cross-Origin-Resource-Policy: same-origin` across static routes, `/wasm/`, and `/workers/` (and `Cross-Origin-Resource-Policy: cross-origin` in Caddy for API responses). Offline precaching runs through `@serwist/turbopack` with network-first revisioned worker fetching so users always receive bugfixes on `/workers/*` immediately without clearing browser storage, while initial JS payloads on `/` stay lean through lazy domain worker loading.

For operations exceeding browser memory or requiring native system binaries, `apps/api` orchestrates presigned direct-to-object-store uploads, fail-closed `SIGNING_SECRET` validation in S3 and production modes, privacy-safe structured JSON logs, archive Zip-Slip and zip-bomb bounds checking, a locked-down ImageMagick `policy.xml`, dropped Linux container capabilities with read-only root filesystems, strict L3+L7 outbound worker isolation via `s3-egress-proxy` (keeping workers on `internal_net` with no general internet egress), and Server-Sent Events (SSE) progress updates. Standard S3 and Cloudflare R2 lifecycle policies enforce a 24-hour (`1` day) minimum expiration window at the bucket rule layer, so `infra/scripts/configure_bucket_ttl.py` provisions that 1-day lifecycle backstop while the `janitor` Celery Beat schedule sweeps S3/R2 and temporary buffers every `5` minutes to permanently delete objects older than `OBJECT_TTL_SEC` (`3600` seconds). Full threat-model details live in [SECURITY.md](SECURITY.md).

## Purna vs Traditional Online Converters

| Property | Traditional Upload Converters | Purna Local-First Architecture |
| :--- | :--- | :--- |
| **Default Execution** | Uploads every byte to remote servers | Runs WASM and Web Workers in browser memory and OPFS |
| **Multi-Step Pipelines** | Manual download and re-upload per tool | Dijkstra conversion routing, `<ChainingBar />`, and saved JSON recipes |
| **Offline & Air-Gapped Use** | Broken without internet connectivity | Installable Serwist PWA plus headless `@purna/core` Node CLI |
| **Cloud Queue Retention** | Opaque server retention policies | 60-minute Celery Beat janitor sweep backed by 1-day R2/S3 lifecycle |
| **Container & File Safety** | Shared multi-tenant servers | Magic-byte checks, ZIP bomb bounds, ImageMagick policy, read-only containers |

## Capabilities & Stability Tiers Across 11 Domains

Every tool displays a transparent stability tier badge. **Core (`21` flagship tools)** covers high-frequency utilities hardened across browser workers and regression suites, including `pdf-merge`, `pdf-split`, `pdf-compress`, `pdf-extract-text`, `pdf-to-images`, `image-convert`, `image-resize`, `svg-optimize`, `spreadsheet-convert`, `data-clean-dedupe`, `duckdb-sql`, `archive-inspector`, `archive-create`, `archive-extract`, `data-formatter`, `checksum-verifier`, `ocr-extract`, `docx-convert`, `markdown-to-docx`, `video-compress`, and `audio-convert`. **Beta (`69` specialized tools)** covers niche forensic utilities, experimental native fallbacks, and heavy multi-engine transforms.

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

## Measured Local Core Benchmarks

Measured locally on Node `v25.8.2` (`win32` `x64`) using `npm run bench --workspace=@purna/core` (`packages/core/src/bench.ts`), warming engines once and reporting median latency and process resident set size (`RSS`).

| Workload | Input Size | Output Size | Median Latency | Process RSS |
| :--- | :--- | :--- | :--- | :--- |
| `pdf-merge` (`2x10` pages via `pdf-lib`) | `5,569 B` | `4,852 B` | `15.6 ms` | `102.4 MB` |
| `markdown-to-docx` (`120` sections) | `10,474 B` | `10,411 B` | `20.45 ms` | `126.7 MB` |
| `spreadsheet-convert` (`2,000`-row CSV to Parquet via DuckDB) | `50,279 B` | `19,022 B` | `161.32 ms` | `415.0 MB` |
| `checksum-verifier` (`1 MiB` SHA-256, SHA-512, SHA-1) | `1,048,576 B` | `572 B` | `10.5 ms` | `427.9 MB` |

## Repository Structure

| Path | Responsibility |
| :--- | :--- |
| `packages/core` | `90`-tool registry with `Core`/`Beta` tiers, magic-byte signatures, Dijkstra `ConversionGraph`, parameter serialization, Zod workflow schemas, headless Node CLI (`dist/cli.mjs`), and benchmarks (`dist/bench.mjs`) |
| `apps/web` | Next.js App Router workbench, lazy esbuild Web Workers, `/workflows` visual builder and batch runner, Serwist PWA with network-first workers, standalone Docker & Vercel configs |
| `apps/api` | FastAPI compute gateway (`/v1/health`, `/v1/uploads/presign`, `/v1/jobs`, SSE status streams, `/v1/ai/status`, `/v1/ai/document`), fail-closed `SIGNING_SECRET` validation, structured JSON request/job logs, rate limiter, HMAC disk fallback |
| `workers/docs-books-archives` | Memory-capped Celery worker (`2g` limit) bundling LibreOffice Writer/Calc/Impress, Pandoc, Calibre, Poppler, `qpdf`, Ghostscript, `p7zip-full`, PyMuPDF, and `safe_extract_zip` bomb/traversal protection |
| `workers/media-transcode` | Memory-capped Celery worker (`4g` limit) bundling native `ffmpeg`, ImageMagick locked down via `policy.xml`, `libvips`, and `libheif` |
| `workers/ai` | Opt-in GPU AI microservice (`/ai/v1/whisper`, `/ai/v1/ocr`, `/ai/v1/document`) supporting `faster-whisper`, `paddleocr`, Gemini, and OpenAI-compatible endpoints |
| `infra/` | Local and hardened production Compose definitions (`docker-compose.yml`, `docker-compose.prod.yml`), Caddy TLS reverse proxy (`caddy/Caddyfile`), R2/MinIO TTL initializer, optional Supabase schema |
| `apps/mobile` | **Experimental Scaffold**: Capacitor Android & iOS manifest intents (`AndroidManifest.xml`, `Info.plist`) and native share bridge (native project folders not yet generated) |
| `apps/desktop` | **Experimental Scaffold**: Tauri v2 Rust shell exposing `detect_native_binaries`, `run_native_ffmpeg`, `run_native_7z`, and `batch_convert_folder` (`cargo test` verified in CI; static desktop bundle WIP) |
| `docs/adr/` | Architecture Decision Records documenting Dijkstra conversion routing, COOP/COEP worker isolation, and dual-layer ephemeral storage TTL |
| `.github/` | GitHub Actions CI (`workflows/ci.yml`) and weekly Dependabot security update configuration (`dependabot.yml`) |

## Local Development & Headless CLI

All local browser tools, multi-hop graph execution, IndexedDB workflows, and Node CLI pipelines run with zero external infrastructure.

```bash
# 1. Install JavaScript dependencies and build @purna/core (library, CLI, benchmarks)
npm install
npm run build --workspace=@purna/core

# 2. Launch the Next.js workbench (http://localhost:3000)
npm run dev

# 3. Or run a saved JSON workflow recipe headlessly from the CLI
node packages/core/dist/cli.mjs list
node packages/core/dist/cli.mjs run ./recipe.json ./input.csv --out ./purna-out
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

# From repository root:
PYTHONPATH=. uvicorn apps.api.src.main:app --host 127.0.0.1 --port 8000
```

To test the complete Linux container stack locally (`redis`, `minio`, `bucket-init`, `api`, `worker-docs`, `worker-media`, `janitor`, and optional `ai-worker`), run Docker Compose from the repository root.

```bash
docker compose -f infra/docker-compose.yml up --build
# Include optional GPU AI service on port 8010:
docker compose -f infra/docker-compose.yml --profile ai up --build
```

## Production Deployment Architecture

The recommended cross-device production topology hosts `@purna/web` on Vercel (`apps/web/vercel.json`) for global edge latency and automatic HTTPS across desktop, mobile PWA, and native shells, paired with `infra/docker-compose.prod.yml` and Caddy Auto-HTTPS (`infra/caddy/Caddyfile`) running the API gateway, isolated Redis, read-only capability-dropped workers, and 60-minute janitor against Cloudflare R2 ephemeral storage. Set Root Directory to `apps/web` in Vercel (which installs workspace dependencies from the monorepo root, builds `@purna/core` cleanly first, and sets strict COOP/COEP/CORP headers on static assets) and point `NEXT_PUBLIC_API_URL` to your HTTPS API domain. Direct-to-R2 presigned browser `PUT` uploads require an R2 bucket CORS rule allowing your web origin (`PUT`, `GET`, `HEAD`, exposing `ETag`), which `infra/scripts/configure_bucket_ttl.py` applies automatically when `CORS_ORIGINS` is provided.

```bash
# 1. Prepare backend production environment (Cloudflare R2 + Caddy Auto-HTTPS)
cp infra/.env.prod.example infra/.env.prod
# Configure PURNA_API_SITE, CORS_ORIGINS, CORS_ORIGIN_REGEX, 64-char SIGNING_SECRET, and R2 keys

# 2. Launch hardened production API, workers, Redis, janitor, and Caddy reverse proxy
docker compose --env-file infra/.env.prod -f infra/docker-compose.prod.yml up -d --build
```

Optional Docker profiles inside `infra/docker-compose.prod.yml` adapt the stack cleanly: `--profile fullstack` builds and starts `apps/web/Dockerfile` (`NEXT_STANDALONE=1`), `--profile selfhosted-s3` launches an internal MinIO server when Cloudflare R2 is not used, and `--profile ai` enables `workers/ai`.

## Environment Configuration Reference

Copy `.env.example` to `.env` for local hybrid overrides or `infra/.env.prod.example` to `infra/.env.prod` for container production. All external AI and database sync keys are strictly opt-in.

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `PURNA_ENV` | unset | Set to `production` to enforce fail-closed startup checks (including mandatory `SIGNING_SECRET`) |
| `NEXT_PUBLIC_API_URL` | `http://localhost:8000` | Base URL used by `apps/web` for cloud job dispatch and `/v1/ai` status queries |
| `CORS_ORIGINS` | `http://localhost:3000,http://localhost:3456` | Comma-separated exact origins permitted by FastAPI CORS middleware |
| `CORS_ORIGIN_REGEX` | empty | Optional team-scoped preview regex such as `^https://purna(?:-[a-zA-Z0-9-]+)?-<VERCEL_TEAM_SLUG>\.vercel\.app$` |
| `STORAGE_MODE` | `auto` | Selects `s3` automatically when `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` are set, else local HMAC disk store |
| `DISPATCH_MODE` | `auto` | Selects `celery` automatically when `CELERY_BROKER_URL` is set, else local in-process async runner |
| `S3_ENDPOINT` / `S3_PUBLIC_ENDPOINT` | `http://localhost:9000` | Server-to-storage endpoint and browser-facing presign URL endpoint for R2, MinIO, or S3 |
| `S3_BUCKET` / `S3_REGION` | `purna-ephemeral` / `us-east-1` | Ephemeral storage bucket name and signing region (use `auto` for Cloudflare R2) |
| `OBJECT_TTL_SEC` | `3600` | Object retention horizon in seconds enforced by the Celery Beat janitor sweep |
| `MAX_UPLOAD_MB` / `RATE_LIMIT_PER_MIN` | `500` / `120` | Upload payload cap and sliding-window IP rate limit enforced by `apps/api` |
| `SIGNING_SECRET` | dev fallback (local only) | Cryptographic secret (`>= 24` chars required in `production` or `s3` mode) used to sign URLs |
| `AI_WORKER_URL` | empty | Optional URL to standalone `workers/ai` GPU container for Whisper, PaddleOCR, and LLM tasks |
| `OPENAI_API_KEY` / `OPENAI_BASE_URL` | empty / OpenAI URL | Optional OpenAI-compatible key and endpoint (works with Ollama, LM Studio, and vLLM) |
| `GEMINI_API_KEY` | empty | Optional Google Gemini API key for `/v1/ai/document` summarization and schema extraction |
| `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` | empty | Optional Supabase credentials for remote recipe backup via `infra/supabase/workflows.sql` |
| `CAPACITOR_SERVER_URL` | empty | Hosted HTTPS origin URL loaded by Capacitor mobile builds (`apps/mobile`) |

## Experimental Mobile & Desktop Scaffolds

Both `apps/mobile` and `apps/desktop` are early incubator scaffolds rather than packaged app-store releases, while `@purna/web`, `@purna/core`, the CLI, `apps/api`, and Docker workers serve as the production-hardened stack. Under `apps/mobile`, Capacitor manifest files (`AndroidManifest.xml` and `Info.plist`) and outbound native share integration (`shareOrDownloadArtifact` in `apps/web/src/lib/native-bridge.ts`) are wired; full `android/` Gradle and `ios/` Xcode generation (`npx cap add android` / `npx cap add ios` with `CAPACITOR_SERVER_URL`) remains to be initialized before native compilation. Under `apps/desktop`, Tauri v2 defines Rust commands (`detect_native_binaries`, `run_native_ffmpeg`, `run_native_7z`, and `batch_convert_folder` in `apps/desktop/src-tauri/src/main.rs`) verified by `cargo test` in CI, while standalone static WebView asset packaging and UI command invocation remain experimental.

## Verification, Contributing & License

All workspace validation suites are mirrored in `.github/workflows/ci.yml` and run cleanly from the repository root. See [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines and [LICENSE](LICENSE) for MIT licensing terms.

```bash
npm run build --workspace=@purna/core
npm run typecheck
npm run lint
npm run test --workspace=@purna/core
npm run test --workspace=@purna/web
npm run build --workspace=@purna/web
npm run test:e2e --workspace=@purna/web
npm run build:standalone --workspace=@purna/web
PYTHONPATH=. apps/api/.venv/Scripts/pytest.exe apps/api/tests -v
```
