"""Shared job lifecycle runtime for Purna isolated worker pools."""

from __future__ import annotations

import mimetypes
from pathlib import Path
from typing import Any, Callable

from apps.api.src.job_store import get_job_store
from apps.api.src.manifest import CLOUD_TOOL_MANIFEST
from apps.api.src.storage import get_storage
from workers.shared.sandbox import JobScratchDir, sanitize_filename, scrub_sensitive_text, validate_magic_mime


def run_isolated_worker_job(
    job_id: str,
    tool_id: str,
    input_refs: list[dict[str, str]],
    params: dict[str, Any],
    public_api_base: str,
    processor: Callable[
        [
            str,
            str,
            list[tuple[Path, dict[str, str]]],
            dict[str, Any],
            Path,
            Callable[[int, str], None],
        ],
        dict[str, Any],
    ],
) -> dict[str, Any]:
    """Download inputs -> validate magic bytes -> execute inside temp dir -> upload & sign result."""
    spec = CLOUD_TOOL_MANIFEST.get(tool_id)
    if not spec:
        raise ValueError(f'Unknown cloud tool "{tool_id}".')

    store = get_job_store()
    storage = get_storage()

    def report_progress(percent: int, message: str, status: str = "processing") -> None:
        if store.is_cancelled(job_id):
            raise InterruptedError("Job cancelled cleanly during processing.")
        store.publish_update(job_id, status=status, percent=percent, message=message)

    with JobScratchDir(job_id) as scratch_dir:
        try:
            report_progress(6, "Downloading encrypted inputs from ephemeral store", status="downloading")
            local_inputs: list[tuple[Path, dict[str, str]]] = []
            for idx, ref in enumerate(input_refs):
                if store.is_cancelled(job_id):
                    raise InterruptedError("Job cancelled before execution.")
                safe_name = sanitize_filename(ref.get("filename", f"input_{idx}.bin"))
                dest = scratch_dir / f"in_{idx}_{safe_name}"
                storage.download_to_path(ref["objectKey"], dest)
                with dest.open("rb") as fh:
                    sample = fh.read(8192)
                detected_mime = validate_magic_mime(sample, safe_name, spec.allowed_mimes)
                local_inputs.append(
                    (
                        dest,
                        {
                            "filename": safe_name,
                            "declaredMime": ref.get("mime", "application/octet-stream"),
                            "mime": detected_mime,
                            "byteSize": str(dest.stat().st_size),
                        },
                    )
                )

            out_dir = scratch_dir / "out"
            out_dir.mkdir(parents=True, exist_ok=True)
            result_meta = processor(
                job_id,
                tool_id,
                local_inputs,
                params,
                out_dir,
                lambda pct, msg: report_progress(pct, msg, status="processing"),
            )

            out_path = Path(result_meta["localPath"])
            if not out_path.is_file() or out_path.stat().st_size == 0:
                raise RuntimeError("Worker finished without producing a non-empty output file.")

            report_progress(94, "Uploading encrypted result artifact", status="uploading")
            out_name = sanitize_filename(str(result_meta["filename"]), "output.bin")
            out_mime = str(
                result_meta.get("mime")
                or mimetypes.guess_type(out_name)[0]
                or "application/octet-stream"
            )
            out_key = f"outputs/{job_id}/{out_name}"
            storage.upload_from_path(out_path, out_key, out_mime, out_name)
            download_url = storage.create_presigned_download(out_key, out_name, public_api_base)

            final_output = {
                "id": f"{job_id}-cloud",
                "objectKey": out_key,
                "filename": out_name,
                "mime": out_mime,
                "byteSize": out_path.stat().st_size,
                "downloadUrl": download_url,
                "previewKind": result_meta.get("previewKind", "file"),
                "previewData": result_meta.get("previewData", {}),
            }
            store.publish_update(
                job_id,
                status="completed",
                percent=100,
                message="Completed securely in cloud worker",
                output=final_output,
            )
            return final_output
        except InterruptedError as exc:
            store.publish_update(job_id, status="cancelled", percent=0, message=str(exc), cancelled=True)
            return {"status": "cancelled"}
        except Exception as exc:
            sensitive_params = [
                str(params.get(key))
                for key in ("password", "ownerPassword", "secret", "token", "apiKey")
                if params.get(key)
            ]
            store.publish_update(
                job_id,
                status="failed",
                percent=0,
                message="Cloud execution failed",
                error=scrub_sensitive_text(str(exc), sensitive_params),
            )
            raise
