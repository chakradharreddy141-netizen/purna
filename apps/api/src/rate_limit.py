"""In-memory / Redis per-IP sliding window rate limiter for FastAPI routes."""

from __future__ import annotations

import threading
import time
from collections import deque

from fastapi import HTTPException, Request


class SlidingWindowRateLimiter:
    def __init__(self, limit_per_min: int) -> None:
        self.limit = max(1, limit_per_min)
        self._lock = threading.Lock()
        self._buckets: dict[str, deque[float]] = {}

    def check(self, key: str) -> None:
        now = time.time()
        window_start = now - 60.0
        with self._lock:
            dq = self._buckets.setdefault(key, deque())
            while dq and dq[0] < window_start:
                dq.popleft()
            if len(dq) >= self.limit:
                raise HTTPException(
                    status_code=429,
                    detail=f"Rate limit exceeded ({self.limit} requests/min). Please retry shortly.",
                )
            dq.append(now)


def client_ip_from_request(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.client.host if request.client else "unknown"
