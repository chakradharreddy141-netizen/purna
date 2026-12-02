"""Job submission, live SSE progress streaming, and cancellation routes."""

from __future__ import annotations

import asyncio
import json
import sys
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path, PurePosixPath
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from apps.api.src.celery_app import celery_app
from apps.api.src.config import get_settings
from apps.api.src.job_store import get_job_store
from apps.api.src.manifest import CLOUD_TOOL_MANIFEST
from apps.api.src.rate_limit import (
    SlidingWindowRateLimiter,
    client_ip_from_request,
    get_job_rate_limiter as _get_shared_job_rate_limiter,
    resolve_public_api_base,
)
from apps.api.src.storage import get_storage, sign_token, verify_token

router = APIRouter(prefix="/v1", tags=["jobs"])

_local_executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix="purna-local-worker")
_job_rate_limiter: SlidingWindowRateLimiter | None = None


def get_job_rate_limiter() -> SlidingWindowRateLimiter:
    if _job_rate_limiter is not None:
        return _job_rate_limiter
    return _get_shared_job_rate_limiter()


def _validate_upload_object_key(raw_key: str) -> None:
    if not raw_key or "\\" in raw_key or "\x00" in raw_key or raw_key.startswith("/"):
        raise HTTPException(status_code=400, detail=f'Invalid input objectKey "{raw_key}".')
    segments = raw_key.split("/")
    if any(seg in ("", ".", "..") for seg in segments):
        raise HTTPException(status_code=400, detail=f'Invalid input objectKey "{raw_key}".')
    posix = PurePosixPath(raw_key)
    if posix.is_absolute() or len(posix.parts) < 2 or posix.parts[0] != "uploads" or ".." in posix.parts:
        raise HTTPException(status_code=400, detail=f'Invalid input objectKey "{raw_key}".')


def _require_job_token_if_enabled(job_id: str, request: Request, token: str | None = None) -> None:
    settings = get_settings()
    if not settings.require_job_tokens:
        return
    supplied = (request.headers.get("x-job-token") or token or "").strip()
    if not supplied or not verify_token("job", job_id, supplied, secret=settings.signing_secret):
        raise HTTPException(status_code=403, detail="Invalid or missing job token.")


class JobInputRef(BaseModel):
    objectKey: str = Field(..., min_length=1)
    filename: str = Field(..., min_length=1, max_length=255)
    mime: str = Field(default="application/octet-stream")
    uploadToken: str | None = Field(default=None)


class CreateJobRequest(BaseModel):
    toolId: str = Field(..., min_length=1)
    inputs: list[JobInputRef] = Field(..., min_length=1)
    params: dict[str, Any] = Field(default_factory=dict)


@router.post("/jobs", status_code=202)
def create_job(body: CreateJobRequest, request: Request) -> dict[str, object]:
    settings = get_settings()
    get_job_rate_limiter().check(client_ip_from_request(request))

    spec = CLOUD_TOOL_MANIFEST.get(body.toolId)
    if not spec:
        raise HTTPException(status_code=400, detail=f'Tool "{body.toolId}" is not registered for cloud execution.')

    if len(body.inputs) < spec.min_inputs or len(body.inputs) > spec.max_inputs:
        raise HTTPException(
            status_code=400,
            detail=f'Tool "{body.toolId}" requires between {spec.min_inputs} and {spec.max_inputs} inputs.',
        )

    storage = get_storage()
    max_bytes = settings.max_upload_mb * 1024 * 1024
    total_input_bytes = 0
    serialized_inputs: list[dict[str, str]] = []
    for ref in body.inputs:
        _validate_upload_object_key(ref.objectKey)
        if settings.require_job_tokens:
            if not ref.uploadToken or not verify_token(
                "upload", ref.objectKey, ref.uploadToken, secret=settings.signing_secret
            ):
                raise HTTPException(status_code=403, detail="Invalid or missing upload token.")
        try:
            obj_size = storage.get_object_size(ref.objectKey)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=f'Uploaded object not found: "{ref.objectKey}".') from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=f'Invalid input objectKey "{ref.objectKey}".') from exc
        if obj_size > max_bytes:
            raise HTTPException(
                status_code=413,
                detail=f'Input object "{ref.objectKey}" exceeds {settings.max_upload_mb} MB limit.',
            )
        total_input_bytes += obj_size
        if total_input_bytes > max_bytes:
            raise HTTPException(
                status_code=413,
                detail=f'Combined job inputs exceed {settings.max_upload_mb} MB total limit.',
            )
        serialized_inputs.append(
            {"objectKey": ref.objectKey, "filename": ref.filename, "mime": ref.mime}
        )

    job_id = uuid.uuid4().hex
    public_base = resolve_public_api_base(request, settings)
    token_ttl = max(settings.object_ttl_sec, settings.presign_get_ttl_sec)
    job_token = sign_token("job", job_id, token_ttl, secret=settings.signing_secret)

    store = get_job_store()
    store.create_job(job_id=job_id, tool_id=body.toolId, queue=spec.queue, input_keys=serialized_inputs)

    from ..logging_config import log_event

    log_event(
        "job.queued",
        jobId=job_id,
        toolId=body.toolId,
        queue=spec.queue,
        dispatchMode=settings.dispatch_mode,
        inputCount=len(serialized_inputs),
    )

    if settings.dispatch_mode == "celery":
        celery_app.send_task(
            spec.task_name,
            args=[job_id, body.toolId, serialized_inputs, body.params, public_base],
            task_id=job_id,
            queue=spec.queue,
        )
    else:
        workers_root = Path(__file__).resolve().parents[4] / "workers"
        for pkg_dir in (workers_root / "docs-books-archives", workers_root / "media-transcode"):
            s = str(pkg_dir)
            if s not in sys.path:
                sys.path.insert(0, s)

        if spec.queue == "docs_books_archives":
            from docs_worker.tasks import execute_docs_job

            _local_executor.submit(
                execute_docs_job, job_id, body.toolId, serialized_inputs, body.params, public_base
            )
        else:
            from media_worker.tasks import execute_media_job

            _local_executor.submit(
                execute_media_job, job_id, body.toolId, serialized_inputs, body.params, public_base
            )

    return {
        "jobId": job_id,
        "jobToken": job_token,
        "toolId": body.toolId,
        "queue": spec.queue,
        "status": "queued",
        "eventsUrl": f"{public_base}/v1/jobs/{job_id}/events?token={job_token}",
    }


@router.get("/jobs/{job_id}")
def get_job_status(
    job_id: str,
    request: Request,
    token: str | None = Query(default=None),
) -> dict[str, Any]:
    _require_job_token_if_enabled(job_id, request, token)
    job = get_job_store().get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found.")
    return job.to_event_dict()


@router.get("/jobs/{job_id}/events")
async def stream_job_events(
    job_id: str,
    request: Request,
    token: str | None = Query(default=None),
) -> StreamingResponse:
    _require_job_token_if_enabled(job_id, request, token)
    store = get_job_store()
    if not store.get_job(job_id):
        raise HTTPException(status_code=404, detail="Job not found.")

    async def event_generator():
        async for evt in store.subscribe(job_id):
            if await request.is_disconnected():
                break
            status_name = str(evt.get("status", "progress"))
            event_type = status_name if status_name in ("completed", "failed", "cancelled") else "progress"
            payload = json.dumps(evt)
            yield f"event: {event_type}\ndata: {payload}\n\n"
            if event_type in ("completed", "failed", "cancelled"):
                break
            await asyncio.sleep(0)

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("/jobs/{job_id}/cancel")
def cancel_job(
    job_id: str,
    request: Request,
    token: str | None = Query(default=None),
) -> dict[str, object]:
    _require_job_token_if_enabled(job_id, request, token)
    settings = get_settings()
    store = get_job_store()
    job = store.get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found.")

    store.mark_cancelled(job_id)
    if settings.dispatch_mode == "celery":
        celery_app.control.revoke(job_id, terminate=True, signal="SIGTERM")

    storage = get_storage()
    for ref in job.input_keys:
        try:
            storage.delete_object(ref["objectKey"])
        except Exception:
            pass
    if job.output and isinstance(job.output, dict) and job.output.get("objectKey"):
        try:
            storage.delete_object(str(job.output["objectKey"]))
        except Exception:
            pass

    from ..logging_config import log_event

    log_event("job.cancelled", jobId=job_id, toolId=job.tool_id, status="cancelled")

    return {"jobId": job_id, "status": "cancelled"}
