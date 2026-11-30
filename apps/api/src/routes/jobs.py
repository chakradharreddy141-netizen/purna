"""Job submission, live SSE progress streaming, and cancellation routes."""

from __future__ import annotations

import asyncio
import json
import sys
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from apps.api.src.celery_app import celery_app
from apps.api.src.config import get_settings
from apps.api.src.job_store import get_job_store
from apps.api.src.manifest import CLOUD_TOOL_MANIFEST
from apps.api.src.rate_limit import SlidingWindowRateLimiter, client_ip_from_request
from apps.api.src.storage import get_storage

router = APIRouter(prefix="/v1", tags=["jobs"])

_local_executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix="purna-local-worker")
_job_rate_limiter: SlidingWindowRateLimiter | None = None


def get_job_rate_limiter() -> SlidingWindowRateLimiter:
    global _job_rate_limiter
    if _job_rate_limiter is None:
        _job_rate_limiter = SlidingWindowRateLimiter(get_settings().rate_limit_per_min)
    return _job_rate_limiter


class JobInputRef(BaseModel):
    objectKey: str = Field(..., min_length=1)
    filename: str = Field(..., min_length=1, max_length=255)
    mime: str = Field(default="application/octet-stream")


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
    serialized_inputs: list[dict[str, str]] = []
    for ref in body.inputs:
        if not ref.objectKey.startswith("uploads/") or ".." in ref.objectKey:
            raise HTTPException(status_code=400, detail=f'Invalid input objectKey "{ref.objectKey}".')
        if not storage.object_exists(ref.objectKey):
            raise HTTPException(status_code=404, detail=f'Uploaded object not found: "{ref.objectKey}".')
        serialized_inputs.append(
            {"objectKey": ref.objectKey, "filename": ref.filename, "mime": ref.mime}
        )

    job_id = uuid.uuid4().hex
    public_base = str(request.base_url).rstrip("/")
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
        "toolId": body.toolId,
        "queue": spec.queue,
        "status": "queued",
        "eventsUrl": f"{public_base}/v1/jobs/{job_id}/events",
    }


@router.get("/jobs/{job_id}")
def get_job_status(job_id: str) -> dict[str, Any]:
    job = get_job_store().get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found.")
    return job.to_event_dict()


@router.get("/jobs/{job_id}/events")
async def stream_job_events(job_id: str, request: Request) -> StreamingResponse:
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
def cancel_job(job_id: str) -> dict[str, object]:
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
