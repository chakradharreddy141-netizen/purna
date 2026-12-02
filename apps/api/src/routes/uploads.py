"""Presigned upload URL minting and local HMAC-signed direct PUT/GET fallback endpoints."""

from __future__ import annotations

import uuid
from pathlib import Path

import anyio
from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from apps.api.src.config import get_settings
from apps.api.src.manifest import CLOUD_TOOL_MANIFEST
from apps.api.src.rate_limit import (
    SlidingWindowRateLimiter,
    client_ip_from_request,
    get_upload_rate_limiter as _get_shared_upload_rate_limiter,
    resolve_public_api_base,
)
from apps.api.src.storage import LocalPresignedStorage, get_storage, sign_token
from workers.shared.sandbox import sanitize_filename

router = APIRouter(prefix="/v1", tags=["uploads"])


class PresignUploadRequest(BaseModel):
    filename: str = Field(..., min_length=1, max_length=255)
    mime: str = Field(default="application/octet-stream", min_length=1, max_length=180)
    byteSize: int = Field(..., ge=0)
    toolId: str | None = None


_rate_limiter: SlidingWindowRateLimiter | None = None


def get_upload_rate_limiter() -> SlidingWindowRateLimiter:
    if _rate_limiter is not None:
        return _rate_limiter
    return _get_shared_upload_rate_limiter()


@router.post("/uploads/presign")
def presign_upload(body: PresignUploadRequest, request: Request) -> dict[str, object]:
    settings = get_settings()
    get_upload_rate_limiter().check(client_ip_from_request(request))

    max_bytes = settings.max_upload_mb * 1024 * 1024
    if body.byteSize > max_bytes:
        raise HTTPException(
            status_code=413,
            detail=f"Upload exceeds {settings.max_upload_mb} MB gateway ceiling.",
        )

    if body.toolId and body.toolId not in CLOUD_TOOL_MANIFEST:
        raise HTTPException(status_code=400, detail=f'Unknown cloud tool "{body.toolId}".')

    file_id = uuid.uuid4().hex
    public_base = resolve_public_api_base(request, settings)
    storage = get_storage()
    ticket = storage.create_presigned_upload(
        file_id=file_id,
        filename=body.filename,
        mime=body.mime,
        byte_size=body.byteSize,
        public_api_base=public_base,
    )
    upload_token = sign_token(
        "upload",
        ticket.object_key,
        settings.presign_put_ttl_sec,
        secret=settings.signing_secret,
    )
    return {
        "fileId": ticket.file_id,
        "objectKey": ticket.object_key,
        "uploadUrl": ticket.upload_url,
        "uploadToken": upload_token,
        "method": ticket.method,
        "expiresInSec": ticket.expires_in_sec,
        "headers": ticket.headers,
        "storageMode": ticket.storage_mode,
    }


@router.put("/uploads/direct/{file_id}")
async def direct_signed_put_upload(
    file_id: str,
    request: Request,
    key: str = Query(...),
    exp: int = Query(...),
    sig: str = Query(...),
    mime: str = Query("application/octet-stream"),
    name: str = Query("upload.bin"),
    maxBytes: int | None = Query(None),
) -> dict[str, object]:
    settings = get_settings()
    get_upload_rate_limiter().check(client_ip_from_request(request))

    storage = get_storage()
    if not isinstance(storage, LocalPresignedStorage):
        raise HTTPException(status_code=400, detail="Direct endpoint is only active in local-presign mode.")

    if (
        maxBytes is None
        or not key.startswith(f"uploads/{file_id}/")
        or not storage.verify_put_signature(key, mime, name, maxBytes, exp, sig)
    ):
        raise HTTPException(status_code=403, detail="Expired or invalid upload signature.")

    gateway_max = settings.max_upload_mb * 1024 * 1024
    effective_max = min(maxBytes, gateway_max)

    raw_content_length = request.headers.get("content-length")
    if raw_content_length:
        try:
            if int(raw_content_length) > effective_max:
                raise HTTPException(status_code=413, detail=f"File exceeds {settings.max_upload_mb} MB limit.")
        except ValueError:
            pass

    try:
        target, tmp_target = storage.stage_upload_path(key)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Invalid upload object key.") from exc

    total_bytes = 0
    try:
        with tmp_target.open("wb") as fh:
            async for chunk in request.stream():
                if not chunk:
                    continue
                total_bytes += len(chunk)
                if total_bytes > effective_max:
                    raise HTTPException(
                        status_code=413,
                        detail=f"File exceeds {settings.max_upload_mb} MB limit.",
                    )
                await anyio.to_thread.run_sync(fh.write, chunk)
        await anyio.to_thread.run_sync(
            lambda: storage.finalize_staged_upload(tmp_target, target, total_bytes, mime=mime, filename=name)
        )
    except BaseException:
        tmp_target.unlink(missing_ok=True)
        raise

    return {"fileId": file_id, "objectKey": key, "byteSize": total_bytes}


@router.get("/downloads/direct")
def direct_signed_download(
    request: Request,
    key: str = Query(...),
    exp: int = Query(...),
    sig: str = Query(...),
    name: str = Query("output.bin"),
) -> FileResponse:
    get_upload_rate_limiter().check(client_ip_from_request(request))
    storage = get_storage()
    if not isinstance(storage, LocalPresignedStorage):
        raise HTTPException(status_code=400, detail="Direct endpoint is only active in local-presign mode.")

    if not storage.verify_signature("get", key, exp, sig):
        raise HTTPException(status_code=403, detail="Expired or invalid download signature.")

    try:
        file_path: Path = storage.resolve_existing_file(key)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Output object expired or removed.")

    meta = storage.read_object_metadata(key)
    safe_name = sanitize_filename(name, "output.bin")
    mime = str(meta.get("mime") or "application/octet-stream")
    return FileResponse(path=str(file_path), media_type=mime, filename=safe_name)
