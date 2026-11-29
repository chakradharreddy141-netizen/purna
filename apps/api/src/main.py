"""FastAPI entrypoint for Purna Cloud Compute Gateway."""

from __future__ import annotations

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from apps.api.src.config import get_settings
from apps.api.src.routes import ai, health, jobs, uploads


def create_app() -> FastAPI:
    settings = get_settings()
    application = FastAPI(
        title="Purna Cloud Compute API",
        version="0.4.0",
        description="Presigned ephemeral upload, Celery queue dispatch, and SSE progress gateway.",
    )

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
