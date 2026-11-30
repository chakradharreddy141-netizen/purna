"""Structured privacy-safe JSON logging helpers for the Purna FastAPI gateway."""

from __future__ import annotations

import json
import logging
from datetime import datetime, timezone
from typing import Any

_ALLOWED_FIELDS = {
    "method",
    "path",
    "statusCode",
    "durationMs",
    "jobId",
    "toolId",
    "queue",
    "status",
    "dispatchMode",
    "reason",
    "inputCount",
}


class _JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        payload: dict[str, Any] = {
            "ts": datetime.now(timezone.utc).isoformat(),
            "level": record.levelname,
            "logger": record.name,
            "event": record.getMessage(),
        }
        extra = getattr(record, "purna_fields", None)
        if isinstance(extra, dict):
            for key, value in extra.items():
                if key in _ALLOWED_FIELDS and value is not None:
                    payload[key] = value
        return json.dumps(payload, separators=(",", ":"))


def get_api_logger() -> logging.Logger:
    logger = logging.getLogger("purna.api")
    if not logger.handlers:
        handler = logging.StreamHandler()
        handler.setFormatter(_JsonFormatter())
        logger.addHandler(handler)
        logger.setLevel(logging.INFO)
        logger.propagate = False
    return logger


def log_event(event: str, *, level: str = "INFO", **fields: Any) -> None:
    """Emit a single-line JSON log record with strictly allowlisted non-PII metadata."""
    logger = get_api_logger()
    log_level = getattr(logging, level.upper(), logging.INFO)
    safe_fields = {k: v for k, v in fields.items() if k in _ALLOWED_FIELDS and v is not None}
    logger.log(log_level, event, extra={"purna_fields": safe_fields})
