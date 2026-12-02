"""Presigned object storage abstraction for Cloudflare R2/MinIO and HMAC local dev storage."""

from __future__ import annotations

import hashlib
import hmac
import json
import shutil
import time
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol
from urllib.parse import quote

import boto3
from botocore.config import Config
from botocore.exceptions import ClientError

from apps.api.src.config import Settings, get_settings
from workers.shared.sandbox import sanitize_filename


@dataclass(frozen=True)
class PresignedUploadTicket:
    file_id: str
    object_key: str
    upload_url: str
    method: str
    expires_in_sec: int
    headers: dict[str, str]
    storage_mode: str


class StorageBackend(Protocol):
    def create_presigned_upload(
        self, file_id: str, filename: str, mime: str, byte_size: int, public_api_base: str
    ) -> PresignedUploadTicket: ...

    def create_presigned_download(
        self, object_key: str, filename: str, public_api_base: str
    ) -> str: ...

    def download_to_path(self, object_key: str, dest_path: Path) -> None: ...

    def upload_from_path(self, src_path: Path, object_key: str, mime: str, filename: str) -> None: ...

    def delete_object(self, object_key: str) -> None: ...

    def object_exists(self, object_key: str) -> bool: ...

    def get_object_size(self, object_key: str) -> int: ...

    def sweep_expired_objects(self, ttl_sec: int | None = None) -> int: ...


def _hmac_token(secret: str, message: str) -> str:
    return hmac.new(secret.encode("utf-8"), message.encode("utf-8"), hashlib.sha256).hexdigest()


def sign_token(scope: str, subject: str, ttl_sec: int, *, secret: str | None = None) -> str:
    """Create an HMAC-SHA256 expiring token scoped to a specific operation and subject."""
    resolved_secret = secret if secret is not None else get_settings().signing_secret
    exp = int(time.time()) + int(ttl_sec)
    sig = _hmac_token(resolved_secret, f"tok:{scope}:{subject}:{exp}")
    return f"{exp}.{sig}"


def verify_token(scope: str, subject: str, token: str, *, secret: str | None = None) -> bool:
    """Verify an HMAC-SHA256 expiring token against its expected scope and subject."""
    if not token or "." not in token:
        return False
    exp_raw, sig = token.split(".", 1)
    try:
        exp = int(exp_raw)
    except ValueError:
        return False
    if exp < int(time.time()):
        return False
    resolved_secret = secret if secret is not None else get_settings().signing_secret
    expected = _hmac_token(resolved_secret, f"tok:{scope}:{subject}:{exp}")
    return hmac.compare_digest(expected, sig)


class LocalPresignedStorage:
    """Disk-backed ephemeral store enforcing HMAC presigned URLs and 60-minute TTL expiry."""

    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.root = settings.local_storage_dir
        self.root.mkdir(parents=True, exist_ok=True)

    def _safe_path(self, object_key: str) -> Path:
        normalized = object_key.replace("\\", "/").lstrip("/")
        resolved = (self.root / normalized).resolve()
        root_resolved = self.root.resolve()
        if resolved != root_resolved and root_resolved not in resolved.parents:
            raise ValueError("Invalid object key escapes storage root.")
        return resolved

    def _write_meta(self, target: Path, mime: str, filename: str, byte_size: int) -> None:
        Path(f"{target}.meta.json").write_text(
            json.dumps(
                {
                    "createdAt": time.time(),
                    "mime": mime,
                    "filename": sanitize_filename(filename),
                    "byteSize": byte_size,
                }
            ),
            encoding="utf-8",
        )

    def verify_put_signature(
        self,
        object_key: str,
        mime: str,
        filename: str,
        max_bytes: int,
        exp: int,
        sig: str,
    ) -> bool:
        if exp < int(time.time()) or max_bytes < 0:
            return False
        expected = _hmac_token(
            self.settings.signing_secret,
            f"put:{object_key}:{mime}:{filename}:{max_bytes}:{exp}",
        )
        return hmac.compare_digest(expected, sig)

    def verify_signature(
        self,
        action: str,
        object_key: str,
        exp: int,
        sig: str,
        *,
        mime: str = "",
        filename: str = "",
        max_bytes: int | None = None,
    ) -> bool:
        if action == "put":
            if max_bytes is None:
                return False
            return self.verify_put_signature(object_key, mime, filename, max_bytes, exp, sig)
        if action != "get" or exp < int(time.time()):
            return False
        expected = _hmac_token(self.settings.signing_secret, f"get:{object_key}:{exp}")
        return hmac.compare_digest(expected, sig)

    def create_presigned_upload(
        self, file_id: str, filename: str, mime: str, byte_size: int, public_api_base: str
    ) -> PresignedUploadTicket:
        safe_name = sanitize_filename(filename, "upload.bin")
        object_key = f"uploads/{file_id}/{safe_name}"
        effective_mime = mime or "application/octet-stream"
        gateway_max = self.settings.max_upload_mb * 1024 * 1024
        if byte_size > gateway_max:
            raise ValueError(f"Upload exceeds {self.settings.max_upload_mb} MB gateway ceiling.")
        max_bytes = max(0, byte_size)
        exp = int(time.time()) + self.settings.presign_put_ttl_sec
        sig = _hmac_token(
            self.settings.signing_secret,
            f"put:{object_key}:{effective_mime}:{safe_name}:{max_bytes}:{exp}",
        )
        base = public_api_base.rstrip("/")
        url = (
            f"{base}/v1/uploads/direct/{file_id}"
            f"?key={quote(object_key)}&exp={exp}&sig={sig}"
            f"&mime={quote(effective_mime)}&name={quote(safe_name)}&maxBytes={max_bytes}"
        )
        return PresignedUploadTicket(
            file_id=file_id,
            object_key=object_key,
            upload_url=url,
            method="PUT",
            expires_in_sec=self.settings.presign_put_ttl_sec,
            headers={"Content-Type": effective_mime},
            storage_mode="local-presign",
        )

    def stage_upload_path(self, object_key: str) -> tuple[Path, Path]:
        target = self._safe_path(object_key)
        target.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = target.with_name(f".{target.name}.{uuid.uuid4().hex}.part")
        return target, tmp_path

    def finalize_staged_upload(
        self, tmp_path: Path, target: Path, total_bytes: int, mime: str, filename: str
    ) -> None:
        tmp_path.replace(target)
        self._write_meta(target, mime, filename, total_bytes)

    def write_uploaded_bytes(self, object_key: str, data: bytes, mime: str, filename: str) -> None:
        target = self._safe_path(object_key)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        self._write_meta(target, mime, filename, len(data))

    def create_presigned_download(
        self, object_key: str, filename: str, public_api_base: str
    ) -> str:
        exp = int(time.time()) + self.settings.presign_get_ttl_sec
        sig = _hmac_token(self.settings.signing_secret, f"get:{object_key}:{exp}")
        safe_name = sanitize_filename(filename, "output.bin")
        base = public_api_base.rstrip("/")
        return (
            f"{base}/v1/downloads/direct"
            f"?key={quote(object_key)}&exp={exp}&sig={sig}&name={quote(safe_name)}"
        )

    def read_object_metadata(self, object_key: str) -> dict[str, object]:
        target = self._safe_path(object_key)
        meta_path = Path(f"{target}.meta.json")
        if meta_path.exists():
            return json.loads(meta_path.read_text(encoding="utf-8"))
        return {"mime": "application/octet-stream", "filename": target.name}

    def resolve_existing_file(self, object_key: str) -> Path:
        target = self._safe_path(object_key)
        if not target.is_file():
            raise FileNotFoundError(f"Object not found: {object_key}")
        return target

    def get_object_size(self, object_key: str) -> int:
        return self.resolve_existing_file(object_key).stat().st_size

    def download_to_path(self, object_key: str, dest_path: Path) -> None:
        src = self.resolve_existing_file(object_key)
        dest_path.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src, dest_path)

    def upload_from_path(self, src_path: Path, object_key: str, mime: str, filename: str) -> None:
        target = self._safe_path(object_key)
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src_path, target)
        self._write_meta(target, mime, filename, target.stat().st_size)

    def delete_object(self, object_key: str) -> None:
        target = self._safe_path(object_key)
        if target.exists():
            target.unlink(missing_ok=True)
        meta = Path(f"{target}.meta.json")
        if meta.exists():
            meta.unlink(missing_ok=True)

    def object_exists(self, object_key: str) -> bool:
        try:
            return self._safe_path(object_key).is_file()
        except ValueError:
            return False

    def sweep_expired_objects(self, ttl_sec: int | None = None) -> int:
        cutoff = time.time() - (ttl_sec if ttl_sec is not None else self.settings.object_ttl_sec)
        removed = 0
        for item in list(self.root.rglob("*")):
            if not item.is_file() or item.name.endswith(".meta.json"):
                continue
            meta_path = Path(f"{item}.meta.json")
            created_at = item.stat().st_mtime
            if meta_path.exists():
                try:
                    created_at = float(json.loads(meta_path.read_text(encoding="utf-8")).get("createdAt", created_at))
                except Exception:
                    pass
            if created_at <= cutoff:
                item.unlink(missing_ok=True)
                meta_path.unlink(missing_ok=True)
                removed += 1
        # Prune empty subdirs
        for sub in sorted(self.root.rglob("*"), reverse=True):
            if sub.is_dir():
                try:
                    next(sub.iterdir())
                except StopIteration:
                    sub.rmdir()
        return removed


class S3ObjectStorage:
    """Boto3 S3 / Cloudflare R2 / MinIO presigned PUT & GET adapter with 60-minute TTL cleanup."""

    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        cfg = Config(signature_version="s3v4", s3={"addressing_style": "path"})
        self.internal_client = boto3.client(
            "s3",
            endpoint_url=settings.s3_endpoint,
            aws_access_key_id=settings.s3_access_key_id,
            aws_secret_access_key=settings.s3_secret_access_key,
            region_name=settings.s3_region,
            config=cfg,
        )
        self.public_client = (
            self.internal_client
            if settings.s3_public_endpoint == settings.s3_endpoint
            else boto3.client(
                "s3",
                endpoint_url=settings.s3_public_endpoint,
                aws_access_key_id=settings.s3_access_key_id,
                aws_secret_access_key=settings.s3_secret_access_key,
                region_name=settings.s3_region,
                config=cfg,
            )
        )

    def create_presigned_upload(
        self, file_id: str, filename: str, mime: str, byte_size: int, public_api_base: str
    ) -> PresignedUploadTicket:
        gateway_max = self.settings.max_upload_mb * 1024 * 1024
        if byte_size > gateway_max:
            raise ValueError(f"Upload exceeds {self.settings.max_upload_mb} MB gateway ceiling.")
        safe_name = sanitize_filename(filename, "upload.bin")
        object_key = f"uploads/{file_id}/{safe_name}"
        content_type = mime or "application/octet-stream"
        url = self.public_client.generate_presigned_url(
            ClientMethod="put_object",
            Params={
                "Bucket": self.settings.s3_bucket,
                "Key": object_key,
                "ContentType": content_type,
            },
            ExpiresIn=self.settings.presign_put_ttl_sec,
        )
        return PresignedUploadTicket(
            file_id=file_id,
            object_key=object_key,
            upload_url=url,
            method="PUT",
            expires_in_sec=self.settings.presign_put_ttl_sec,
            headers={"Content-Type": content_type},
            storage_mode="s3",
        )

    def create_presigned_download(
        self, object_key: str, filename: str, public_api_base: str
    ) -> str:
        safe_name = sanitize_filename(filename, "output.bin")
        return self.public_client.generate_presigned_url(
            ClientMethod="get_object",
            Params={
                "Bucket": self.settings.s3_bucket,
                "Key": object_key,
                "ResponseContentDisposition": f'attachment; filename="{safe_name}"',
            },
            ExpiresIn=self.settings.presign_get_ttl_sec,
        )

    def download_to_path(self, object_key: str, dest_path: Path) -> None:
        dest_path.parent.mkdir(parents=True, exist_ok=True)
        self.internal_client.download_file(self.settings.s3_bucket, object_key, str(dest_path))

    def upload_from_path(self, src_path: Path, object_key: str, mime: str, filename: str) -> None:
        self.internal_client.upload_file(
            str(src_path),
            self.settings.s3_bucket,
            object_key,
            ExtraArgs={
                "ContentType": mime or "application/octet-stream",
                "Metadata": {"purna-ttl-sec": str(self.settings.object_ttl_sec)},
            },
        )

    def delete_object(self, object_key: str) -> None:
        self.internal_client.delete_object(Bucket=self.settings.s3_bucket, Key=object_key)

    def object_exists(self, object_key: str) -> bool:
        try:
            self.internal_client.head_object(Bucket=self.settings.s3_bucket, Key=object_key)
            return True
        except ClientError:
            return False

    def get_object_size(self, object_key: str) -> int:
        try:
            head = self.internal_client.head_object(Bucket=self.settings.s3_bucket, Key=object_key)
        except ClientError as exc:
            err = exc.response.get("Error", {}) if isinstance(exc.response, dict) else {}
            meta = exc.response.get("ResponseMetadata", {}) if isinstance(exc.response, dict) else {}
            code = str(err.get("Code", ""))
            status = meta.get("HTTPStatusCode")
            if code in ("404", "NoSuchKey", "NotFound") or status == 404:
                raise FileNotFoundError(f"Object not found: {object_key}") from exc
            raise ValueError(f"Unable to inspect object metadata for {object_key}: {code or exc}") from exc
        content_length = head.get("ContentLength")
        if content_length is None:
            raise ValueError(f"Missing ContentLength metadata for {object_key}")
        return int(content_length)

    def sweep_expired_objects(self, ttl_sec: int | None = None) -> int:
        cutoff = time.time() - (ttl_sec if ttl_sec is not None else self.settings.object_ttl_sec)
        paginator = self.internal_client.get_paginator("list_objects_v2")
        removed = 0
        for page in paginator.paginate(Bucket=self.settings.s3_bucket):
            expired: list[dict[str, str]] = []
            for obj in page.get("Contents", []):
                last_mod = obj["LastModified"].timestamp()
                if last_mod <= cutoff:
                    expired.append({"Key": obj["Key"]})
            for i in range(0, len(expired), 1000):
                batch = expired[i : i + 1000]
                res = self.internal_client.delete_objects(
                    Bucket=self.settings.s3_bucket, Delete={"Objects": batch}
                )
                failed = len(res.get("Errors", [])) if isinstance(res, dict) else 0
                removed += max(0, len(batch) - failed)
        return removed


_cached_storage: StorageBackend | None = None


def get_storage(settings: Settings | None = None) -> StorageBackend:
    global _cached_storage
    if _cached_storage is not None and settings is None:
        return _cached_storage
    resolved = settings or get_settings()
    backend: StorageBackend = (
        S3ObjectStorage(resolved)
        if resolved.storage_mode == "s3"
        else LocalPresignedStorage(resolved)
    )
    if settings is None:
        _cached_storage = backend
    return backend
