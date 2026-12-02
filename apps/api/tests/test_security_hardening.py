"""Security and hardening regression tests for Purna FastAPI gateway and worker sandbox."""

from __future__ import annotations

import asyncio
import json
import logging
import time
import zipfile
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import parse_qs, urlparse

import pytest
import redis
from botocore.exceptions import ClientError
from fastapi.testclient import TestClient

import apps.api.src.job_store as job_store_mod
import apps.api.src.rate_limit as rate_limit_mod
import apps.api.src.routes.jobs as jobs_route
import apps.api.src.routes.uploads as uploads_route
import apps.api.src.storage as storage_mod
from apps.api.src.config import get_settings
from apps.api.src.job_store import JobStore, redact_sensitive_fields
from apps.api.src.logging_config import _JsonFormatter
from apps.api.src.main import create_app
from apps.api.src.rate_limit import SlidingWindowRateLimiter, client_ip_from_request
from apps.api.src.storage import LocalPresignedStorage, S3ObjectStorage
from workers.shared.sandbox import safe_extract_zip


def test_signing_secret_fail_closed_in_prod_and_s3(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PURNA_ENV", "production")
    monkeypatch.setenv("STORAGE_MODE", "local")
    monkeypatch.delenv("SIGNING_SECRET", raising=False)
    get_settings.cache_clear()

    with pytest.raises(ValueError, match="SIGNING_SECRET"):
        get_settings()

    monkeypatch.setenv("PURNA_ENV", "development")
    monkeypatch.setenv("STORAGE_MODE", "s3")
    monkeypatch.setenv("SIGNING_SECRET", "short-secret")
    get_settings.cache_clear()

    with pytest.raises(ValueError, match="SIGNING_SECRET"):
        get_settings()

    monkeypatch.setenv("SIGNING_SECRET", "purna-valid-high-entropy-secret-1234567890")
    get_settings.cache_clear()
    settings = get_settings()
    assert settings.storage_mode == "s3"
    assert len(settings.signing_secret) >= 24

    monkeypatch.setenv("STORAGE_MODE", "local")
    monkeypatch.setenv("PURNA_ENV", "")
    monkeypatch.delenv("SIGNING_SECRET", raising=False)
    get_settings.cache_clear()
    local_settings = get_settings()
    assert local_settings.storage_mode == "local"


def test_safe_extract_zip_blocks_traversal_symlinks_and_zip_bombs(tmp_path: Path) -> None:
    traversal_zip = tmp_path / "traversal.zip"
    with zipfile.ZipFile(traversal_zip, "w") as zf:
        zf.writestr("../../outside.txt", b"escape")

    with pytest.raises(ValueError, match="traversal|escapes|rejected"):
        safe_extract_zip(traversal_zip, tmp_path / "out_traversal")

    symlink_zip = tmp_path / "symlink.zip"
    with zipfile.ZipFile(symlink_zip, "w") as zf:
        info = zipfile.ZipInfo("link.txt")
        info.external_attr = 0o120777 << 16
        zf.writestr(info, b"/etc/passwd")

    with pytest.raises(ValueError, match="Symbolic links"):
        safe_extract_zip(symlink_zip, tmp_path / "out_symlink")

    bomb_zip = tmp_path / "bomb.zip"
    with zipfile.ZipFile(bomb_zip, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("zeros.bin", b"\x00" * (2 * 1024 * 1024))

    with pytest.raises(ValueError, match="ratio|size"):
        safe_extract_zip(bomb_zip, tmp_path / "out_bomb", max_total_bytes=1024 * 1024, max_ratio=50.0)

    count_zip = tmp_path / "many.zip"
    with zipfile.ZipFile(count_zip, "w") as zf:
        for i in range(6):
            zf.writestr(f"f_{i}.txt", b"ok")

    with pytest.raises(ValueError, match="entry count"):
        safe_extract_zip(count_zip, tmp_path / "out_count", max_entries=5)

    valid_zip = tmp_path / "clean.zip"
    with zipfile.ZipFile(valid_zip, "w") as zf:
        zf.writestr("nested/hello.txt", b"safe-content")

    extracted = safe_extract_zip(valid_zip, tmp_path / "out_clean")
    assert len(extracted) == 1
    assert extracted[0].read_bytes() == b"safe-content"


def test_structured_json_formatter_strips_unallowlisted_pii() -> None:
    formatter = _JsonFormatter()
    record = logging.LogRecord(
        name="purna.api",
        level=logging.INFO,
        pathname=__file__,
        lineno=1,
        msg="job.queued",
        args=(),
        exc_info=None,
    )
    record.purna_fields = {
        "jobId": "job-123",
        "toolId": "pdf-security-pro",
        "filename": "sensitive-tax-return.pdf",
        "secret": "top-secret-token",
    }
    parsed = json.loads(formatter.format(record))
    assert parsed["event"] == "job.queued"
    assert parsed["jobId"] == "job-123"
    assert "filename" not in parsed
    assert "secret" not in parsed


def _reset_gateway_singletons() -> None:
    get_settings.cache_clear()
    storage_mod._cached_storage = None
    job_store_mod._cached_store = None
    rate_limit_mod._upload_rate_limiter = None
    rate_limit_mod._job_rate_limiter = None
    rate_limit_mod._ai_rate_limiter = None
    uploads_route._rate_limiter = None
    jobs_route._job_rate_limiter = None


@pytest.fixture()
def isolated_gateway(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("LOCAL_STORAGE_DIR", str(tmp_path / "storage"))
    monkeypatch.setenv("STORAGE_MODE", "local")
    monkeypatch.setenv("DISPATCH_MODE", "local")
    monkeypatch.setenv("OBJECT_TTL_SEC", "3600")
    monkeypatch.setenv("MAX_UPLOAD_MB", "1")
    monkeypatch.setenv("RATE_LIMIT_PER_MIN", "60")
    monkeypatch.delenv("PURNA_ENV", raising=False)
    monkeypatch.delenv("REQUIRE_JOB_TOKENS", raising=False)
    monkeypatch.delenv("PUBLIC_API_URL", raising=False)
    monkeypatch.delenv("REDIS_URL", raising=False)
    _reset_gateway_singletons()
    try:
        yield tmp_path
    finally:
        _reset_gateway_singletons()


def test_streaming_upload_413_cutoff_signature_binding_and_public_base(
    isolated_gateway: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("PUBLIC_API_URL", "https://api.purna.example/")
    _reset_gateway_singletons()
    client = TestClient(create_app())

    presign_res = client.post(
        "/v1/uploads/presign",
        json={"filename": "note.txt", "mime": "text/plain", "byteSize": 64, "toolId": "archive-pro-7z"},
    )
    assert presign_res.status_code == 200
    ticket = presign_res.json()
    assert ticket["uploadUrl"].startswith("https://api.purna.example/v1/uploads/direct/")
    assert ticket["uploadToken"]

    # Tampering mime, name, or maxBytes must fail HMAC check with 403
    parsed = urlparse(ticket["uploadUrl"])
    relative_put = f"{parsed.path}?{parsed.query}"
    tampered_mime = relative_put.replace("mime=text/plain", "mime=application/pdf")
    assert tampered_mime != relative_put
    assert client.put(tampered_mime, content=b"hello").status_code == 403
    tampered_name = relative_put.replace("name=note.txt", "name=evil.txt")
    assert client.put(tampered_name, content=b"hello").status_code == 403
    tampered_size = relative_put.replace("maxBytes=64", "maxBytes=9999")
    assert client.put(tampered_size, content=b"hello").status_code == 403

    # Streaming chunked payload (no Content-Length) exceeding maxBytes=64 aborts with 413 and leaves no partial file
    oversized_res = client.put(
        relative_put,
        content=(b"A" * 40 for _ in range(6)),
        headers=ticket["headers"],
    )
    assert oversized_res.status_code == 413
    storage = storage_mod.get_storage()
    assert isinstance(storage, LocalPresignedStorage)
    assert not storage.object_exists(ticket["objectKey"])
    leftover_parts = list((isolated_gateway / "storage").rglob("*.part"))
    assert leftover_parts == []

    # Invalid Host header is rejected when PUBLIC_API_URL is unset
    monkeypatch.delenv("PUBLIC_API_URL", raising=False)
    _reset_gateway_singletons()
    client2 = TestClient(create_app())
    bad_host = client2.post(
        "/v1/uploads/presign",
        json={"filename": "note.txt", "mime": "text/plain", "byteSize": 10},
        headers={"Host": "evil.com/path"},
    )
    assert bad_host.status_code == 400

    # Valid Host + x-forwarded-proto generates https URL
    fwd = client2.post(
        "/v1/uploads/presign",
        json={"filename": "note.txt", "mime": "text/plain", "byteSize": 10},
        headers={"Host": "gateway.purna.app", "x-forwarded-proto": "https"},
    )
    assert fwd.status_code == 200
    assert fwd.json()["uploadUrl"].startswith("https://gateway.purna.app/v1/uploads/direct/")


def test_jobs_posix_path_and_actual_object_size_verification(
    isolated_gateway: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client = TestClient(create_app())

    for bad_key in (
        "../secret.pdf",
        "/uploads/id/file.pdf",
        "uploads/../secrets/file.pdf",
        "uploads\\..\\file.pdf",
        "outputs/id/file.pdf",
        "uploads//id/file.pdf",
    ):
        res = client.post(
            "/v1/jobs",
            json={
                "toolId": "pdf-security-pro",
                "inputs": [{"objectKey": bad_key, "filename": "a.pdf", "mime": "application/pdf"}],
            },
        )
        assert res.status_code == 400, f"Expected 400 for {bad_key}, got {res.status_code}"

    # Missing object -> 404
    missing_res = client.post(
        "/v1/jobs",
        json={
            "toolId": "pdf-security-pro",
            "inputs": [{"objectKey": "uploads/missing/a.pdf", "filename": "a.pdf", "mime": "application/pdf"}],
        },
    )
    assert missing_res.status_code == 404

    # Local object bypassing presign size check (> 1 MB) -> 413 BEFORE dispatch
    storage = storage_mod.get_storage()
    assert isinstance(storage, LocalPresignedStorage)
    storage.write_uploaded_bytes(
        "uploads/oversized/big.pdf", b"X" * (1024 * 1024 + 5), "application/pdf", "big.pdf"
    )
    too_big = client.post(
        "/v1/jobs",
        json={
            "toolId": "pdf-security-pro",
            "inputs": [{"objectKey": "uploads/oversized/big.pdf", "filename": "big.pdf", "mime": "application/pdf"}],
        },
    )
    assert too_big.status_code == 413

    # S3ObjectStorage.get_object_size head_object ContentLength enforcement inside POST /v1/jobs
    monkeypatch.setenv("STORAGE_MODE", "s3")
    monkeypatch.setenv("S3_ACCESS_KEY_ID", "test-ak")
    monkeypatch.setenv("S3_SECRET_ACCESS_KEY", "test-sk")
    monkeypatch.setenv("SIGNING_SECRET", "purna-valid-high-entropy-secret-1234567890")
    _reset_gateway_singletons()

    s3_store = S3ObjectStorage.__new__(S3ObjectStorage)
    s3_store.settings = get_settings()

    class FakeS3Client:
        def head_object(self, Bucket: str, Key: str) -> dict[str, object]:
            if Key == "uploads/s3/missing.pdf":
                raise ClientError(
                    {"Error": {"Code": "404", "Message": "Not Found"}, "ResponseMetadata": {"HTTPStatusCode": 404}},
                    "HeadObject",
                )
            return {"ContentLength": 2 * 1024 * 1024}

    s3_store.internal_client = FakeS3Client()
    s3_store.public_client = FakeS3Client()
    storage_mod._cached_storage = s3_store

    s3_404 = client.post(
        "/v1/jobs",
        json={
            "toolId": "pdf-security-pro",
            "inputs": [{"objectKey": "uploads/s3/missing.pdf", "filename": "missing.pdf", "mime": "application/pdf"}],
        },
    )
    assert s3_404.status_code == 404

    s3_413 = client.post(
        "/v1/jobs",
        json={
            "toolId": "pdf-security-pro",
            "inputs": [{"objectKey": "uploads/s3/huge.pdf", "filename": "huge.pdf", "mime": "application/pdf"}],
        },
    )
    assert s3_413.status_code == 413


def test_require_job_tokens_anti_idor_protection(
    isolated_gateway: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Verify PURNA_ENV=production enables require_job_tokens by default
    monkeypatch.setenv("PURNA_ENV", "production")
    monkeypatch.setenv("SIGNING_SECRET", "purna-valid-high-entropy-secret-1234567890")
    _reset_gateway_singletons()
    assert get_settings().require_job_tokens is True

    client = TestClient(create_app())
    presign_res = client.post(
        "/v1/uploads/presign",
        json={"filename": "alpha.txt", "mime": "text/plain", "byteSize": 5, "toolId": "archive-pro-7z"},
    )
    assert presign_res.status_code == 200
    ticket = presign_res.json()
    put_parsed = urlparse(ticket["uploadUrl"])
    put_res = client.put(f"{put_parsed.path}?{put_parsed.query}", content=b"hello", headers=ticket["headers"])
    assert put_res.status_code == 200

    # Missing uploadToken -> 403
    no_upload_tok = client.post(
        "/v1/jobs",
        json={
            "toolId": "archive-pro-7z",
            "inputs": [{"objectKey": ticket["objectKey"], "filename": "alpha.txt", "mime": "text/plain"}],
            "params": {"action": "create-7z"},
        },
    )
    assert no_upload_tok.status_code == 403

    # Valid uploadToken -> 202 with jobToken and tokenized eventsUrl
    ok_job = client.post(
        "/v1/jobs",
        json={
            "toolId": "archive-pro-7z",
            "inputs": [
                {
                    "objectKey": ticket["objectKey"],
                    "filename": "alpha.txt",
                    "mime": "text/plain",
                    "uploadToken": ticket["uploadToken"],
                }
            ],
            "params": {"action": "create-7z", "archiveName": "out.7z"},
        },
    )
    assert ok_job.status_code == 202
    job_payload = ok_job.json()
    job_id = job_payload["jobId"]
    job_token = job_payload["jobToken"]
    assert parse_qs(urlparse(job_payload["eventsUrl"]).query)["token"] == [job_token]

    # Anti-IDOR checks without token and with wrong token -> 403 (even on nonexistent job_id)
    assert client.get(f"/v1/jobs/{job_id}").status_code == 403
    assert client.get(f"/v1/jobs/{job_id}", headers={"X-Job-Token": "bad.token"}).status_code == 403
    assert client.get(f"/v1/jobs/{job_id}/events").status_code == 403
    assert client.post(f"/v1/jobs/{job_id}/cancel").status_code == 403
    assert client.get("/v1/jobs/nonexistent-id").status_code == 403

    # Authorized via X-Job-Token header
    status_ok = client.get(f"/v1/jobs/{job_id}", headers={"X-Job-Token": job_token})
    assert status_ok.status_code == 200

    # Authorized SSE via query token (as EventSource sends)
    events_parsed = urlparse(job_payload["eventsUrl"])
    with client.stream("GET", f"{events_parsed.path}?{events_parsed.query}") as stream:
        assert stream.status_code == 200
        frames = [line for line in stream.iter_lines() if line.startswith("data: ")]
        assert frames

    # Authorized cancel via X-Job-Token header
    cancel_ok = client.post(f"/v1/jobs/{job_id}/cancel", headers={"X-Job-Token": job_token})
    assert cancel_ok.status_code == 200
    assert cancel_ok.json()["status"] == "cancelled"


def test_rate_limiter_proxy_ip_eviction_and_redis(
    isolated_gateway: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    class FakeHeaders:
        def __init__(self, xff_list: list[str]) -> None:
            self._xff = xff_list

        def getlist(self, name: str) -> list[str]:
            return self._xff if name.lower() == "x-forwarded-for" else []

        def get(self, name: str, default: str | None = None) -> str | None:
            if name.lower() == "x-forwarded-for" and self._xff:
                return ", ".join(self._xff)
            return default

    req = SimpleNamespace(
        headers=FakeHeaders(["9.9.9.9, 8.8.8.8", "203.0.113.10, 10.0.0.5"]),
        client=SimpleNamespace(host="127.0.0.1"),
    )
    assert client_ip_from_request(req, trust_proxy_hops=1) == "10.0.0.5"
    assert client_ip_from_request(req, trust_proxy_hops=2) == "203.0.113.10"
    assert client_ip_from_request(req, trust_proxy_hops=99) == "9.9.9.9"
    assert client_ip_from_request(req, trust_proxy_hops=0) == "127.0.0.1"
    no_xff = SimpleNamespace(headers=FakeHeaders([]), client=SimpleNamespace(host="198.51.100.7"))
    assert client_ip_from_request(no_xff, trust_proxy_hops=1) == "198.51.100.7"

    # Bucket pruning removes expired IP entries
    limiter = SlidingWindowRateLimiter(5, redis_url=None, prune_every=2)
    old_ts = time.time() - 120.0
    for i in range(5):
        limiter._buckets[f"stale-{i}"].append(old_ts) if f"stale-{i}" in limiter._buckets else limiter._buckets.__setitem__(
            f"stale-{i}", __import__("collections").deque([old_ts])
        )
    limiter.check("active-1")
    limiter.check("active-2")
    assert all(not k.startswith("stale-") for k in limiter._buckets)
    assert "active-1" in limiter._buckets

    # Redis mode uses incr + expire and falls back cleanly on RedisError
    calls: list[tuple[str, object]] = []
    counts: dict[str, int] = {}

    class FakeRedis:
        def incr(self, key: str) -> int:
            counts[key] = counts.get(key, 0) + 1
            calls.append(("incr", key))
            return counts[key]

        def expire(self, key: str, ttl: int) -> bool:
            calls.append(("expire", ttl))
            return True

    monkeypatch.setattr(redis.Redis, "from_url", staticmethod(lambda *a, **kw: FakeRedis()))
    rl_redis = SlidingWindowRateLimiter(2, redis_url="redis://localhost:6379/0", prefix="test:rl")
    rl_redis.check("1.2.3.4")
    rl_redis.check("1.2.3.4")
    assert any(c[0] == "incr" for c in calls)
    assert ("expire", 65) in calls
    with pytest.raises(Exception) as exc_info:
        rl_redis.check("1.2.3.4")
    assert getattr(exc_info.value, "status_code", None) == 429

    # Redis error falls back to local buckets seamlessly
    class BrokenRedis:
        def incr(self, key: str) -> int:
            raise redis.ConnectionError("redis down")

    rl_redis._redis = BrokenRedis()
    rl_redis.check("9.8.7.6")

    # Direct upload/download endpoints enforce upload rate limiter
    monkeypatch.setenv("RATE_LIMIT_PER_MIN", "2")
    _reset_gateway_singletons()
    client = TestClient(create_app())
    assert client.put("/v1/uploads/direct/f1?key=uploads/f1/a.txt&exp=9999999999&sig=bad").status_code == 403
    assert client.get("/v1/downloads/direct?key=outputs/f1/a.txt&exp=9999999999&sig=bad").status_code == 403
    assert client.get("/v1/downloads/direct?key=outputs/f1/a.txt&exp=9999999999&sig=bad").status_code == 429


def test_job_store_eviction_redaction_watch_guard_and_async_subscribe(
    isolated_gateway: Path,
) -> None:
    settings = get_settings()
    store = JobStore(settings)

    # Sensitive fields redaction preserves objectKey and downloadUrl while stripping secrets/passwords
    redacted = redact_sensitive_fields(
        {
            "objectKey": "uploads/1/a.pdf",
            "password": "my-pdf-password",
            "uploadToken": "secret-upload-tok",
            "nested": {"apiKey": "sk-1234", "safe": "ok"},
        }
    )
    assert redacted["objectKey"] == "uploads/1/a.pdf"
    assert redacted["password"] == "[REDACTED]"
    assert redacted["uploadToken"] == "[REDACTED]"
    assert redacted["nested"]["apiKey"] == "[REDACTED]"
    assert redacted["nested"]["safe"] == "ok"

    # Local TTL eviction
    old_rec = store.create_job("old-job", "pdf-security-pro", "docs_books_archives", [])
    old_rec.status = "completed"
    old_rec.updated_at = time.time() - (settings.object_ttl_sec + 100)
    fresh_rec = store.create_job("fresh-job", "pdf-security-pro", "docs_books_archives", [])
    assert store.get_job("old-job") is None
    assert "old-job" not in store._history
    assert store.get_job("fresh-job") is fresh_rec

    # Redis WATCH guard preserves cancelled=True across WatchError retries
    redis_state: dict[str, object] = {}
    lists: dict[str, list[str]] = {}
    published: list[str] = []
    watch_triggers = {"count": 0}

    class FakePipeline:
        def __init__(self) -> None:
            self.watching = False
            self.explicit_transaction = False
            self.ops: list[tuple[str, tuple]] = []

        def __enter__(self) -> "FakePipeline":
            return self

        def __exit__(self, *args: object) -> None:
            pass

        def watch(self, key: str) -> None:
            self.watching = True

        def unwatch(self) -> None:
            self.watching = False

        def get(self, key: str) -> str | None:
            return redis_state.get(key)  # type: ignore[return-value]

        def multi(self) -> None:
            self.explicit_transaction = True

        def setex(self, key: str, ttl: int, val: str) -> None:
            self.ops.append(("setex", (key, val)))

        def rpush(self, key: str, val: str) -> None:
            self.ops.append(("rpush", (key, val)))

        def expire(self, key: str, ttl: int) -> None:
            self.ops.append(("expire", (key, ttl)))

        def publish(self, chan: str, val: str) -> None:
            self.ops.append(("publish", (chan, val)))

        def execute(self) -> list[object]:
            if not self.explicit_transaction:
                for op, args in self.ops:
                    if op == "setex":
                        redis_state[args[0]] = args[1]
                    elif op == "rpush":
                        lists.setdefault(args[0], []).append(args[1])
                    elif op == "publish":
                        published.append(args[1])
                return []
            # On the very first worker publish_update, simulate concurrent mark_cancelled setting cancelled=True
            if watch_triggers["count"] == 0:
                watch_triggers["count"] += 1
                cur = json.loads(str(redis_state["purna:job:j1"]))
                cur["cancelled"] = True
                cur["status"] = "cancelled"
                redis_state["purna:job:j1"] = json.dumps(cur)
                raise redis.WatchError("concurrent cancellation")
            for op, args in self.ops:
                if op == "setex":
                    redis_state[args[0]] = args[1]
                elif op == "rpush":
                    lists.setdefault(args[0], []).append(args[1])
                elif op == "publish":
                    published.append(args[1])
            return []

    class FakeSyncRedis:
        def pipeline(self) -> FakePipeline:
            return FakePipeline()

        def get(self, key: str) -> str | None:
            return redis_state.get(key)  # type: ignore[return-value]

    redis_store = JobStore(settings)
    redis_store._redis = FakeSyncRedis()  # type: ignore[assignment]
    redis_store.create_job("j1", "pdf-security-pro", "docs_books_archives", [])
    res_rec = redis_store.publish_update("j1", status="processing", percent=50, message="Working")
    assert res_rec is not None
    assert res_rec.cancelled is True
    assert res_rec.status == "cancelled"

    # Async subscribe subscribes BEFORE reading history, deduplicates overlap, and never blocks loop
    call_order: list[str] = []
    ts_shared = time.time()
    evt_queued = {
        "jobId": "j-async",
        "toolId": "pdf-security-pro",
        "queue": "docs_books_archives",
        "status": "queued",
        "percent": 0,
        "message": "Job queued",
        "output": None,
        "error": None,
        "updatedAt": ts_shared,
    }
    evt_done = {
        **evt_queued,
        "status": "completed",
        "percent": 100,
        "message": "Done",
        "updatedAt": ts_shared + 1.0,
    }

    class FakeAsyncPubSub:
        def __init__(self) -> None:
            self._msgs = [
                {"type": "message", "data": json.dumps(evt_queued)},  # duplicate of history
                None,
                {"type": "message", "data": json.dumps(evt_done)},
            ]

        async def subscribe(self, chan: str) -> None:
            call_order.append("subscribe")

        async def unsubscribe(self, chan: str) -> None:
            call_order.append("unsubscribe")

        async def get_message(self, ignore_subscribe_messages: bool = True, timeout: float = 0.5):
            await asyncio.sleep(0)
            return self._msgs.pop(0) if self._msgs else None

        async def aclose(self) -> None:
            call_order.append("aclose")

    class FakeAsyncRedis:
        def pubsub(self) -> FakeAsyncPubSub:
            return FakeAsyncPubSub()

        async def lrange(self, key: str, start: int, end: int) -> list[str]:
            call_order.append("lrange")
            return [json.dumps(evt_queued)]

    async_store = JobStore(settings)
    async_store._async_redis = FakeAsyncRedis()

    async def _collect_and_verify_nonblocking() -> list[dict[str, object]]:
        ticker_runs = 0

        async def _ticker() -> None:
            nonlocal ticker_runs
            for _ in range(3):
                ticker_runs += 1
                await asyncio.sleep(0)

        t = asyncio.create_task(_ticker())
        collected = [evt async for evt in async_store.subscribe("j-async")]
        await t
        assert ticker_runs == 3
        return collected

    received = asyncio.run(_collect_and_verify_nonblocking())
    assert call_order[:2] == ["subscribe", "lrange"]
    assert "unsubscribe" in call_order and "aclose" in call_order
    assert [e["status"] for e in received] == ["queued", "completed"]


def test_jobs_cumulative_size_cap_and_ready_dependency_probe(
    isolated_gateway: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import apps.api.src.storage as storage_mod
    from apps.api.src.main import app

    monkeypatch.setenv("MAX_UPLOAD_MB", "1")
    _reset_gateway_singletons()

    storage = storage_mod.get_storage()
    assert isinstance(storage, LocalPresignedStorage)
    chunk = b"A" * (650 * 1024)
    storage.write_uploaded_bytes("uploads/c1/a.png", chunk, "image/png", "a.png")
    storage.write_uploaded_bytes("uploads/c2/b.png", chunk, "image/png", "b.png")

    client = TestClient(app)
    combined_413 = client.post(
        "/v1/jobs",
        json={
            "toolId": "pro-image-raw-psd",
            "inputs": [
                {"objectKey": "uploads/c1/a.png", "filename": "a.png", "mime": "image/png"},
                {"objectKey": "uploads/c2/b.png", "filename": "b.png", "mime": "image/png"},
            ],
        },
    )
    assert combined_413.status_code == 413

    assert client.get("/v1/ready").status_code == 200

    monkeypatch.setenv("REDIS_URL", "redis://127.0.0.1:1/0")
    _reset_gateway_singletons()
    degraded = client.get("/v1/ready")
    assert degraded.status_code == 503
    assert degraded.json()["ready"] is False
    assert degraded.json()["checks"]["redis"] == "error"
