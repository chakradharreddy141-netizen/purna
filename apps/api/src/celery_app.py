"""Celery configuration, strict queue routing, and 60-minute object TTL beat schedule."""

from __future__ import annotations

from celery import Celery

from apps.api.src.config import get_settings
from apps.api.src.storage import get_storage

settings = get_settings()

celery_app = Celery(
    "purna",
    broker=settings.celery_broker_url or "memory://",
    backend=settings.celery_result_backend or "cache+memory://",
)

celery_app.conf.update(
    task_serializer="json",
    result_serializer="json",
    accept_content=["json"],
    result_expires=3600,
    task_acks_late=True,
    worker_prefetch_multiplier=1,
    task_track_started=True,
    task_routes={
        "purna.docs.*": {"queue": "docs_books_archives"},
        "purna.media.*": {"queue": "media_transcode"},
        "purna.maintenance.*": {"queue": "docs_books_archives"},
    },
    beat_schedule={
        "sweep-expired-objects-every-5-minutes": {
            "task": "purna.maintenance.sweep_expired_objects",
            "schedule": 300.0,
        }
    },
)


@celery_app.task(name="purna.maintenance.sweep_expired_objects")
def sweep_expired_objects_task() -> int:
    storage = get_storage()
    return storage.sweep_expired_objects(settings.object_ttl_sec)
