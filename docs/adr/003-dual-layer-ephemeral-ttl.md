# ADR 003: Dual-Layer Ephemeral Storage TTL and Janitor Sweeper

## Status

Accepted

## Context

Cloud worker queues and Cloudflare R2 object buckets handle large or complex jobs that exceed mobile browser memory budgets. Standard S3 and R2 bucket lifecycle policies enforce a minimum 24-hour expiration granularity, whereas Purna promises strict 60-minute object auto-deletion so uploaded user documents never linger at rest overnight.

## Decision

Purna enforces a two-layer expiration design combining [configure_bucket_ttl.py](../../infra/scripts/configure_bucket_ttl.py) and [celery_app.py](../../apps/api/src/celery_app.py). Bucket initialization applies a 1-day S3 lifecycle rule plus automatic abort of incomplete multipart uploads as an unbreakable cloud fallback. Above that floor, Celery Beat runs `sweep-expired-objects-every-5-minutes` on a 300-second cadence inside an isolated janitor container to permanently purge objects older than `OBJECT_TTL_SEC` (3600 seconds by default), while job cancellation deletes uploaded input and output keys immediately.

## Consequences

User files in optional cloud storage stay bounded within an operational 60-minute window plus at most 5 minutes between janitor sweeps, while bucket lifecycle XML protects against accidental janitor downtime.
