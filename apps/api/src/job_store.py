"""Job status persistence and live pub/sub event streaming (Redis or local memory)."""

from __future__ import annotations

import asyncio
import json
import re
import threading
import time
from dataclasses import asdict, dataclass, field
from typing import Any, AsyncIterator

import redis
import redis.asyncio as aioredis

from apps.api.src.config import Settings, get_settings

_TERMINAL_STATUSES = ("completed", "failed", "cancelled")
_SENSITIVE_KEY_SUFFIXES = (
    "token",
    "password",
    "passwd",
    "passphrase",
    "secret",
    "apikey",
    "api_key",
    "authorization",
    "credential",
    "private_key",
    "privatekey",
)
_SECRET_TEXT_RE = re.compile(
    r"((?:[?&](?:key|token|sig|password|secret)=)[^&\s]+|(?:Bearer\s+)[A-Za-z0-9._\-+/=]+)",
    re.IGNORECASE,
)


def redact_sensitive_fields(value: Any) -> Any:
    """Recursively redact sensitive keys such as passwords or tokens from stored job dicts."""
    if isinstance(value, dict):
        cleaned: dict[str, Any] = {}
        for k, v in value.items():
            norm = str(k).strip().lower().replace("-", "_")
            if norm == "token" or norm.endswith(_SENSITIVE_KEY_SUFFIXES):
                cleaned[k] = "[REDACTED]"
            else:
                cleaned[k] = redact_sensitive_fields(v)
        return cleaned
    if isinstance(value, list):
        return [redact_sensitive_fields(item) for item in value]
    return value


def redact_secret_text(text: str | None) -> str | None:
    if text is None:
        return None
    return _SECRET_TEXT_RE.sub(
        lambda m: (m.group(0).split("=", 1)[0] + "=[REDACTED]")
        if "=" in m.group(0)
        else "Bearer [REDACTED]",
        text,
    )


def _event_dedupe_key(evt: dict[str, Any]) -> tuple[Any, ...]:
    updated = evt.get("updatedAt")
    rounded = round(float(updated), 4) if updated is not None else None
    return (evt.get("status"), evt.get("percent"), evt.get("message"), rounded)


@dataclass
class JobRecord:
    job_id: str
    tool_id: str
    queue: str
    status: str = "queued"
    percent: int = 0
    message: str = "Job queued"
    input_keys: list[dict[str, str]] = field(default_factory=list)
    output: dict[str, Any] | None = None
    error: str | None = None
    cancelled: bool = False
    created_at: float = field(default_factory=time.time)
    updated_at: float = field(default_factory=time.time)

    def to_event_dict(self) -> dict[str, Any]:
        return {
            "jobId": self.job_id,
            "toolId": self.tool_id,
            "queue": self.queue,
            "status": self.status,
            "percent": self.percent,
            "message": self.message,
            "output": self.output,
            "error": self.error,
            "updatedAt": self.updated_at,
        }


class JobStore:
    """Thread-safe job tracker supporting synchronous worker callbacks and async SSE subscribers."""

    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self._lock = threading.Lock()
        self._jobs: dict[str, JobRecord] = {}
        self._history: dict[str, list[dict[str, Any]]] = {}
        self._waiters: dict[str, list[tuple[asyncio.AbstractEventLoop, asyncio.Queue[dict[str, Any]]]]] = {}
        self._redis: redis.Redis | None = None
        self._async_redis: Any | None = None
        if settings.redis_url:
            self._redis = redis.Redis.from_url(settings.redis_url, decode_responses=True)

    def _redis_ttl_sec(self) -> int:
        return max(60, self.settings.object_ttl_sec * 2)

    def _evict_expired_locked(self, now: float | None = None) -> int:
        ttl_sec = max(1, self.settings.object_ttl_sec)
        cutoff = (now if now is not None else time.time()) - ttl_sec
        expired_ids = [jid for jid, rec in self._jobs.items() if rec.updated_at <= cutoff]
        for jid in expired_ids:
            self._jobs.pop(jid, None)
            self._history.pop(jid, None)
            if not self._waiters.get(jid):
                self._waiters.pop(jid, None)
        for jid in [k for k in self._history if k not in self._jobs]:
            self._history.pop(jid, None)
        return len(expired_ids)

    def evict_expired(self) -> int:
        with self._lock:
            return self._evict_expired_locked()

    def create_job(
        self,
        job_id: str,
        tool_id: str,
        queue: str,
        input_keys: list[dict[str, str]],
        summary: dict[str, Any] | None = None,
    ) -> JobRecord:
        safe_inputs = redact_sensitive_fields(input_keys)
        if summary is not None:
            _ = redact_sensitive_fields(summary)
        rec = JobRecord(job_id=job_id, tool_id=tool_id, queue=queue, input_keys=safe_inputs)
        evt = rec.to_event_dict()
        if self._redis is not None:
            ttl = self._redis_ttl_sec()
            with self._redis.pipeline() as pipe:
                pipe.setex(f"purna:job:{job_id}", ttl, json.dumps(asdict(rec)))
                pipe.rpush(f"purna:job_events:{job_id}", json.dumps(evt))
                pipe.expire(f"purna:job_events:{job_id}", ttl)
                pipe.publish(f"purna:chan:{job_id}", json.dumps(evt))
                pipe.execute()
            return rec

        with self._lock:
            self._evict_expired_locked()
            self._jobs[job_id] = rec
            self._history[job_id] = [evt]
        return rec

    def get_job(self, job_id: str) -> JobRecord | None:
        if self._redis is not None:
            raw = self._redis.get(f"purna:job:{job_id}")
            if not raw:
                return None
            return JobRecord(**json.loads(raw))
        with self._lock:
            self._evict_expired_locked()
            return self._jobs.get(job_id)

    def is_cancelled(self, job_id: str) -> bool:
        job = self.get_job(job_id)
        return bool(job and job.cancelled)

    def mark_cancelled(self, job_id: str) -> JobRecord | None:
        return self.publish_update(
            job_id,
            status="cancelled",
            percent=0,
            message="Job cancelled by user",
            cancelled=True,
        )

    def _apply_update(
        self,
        rec: JobRecord,
        *,
        status: str,
        percent: int,
        message: str,
        output: dict[str, Any] | None,
        error: str | None,
        cancelled: bool | None,
    ) -> dict[str, Any]:
        rec.status = status
        rec.percent = percent
        rec.message = redact_secret_text(message) or ""
        if output is not None:
            rec.output = redact_sensitive_fields(output)
        if error is not None:
            rec.error = redact_secret_text(error)
        if cancelled is not None:
            rec.cancelled = rec.cancelled or bool(cancelled)
        rec.updated_at = time.time()
        return rec.to_event_dict()

    def publish_update(
        self,
        job_id: str,
        *,
        status: str,
        percent: int,
        message: str,
        output: dict[str, Any] | None = None,
        error: str | None = None,
        cancelled: bool | None = None,
    ) -> JobRecord | None:
        if self._redis is not None:
            job_key = f"purna:job:{job_id}"
            events_key = f"purna:job_events:{job_id}"
            chan_key = f"purna:chan:{job_id}"
            ttl = self._redis_ttl_sec()
            for _ in range(8):
                with self._redis.pipeline() as pipe:
                    try:
                        pipe.watch(job_key)
                        raw = pipe.get(job_key)
                        if not raw:
                            pipe.unwatch()
                            return None
                        rec = JobRecord(**json.loads(raw))
                        if rec.cancelled and status != "cancelled":
                            pipe.unwatch()
                            return rec
                        evt = self._apply_update(
                            rec,
                            status=status,
                            percent=percent,
                            message=message,
                            output=output,
                            error=error,
                            cancelled=True if rec.cancelled else cancelled,
                        )
                        pipe.multi()
                        pipe.setex(job_key, ttl, json.dumps(asdict(rec)))
                        pipe.rpush(events_key, json.dumps(evt))
                        pipe.expire(events_key, ttl)
                        pipe.publish(chan_key, json.dumps(evt))
                        pipe.execute()
                        return rec
                    except redis.WatchError:
                        continue
            raise RuntimeError(f"Failed to update job {job_id} after concurrent Redis contention.")

        with self._lock:
            self._evict_expired_locked()
            rec = self._jobs.get(job_id)
            if not rec:
                return None
            if rec.cancelled and status != "cancelled":
                return rec
            evt = self._apply_update(
                rec,
                status=status,
                percent=percent,
                message=message,
                output=output,
                error=error,
                cancelled=True if rec.cancelled else cancelled,
            )
            self._history.setdefault(job_id, []).append(evt)
            waiters = list(self._waiters.get(job_id, []))

        for loop, q in waiters:
            loop.call_soon_threadsafe(q.put_nowait, evt)
        return rec

    async def subscribe(self, job_id: str) -> AsyncIterator[dict[str, Any]]:
        if self._async_redis is not None or self.settings.redis_url:
            owns_client = self._async_redis is None
            async_redis = (
                self._async_redis
                if self._async_redis is not None
                else aioredis.Redis.from_url(self.settings.redis_url, decode_responses=True)
            )
            pubsub = async_redis.pubsub()
            chan_key = f"purna:chan:{job_id}"
            events_key = f"purna:job_events:{job_id}"
            seen_keys: set[tuple[Any, ...]] = set()
            # Subscribe before reading history so zero events are missed in the gap.
            await pubsub.subscribe(chan_key)
            try:
                raw_hist = await async_redis.lrange(events_key, 0, -1)
                for item in raw_hist:
                    evt = json.loads(item)
                    dedupe_key = _event_dedupe_key(evt)
                    if dedupe_key in seen_keys:
                        continue
                    seen_keys.add(dedupe_key)
                    yield evt
                    if evt.get("status") in _TERMINAL_STATUSES:
                        return

                while True:
                    msg = await pubsub.get_message(ignore_subscribe_messages=True, timeout=0.5)
                    if msg and msg.get("type", "message") in ("message", "pmessage") and msg.get("data"):
                        evt = json.loads(msg["data"])
                        dedupe_key = _event_dedupe_key(evt)
                        if dedupe_key in seen_keys:
                            continue
                        seen_keys.add(dedupe_key)
                        yield evt
                        if evt.get("status") in _TERMINAL_STATUSES:
                            return
                    else:
                        await asyncio.sleep(0.02)
            finally:
                try:
                    await pubsub.unsubscribe(chan_key)
                except Exception:
                    pass
                for closable in (pubsub, async_redis if owns_client else None):
                    if closable is None:
                        continue
                    try:
                        if hasattr(closable, "aclose"):
                            await closable.aclose()
                        else:
                            await closable.close()
                    except Exception:
                        pass
            return

        loop = asyncio.get_running_loop()
        q: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        with self._lock:
            history = list(self._history.get(job_id, []))
            terminal = bool(history and history[-1].get("status") in _TERMINAL_STATUSES)
            if not terminal:
                self._waiters.setdefault(job_id, []).append((loop, q))

        try:
            for evt in history:
                yield evt
                if evt.get("status") in _TERMINAL_STATUSES:
                    return
            while True:
                evt = await q.get()
                yield evt
                if evt.get("status") in _TERMINAL_STATUSES:
                    return
        finally:
            with self._lock:
                subs = self._waiters.get(job_id, [])
                self._waiters[job_id] = [pair for pair in subs if pair[1] is not q]


_cached_store: JobStore | None = None


def get_job_store(settings: Settings | None = None) -> JobStore:
    global _cached_store
    if _cached_store is not None and settings is None:
        return _cached_store
    store = JobStore(settings or get_settings())
    if settings is None:
        _cached_store = store
    return store
