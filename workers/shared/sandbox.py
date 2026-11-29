"""Shared zero-retention temp directory, magic-byte validation, and CLI sandboxing."""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Iterable


_EXECUTABLE_SIGNATURES = (
    b"MZ",              # Windows PE/DLL/EXE
    b"\x7fELF",         # Linux ELF binary
    b"\xfe\xed\xfa\xce",
    b"\xce\xfa\xed\xfe",
    b"\xfe\xed\xfa\xcf",
    b"\xcf\xfa\xed\xfe",
    b"\xca\xfe\xba\xbe",
)


def sanitize_filename(raw_name: str, fallback: str = "file.bin") -> str:
    """Strip directory components and dangerous characters from client-supplied filenames."""
    base = Path(raw_name.replace("\\", "/")).name.strip()
    cleaned = re.sub(r"[^A-Za-z0-9._-]", "_", base)
    cleaned = cleaned.lstrip(".")
    return cleaned or fallback


def detect_magic_mime(data: bytes, filename: str = "") -> str:
    """Inspect binary file headers and safe UTF-8 text heuristics to infer MIME type."""
    head = data[:8192]
    if not head:
        return "application/octet-stream"

    for exe_sig in _EXECUTABLE_SIGNATURES:
        if head.startswith(exe_sig):
            return "application/x-executable"

    if head.startswith(b"#!"):
        return "application/x-sh"

    if head.startswith(b"%PDF-"):
        return "application/pdf"
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if head.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if head.startswith((b"GIF87a", b"GIF89a")):
        return "image/gif"

    if head.startswith(b"RIFF") and len(head) >= 12:
        sub = head[8:12]
        if sub == b"WEBP":
            return "image/webp"
        if sub == b"WAVE":
            return "audio/wav"
        if sub == b"AVI ":
            return "video/x-msvideo"

    if len(head) >= 12 and head[4:8] == b"ftyp":
        brand = head[8:12].decode("latin1", errors="ignore")
        if brand in ("avif", "avis"):
            return "image/avif"
        if brand in ("heic", "heix", "mif1", "msf1"):
            return "image/heic"
        if brand == "qt  ":
            return "video/quicktime"
        if brand == "M4A ":
            return "audio/mp4"
        if brand in ("mp41", "mp42", "isom", "iso2", "avc1", "mp71"):
            return "video/mp4"

    if head.startswith(b"\x1a\x45\xdf\xa3"):
        if b"webm" in head[:128].lower():
            return "video/webm"
        return "video/x-matroska"

    if head.startswith(b"fLaC"):
        return "audio/flac"
    if head.startswith(b"OggS"):
        return "audio/ogg"
    if len(head) >= 7 and head[0] == 0xFF and (head[1] & 0xF6) == 0xF0:
        return "audio/aac"
    if head.startswith(b"ID3") or (len(head) >= 2 and head[0] == 0xFF and (head[1] & 0xE0) == 0xE0):
        return "audio/mpeg"

    if head.startswith(b"PK\x03\x04"):
        low = head[:4096]
        if b"application/epub+zip" in low:
            return "application/epub+zip"
        if b"application/vnd.oasis.opendocument.text" in low:
            return "application/vnd.oasis.opendocument.text"
        if b"word/" in low:
            return "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        if b"xl/" in low:
            return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        if b"ppt/" in low:
            return "application/vnd.openxmlformats-officedocument.presentationml.presentation"
        if filename.lower().endswith(".cbz"):
            return "application/x-cbz"
        return "application/zip"

    if head.startswith(b"Rar!\x1a\x07"):
        return "application/vnd.rar"
    if head.startswith(b"7z\xbc\xaf\x27\x1c"):
        return "application/x-7z-compressed"
    if head.startswith(b"\x1f\x8b"):
        return "application/gzip"
    if len(head) >= 262 and head[257:262] == b"ustar":
        return "application/x-tar"
    if head.startswith(b"PAR1"):
        return "application/vnd.apache.parquet"
    if head.startswith(b"SQLite format 3"):
        return "application/vnd.sqlite3"
    if head.startswith(b"8BPS"):
        return "image/vnd.adobe.photoshop"
    if head.startswith((b"II*\x00", b"MM\x00*")):
        return "image/tiff"
    if head.startswith(b"%!PS-Adobe"):
        return "application/postscript"
    if head.startswith(b"BOOKMOBI") or (len(head) >= 68 and head[60:68] == b"BOOKMOBI"):
        return "application/x-mobipocket-ebook"

    # Text fallback detection
    ext = Path(filename.lower()).suffix
    try:
        text = head.decode("utf-8")
        stripped = text.strip()
        if stripped.startswith("WEBVTT"):
            return "text/vtt"
        if stripped.startswith("{\\rtf"):
            return "application/rtf"
        if ext in (".srt",):
            return "application/x-subrip"
        if ext == ".csv":
            return "text/csv"
        if ext in (".md", ".markdown"):
            return "text/markdown"
        if ext in (".html", ".htm"):
            return "text/html"
        if ext == ".json":
            return "application/json"
        if ext == ".tsv":
            return "text/tab-separated-values"
        return "text/plain"
    except UnicodeDecodeError:
        pass

    return "application/octet-stream"


def validate_magic_mime(data: bytes, filename: str, allowed_mimes: Iterable[str]) -> str:
    """Verify file magic bytes against allowed tool MIMEs and block executable payloads."""
    detected = detect_magic_mime(data, filename)
    if detected in ("application/x-executable", "application/x-sh"):
        raise ValueError(f'Security rejection: "{filename}" contains executable binary instructions ({detected}).')

    allowed = set(allowed_mimes)
    if "*/*" in allowed:
        return detected
    if detected in allowed:
        return detected

    # Allow compatible family fallbacks when extension/text subtype overlaps safely
    for pattern in allowed:
        if pattern.endswith("/*") and detected.startswith(pattern[:-1]):
            return detected
    if "application/octet-stream" in allowed:
        return detected

    raise ValueError(
        f'File "{filename}" was rejected by magic-byte verification (detected "{detected}", expected one of {sorted(allowed)}).'
    )


class JobScratchDir:
    """Ephemeral per-job temporary working directory wiped unconditionally on exit."""

    def __init__(self, job_id: str) -> None:
        safe_id = re.sub(r"[^A-Za-z0-9_-]", "_", job_id)[:40] or "job"
        self.path = Path(tempfile.mkdtemp(prefix=f"purna_{safe_id}_"))

    def __enter__(self) -> Path:
        return self.path

    def __exit__(self, _exc_type, _exc, _tb) -> None:
        shutil.rmtree(self.path, ignore_errors=True)


def run_safe_cli(
    args: list[str],
    cwd: Path,
    timeout_sec: int = 300,
    extra_env: dict[str, str] | None = None,
) -> subprocess.CompletedProcess[str]:
    """Run an external CLI tool strictly with shell=False and explicit argument list."""
    env = os.environ.copy()
    if extra_env:
        env.update(extra_env)
    return subprocess.run(
        args,
        shell=False,
        cwd=str(cwd),
        env=env,
        capture_output=True,
        text=True,
        timeout=timeout_sec,
        check=True,
    )
