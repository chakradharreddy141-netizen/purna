"""FastAPI entrypoint for Purna Cloud Compute Gateway."""

from __future__ import annotations

import time

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware

from apps.api.src.config import get_settings
from apps.api.src.logging_config import log_event
from apps.api.src.routes import ai, health, jobs, uploads


def create_app() -> FastAPI:
    settings = get_settings()
    application = FastAPI(
        title="Purna Cloud Compute API",
        version="0.4.0",
        description="Presigned ephemeral upload, Celery queue dispatch, and SSE progress gateway.",
    )

    @application.middleware("http")
    async def structured_request_log(request: Request, call_next):
        started = time.perf_counter()
        response = await call_next(request)
        duration_ms = round((time.perf_counter() - started) * 1000, 2)
        if request.url.path != "/v1/health":
            log_event(
                "http.request",
                method=request.method,
                path=request.url.path,
                statusCode=response.status_code,
                durationMs=duration_ms,
            )
        return response

    application.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_origin_regex=settings.cors_origin_regex,
        allow_credentials=False,
        allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
        allow_headers=["*"],
        expose_headers=["Content-Disposition"],
    )

    application.include_router(health.router)
    application.include_router(uploads.router)
    application.include_router(jobs.router)
    application.include_router(ai.router)
    return application


app = create_app()
