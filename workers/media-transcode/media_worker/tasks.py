"""Isolated Celery tasks for Native FFmpeg media transcoding and ImageMagick/Pillow pro images."""

from __future__ import annotations

import json
import math
import os
import queue
import shutil
import subprocess
import threading
import time
from pathlib import Path
from typing import Any

from PIL import Image

from apps.api.src.celery_app import celery_app
from apps.api.src.job_store import get_job_store
from workers.shared.sandbox import build_minimal_child_env, run_safe_cli, sanitize_filename, scrub_sensitive_text
from workers.shared.worker_runtime import run_isolated_worker_job

Image.MAX_IMAGE_PIXELS = 64_000_000
_MAX_IMAGE_DIM_PX = 16384
_MAX_OUTPUT_IMAGE_WIDTH_PX = 8000


def _parse_finite_float(
    raw: Any,
    default: float,
    *,
    min_val: float | None = None,
    max_val: float | None = None,
    name: str = "parameter",
) -> float:
    if raw is None or raw == "":
        val = float(default)
    else:
        try:
            val = float(raw)
        except (TypeError, ValueError) as exc:
            raise ValueError(f"Invalid numeric {name}: {raw!r}") from exc
    if not math.isfinite(val):
        raise ValueError(f"Non-finite {name} rejected: {raw!r}")
    if min_val is not None:
        val = max(min_val, val)
    if max_val is not None:
        val = min(max_val, val)
    return val


def _parse_finite_int(
    raw: Any,
    default: int,
    *,
    min_val: int | None = None,
    max_val: int | None = None,
    name: str = "parameter",
) -> int:
    val = _parse_finite_float(raw, float(default), name=name)
    ival = int(round(val))
    if min_val is not None:
        ival = max(min_val, ival)
    if max_val is not None:
        ival = min(max_val, ival)
    return ival


def _inject_protocol_whitelist(ffmpeg_args: list[str]) -> list[str]:
    """Attach `-protocol_whitelist file,pipe` directly before every `-i` input."""
    safe_args: list[str] = []
    for idx, arg in enumerate(ffmpeg_args):
        if arg == "-i":
            already = idx >= 2 and ffmpeg_args[idx - 2] == "-protocol_whitelist"
            if not already:
                safe_args.extend(["-protocol_whitelist", "file,pipe"])
        safe_args.append(arg)
    return safe_args


def _stem_safe(path: Path) -> str:
    stem = path.name
    if stem.startswith("in_"):
        parts = stem.split("_", 2)
        if len(parts) == 3:
            stem = parts[2]
    return Path(stem).stem or "media"


def _probe_media(path: Path) -> dict[str, Any]:
    ffprobe = shutil.which("ffprobe")
    if not ffprobe:
        return {}
    proc = subprocess.run(
        [ffprobe, "-v", "quiet", "-print_format", "json", "-show_format", "-show_streams", str(path)],
        shell=False,
        env=build_minimal_child_env(),
        capture_output=True,
        text=True,
        timeout=30,
    )
    if proc.returncode != 0 or not proc.stdout.strip():
        return {}
    try:
        data = json.loads(proc.stdout)
        fmt = data.get("format", {})
        raw_dur = fmt.get("duration")
        dur: float | None = None
        if raw_dur and raw_dur != "N/A":
            parsed_dur = float(raw_dur)
            if math.isfinite(parsed_dur) and parsed_dur > 0:
                dur = parsed_dur
        width = height = sample_rate = channels = None
        has_audio = False
        for s in data.get("streams", []):
            if s.get("codec_type") == "video" and width is None:
                width = int(s.get("width", 0)) or None
                height = int(s.get("height", 0)) or None
            if s.get("codec_type") == "audio":
                has_audio = True
                if sample_rate is None and s.get("sample_rate"):
                    sample_rate = int(s["sample_rate"])
                if channels is None and s.get("channels"):
                    channels = int(s["channels"])
        return {
            "durationSec": round(dur, 2) if dur is not None else None,
            "width": width,
            "height": height,
            "sampleRate": sample_rate,
            "channels": channels,
            "hasAudio": has_audio,
        }
    except Exception:
        return {}


def _run_ffmpeg_streaming(
    job_id: str,
    ffmpeg_args: list[str],
    cwd: Path,
    expected_duration_sec: float | None,
    progress,
    timeout_sec: int = 900,
) -> None:
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("Native FFmpeg CLI binary is required on the media_transcode worker.")

    store = get_job_store()
    safe_args = _inject_protocol_whitelist(ffmpeg_args)
    cmd = [ffmpeg, "-nostdin", "-y", "-progress", "pipe:1", "-nostats", *safe_args]
    stderr_log = cwd / f"{job_id}_ffmpeg_stderr.log"
    with stderr_log.open("w+", encoding="utf-8", errors="replace") as err_f:
        proc = subprocess.Popen(
            cmd,
            shell=False,
            cwd=str(cwd),
            env=build_minimal_child_env(),
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=err_f,
            text=True,
        )
        last_reported = 18
        progress(last_reported, "Native FFmpeg transcoding")

        line_queue: queue.Queue[str | None] = queue.Queue()

        def _read_stdout() -> None:
            try:
                assert proc.stdout is not None
                for raw_line in proc.stdout:
                    line_queue.put(raw_line)
            finally:
                line_queue.put(None)

        reader = threading.Thread(target=_read_stdout, daemon=True)
        reader.start()

        started = time.monotonic()
        last_cancel_check = started

        try:
            while True:
                now = time.monotonic()
                if now - started > timeout_sec:
                    proc.kill()
                    proc.wait(timeout=5)
                    raise TimeoutError(f"FFmpeg timed out after {timeout_sec}s.")
                if now - last_cancel_check >= 0.5:
                    last_cancel_check = now
                    if store.is_cancelled(job_id):
                        proc.terminate()
                        try:
                            proc.wait(timeout=3)
                        except subprocess.TimeoutExpired:
                            proc.kill()
                            proc.wait(timeout=5)
                        raise InterruptedError("Cancelled during FFmpeg transcoding.")

                try:
                    line = line_queue.get(timeout=0.25)
                except queue.Empty:
                    if not reader.is_alive() and line_queue.empty():
                        break
                    continue

                if line is None:
                    break

                if line.startswith("out_time_us=") and expected_duration_sec and expected_duration_sec > 0:
                    try:
                        us = int(line.split("=", 1)[1].strip())
                        ratio = min(1.0, max(0.0, (us / 1_000_000.0) / expected_duration_sec))
                        pct = min(91, 20 + int(ratio * 70))
                        if pct >= last_reported + 5:
                            last_reported = pct
                            progress(pct, f"Native FFmpeg transcoding ({pct}%)")
                    except ValueError:
                        pass

            remaining = max(1.0, timeout_sec - (time.monotonic() - started))
            try:
                rc = proc.wait(timeout=remaining)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=5)
                raise TimeoutError(f"FFmpeg timed out after {timeout_sec}s.") from None

            if rc != 0:
                err_f.flush()
                err_f.seek(0)
                stderr_tail = scrub_sensitive_text(err_f.read()[-1000:])
                raise RuntimeError(f"FFmpeg exited with code {rc}: {stderr_tail}")
        finally:
            if proc.poll() is None:
                proc.kill()
                try:
                    proc.wait(timeout=5)
                except Exception:
                    pass
            reader.join(timeout=1.0)
            if proc.stdout is not None:
                try:
                    proc.stdout.close()
                except Exception:
                    pass


def _audio_codec_args(target_ext: str, bitrate_kbps: Any = 192, sample_rate: Any = "keep", channels: str = "keep") -> list[str]:
    safe_bitrate = _parse_finite_int(bitrate_kbps, 192, min_val=32, max_val=1000, name="bitrateKbps")
    args: list[str] = []
    if sample_rate != "keep" and sample_rate is not None and sample_rate != "":
        safe_sr = _parse_finite_int(sample_rate, 44100, min_val=8000, max_val=192000, name="sampleRate")
        args.extend(["-ar", str(safe_sr)])
    if channels == "mono":
        args.extend(["-ac", "1"])
    elif channels == "stereo":
        args.extend(["-ac", "2"])

    if target_ext == "wav":
        args.extend(["-c:a", "pcm_s16le"])
    elif target_ext == "mp3":
        args.extend(["-c:a", "libmp3lame", "-b:a", f"{safe_bitrate}k"])
    elif target_ext == "m4a":
        args.extend(["-c:a", "aac", "-b:a", f"{safe_bitrate}k", "-movflags", "+faststart"])
    elif target_ext == "aac":
        args.extend(["-c:a", "aac", "-b:a", f"{safe_bitrate}k", "-f", "adts"])
    elif target_ext == "ogg":
        args.extend(["-c:a", "libvorbis", "-b:a", f"{safe_bitrate}k"])
    elif target_ext == "flac":
        args.extend(["-c:a", "flac"])
    return args


def _mime_for_audio(ext: str) -> str:
    return {
        "mp3": "audio/mpeg",
        "wav": "audio/wav",
        "m4a": "audio/mp4",
        "aac": "audio/aac",
        "ogg": "audio/ogg",
        "flac": "audio/flac",
    }.get(ext, "audio/mpeg")


def _mime_for_video(ext: str) -> str:
    return {
        "mp4": "video/mp4",
        "webm": "video/webm",
        "mov": "video/quicktime",
        "mkv": "video/x-matroska",
        "avi": "video/x-msvideo",
    }.get(ext, "video/mp4")


def _handle_video_compress(
    job_id: str, in_path: Path, meta: dict[str, str], params: dict[str, Any], out_dir: Path, progress
) -> dict[str, Any]:
    target = "webm" if params.get("outputFormat") == "webm" else "mp4"
    preset = str(params.get("preset", "web-balanced"))
    crf = {"high-quality": 22, "web-balanced": 26, "whatsapp-16mb": 30, "ultra-compact": 34}.get(preset, 26)
    res_map = {"1080p": 1080, "720p": 720, "480p": 480, "360p": 360}
    target_h = res_map.get(str(params.get("resolution", "keep")))
    fps_raw = params.get("fps", "keep")
    mute = bool(params.get("muteAudio", False))

    vf = (
        f"scale=trunc(iw*min(1\\,{target_h}/ih)/2)*2:trunc(ih*min(1\\,{target_h}/ih)/2)*2:flags=lanczos"
        if target_h
        else "scale=trunc(iw/2)*2:trunc(ih/2)*2"
    )
    if fps_raw not in ("keep", None, ""):
        fps_val = _parse_finite_int(fps_raw, 30, min_val=1, max_val=120, name="fps")
        vf += f",fps={fps_val}"

    probe_in = _probe_media(in_path)
    out_name = f"{_stem_safe(in_path)}-cloud.{target}"
    out_path = out_dir / out_name

    codec = (
        ["-c:v", "libvpx", "-b:v", "0", "-crf", str(min(42, crf + 4)), "-deadline", "realtime", "-cpu-used", "4"]
        if target == "webm"
        else ["-c:v", "libx264", "-preset", "veryfast", "-crf", str(crf), "-pix_fmt", "yuv420p", "-movflags", "+faststart"]
    )
    audio = ["-an"] if mute else (["-c:a", "libopus", "-b:a", "96k"] if target == "webm" else ["-c:a", "aac", "-b:a", "128k"])

    args = ["-i", str(in_path), "-map", "0:v:0"]
    if not mute:
        args.extend(["-map", "0:a?"])
    args.extend(["-vf", vf, *codec, *audio, str(out_path)])

    _run_ffmpeg_streaming(job_id, args, out_dir.parent, probe_in.get("durationSec"), progress)
    probe_out = _probe_media(out_path)
    return {
        "localPath": out_path,
        "filename": out_name,
        "mime": _mime_for_video(target),
        "previewKind": "media",
        "previewData": {
            "kind": "video",
            "mime": _mime_for_video(target),
            "durationSec": probe_out.get("durationSec") or probe_in.get("durationSec"),
            "width": probe_out.get("width") or probe_in.get("width"),
            "height": probe_out.get("height") or probe_in.get("height"),
            "originalByteSize": int(meta["byteSize"]),
            "outputByteSize": out_path.stat().st_size,
            "summaryText": f"Encoded {target.upper()} natively via cloud FFmpeg worker.",
            "engineUsed": "native ffmpeg (cloud worker)",
        },
    }


def _handle_video_trim(
    job_id: str, in_path: Path, meta: dict[str, str], params: dict[str, Any], out_dir: Path, progress
) -> dict[str, Any]:
    out_param = str(params.get("outputFormat", "mp4"))
    src_ext = in_path.suffix.lstrip(".") or "mp4"
    target = src_ext if out_param == "same" else ("webm" if out_param == "webm" else "mp4")
    start = _parse_finite_float(params.get("startSec", 0), 0.0, min_val=0.0, max_val=86400.0, name="startSec")
    end = _parse_finite_float(params.get("endSec", 0), 0.0, min_val=0.0, max_val=86400.0, name="endSec")
    if end > 0 and end <= start:
        raise ValueError("endSec must be greater than startSec.")
    probe_in = _probe_media(in_path)
    out_name = f"{_stem_safe(in_path)}-trimmed.{target}"
    out_path = out_dir / out_name

    args: list[str] = []
    if start > 0:
        args.extend(["-ss", str(start)])
    if end > start:
        args.extend(["-t", str(round(end - start, 3))])
    args.extend(["-i", str(in_path), "-map", "0:v:0", "-map", "0:a?"])
    if params.get("trimMode") == "copy" and out_param == "same":
        args.extend(["-c", "copy", "-avoid_negative_ts", "make_zero"])
    elif target == "webm":
        args.extend(["-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2", "-c:v", "libvpx", "-b:v", "0", "-crf", "26", "-deadline", "realtime", "-cpu-used", "4", "-c:a", "libopus", "-b:a", "96k"])
    else:
        args.extend(["-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2", "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart"])
    args.append(str(out_path))

    _run_ffmpeg_streaming(job_id, args, out_dir.parent, (end - start) if end > start else probe_in.get("durationSec"), progress)
    probe_out = _probe_media(out_path)
    return {
        "localPath": out_path,
        "filename": out_name,
        "mime": _mime_for_video(target),
        "previewKind": "media",
        "previewData": {
            "kind": "video",
            "mime": _mime_for_video(target),
            "durationSec": probe_out.get("durationSec"),
            "width": probe_out.get("width"),
            "height": probe_out.get("height"),
            "originalByteSize": int(meta["byteSize"]),
            "outputByteSize": out_path.stat().st_size,
            "summaryText": f"Trimmed video clip natively via cloud FFmpeg worker.",
            "engineUsed": "native ffmpeg (cloud worker)",
        },
    }


def _handle_video_extract_audio(
    job_id: str, in_path: Path, meta: dict[str, str], params: dict[str, Any], out_dir: Path, progress
) -> dict[str, Any]:
    target = str(params.get("outputFormat", "mp3")).lower()
    if target not in ("mp3", "wav", "m4a", "aac", "ogg", "flac"):
        target = "mp3"
    bitrate = str(params.get("bitrateKbps", "192"))
    mono = bool(params.get("mono", False))
    probe_in = _probe_media(in_path)
    if not probe_in.get("hasAudio", True):
        raise ValueError("This video file does not contain an audio stream to extract.")
    out_name = f"{_stem_safe(in_path)}.{target}"
    out_path = out_dir / out_name
    args = ["-i", str(in_path), "-vn", *_audio_codec_args(target, bitrate, "keep", "mono" if mono else "keep"), str(out_path)]
    _run_ffmpeg_streaming(job_id, args, out_dir.parent, probe_in.get("durationSec"), progress)
    probe_out = _probe_media(out_path)
    return {
        "localPath": out_path,
        "filename": out_name,
        "mime": _mime_for_audio(target),
        "previewKind": "media",
        "previewData": {
            "kind": "audio",
            "mime": _mime_for_audio(target),
            "durationSec": probe_out.get("durationSec"),
            "sampleRate": probe_out.get("sampleRate"),
            "channels": probe_out.get("channels"),
            "originalByteSize": int(meta["byteSize"]),
            "outputByteSize": out_path.stat().st_size,
            "summaryText": f"Extracted {target.upper()} soundtrack via cloud FFmpeg.",
            "engineUsed": "native ffmpeg (cloud worker)",
        },
    }


def _handle_video_to_gif(
    job_id: str, in_path: Path, meta: dict[str, str], params: dict[str, Any], out_dir: Path, progress
) -> dict[str, Any]:
    fmt = "webp" if params.get("outputFormat") == "webp" else "gif"
    start = _parse_finite_float(params.get("startSec", 0), 0.0, min_val=0.0, max_val=86400.0, name="startSec")
    dur = _parse_finite_float(params.get("durationSec", 0), 0.0, min_val=0.0, max_val=3600.0, name="durationSec")
    fps = _parse_finite_int(params.get("fps", 12), 12, min_val=5, max_val=24, name="fps")
    max_w = _parse_finite_int(params.get("maxWidthPx", 480), 480, min_val=160, max_val=960, name="maxWidthPx")
    probe_in = _probe_media(in_path)
    out_name = f"{_stem_safe(in_path)}.{fmt}"
    out_path = out_dir / out_name

    base_vf = f"scale='min({max_w},iw)':-1:flags=lanczos,fps={fps}"
    args: list[str] = []
    if start > 0:
        args.extend(["-ss", str(start)])
    if dur > 0:
        args.extend(["-t", str(dur)])
    args.extend(["-i", str(in_path)])
    if fmt == "gif":
        args.extend(["-vf", f"{base_vf},split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse=dither=bayer:bayer_scale=4", "-loop", "0"])
    else:
        args.extend(["-vf", base_vf, "-c:v", "libwebp", "-loop", "0", "-q:v", "75", "-an"])
    args.append(str(out_path))
    _run_ffmpeg_streaming(job_id, args, out_dir.parent, dur or probe_in.get("durationSec"), progress)

    w = probe_in.get("width") or max_w
    h = probe_in.get("height") or int(max_w * 0.5625)
    try:
        with Image.open(out_path) as im:
            w, h = im.size
    except Exception:
        pass
    out_mime = "image/webp" if fmt == "webp" else "image/gif"
    return {
        "localPath": out_path,
        "filename": out_name,
        "mime": out_mime,
        "previewKind": "image",
        "previewData": {
            "engineUsed": "native ffmpeg (cloud worker)",
            "items": [
                {
                    "filename": out_name,
                    "mime": out_mime,
                    "width": w,
                    "height": h,
                    "originalByteSize": int(meta["byteSize"]),
                    "outputByteSize": out_path.stat().st_size,
                }
            ],
        },
    }


def _handle_audio_ops(
    job_id: str, tool_id: str, inputs: list[tuple[Path, dict[str, str]]], params: dict[str, Any], out_dir: Path, progress
) -> dict[str, Any]:
    in_path, meta = inputs[0]
    probe_in = _probe_media(in_path)
    src_ext = in_path.suffix.lstrip(".") or "mp3"
    out_param = str(params.get("outputFormat", "mp3" if tool_id != "audio-trim" else "auto"))
    target = src_ext if out_param == "auto" else out_param
    if target not in ("mp3", "wav", "m4a", "aac", "ogg", "flac"):
        target = "mp3"
    out_name = f"{_stem_safe(in_path)}-cloud.{target}"
    out_path = out_dir / out_name

    if tool_id == "audio-merge":
        args: list[str] = []
        for fp, _ in inputs:
            args.extend(["-i", str(fp)])
        xfade = _parse_finite_float(params.get("crossfadeSec", 0), 0.0, min_val=0.0, max_val=30.0, name="crossfadeSec")
        norm = params.get("normalizeMix", True) is not False
        parts = [f"[{i}:a]aresample=44100,aformat=channel_layouts=stereo[a{i}]" for i in range(len(inputs))]
        curr = "a0"
        if xfade > 0:
            for i in range(1, len(inputs)):
                nxt = "outa" if (i == len(inputs) - 1 and not norm) else f"m{i}"
                parts.append(f"[{curr}][a{i}]acrossfade=d={xfade}:c1=tri:c2=tri[{nxt}]")
                curr = nxt
        else:
            chain = "".join(f"[a{i}]" for i in range(len(inputs)))
            nxt = "joined" if norm else "outa"
            parts.append(f"{chain}concat=n={len(inputs)}:v=0:a=1[{nxt}]")
            curr = nxt
        if norm:
            parts.append(f"[{curr}]loudnorm=I=-16:LRA=11:TP=-1.5[outa]")
        args.extend(["-filter_complex", ";".join(parts), "-map", "[outa]", *_audio_codec_args(target), str(out_path)])
    elif tool_id == "audio-trim":
        start = _parse_finite_float(params.get("startSec", 0), 0.0, min_val=0.0, max_val=86400.0, name="startSec")
        end = _parse_finite_float(params.get("endSec", 0), 0.0, min_val=0.0, max_val=86400.0, name="endSec")
        fade_in = _parse_finite_float(params.get("fadeInSec", 0), 0.0, min_val=0.0, max_val=30.0, name="fadeInSec")
        fade_out = _parse_finite_float(params.get("fadeOutSec", 0), 0.0, min_val=0.0, max_val=30.0, name="fadeOutSec")
        filters: list[str] = []
        if fade_in > 0:
            filters.append(f"afade=t=in:st=0:d={fade_in:.3f}")
        if fade_out > 0:
            if end > start:
                fade_start = max(0.0, (end - start) - fade_out)
                filters.append(f"afade=t=out:st={fade_start:.3f}:d={fade_out:.3f}")
            elif probe_in.get("durationSec"):
                clip_dur = max(0.0, float(probe_in["durationSec"]) - start)
                if clip_dur > 0:
                    fade_start = max(0.0, clip_dur - fade_out)
                    filters.append(f"afade=t=out:st={fade_start:.3f}:d={fade_out:.3f}")
                else:
                    filters.append(f"areverse,afade=t=in:st=0:d={fade_out:.3f},areverse")
            else:
                filters.append(f"areverse,afade=t=in:st=0:d={fade_out:.3f},areverse")
        args = []
        if start > 0:
            args.extend(["-ss", str(start)])
        if end > start:
            args.extend(["-t", str(round(end - start, 3))])
        args.extend(["-i", str(in_path)])
        if filters:
            args.extend(["-af", ",".join(filters)])
        args.extend([*_audio_codec_args(target), str(out_path)])
    elif tool_id == "audio-normalize-effects":
        filters: list[str] = []
        raw_lufs = params.get("targetLufs", -16)
        parsed_lufs = _parse_finite_float(raw_lufs, -16.0, name="targetLufs")
        gain = _parse_finite_float(params.get("gainDb", 0), 0.0, min_val=-40.0, max_val=40.0, name="gainDb")
        tempo = _parse_finite_float(params.get("tempo", 1.0), 1.0, min_val=0.5, max_val=2.0, name="tempo")
        if parsed_lufs != 0.0:
            target_lufs = max(-70.0, min(-5.0, parsed_lufs))
            filters.append(f"loudnorm=I={target_lufs:g}:LRA=11:TP=-1.5")
        if gain != 0.0:
            filters.append(f"volume={gain:g}dB")
        if abs(tempo - 1.0) > 0.01:
            filters.append(f"atempo={tempo:.2f}")
        args = ["-i", str(in_path)]
        if filters:
            args.extend(["-af", ",".join(filters)])
        args.extend([*_audio_codec_args(target), str(out_path)])
    else:
        bitrate = params.get("bitrateKbps", 192)
        sr = str(params.get("sampleRate", "keep"))
        ch = str(params.get("channels", "keep"))
        args = ["-i", str(in_path), *_audio_codec_args(target, bitrate, sr, ch), str(out_path)]

    _run_ffmpeg_streaming(job_id, args, out_dir.parent, probe_in.get("durationSec"), progress)
    probe_out = _probe_media(out_path)
    total_in = sum(int(m["byteSize"]) for _, m in inputs)
    return {
        "localPath": out_path,
        "filename": out_name,
        "mime": _mime_for_audio(target),
        "previewKind": "media",
        "previewData": {
            "kind": "audio",
            "mime": _mime_for_audio(target),
            "durationSec": probe_out.get("durationSec"),
            "sampleRate": probe_out.get("sampleRate"),
            "channels": probe_out.get("channels"),
            "originalByteSize": total_in,
            "outputByteSize": out_path.stat().st_size,
            "summaryText": f"Processed {target.upper()} via cloud FFmpeg worker.",
            "engineUsed": "native ffmpeg (cloud worker)",
        },
    }


def _handle_pro_image_raw_psd(
    in_path: Path, meta: dict[str, str], params: dict[str, Any], out_dir: Path, progress
) -> dict[str, Any]:
    target = str(params.get("outputFormat", "png")).lower()
    if target not in ("png", "jpg", "webp", "tiff"):
        target = "png"
    max_width = _parse_finite_int(
        params.get("maxWidthPx", 0), 0, min_val=0, max_val=_MAX_OUTPUT_IMAGE_WIDTH_PX, name="maxWidthPx"
    )
    quality = _parse_finite_int(params.get("quality", 90), 90, min_val=20, max_val=100, name="quality")

    out_name = f"{_stem_safe(in_path)}.{target}"
    out_path = out_dir / out_name
    magick = shutil.which("magick") or shutil.which("convert")

    progress(45, f"Decoding raster / camera format to .{target}")
    if magick:
        cmd = [magick, f"{in_path}[0]" if in_path.suffix.lower() in (".psd", ".tiff", ".tif") else str(in_path)]
        if max_width > 0:
            cmd.extend(["-resize", f"{max_width}x>"])
        cmd.extend(["-quality", str(quality), str(out_path)])
        run_safe_cli(cmd, cwd=out_dir.parent, timeout_sec=180)
        engine = "ImageMagick (cloud worker)"
    else:
        with Image.open(in_path) as im:
            if (
                im.width > _MAX_IMAGE_DIM_PX
                or im.height > _MAX_IMAGE_DIM_PX
                or (im.width * im.height) > int(Image.MAX_IMAGE_PIXELS or 64_000_000)
            ):
                raise ValueError("Image dimensions exceed maximum allowed pixel security limit.")
            rgb = im.convert("RGB") if target == "jpg" else im.convert("RGBA")
            if max_width > 0 and rgb.width > max_width:
                capped_w = min(max_width, _MAX_OUTPUT_IMAGE_WIDTH_PX)
                new_h = max(1, round(rgb.height * (capped_w / rgb.width)))
                rgb = rgb.resize((capped_w, new_h), Image.Resampling.LANCZOS)
            save_fmt = "JPEG" if target == "jpg" else target.upper()
            rgb.save(out_path, format=save_fmt, quality=quality)
        engine = "Pillow fallback (cloud worker)"

    with Image.open(out_path) as check_im:
        w, h = check_im.size
    out_mime = f"image/{'jpeg' if target == 'jpg' else target}"
    return {
        "localPath": out_path,
        "filename": out_name,
        "mime": out_mime,
        "previewKind": "image",
        "previewData": {
            "engineUsed": engine,
            "items": [
                {
                    "filename": out_name,
                    "mime": out_mime,
                    "width": w,
                    "height": h,
                    "originalByteSize": int(meta["byteSize"]),
                    "outputByteSize": out_path.stat().st_size,
                }
            ],
        },
    }


def _handle_video_subtitles(
    job_id: str, inputs: list[tuple[Path, dict[str, str]]], params: dict[str, Any], out_dir: Path, progress
) -> dict[str, Any]:
    vid_path, vid_meta = inputs[0]
    action = str(params.get("action", "mux-soft"))
    probe_in = _probe_media(vid_path)
    base = _stem_safe(vid_path)

    if action == "extract-srt":
        out_srt = out_dir / f"{base}.srt"
        _run_ffmpeg_streaming(job_id, ["-i", str(vid_path), "-map", "0:s:0", str(out_srt)], out_dir.parent, probe_in.get("durationSec"), progress)
        text = out_srt.read_text(encoding="utf-8", errors="replace")
        return {
            "localPath": out_srt,
            "filename": out_srt.name,
            "mime": "application/x-subrip",
            "previewKind": "code",
            "previewData": {
                "text": text,
                "sourceFormat": vid_path.suffix.lstrip(".") or "mp4",
                "targetFormat": "srt",
                "mode": "cloud stream extract",
                "lineCount": len(text.splitlines()),
                "byteSize": out_srt.stat().st_size,
            },
        }

    if len(inputs) < 2:
        raise ValueError("Subtitle muxing requires both a video file and a subtitle (.srt / .vtt / .ass) file.")
    sub_path, _ = inputs[1]
    out_mp4 = out_dir / f"{base}-subtitled.mp4"
    if action == "burn":
        sub_ext = sub_path.suffix.lower() if sub_path.suffix.lower() in (".srt", ".vtt", ".ass", ".ssa") else ".srt"
        safe_sub = out_dir.parent / f"burn_sub{sub_ext}"
        shutil.copyfile(sub_path, safe_sub)
        args = [
            "-i",
            str(vid_path),
            "-map",
            "0:v:0",
            "-map",
            "0:a?",
            "-vf",
            f"subtitles=burn_sub{sub_ext},scale=trunc(iw/2)*2:trunc(ih/2)*2",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "22",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-movflags",
            "+faststart",
            str(out_mp4),
        ]
    else:
        args = [
            "-i",
            str(vid_path),
            "-i",
            str(sub_path),
            "-map",
            "0:v:0",
            "-map",
            "0:a?",
            "-map",
            "1:0",
            "-vf",
            "scale=trunc(iw/2)*2:trunc(ih/2)*2",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "22",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-c:s",
            "mov_text",
            "-movflags",
            "+faststart",
            str(out_mp4),
        ]
    _run_ffmpeg_streaming(job_id, args, out_dir.parent, probe_in.get("durationSec"), progress)
    return {
        "localPath": out_mp4,
        "filename": out_mp4.name,
        "mime": "video/mp4",
        "previewKind": "media",
        "previewData": {
            "kind": "video",
            "mime": "video/mp4",
            "durationSec": probe_in.get("durationSec"),
            "width": probe_in.get("width"),
            "height": probe_in.get("height"),
            "originalByteSize": int(vid_meta["byteSize"]),
            "outputByteSize": out_mp4.stat().st_size,
            "summaryText": "Muxed subtitle track cleanly into MP4 via cloud FFmpeg.",
            "engineUsed": "native ffmpeg (cloud worker)",
        },
    }


def _dispatch_media_job(
    job_id: str,
    tool_id: str,
    inputs: list[tuple[Path, dict[str, str]]],
    params: dict[str, Any],
    out_dir: Path,
    progress,
) -> dict[str, Any]:
    if tool_id == "video-compress":
        return _handle_video_compress(job_id, inputs[0][0], inputs[0][1], params, out_dir, progress)
    if tool_id == "video-trim":
        return _handle_video_trim(job_id, inputs[0][0], inputs[0][1], params, out_dir, progress)
    if tool_id == "video-extract-audio":
        return _handle_video_extract_audio(job_id, inputs[0][0], inputs[0][1], params, out_dir, progress)
    if tool_id == "video-to-gif":
        return _handle_video_to_gif(job_id, inputs[0][0], inputs[0][1], params, out_dir, progress)
    if tool_id == "video-subtitles":
        return _handle_video_subtitles(job_id, inputs, params, out_dir, progress)
    if tool_id in ("audio-convert", "audio-trim", "audio-merge", "audio-normalize-effects"):
        return _handle_audio_ops(job_id, tool_id, inputs, params, out_dir, progress)
    if tool_id == "pro-image-raw-psd":
        return _handle_pro_image_raw_psd(inputs[0][0], inputs[0][1], params, out_dir, progress)
    raise ValueError(f'Unsupported media_transcode tool "{tool_id}".')


def execute_media_job(
    job_id: str,
    tool_id: str,
    input_refs: list[dict[str, str]],
    params: dict[str, Any],
    public_api_base: str,
) -> dict[str, Any]:
    return run_isolated_worker_job(
        job_id, tool_id, input_refs, params, public_api_base, _dispatch_media_job
    )


@celery_app.task(name="purna.media.video_compress")
def task_video_compress(job_id: str, tool_id: str, input_refs: list[dict[str, str]], params: dict[str, Any], public_api_base: str):
    return execute_media_job(job_id, tool_id, input_refs, params, public_api_base)


@celery_app.task(name="purna.media.video_trim")
def task_video_trim(job_id: str, tool_id: str, input_refs: list[dict[str, str]], params: dict[str, Any], public_api_base: str):
    return execute_media_job(job_id, tool_id, input_refs, params, public_api_base)


@celery_app.task(name="purna.media.video_extract_audio")
def task_video_extract_audio(job_id: str, tool_id: str, input_refs: list[dict[str, str]], params: dict[str, Any], public_api_base: str):
    return execute_media_job(job_id, tool_id, input_refs, params, public_api_base)


@celery_app.task(name="purna.media.video_to_gif")
def task_video_to_gif(job_id: str, tool_id: str, input_refs: list[dict[str, str]], params: dict[str, Any], public_api_base: str):
    return execute_media_job(job_id, tool_id, input_refs, params, public_api_base)


@celery_app.task(name="purna.media.video_subtitles")
def task_video_subtitles(job_id: str, tool_id: str, input_refs: list[dict[str, str]], params: dict[str, Any], public_api_base: str):
    return execute_media_job(job_id, tool_id, input_refs, params, public_api_base)


@celery_app.task(name="purna.media.audio_convert")
def task_audio_convert(job_id: str, tool_id: str, input_refs: list[dict[str, str]], params: dict[str, Any], public_api_base: str):
    return execute_media_job(job_id, tool_id, input_refs, params, public_api_base)


@celery_app.task(name="purna.media.audio_trim")
def task_audio_trim(job_id: str, tool_id: str, input_refs: list[dict[str, str]], params: dict[str, Any], public_api_base: str):
    return execute_media_job(job_id, tool_id, input_refs, params, public_api_base)


@celery_app.task(name="purna.media.audio_merge")
def task_audio_merge(job_id: str, tool_id: str, input_refs: list[dict[str, str]], params: dict[str, Any], public_api_base: str):
    return execute_media_job(job_id, tool_id, input_refs, params, public_api_base)


@celery_app.task(name="purna.media.audio_normalize_effects")
def task_audio_normalize_effects(job_id: str, tool_id: str, input_refs: list[dict[str, str]], params: dict[str, Any], public_api_base: str):
    return execute_media_job(job_id, tool_id, input_refs, params, public_api_base)


@celery_app.task(name="purna.media.pro_image_raw_psd")
def task_pro_image_raw_psd(job_id: str, tool_id: str, input_refs: list[dict[str, str]], params: dict[str, Any], public_api_base: str):
    return execute_media_job(job_id, tool_id, input_refs, params, public_api_base)
