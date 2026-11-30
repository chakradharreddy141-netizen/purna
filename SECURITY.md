# Security Policy

## Threat Model and Privacy Guarantees

Purna splits document and media processing between an offline browser sandbox and an optional isolated cloud compute tier. For local tools running on WebAssembly Web Workers, uploaded bytes stay inside browser memory and the Origin Private File System without issuing network requests for file payloads. You can verify client-side isolation in Chromium DevTools by opening the Network tab during any local conversion and confirming zero payload uploads leave the origin.

When a workflow explicitly selects a cloud tool or runs a fallback for oversized media, files travel over HTTPS directly to a presigned S3-compatible bucket or ephemeral local staging directory, never through public CDN caches. Uploaded artifacts and generated outputs are swept by the Celery beat janitor every 300 seconds once older than 3600 seconds, backed by a 1-day S3 bucket lifecycle safety policy configured by [configure_bucket_ttl.py](infra/scripts/configure_bucket_ttl.py).

## Hardening Controls

Production FastAPI deployments (`PURNA_ENV=production` or `STORAGE_MODE=s3`) enforce fail-closed startup validation in [config.py](apps/api/src/config.py) and refuse to start if `SIGNING_SECRET` is unset, weak, or left at a placeholder value. Server-side file ingestion checks magic bytes in [sandbox.py](workers/shared/sandbox.py) to block disguised executables before invoking LibreOffice, Calibre, QPDF, 7-Zip, FFmpeg, or ImageMagick. Archive extraction in `safe_extract_zip` rejects Zip-Slip path traversal, Windows drive prefixes, symbolic links, excessive entry counts above 2000 files, decompressed byte totals above 512 MiB, and suspicious compression ratios over 100:1 both in ZIP metadata and during streamed chunk reads. Media worker containers ship with a locked-down [policy.xml](workers/media-transcode/policy.xml) disabling scriptable and network delegates (`PS`, `EPS`, `PDF`, `XPS`, `SVG`, `MVG`, `MSL`, `URL`, `HTTP`, `HTTPS`, `FTP`, `CAPTION`) and capping image dimensions and memory usage. All production Compose containers run with dropped Linux capabilities, `no-new-privileges:true`, read-only root filesystems on API and worker containers with bounded non-executable `/tmp` tmpfs mounts, and network segmentation keeping Redis isolated from public ingress.

## Reporting a Vulnerability

Do not open public GitHub issues for sensitive security bugs. Email details privately to `chakri.automates@gmail.com` with steps to reproduce, the affected component (`packages/core`, `apps/web`, `apps/api`, or worker pools), and any sample payloads. You will receive an acknowledgement within 72 hours, followed by coordinated remediation and disclosure once patched.
