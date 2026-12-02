"""In-memory / Redis per-IP rate limiting, proxy-aware IP extraction, and public URL helpers."""

from __future__ import annotations

import os
import re
import threading
import time
from collections import deque

import redis
from fastapi import HTTPException, Request

from apps.api.src.config import Settings, get_settings

_UNSET = object()
_VALID_HOST_RE = re.compile(
    r"^(?:\[[0-9a-fA-F:]+\]|[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?)(?::\d{1,5})?$"
)


class SlidingWindowRateLimiter:
    """Per-IP rate limiter backed by Redis counters when REDIS_URL is set, with bounded local fallback."""

    def __init__(
        self,
        limit_per_min: int,
        *,
        redis_url: str | None | object = _UNSET,
        prefix: str = "purna:rl",
        prune_every: int = 256,
    ) -> None:
        self.limit = max(1, limit_per_min)
        self._lock = threading.Lock()
        self._buckets: dict[str, deque[float]] = {}
        self._prefix = prefix
        self._prune_every = max(1, prune_every)
        self._check_count = 0

        resolved_url = (
            (os.getenv("REDIS_URL") or "").strip() or None
            if redis_url is _UNSET
            else redis_url
        )
        self._redis: redis.Redis | None = None
        if isinstance(resolved_url, str) and resolved_url:
            try:
                self._redis = redis.Redis.from_url(
                    resolved_url,
                    decode_responses=True,
                    socket_connect_timeout=1.0,
                    socket_timeout=1.0,
                )
            except (redis.RedisError, ValueError):
                self._redis = None

    def _raise_limit(self) -> None:
        raise HTTPException(
            status_code=429,
            detail=f"Rate limit exceeded ({self.limit} requests/min). Please retry shortly.",
        )

    def _prune_expired_buckets_locked(self, window_start: float) -> None:
        for bucket_key in list(self._buckets):
            dq = self._buckets[bucket_key]
            while dq and dq[0] < window_start:
                dq.popleft()
            if not dq:
                del self._buckets[bucket_key]

    def _check_local(self, key: str) -> None:
        now = time.time()
        window_start = now - 60.0
        with self._lock:
            self._check_count += 1
            if self._check_count >= self._prune_every:
                self._check_count = 0
                self._prune_expired_buckets_locked(window_start)

            dq = self._buckets.setdefault(key, deque())
            while dq and dq[0] < window_start:
                dq.popleft()
            if len(dq) >= self.limit:
                self._raise_limit()
            dq.append(now)

    def check(self, key: str) -> None:
        if self._redis is not None:
            minute_bucket = int(time.time() // 60)
            redis_key = f"{self._prefix}:{key}:{minute_bucket}"
            try:
                count = int(self._redis.incr(redis_key))
                if count == 1:
                    self._redis.expire(redis_key, 65)
            except (redis.RedisError, OSError):
                # Degrade gracefully to local bucket enforcement if Redis is temporarily unreachable.
                self._check_local(key)
                return
            if count > self.limit:
                self._raise_limit()
            return

        self._check_local(key)


def client_ip_from_request(request: Request, trust_proxy_hops: int | None = None) -> str:
    """Extract client IP using rightmost trusted proxy hops so spoofed leftmost XFF entries are ignored."""
    hops = get_settings().trust_proxy_hops if trust_proxy_hops is None else trust_proxy_hops
    raw_headers = (
        request.headers.getlist("x-forwarded-for")
        if hasattr(request.headers, "getlist")
        else ([request.headers.get("x-forwarded-for")] if request.headers.get("x-forwarded-for") else [])
    )
    if hops > 0 and raw_headers:
        forwarded_ips = [ip.strip() for hdr in raw_headers for ip in hdr.split(",") if ip.strip()]
        if forwarded_ips:
            idx = max(0, len(forwarded_ips) - hops)
            return forwarded_ips[idx]
    return request.client.host if request.client else "unknown"


def resolve_public_api_base(request: Request, settings: Settings | None = None) -> str:
    """Derive public API base URL safely from PUBLIC_API_URL or validated Host + X-Forwarded-Proto."""
    resolved = settings or get_settings()
    if resolved.public_api_url:
        return resolved.public_api_url.rstrip("/")

    raw_proto = (request.headers.get("x-forwarded-proto") or request.url.scheme or "http").split(",")[0].strip().lower()
    proto = raw_proto if raw_proto in ("http", "https") else (request.url.scheme if request.url.scheme in ("http", "https") else "http")

    host = (request.headers.get("host") or request.url.netloc or "").strip()
    if not host or not _VALID_HOST_RE.fullmatch(host):
        raise HTTPException(status_code=400, detail="Invalid Host header.")
    return f"{proto}://{host}"


_upload_rate_limiter: SlidingWindowRateLimiter | None = None
_job_rate_limiter: SlidingWindowRateLimiter | None = None
_ai_rate_limiter: SlidingWindowRateLimiter | None = None


def _build_limiter(prefix: str) -> SlidingWindowRateLimiter:
    settings = get_settings()
    return SlidingWindowRateLimiter(
        settings.rate_limit_per_min,
        redis_url=settings.redis_url,
        prefix=prefix,
    )


def get_upload_rate_limiter() -> SlidingWindowRateLimiter:
    global _upload_rate_limiter
    if _upload_rate_limiter is None:
        _upload_rate_limiter = _build_limiter("purna:rl:upload")
    return _upload_rate_limiter


def get_job_rate_limiter() -> SlidingWindowRateLimiter:
    global _job_rate_limiter
    if _job_rate_limiter is None:
        _job_rate_limiter = _build_limiter("purna:rl:job")
    return _job_rate_limiter


def get_ai_rate_limiter() -> SlidingWindowRateLimiter:
    global _ai_rate_limiter
    if _ai_rate_limiter is None:
        _ai_rate_limiter = _build_limiter("purna:rl:ai")
    return _ai_rate_limiter
