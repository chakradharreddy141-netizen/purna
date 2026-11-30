# Contributing to Purna

Thank you for contributing to Purna. The repository is structured as an npm workspace paired with Python FastAPI and Celery worker packages.

## Repository Layout

Core domain handlers, conversion graph routing, magic-byte file detection, recipe schemas, and the headless CLI live inside `packages/core`. The Next.js App Router frontend, Serwist service worker configuration, and Web Worker orchestration live inside `apps/web`. Optional cloud job dispatch routes live in `apps/api`, while heavy native pipelines (LibreOffice, Calibre, Poppler, QPDF, 7-Zip, Polars, FFmpeg, and ImageMagick) live inside `workers/`.

## Local Development Setup

Install JavaScript workspace dependencies from the repository root with `npm install`, build `@purna/core` with `npm run build --workspace=@purna/core`, and start the Next.js development server with `npm run dev --workspace=@purna/web`. For optional Python backend development, create a virtual environment inside `apps/api` using Python 3.12+, install `apps/api/requirements.txt` and `workers/docs-books-archives/requirements.txt`, and run Uvicorn with `apps.api.src.main:app`.

## Code Quality and Verification

Before opening a pull request, make sure `@purna/core` builds cleanly, TypeScript passes with zero errors (`npm run typecheck`), ESLint passes (`npm run lint`), Vitest tests pass across the monorepo (`npm run test`), and Next.js standalone production output builds without warnings (`npm run build:standalone --workspace=@purna/web`). When modifying FastAPI or worker sandboxing logic, also run `pytest apps/api/tests -v`. Keep new tools aligned with `ToolConfigSchema` in `packages/core/src/registry/schema.ts`, assign an honest `core` or `beta` tier, and cover corrupted or malformed input edge cases with regression tests.
