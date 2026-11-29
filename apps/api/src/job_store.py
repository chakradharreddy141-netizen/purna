"""Job status persistence and live pub/sub event streaming (Redis or local memory)."""

from __future__ import annotations

import asyncio
import json
import threading
import time
from dataclasses import asdict, dataclass, field
from typing import Any, AsyncIterator

import redis

from apps.api.src.config import Settings, get_settings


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
        if settings.redis_url:
            self._redis = redis.Redis.from_url(settings.redis_url, decode_responses=True)

    def create_job(self, job_id: str, tool_id: str, queue: str, input_keys: list[dict[str, str]]) -> JobRecord:
        rec = JobRecord(job_id=job_id, tool_id=tool_id, queue=queue, input_keys=input_keys)
        evt = rec.to_event_dict()
        if self._redis is not None:
            self._redis.setex(f"purna:job:{job_id}", 7200, json.dumps(asdict(rec)))
            self._redis.rpush(f"purna:job_events:{job_id}", json.dumps(evt))
            self._redis.expire(f"purna:job_events:{job_id}", 7200)
            self._redis.publish(f"purna:chan:{job_id}", json.dumps(evt))
            return rec

        with self._lock:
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
            raw = self._redis.get(f"purna:job:{job_id}")
            if not raw:
                return None
            rec = JobRecord(**json.loads(raw))
            if rec.cancelled and status not in ("cancelled",):
                return rec
            rec.status = status
            rec.percent = percent
            rec.message = message
            if output is not None:
                rec.output = output
            if error is not None:
                rec.error = error
            if cancelled is not None:
                rec.cancelled = cancelled
            rec.updated_at = time.time()
            evt = rec.to_event_dict()
            self._redis.setex(f"purna:job:{job_id}", 7200, json.dumps(asdict(rec)))
            self._redis.rpush(f"purna:job_events:{job_id}", json.dumps(evt))
            self._redis.expire(f"purna:job_events:{job_id}", 7200)
            self._redis.publish(f"purna:chan:{job_id}", json.dumps(evt))
            return rec

        with self._lock:
            rec = self._jobs.get(job_id)
            if not rec:
                return None
            if rec.cancelled and status not in ("cancelled",):
                return rec
            rec.status = status
            rec.percent = percent
            rec.message = message
            if output is not None:
                rec.output = output
            if error is not None:
                rec.error = error
            if cancelled is not None:
                rec.cancelled = cancelled
            rec.updated_at = time.time()
            evt = rec.to_event_dict()
            self._history.setdefault(job_id, []).append(evt)
            waiters = list(self._waiters.get(job_id, []))

        for loop, q in waiters:
            loop.call_soon_threadsafe(q.put_nowait, evt)
        return rec

    async def subscribe(self, job_id: str) -> AsyncIterator[dict[str, Any]]:
        if self._redis is not None:
            seen = 0
            raw_hist = self._redis.lrange(f"purna:job_events:{job_id}", 0, -1)
            for item in raw_hist:
                evt = json.loads(item)
                seen += 1
                yield evt
                if evt.get("status") in ("completed", "failed", "cancelled"):
                    return

            pubsub = self._redis.pubsub()
            pubsub.subscribe(f"purna:chan:{job_id}")
            try:
                while True:
                    msg = pubsub.get_message(ignore_subscribe_messages=True, timeout=0.25)
                    if msg and msg.get("data"):
                        evt = json.loads(msg["data"])
                        yield evt
                        if evt.get("status") in ("completed", "failed", "cancelled"):
                            return
                    await asyncio.sleep(0.05)
            finally:
                pubsub.close()

        loop = asyncio.get_running_loop()
        q: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        with self._lock:
            history = list(self._history.get(job_id, []))
            terminal = bool(history and history[-1].get("status") in ("completed", "failed", "cancelled"))
            if not terminal:
                self._waiters.setdefault(job_id, []).append((loop, q))

        try:
            for evt in history:
                yield evt
                if evt.get("status") in ("completed", "failed", "cancelled"):
                    return
            while True:
                evt = await q.get()
                yield evt
                if evt.get("status") in ("completed", "failed", "cancelled"):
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
