"""Environment-driven settings for Purna Phase 4 API and workers."""

from __future__ import annotations

import os
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path


@dataclass(frozen=True)
class Settings:
    api_host: str
    api_port: int
    cors_origins: list[str]
    cors_origin_regex: str | None
    storage_mode: str
    dispatch_mode: str
    s3_endpoint: str | None
    s3_public_endpoint: str | None
    s3_bucket: str
    s3_access_key_id: str | None
    s3_secret_access_key: str | None
    s3_region: str
    redis_url: str | None
    celery_broker_url: str | None
    celery_result_backend: str | None
    local_storage_dir: Path
    signing_secret: str
    presign_put_ttl_sec: int
    presign_get_ttl_sec: int
    object_ttl_sec: int
    max_upload_mb: int
    rate_limit_per_min: int
    require_job_tokens: bool = False
    trust_proxy_hops: int = 1
    public_api_url: str | None = None


_DEFAULT_DEV_SIGNING_SECRET = "purna-dev-signing-secret-change-in-prod"
_INVALID_PROD_SECRETS = {
    "",
    _DEFAULT_DEV_SIGNING_SECRET,
    "replace-with-64-char-random-hex-secret",
    "changeme",
}


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    raw_storage = os.getenv("STORAGE_MODE", "auto").strip().lower()
    s3_key = os.getenv("S3_ACCESS_KEY_ID") or None
    s3_secret = os.getenv("S3_SECRET_ACCESS_KEY") or None
    resolved_storage = "s3" if (raw_storage == "s3" or (raw_storage == "auto" and s3_key and s3_secret)) else "local"

    raw_dispatch = os.getenv("DISPATCH_MODE", "auto").strip().lower()
    broker = os.getenv("CELERY_BROKER_URL") or None
    resolved_dispatch = "celery" if (raw_dispatch == "celery" or (raw_dispatch == "auto" and broker)) else "local"

    cors_raw = os.getenv("CORS_ORIGINS", "http://localhost:3000,http://localhost:3456")
    cors_origins = [o.strip() for o in cors_raw.split(",") if o.strip()]
    cors_origin_regex = os.getenv("CORS_ORIGIN_REGEX") or None

    default_local_dir = Path(__file__).resolve().parents[1] / "local_storage"
    local_dir = Path(os.getenv("LOCAL_STORAGE_DIR", str(default_local_dir)))

    purna_env = os.getenv("PURNA_ENV", "").strip().lower()
    signing_secret = os.getenv("SIGNING_SECRET", _DEFAULT_DEV_SIGNING_SECRET).strip()
    if resolved_storage == "s3" or purna_env == "production":
        if signing_secret in _INVALID_PROD_SECRETS or len(signing_secret) < 24:
            raise ValueError(
                "SIGNING_SECRET must be set to a random value of at least 24 characters when "
                "PURNA_ENV=production or STORAGE_MODE=s3."
            )

    raw_require_tokens = os.getenv("REQUIRE_JOB_TOKENS", "").strip().lower()
    if raw_require_tokens in ("1", "true", "yes"):
        require_job_tokens = True
    elif raw_require_tokens in ("0", "false", "no"):
        require_job_tokens = False
    else:
        require_job_tokens = purna_env == "production"

    trust_proxy_hops = max(0, int(os.getenv("TRUST_PROXY_HOPS", "1")))
    public_api_url = (os.getenv("PUBLIC_API_URL") or "").strip().rstrip("/") or None

    return Settings(
        api_host=os.getenv("API_HOST", "0.0.0.0"),
        api_port=int(os.getenv("API_PORT", "8000")),
        cors_origins=cors_origins,
        cors_origin_regex=cors_origin_regex,
        storage_mode=resolved_storage,
        dispatch_mode=resolved_dispatch,
        s3_endpoint=os.getenv("S3_ENDPOINT") or None,
        s3_public_endpoint=os.getenv("S3_PUBLIC_ENDPOINT") or os.getenv("S3_ENDPOINT") or None,
        s3_bucket=os.getenv("S3_BUCKET", "purna-ephemeral"),
        s3_access_key_id=s3_key,
        s3_secret_access_key=s3_secret,
        s3_region=os.getenv("S3_REGION", "us-east-1"),
        redis_url=os.getenv("REDIS_URL") or None,
        celery_broker_url=broker,
        celery_result_backend=os.getenv("CELERY_RESULT_BACKEND") or broker,
        local_storage_dir=local_dir,
        signing_secret=signing_secret,
        presign_put_ttl_sec=int(os.getenv("PRESIGN_PUT_TTL_SEC", "900")),
        presign_get_ttl_sec=int(os.getenv("PRESIGN_GET_TTL_SEC", "1800")),
        object_ttl_sec=int(os.getenv("OBJECT_TTL_SEC", "3600")),
        max_upload_mb=int(os.getenv("MAX_UPLOAD_MB", "500")),
        rate_limit_per_min=int(os.getenv("RATE_LIMIT_PER_MIN", "120")),
        require_job_tokens=require_job_tokens,
        trust_proxy_hops=trust_proxy_hops,
        public_api_url=public_api_url,
    )
