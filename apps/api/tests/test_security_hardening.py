"""Security and hardening regression tests for Purna FastAPI gateway and worker sandbox."""

from __future__ import annotations

import io
import json
import logging
import zipfile
from pathlib import Path

import pytest

from apps.api.src.config import get_settings
from apps.api.src.logging_config import _JsonFormatter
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
