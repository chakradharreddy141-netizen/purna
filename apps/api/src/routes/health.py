"""Health, readiness, and capability metadata endpoints."""

from __future__ import annotations

import shutil

import redis
from fastapi import APIRouter
from fastapi.responses import JSONResponse

from apps.api.src.config import get_settings
from apps.api.src.manifest import CLOUD_TOOL_MANIFEST
from apps.api.src.storage import get_storage

router = APIRouter(prefix="/v1", tags=["health"])


@router.get("/health")
def health_check() -> dict[str, object]:
    settings = get_settings()
    return {
        "status": "ok",
        "storageMode": settings.storage_mode,
        "dispatchMode": settings.dispatch_mode,
        "objectTtlSec": settings.object_ttl_sec,
        "maxUploadMB": settings.max_upload_mb,
        "tools": sorted(CLOUD_TOOL_MANIFEST.keys()),
    }


@router.get("/ready")
def readiness_check() -> JSONResponse:
    settings = get_settings()
    tools_available = {
        "ffmpeg": bool(shutil.which("ffmpeg")),
        "soffice": bool(shutil.which("soffice") or shutil.which("libreoffice")),
        "calibre": bool(shutil.which("ebook-convert")),
        "pandoc": bool(shutil.which("pandoc")),
        "qpdf": bool(shutil.which("qpdf")),
        "7z": bool(shutil.which("7z")),
    }
    checks: dict[str, str] = {}
    ready = True

    redis_url = settings.redis_url or settings.celery_broker_url
    if redis_url:
        try:
            client = redis.Redis.from_url(redis_url, socket_timeout=2.0, socket_connect_timeout=2.0)
            client.ping()
            client.close()
            checks["redis"] = "ok"
        except Exception:
            checks["redis"] = "error"
            ready = False
    else:
        checks["redis"] = "local"

    if settings.storage_mode == "s3":
        try:
            storage = get_storage()
            storage.internal_client.head_bucket(Bucket=settings.s3_bucket)
            checks["storage"] = "ok"
        except Exception:
            checks["storage"] = "error"
            ready = False
    else:
        checks["storage"] = "local"

    payload = {
        "ready": ready,
        "storageMode": settings.storage_mode,
        "dispatchMode": settings.dispatch_mode,
        "checks": checks,
        "nativeBinaries": tools_available,
    }
    return JSONResponse(status_code=200 if ready else 503, content=payload)
