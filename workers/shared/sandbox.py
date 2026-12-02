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


_SCRIPT_SAFE_ALLOWLIST = {
    "application/x-sh",
    "text/x-shellscript",
    "text/x-python",
    "*/*",
}


def validate_magic_mime(data: bytes, filename: str, allowed_mimes: Iterable[str]) -> str:
    """Verify file magic bytes against allowed tool MIMEs and block executable payloads."""
    detected = detect_magic_mime(data, filename)
    allowed = set(allowed_mimes)
    if detected == "application/x-executable":
        raise ValueError(f'Security rejection: "{filename}" contains executable binary instructions ({detected}).')
    if detected == "application/x-sh" and not (allowed & _SCRIPT_SAFE_ALLOWLIST):
        raise ValueError(f'Security rejection: "{filename}" contains executable script instructions ({detected}).')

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


_CHILD_ENV_ALLOWLIST = (
    "PATH",
    "HOME",
    "TMPDIR",
    "TMP",
    "TEMP",
    "LANG",
    "LC_ALL",
    "MAGICK_TEMPORARY_PATH",
    "SYSTEMROOT",
    "COMSPEC",
)

_SENSITIVE_ENV_VARS = (
    "SIGNING_SECRET",
    "S3_SECRET_ACCESS_KEY",
    "S3_ACCESS_KEY_ID",
    "REDIS_URL",
    "REDIS_PASSWORD",
    "CELERY_BROKER_URL",
    "CELERY_RESULT_BACKEND",
    "OPENAI_API_KEY",
    "GEMINI_API_KEY",
)


def build_minimal_child_env(extra_env: dict[str, str] | None = None) -> dict[str, str]:
    """Build a minimal allowlisted environment so secrets never leak to child CLIs."""
    env: dict[str, str] = {}
    for key in _CHILD_ENV_ALLOWLIST:
        val = os.environ.get(key)
        if val is not None:
            env[key] = val
    if extra_env:
        env.update(extra_env)
    return env


def _extract_cli_secrets(args: list[str]) -> list[str]:
    secrets: list[str] = []
    for idx, arg in enumerate(args):
        if arg.startswith("-p") and arg not in ("-p", "-p-"):
            secrets.append(arg[2:])
        elif arg in ("-p", "--password", "-user_pw", "-owner_pw") and idx + 1 < len(args):
            secrets.append(args[idx + 1])
        elif arg.startswith("--password="):
            secrets.append(arg.split("=", 1)[1])
    return secrets


def scrub_sensitive_text(text: str, extra_secrets: Iterable[str] = ()) -> str:
    """Redact CLI password flags, API tokens, URL credentials, and env secrets from error text."""
    if not text:
        return text

    scrubbed = text
    candidates: set[str] = set()
    for secret in extra_secrets:
        if secret and len(secret) >= 4:
            candidates.add(secret)
    for var in _SENSITIVE_ENV_VARS:
        val = os.environ.get(var)
        if val and len(val) >= 4:
            candidates.add(val)

    for secret in sorted(candidates, key=len, reverse=True):
        scrubbed = scrubbed.replace(secret, "[REDACTED]")

    scrubbed = re.sub(r"(-p)(?!-)([^\s'\",\]\)]+)", r"\1[REDACTED]", scrubbed)
    scrubbed = re.sub(r"(--password[=\s]+)([^\s'\",\]\)]+)", r"\1[REDACTED]", scrubbed, flags=re.IGNORECASE)
    scrubbed = re.sub(r"(Bearer\s+)([^\s'\",\]\)]+)", r"\1[REDACTED]", scrubbed, flags=re.IGNORECASE)
    scrubbed = re.sub(r"((?:redis|rediss|https?|s3)://[^:\s/@]+:)([^@\s/]+)(@)", r"\1[REDACTED]\3", scrubbed, flags=re.IGNORECASE)
    scrubbed = re.sub(
        r"(\b(?:password|secret|token|api_?key)=)([^\s&'\",\]\)]+)",
        r"\1[REDACTED]",
        scrubbed,
        flags=re.IGNORECASE,
    )
    return scrubbed


def run_safe_cli(
    args: list[str],
    cwd: Path,
    timeout_sec: int = 300,
    extra_env: dict[str, str] | None = None,
) -> subprocess.CompletedProcess[str]:
    """Run an external CLI tool strictly with shell=False, allowlisted env, and redacted errors."""
    env = build_minimal_child_env(extra_env)
    cli_secrets = _extract_cli_secrets(args)
    prog = Path(args[0]).name if args else "cli"
    try:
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
    except subprocess.CalledProcessError as exc:
        detail = scrub_sensitive_text((exc.stderr or exc.stdout or "").strip()[-1000:], cli_secrets)
        msg = f'External tool "{prog}" failed with exit code {exc.returncode}'
        if detail:
            msg = f"{msg}: {detail}"
        raise RuntimeError(scrub_sensitive_text(msg, cli_secrets)) from None
    except subprocess.TimeoutExpired:
        raise RuntimeError(f'External tool "{prog}" timed out after {timeout_sec}s.') from None


DEFAULT_MAX_ARCHIVE_ENTRIES = 2000
DEFAULT_MAX_ARCHIVE_BYTES = 512 * 1024 * 1024
DEFAULT_MAX_COMPRESSION_RATIO = 250.0


def _resolve_safe_member_path(dest_root: Path, member_name: str) -> Path:
    """Validate an archive entry path against Zip-Slip traversal and Windows drive injection."""
    from pathlib import PurePosixPath

    normalized = member_name.replace("\\", "/").lstrip("/")
    posix = PurePosixPath(normalized)
    if not normalized or not posix.parts or member_name.startswith(("/", "\\")):
        raise ValueError(f"Unsafe archive entry path rejected: {member_name}")
    if ":" in posix.parts[0] or any(part in ("..", "") for part in posix.parts):
        raise ValueError(f"Path traversal in archive entry rejected: {member_name}")
    target = (dest_root / posix.as_posix()).resolve()
    if not target.is_relative_to(dest_root):
        raise ValueError(f"Archive entry escapes target directory: {member_name}")
    return target


def validate_zip_archive(
    archive_path: Path,
    dest_dir: Path,
    password: str | None = None,
    *,
    max_entries: int = DEFAULT_MAX_ARCHIVE_ENTRIES,
    max_total_bytes: int = DEFAULT_MAX_ARCHIVE_BYTES,
    max_ratio: float = DEFAULT_MAX_COMPRESSION_RATIO,
) -> list[tuple[str, Path]]:
    """Inspect ZIP central directory before extraction for entry count, Zip-Slip, symlink, and bomb limits."""
    import zipfile

    dest_root = dest_dir.resolve()
    planned: list[tuple[str, Path]] = []
    declared_total = 0

    with zipfile.ZipFile(archive_path, "r") as zf:
        if password:
            zf.setpassword(password.encode("utf-8"))
        infos = zf.infolist()
        if len(infos) > max_entries:
            raise ValueError(f"Archive exceeds maximum allowed entry count ({len(infos)} > {max_entries}).")

        for info in infos:
            if (info.external_attr >> 16) & 0o170000 == 0o120000:
                raise ValueError(f"Symbolic links inside archives are not permitted: {info.filename}")
            if info.is_dir():
                clean_name = info.filename.rstrip("/\\")
                if clean_name:
                    _resolve_safe_member_path(dest_root, clean_name)
                continue

            target = _resolve_safe_member_path(dest_root, info.filename)
            declared_total += max(0, info.file_size)
            if declared_total > max_total_bytes:
                raise ValueError(
                    f"Archive uncompressed size exceeds security limit ({max_total_bytes} bytes)."
                )
            if info.file_size > 1024 * 1024:
                if info.compress_size <= 0 or (info.file_size / info.compress_size) > max_ratio:
                    raise ValueError(
                        f"Suspicious archive compression ratio detected on entry: {info.filename}"
                    )
            planned.append((info.filename, target))

    return planned


def _extract_zip_entries(
    zf,
    planned: list[tuple[str, Path]],
    pwd_bytes: bytes | None,
    max_total_bytes: int,
) -> list[Path]:
    """Stream planned ZIP entries in 64 KiB chunks while enforcing max_total_bytes."""
    extracted: list[Path] = []
    total_written = 0
    chunk_size = 64 * 1024

    for member_name, target in planned:
        target.parent.mkdir(parents=True, exist_ok=True)
        with zf.open(member_name, "r", pwd=pwd_bytes) as src, open(target, "wb") as dst:
            while True:
                chunk = src.read(chunk_size)
                if not chunk:
                    break
                total_written += len(chunk)
                if total_written > max_total_bytes:
                    raise ValueError(
                        f"Archive decompressed stream exceeded security limit ({max_total_bytes} bytes)."
                    )
                dst.write(chunk)
        extracted.append(target)

    return extracted


def safe_extract_zip(
    archive_path: Path,
    dest_dir: Path,
    password: str | None = None,
    *,
    max_entries: int = DEFAULT_MAX_ARCHIVE_ENTRIES,
    max_total_bytes: int = DEFAULT_MAX_ARCHIVE_BYTES,
    max_ratio: float = DEFAULT_MAX_COMPRESSION_RATIO,
) -> list[Path]:
    """Extract a ZIP archive safely while bounding both declared metadata and actual streamed bytes."""
    import zipfile
    import zlib

    dest_root = dest_dir.resolve()
    dest_root.mkdir(parents=True, exist_ok=True)
    try:
        planned = validate_zip_archive(
            archive_path,
            dest_root,
            password=password,
            max_entries=max_entries,
            max_total_bytes=max_total_bytes,
            max_ratio=max_ratio,
        )
    except zipfile.BadZipFile:
        shutil.rmtree(dest_root, ignore_errors=True)
        raise ValueError("Invalid ZIP password or corrupted encrypted archive.") from None

    pwd_bytes = password.encode("utf-8") if password else None

    try:
        with zipfile.ZipFile(archive_path, "r") as zf:
            return _extract_zip_entries(zf, planned, pwd_bytes, max_total_bytes)
    except NotImplementedError:
        pass
    except RuntimeError as exc:
        msg = str(exc).lower()
        if not ("unsupported" in msg or "compression" in msg or ("encrypt" in msg and "password" not in msg)):
            shutil.rmtree(dest_root, ignore_errors=True)
            raise ValueError("Invalid ZIP password or corrupted encrypted archive.") from None
    except (zipfile.BadZipFile, zlib.error):
        shutil.rmtree(dest_root, ignore_errors=True)
        raise ValueError("Invalid ZIP password or corrupted encrypted archive.") from None
    except Exception:
        shutil.rmtree(dest_root, ignore_errors=True)
        raise

    import pyzipper

    shutil.rmtree(dest_root, ignore_errors=True)
    dest_root.mkdir(parents=True, exist_ok=True)
    try:
        with pyzipper.AESZipFile(archive_path, "r") as azf:
            return _extract_zip_entries(azf, planned, pwd_bytes, max_total_bytes)
    except (RuntimeError, pyzipper.BadZipFile, zipfile.BadZipFile, zlib.error):
        shutil.rmtree(dest_root, ignore_errors=True)
        raise ValueError("Invalid ZIP password or corrupted encrypted archive.") from None
    except Exception:
        shutil.rmtree(dest_root, ignore_errors=True)
        raise


def safe_extract_tar(
    archive_path: Path,
    dest_dir: Path,
    *,
    max_entries: int = DEFAULT_MAX_ARCHIVE_ENTRIES,
    max_total_bytes: int = DEFAULT_MAX_ARCHIVE_BYTES,
) -> list[Path]:
    """Inspect and extract a TAR archive in-process while blocking links, special files, traversal, and bombs."""
    import tarfile

    dest_root = dest_dir.resolve()
    dest_root.mkdir(parents=True, exist_ok=True)
    extracted: list[Path] = []
    planned: list[tuple[tarfile.TarInfo, Path]] = []
    declared_total = 0
    total_written = 0
    chunk_size = 64 * 1024

    try:
        with tarfile.open(archive_path, "r:*") as tf:
            members = tf.getmembers()
            if len(members) > max_entries:
                raise ValueError(
                    f"Archive exceeds maximum allowed entry count ({len(members)} > {max_entries})."
                )

            for member in members:
                if member.issym():
                    raise ValueError(f"Symbolic links inside archives are not permitted: {member.name}")
                if member.islnk():
                    raise ValueError(f"Hard links inside archives are not permitted: {member.name}")
                if not (member.isfile() or member.isdir()):
                    raise ValueError(f"Special file types inside archives are not permitted: {member.name}")
                if member.isdir():
                    clean_name = member.name.rstrip("/\\")
                    if clean_name and clean_name != ".":
                        _resolve_safe_member_path(dest_root, clean_name)
                    continue

                target = _resolve_safe_member_path(dest_root, member.name)
                declared_total += max(0, int(member.size))
                if declared_total > max_total_bytes:
                    raise ValueError(
                        f"Archive uncompressed size exceeds security limit ({max_total_bytes} bytes)."
                    )
                planned.append((member, target))

            for member, target in planned:
                src = tf.extractfile(member)
                if src is None:
                    continue
                target.parent.mkdir(parents=True, exist_ok=True)
                with src, open(target, "wb") as dst:
                    while True:
                        chunk = src.read(chunk_size)
                        if not chunk:
                            break
                        total_written += len(chunk)
                        if total_written > max_total_bytes:
                            raise ValueError(
                                f"Archive decompressed stream exceeded security limit ({max_total_bytes} bytes)."
                            )
                        dst.write(chunk)
                extracted.append(target)
    except Exception:
        shutil.rmtree(dest_root, ignore_errors=True)
        raise

    verify_extracted_tree(dest_root, max_total_bytes)
    return extracted


def verify_extracted_tree(dest_root: Path, max_total_bytes: int = DEFAULT_MAX_ARCHIVE_BYTES) -> int:
    """Reject symlinks and wipe dest_root if actual extracted bytes on disk exceed max_total_bytes."""
    total_bytes = 0
    for extracted_item in dest_root.rglob("*"):
        if extracted_item.is_symlink():
            shutil.rmtree(dest_root, ignore_errors=True)
            raise ValueError(f"Symbolic links inside archives are not permitted: {extracted_item.name}")
        if extracted_item.is_file():
            total_bytes += extracted_item.stat().st_size
    if total_bytes > max_total_bytes:
        shutil.rmtree(dest_root, ignore_errors=True)
        raise ValueError(
            f"Archive uncompressed size exceeds security limit ({total_bytes} > {max_total_bytes} bytes)."
        )
    return total_bytes


def safe_extract_7z(
    archive_path: Path,
    dest_dir: Path,
    password: str | None = None,
    max_entries: int = DEFAULT_MAX_ARCHIVE_ENTRIES,
    max_total_bytes: int = DEFAULT_MAX_ARCHIVE_BYTES,
) -> list[Path]:
    """Inspect py7zr archive listing for traversal, symlinks, and bomb limits before extracting."""
    import py7zr

    dest_root = dest_dir.resolve()
    dest_root.mkdir(parents=True, exist_ok=True)
    planned: list[Path] = []
    declared_total = 0

    with py7zr.SevenZipFile(
        archive_path,
        mode="r",
        password=password or None,
        max_extract_size=max_total_bytes,
    ) as zf:
        infos = zf.list()
        if len(infos) > max_entries:
            raise ValueError(f"Archive exceeds maximum allowed entry count ({len(infos)} > {max_entries}).")

        for info in infos:
            if getattr(info, "is_symlink", False):
                raise ValueError(f"Symbolic links inside archives are not permitted: {info.filename}")
            if getattr(info, "is_directory", False):
                clean_name = info.filename.rstrip("/\\")
                if clean_name:
                    _resolve_safe_member_path(dest_root, clean_name)
                continue

            target = _resolve_safe_member_path(dest_root, info.filename)
            declared_total += max(0, int(getattr(info, "uncompressed", 0) or 0))
            if declared_total > max_total_bytes:
                raise ValueError(
                    f"Archive uncompressed size exceeds security limit ({max_total_bytes} bytes)."
                )
            planned.append(target)

        try:
            zf.extractall(path=dest_root)
        except Exception:
            shutil.rmtree(dest_root, ignore_errors=True)
            raise

    verify_extracted_tree(dest_root, max_total_bytes)

    return planned
