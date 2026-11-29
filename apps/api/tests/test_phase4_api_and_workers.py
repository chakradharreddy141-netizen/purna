"""End-to-end integration and security tests for Phase 4 FastAPI gateway and worker pools."""

from __future__ import annotations

import io
import json
import math
import shutil
import struct
import time
import zipfile
from pathlib import Path

import fitz
import polars as pl
import pytest
from fastapi.testclient import TestClient

from apps.api.src.config import get_settings
from apps.api.src.job_store import get_job_store
from apps.api.src.main import create_app
from apps.api.src.rate_limit import SlidingWindowRateLimiter
from apps.api.src.routes import jobs as jobs_route
from apps.api.src.routes import uploads as uploads_route
from apps.api.src.storage import LocalPresignedStorage, get_storage
from workers.shared.sandbox import detect_magic_mime


def _make_pdf_bytes(text: str = "Purna Phase 4 Confidential") -> bytes:
    doc = fitz.open()
    page = doc.new_page()
    page.insert_text((72, 72), text, fontsize=16)
    data = doc.tobytes()
    doc.close()
    return data


def _make_wav_bytes(duration_sec: float = 0.6, sample_rate: int = 16000) -> bytes:
    n_samples = int(duration_sec * sample_rate)
    buf = io.BytesIO()
    data_size = n_samples * 2
    buf.write(b"RIFF")
    buf.write(struct.pack("<I", 36 + data_size))
    buf.write(b"WAVE")
    buf.write(b"fmt ")
    buf.write(struct.pack("<IHHIIHH", 16, 1, 1, sample_rate, sample_rate * 2, 2, 16))
    buf.write(b"data")
    buf.write(struct.pack("<I", data_size))
    for i in range(n_samples):
        sample = int(math.sin(2.0 * math.pi * 440.0 * i / sample_rate) * 14000)
        buf.write(struct.pack("<h", sample))
    return buf.getvalue()


@pytest.fixture()
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setenv("LOCAL_STORAGE_DIR", str(tmp_path / "storage"))
    monkeypatch.setenv("STORAGE_MODE", "local")
    monkeypatch.setenv("DISPATCH_MODE", "local")
    monkeypatch.setenv("OBJECT_TTL_SEC", "3600")
    monkeypatch.setenv("MAX_UPLOAD_MB", "10")
    monkeypatch.setenv("RATE_LIMIT_PER_MIN", "60")

    get_settings.cache_clear()
    import apps.api.src.storage as storage_mod
    import apps.api.src.job_store as job_store_mod

    storage_mod._cached_storage = None
    job_store_mod._cached_store = None
    uploads_route._rate_limiter = SlidingWindowRateLimiter(60)
    jobs_route._job_rate_limiter = SlidingWindowRateLimiter(60)

    app = create_app()
    return TestClient(app)


def _upload_file(client: TestClient, filename: str, mime: str, data: bytes, tool_id: str | None = None) -> str:
    presign_res = client.post(
        "/v1/uploads/presign",
        json={"filename": filename, "mime": mime, "byteSize": len(data), "toolId": tool_id},
    )
    assert presign_res.status_code == 200, presign_res.text
    ticket = presign_res.json()
    put_res = client.put(ticket["uploadUrl"], content=data, headers=ticket["headers"])
    assert put_res.status_code == 200, put_res.text
    return str(ticket["objectKey"])


def _run_job_via_sse(client: TestClient, tool_id: str, inputs: list[dict[str, str]], params: dict) -> list[dict]:
    job_res = client.post("/v1/jobs", json={"toolId": tool_id, "inputs": inputs, "params": params})
    assert job_res.status_code == 202, job_res.text
    job_id = job_res.json()["jobId"]

    events: list[dict] = []
    with client.stream("GET", f"/v1/jobs/{job_id}/events") as stream:
        for line in stream.iter_lines():
            if line.startswith("data: "):
                events.append(json.loads(line[6:]))
    assert events, "Expected SSE events from /events stream"
    return events


def test_health_ready_and_security_limits(client: TestClient) -> None:
    health = client.get("/v1/health").json()
    assert health["status"] == "ok"
    assert "pdf-security-pro" in health["tools"]
    assert "video-compress" in health["tools"]

    ready = client.get("/v1/ready").json()
    assert ready["ready"] is True

    # Upload cap > 10 MB rejected with 413
    oversized = client.post(
        "/v1/uploads/presign",
        json={"filename": "huge.bin", "mime": "application/octet-stream", "byteSize": 25 * 1024 * 1024},
    )
    assert oversized.status_code == 413

    # Tampered signature rejected with 403
    bad_put = client.put(
        "/v1/uploads/direct/fakeid?key=uploads/fakeid/a.pdf&exp=9999999999&sig=badhex",
        content=b"%PDF-1.4",
    )
    assert bad_put.status_code == 403


def test_magic_byte_blocks_executable_disguised_as_pdf(client: TestClient) -> None:
    mz_payload = b"MZ" + b"\x90" * 128
    assert detect_magic_mime(mz_payload, "evil.pdf") == "application/x-executable"

    obj_key = _upload_file(client, "invoice.pdf", "application/pdf", mz_payload, tool_id="pdf-security-pro")
    events = _run_job_via_sse(
        client,
        "pdf-security-pro",
        [{"objectKey": obj_key, "filename": "invoice.pdf", "mime": "application/pdf"}],
        {"action": "encrypt", "password": "secret"},
    )
    terminal = events[-1]
    assert terminal["status"] == "failed"
    assert "executable" in (terminal["error"] or "").lower()


def test_60_minute_ttl_expiration_sweeper(client: TestClient) -> None:
    old_key = _upload_file(client, "old.pdf", "application/pdf", _make_pdf_bytes("old"))
    fresh_key = _upload_file(client, "fresh.pdf", "application/pdf", _make_pdf_bytes("fresh"))

    storage = get_storage()
    assert isinstance(storage, LocalPresignedStorage)
    old_file = storage.resolve_existing_file(old_key)
    meta_file = Path(f"{old_file}.meta.json")
    meta = json.loads(meta_file.read_text(encoding="utf-8"))
    meta["createdAt"] = time.time() - 3700
    meta_file.write_text(json.dumps(meta), encoding="utf-8")

    removed = storage.sweep_expired_objects(3600)
    assert removed == 1
    assert not storage.object_exists(old_key)
    assert storage.object_exists(fresh_key)


def test_pdf_security_pro_encrypt_unlock_and_polars_and_7z(client: TestClient) -> None:
    # 1. PDF encrypt + unlock
    pdf_bytes = _make_pdf_bytes("Purna Ephemeral Docs Check")
    in_pdf_key = _upload_file(client, "contract.pdf", "application/pdf", pdf_bytes, "pdf-security-pro")

    enc_events = _run_job_via_sse(
        client,
        "pdf-security-pro",
        [{"objectKey": in_pdf_key, "filename": "contract.pdf", "mime": "application/pdf"}],
        {"action": "encrypt", "password": "pw123"},
    )
    assert enc_events[-1]["status"] == "completed"
    dl_enc = client.get(enc_events[-1]["output"]["downloadUrl"])
    assert dl_enc.status_code == 200
    enc_doc = fitz.open(stream=dl_enc.content, filetype="pdf")
    assert enc_doc.is_encrypted is True
    assert enc_doc.authenticate("pw123")
    enc_doc.close()

    # Unlock back
    enc_key = _upload_file(client, "locked.pdf", "application/pdf", dl_enc.content, "pdf-security-pro")
    un_events = _run_job_via_sse(
        client,
        "pdf-security-pro",
        [{"objectKey": enc_key, "filename": "locked.pdf", "mime": "application/pdf"}],
        {"action": "unlock", "password": "pw123"},
    )
    assert un_events[-1]["status"] == "completed"
    dl_un = client.get(un_events[-1]["output"]["downloadUrl"])
    assert dl_un.status_code == 200
    un_doc = fitz.open(stream=dl_un.content, filetype="pdf")
    assert un_doc.is_encrypted is False
    assert "Purna Ephemeral Docs Check" in un_doc[0].get_text()
    un_doc.close()

    # 2. Polars CSV -> Parquet with dedupe
    csv_bytes = b"id,city,val\n1,hyd,10\n2,pilani,20\n1,hyd,10\n"
    csv_key = _upload_file(client, "sales.csv", "text/csv", csv_bytes, "tabular-polars-pro")
    pl_events = _run_job_via_sse(
        client,
        "tabular-polars-pro",
        [{"objectKey": csv_key, "filename": "sales.csv", "mime": "text/csv"}],
        {"targetFormat": "parquet", "dedupeRows": True},
    )
    assert pl_events[-1]["status"] == "completed"
    assert pl_events[-1]["output"]["previewKind"] == "table"
    dl_pq = client.get(pl_events[-1]["output"]["downloadUrl"])
    df = pl.read_parquet(io.BytesIO(dl_pq.content))
    assert df.height == 2

    # 3. 7z encrypted pack & extract
    a_key = _upload_file(client, "alpha.txt", "text/plain", b"hello alpha", "archive-pro-7z")
    b_key = _upload_file(client, "beta.txt", "text/plain", b"hello beta", "archive-pro-7z")
    pack_events = _run_job_via_sse(
        client,
        "archive-pro-7z",
        [
            {"objectKey": a_key, "filename": "alpha.txt", "mime": "text/plain"},
            {"objectKey": b_key, "filename": "beta.txt", "mime": "text/plain"},
        ],
        {"action": "create-7z", "archiveName": "secret.7z", "password": "archivepw"},
    )
    assert pack_events[-1]["status"] == "completed"
    dl_7z = client.get(pack_events[-1]["output"]["downloadUrl"])

    z_key = _upload_file(client, "secret.7z", "application/x-7z-compressed", dl_7z.content, "archive-pro-7z")
    ext_events = _run_job_via_sse(
        client,
        "archive-pro-7z",
        [{"objectKey": z_key, "filename": "secret.7z", "mime": "application/x-7z-compressed"}],
        {"action": "extract", "password": "archivepw"},
    )
    assert ext_events[-1]["status"] == "completed"
    dl_zip = client.get(ext_events[-1]["output"]["downloadUrl"])
    with zipfile.ZipFile(io.BytesIO(dl_zip.content), "r") as zf:
        assert sorted(zf.namelist()) == ["alpha.txt", "beta.txt"]
        assert zf.read("alpha.txt") == b"hello alpha"


def test_native_ffmpeg_media_worker_and_cancel(client: TestClient) -> None:
    if not shutil.which("ffmpeg"):
        pytest.skip("Native ffmpeg binary missing on host")

    wav_key = _upload_file(client, "tone.wav", "audio/wav", _make_wav_bytes(0.6), "audio-convert")
    events = _run_job_via_sse(
        client,
        "audio-convert",
        [{"objectKey": wav_key, "filename": "tone.wav", "mime": "audio/wav"}],
        {"outputFormat": "mp3", "bitrateKbps": "128", "sampleRate": "keep", "channels": "keep"},
    )
    assert events[-1]["status"] == "completed"
    out = events[-1]["output"]
    assert out["filename"].endswith(".mp3")
    assert out["mime"] == "audio/mpeg"
    assert out["previewKind"] == "media"
    dl_mp3 = client.get(out["downloadUrl"])
    assert dl_mp3.status_code == 200 and len(dl_mp3.content) > 1000

    # Verify cancel route marks job cancelled and wipes staged object
    cancel_key = _upload_file(client, "cancel.wav", "audio/wav", _make_wav_bytes(0.3), "audio-convert")
    store = get_job_store()
    rec = store.create_job("manual-cancel-1", "audio-convert", "media_transcode", [{"objectKey": cancel_key, "filename": "cancel.wav", "mime": "audio/wav"}])
    cancel_res = client.post(f"/v1/jobs/{rec.job_id}/cancel")
    assert cancel_res.status_code == 200
    assert cancel_res.json()["status"] == "cancelled"
    assert not get_storage().object_exists(cancel_key)
