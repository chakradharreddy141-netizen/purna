"""Health, readiness, and capability metadata endpoints."""

from __future__ import annotations

import shutil

from fastapi import APIRouter

from apps.api.src.config import get_settings
from apps.api.src.manifest import CLOUD_TOOL_MANIFEST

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
def readiness_check() -> dict[str, object]:
    settings = get_settings()
    tools_available = {
        "ffmpeg": bool(shutil.which("ffmpeg")),
        "soffice": bool(shutil.which("soffice") or shutil.which("libreoffice")),
        "calibre": bool(shutil.which("ebook-convert")),
        "pandoc": bool(shutil.which("pandoc")),
        "qpdf": bool(shutil.which("qpdf")),
        "7z": bool(shutil.which("7z")),
    }
    return {
        "ready": True,
        "storageMode": settings.storage_mode,
        "dispatchMode": settings.dispatch_mode,
        "nativeBinaries": tools_available,
    }
