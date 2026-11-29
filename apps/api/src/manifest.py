"""Authoritative cloud tool manifest synchronized with @purna/core ToolConfig schemas."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

QueueName = Literal["docs_books_archives", "media_transcode"]


@dataclass(frozen=True)
class CloudToolSpec:
    tool_id: str
    queue: QueueName
    min_inputs: int
    max_inputs: int
    allowed_mimes: tuple[str, ...]
    task_name: str


_OFFICE_INPUTS = (
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "application/vnd.oasis.opendocument.text",
    "application/rtf",
    "text/html",
    "text/markdown",
)

_AUDIO_INPUTS = (
    "audio/mpeg",
    "audio/wav",
    "audio/mp4",
    "audio/aac",
    "audio/ogg",
    "audio/flac",
    "audio/webm",
)

_VIDEO_INPUTS = (
    "video/mp4",
    "video/webm",
    "video/quicktime",
    "video/x-matroska",
    "video/x-msvideo",
)

_PRO_IMAGE_INPUTS = (
    "image/heic",
    "image/heif",
    "image/vnd.adobe.photoshop",
    "image/tiff",
    "image/png",
    "image/jpeg",
    "image/webp",
    "application/postscript",
    "image/*",
)


CLOUD_TOOL_MANIFEST: dict[str, CloudToolSpec] = {
    # Phase 4 cloud-queue tools -> docs_books_archives
    "office-to-pdf-pro": CloudToolSpec(
        tool_id="office-to-pdf-pro",
        queue="docs_books_archives",
        min_inputs=1,
        max_inputs=1,
        allowed_mimes=_OFFICE_INPUTS,
        task_name="purna.docs.office_to_pdf_pro",
    ),
    "pdf-to-office-pro": CloudToolSpec(
        tool_id="pdf-to-office-pro",
        queue="docs_books_archives",
        min_inputs=1,
        max_inputs=1,
        allowed_mimes=("application/pdf",),
        task_name="purna.docs.pdf_to_office_pro",
    ),
    "pdf-security-pro": CloudToolSpec(
        tool_id="pdf-security-pro",
        queue="docs_books_archives",
        min_inputs=1,
        max_inputs=1,
        allowed_mimes=("application/pdf",),
        task_name="purna.docs.pdf_security_pro",
    ),
    "ebook-convert-calibre": CloudToolSpec(
        tool_id="ebook-convert-calibre",
        queue="docs_books_archives",
        min_inputs=1,
        max_inputs=1,
        allowed_mimes=(
            "application/epub+zip",
            "application/x-mobipocket-ebook",
            "application/x-cbz",
            "application/zip",
            "application/pdf",
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            "text/html",
            "text/markdown",
        ),
        task_name="purna.docs.ebook_convert_calibre",
    ),
    "archive-pro-7z": CloudToolSpec(
        tool_id="archive-pro-7z",
        queue="docs_books_archives",
        min_inputs=1,
        max_inputs=25,
        allowed_mimes=(
            "application/x-7z-compressed",
            "application/vnd.rar",
            "application/zip",
            "application/gzip",
            "application/x-tar",
            "*/*",
        ),
        task_name="purna.docs.archive_pro_7z",
    ),
    "tabular-polars-pro": CloudToolSpec(
        tool_id="tabular-polars-pro",
        queue="docs_books_archives",
        min_inputs=1,
        max_inputs=10,
        allowed_mimes=(
            "text/csv",
            "text/tab-separated-values",
            "application/vnd.apache.parquet",
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "application/json",
            "text/plain",
        ),
        task_name="purna.docs.tabular_polars_pro",
    ),
    # Phase 4 cloud-queue pro image converter -> media_transcode
    "pro-image-raw-psd": CloudToolSpec(
        tool_id="pro-image-raw-psd",
        queue="media_transcode",
        min_inputs=1,
        max_inputs=5,
        allowed_mimes=_PRO_IMAGE_INPUTS,
        task_name="purna.media.pro_image_raw_psd",
    ),
    # Hybrid escalations -> media_transcode
    "video-compress": CloudToolSpec(
        tool_id="video-compress",
        queue="media_transcode",
        min_inputs=1,
        max_inputs=1,
        allowed_mimes=_VIDEO_INPUTS,
        task_name="purna.media.video_compress",
    ),
    "video-trim": CloudToolSpec(
        tool_id="video-trim",
        queue="media_transcode",
        min_inputs=1,
        max_inputs=1,
        allowed_mimes=_VIDEO_INPUTS,
        task_name="purna.media.video_trim",
    ),
    "video-extract-audio": CloudToolSpec(
        tool_id="video-extract-audio",
        queue="media_transcode",
        min_inputs=1,
        max_inputs=1,
        allowed_mimes=_VIDEO_INPUTS,
        task_name="purna.media.video_extract_audio",
    ),
    "video-to-gif": CloudToolSpec(
        tool_id="video-to-gif",
        queue="media_transcode",
        min_inputs=1,
        max_inputs=1,
        allowed_mimes=_VIDEO_INPUTS,
        task_name="purna.media.video_to_gif",
    ),
    "video-subtitles": CloudToolSpec(
        tool_id="video-subtitles",
        queue="media_transcode",
        min_inputs=1,
        max_inputs=2,
        allowed_mimes=(*_VIDEO_INPUTS, "application/x-subrip", "text/vtt", "text/x-ssa", "text/plain"),
        task_name="purna.media.video_subtitles",
    ),
    "audio-convert": CloudToolSpec(
        tool_id="audio-convert",
        queue="media_transcode",
        min_inputs=1,
        max_inputs=1,
        allowed_mimes=_AUDIO_INPUTS,
        task_name="purna.media.audio_convert",
    ),
    "audio-trim": CloudToolSpec(
        tool_id="audio-trim",
        queue="media_transcode",
        min_inputs=1,
        max_inputs=1,
        allowed_mimes=_AUDIO_INPUTS,
        task_name="purna.media.audio_trim",
    ),
    "audio-merge": CloudToolSpec(
        tool_id="audio-merge",
        queue="media_transcode",
        min_inputs=2,
        max_inputs=20,
        allowed_mimes=_AUDIO_INPUTS,
        task_name="purna.media.audio_merge",
    ),
    "audio-normalize-effects": CloudToolSpec(
        tool_id="audio-normalize-effects",
        queue="media_transcode",
        min_inputs=1,
        max_inputs=1,
        allowed_mimes=_AUDIO_INPUTS,
        task_name="purna.media.audio_normalize_effects",
    ),
}
