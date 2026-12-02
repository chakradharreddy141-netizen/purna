"""Idempotent bucket creation + lifecycle configuration for Cloudflare R2 and MinIO.

Standard S3/R2 lifecycle XML enforces a 1-day minimum object expiration floor,
so this script sets a 1-day bucket safety net AND aborts stale multipart uploads,
while the Celery janitor sweeps and permanently deletes all objects older than
3600 seconds (60 minutes) every 5 minutes.
"""

from __future__ import annotations

import os
import sys

import boto3
from botocore.config import Config
from botocore.exceptions import ClientError


def configure_bucket() -> None:
    endpoint = os.getenv("S3_ENDPOINT") or None
    bucket = os.getenv("S3_BUCKET", "purna-ephemeral")
    access_key = os.getenv("S3_ACCESS_KEY_ID")
    secret_key = os.getenv("S3_SECRET_ACCESS_KEY")
    region = os.getenv("S3_REGION", "auto")

    if not access_key or not secret_key:
        print("S3_ACCESS_KEY_ID / S3_SECRET_ACCESS_KEY not set; skipping remote bucket config.")
        sys.exit(0)

    client = boto3.client(
        "s3",
        endpoint_url=endpoint,
        aws_access_key_id=access_key,
        aws_secret_access_key=secret_key,
        region_name=region,
        config=Config(signature_version="s3v4", s3={"addressing_style": "path"}),
    )

    try:
        client.head_bucket(Bucket=bucket)
    except ClientError:
        create_kwargs: dict[str, object] = {"Bucket": bucket}
        if region not in ("us-east-1", "auto"):
            create_kwargs["CreateBucketConfiguration"] = {"LocationConstraint": region}
        client.create_bucket(**create_kwargs)
        print(f"Created bucket: {bucket}")

    lifecycle_policy = {
        "Rules": [
            {
                "ID": "purna-ephemeral-1day-safety-and-multipart-cleanup",
                "Status": "Enabled",
                "Filter": {"Prefix": ""},
                "Expiration": {"Days": 1},
                "AbortIncompleteMultipartUpload": {"DaysAfterInitiation": 1},
            }
        ]
    }
    client.put_bucket_lifecycle_configuration(
        Bucket=bucket,
        LifecycleConfiguration=lifecycle_policy,
    )
    print(
        f"Configured bucket '{bucket}' lifecycle safety policy (1-day floor + multipart cleanup; "
        "3600s strict deletion enforced by Purna TTL janitor)."
    )

    cors_origins: list[str] = []
    for env_name in ("S3_CORS_ORIGINS", "CORS_ORIGINS"):
        cors_origins = [origin.strip() for origin in os.getenv(env_name, "").split(",") if origin.strip()]
        if cors_origins:
            break

    if cors_origins:
        cors_config = {
            "CORSRules": [
                {
                    "AllowedOrigins": cors_origins,
                    "AllowedMethods": ["GET", "PUT", "HEAD"],
                    "AllowedHeaders": ["*"],
                    "ExposeHeaders": ["ETag"],
                    "MaxAgeSeconds": 3600,
                }
            ]
        }
        try:
            client.put_bucket_cors(Bucket=bucket, CORSConfiguration=cors_config)
            print(f"Configured bucket '{bucket}' CORS policy for {len(cors_origins)} origin(s).")
        except ClientError as exc:
            err_code = str(exc.response.get("Error", {}).get("Code", "")) if isinstance(exc.response, dict) else ""
            is_local_s3 = any(tok in (endpoint or "").lower() for tok in ("minio", "rustfs"))
            if is_local_s3 and err_code == "NotImplemented":
                print(
                    f"Info: local S3 service handles CORS via container env for bucket '{bucket}'.",
                    file=sys.stderr,
                )
            else:
                print(
                    f"Error: failed to configure required CORS policy on bucket '{bucket}': {exc}",
                    file=sys.stderr,
                )
                raise


if __name__ == "__main__":
    configure_bucket()
