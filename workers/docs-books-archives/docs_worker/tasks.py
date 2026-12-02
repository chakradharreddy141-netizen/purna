"""Isolated Celery tasks for Office, PDF Pro, E-Books, Archives, and Large Polars Tabular ops."""

from __future__ import annotations

import os
import shutil
import tarfile
import zipfile
from pathlib import Path
from typing import Any

import fitz  # PyMuPDF
import polars as pl
import py7zr

from apps.api.src.celery_app import celery_app
from workers.shared.sandbox import (
    DEFAULT_MAX_ARCHIVE_BYTES,
    DEFAULT_MAX_ARCHIVE_ENTRIES,
    _resolve_safe_member_path,
    run_safe_cli,
    safe_extract_7z,
    safe_extract_tar,
    safe_extract_zip,
    sanitize_filename,
    validate_zip_archive,
    verify_extracted_tree,
)
from workers.shared.worker_runtime import run_isolated_worker_job


def _stem_safe(path: Path) -> str:
    stem = path.name
    if stem.startswith("in_"):
        parts = stem.split("_", 2)
        if len(parts) == 3:
            stem = parts[2]
    return Path(stem).stem or "document"


_LO_SECURITY_XCU = """<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop></item>
  <item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop></item>
  <item oor:path="/org.openoffice.Office.Calc/Content/Update"><prop oor:name="Link" oor:op="fuse"><value>2</value></prop></item>
  <item oor:path="/org.openoffice.Office.Writer/Content/Update"><prop oor:name="Link" oor:op="fuse"><value>2</value></prop></item>
</oor:items>
"""


def _handle_office_to_pdf_pro(
    in_path: Path, meta: dict[str, str], params: dict[str, Any], out_dir: Path, progress
) -> dict[str, Any]:
    soffice = shutil.which("soffice") or shutil.which("libreoffice")
    if not soffice:
        raise RuntimeError(
            "LibreOffice Headless (soffice) is not installed in this environment. "
            "Run via the worker-docs Docker container for pixel-faithful Office rendering."
        )
    progress(35, "Rendering document cleanly via LibreOffice Headless")
    profile_dir = out_dir.parent / "lo_profile"
    lo_user_dir = profile_dir / "user"
    lo_user_dir.mkdir(parents=True, exist_ok=True)
    (lo_user_dir / "registrymodifications.xcu").write_text(_LO_SECURITY_XCU, encoding="utf-8")
    run_safe_cli(
        [
            soffice,
            "--headless",
            "--norestore",
            "--nologo",
            "--nodefault",
            "--nofirststartwizard",
            f"-env:UserInstallation={profile_dir.as_uri()}",
            "--convert-to",
            "pdf",
            "--outdir",
            str(out_dir),
            str(in_path),
        ],
        cwd=out_dir.parent,
        timeout_sec=180,
    )
    rendered = out_dir / f"{in_path.stem}.pdf"
    if not rendered.is_file():
        pdfs = list(out_dir.glob("*.pdf"))
        if not pdfs:
            raise RuntimeError("LibreOffice completed without generating a PDF.")
        rendered = pdfs[0]

    doc = fitz.open(str(rendered))
    pages = len(doc)
    doc.close()
    out_name = f"{_stem_safe(in_path)}.pdf"
    final_path = out_dir / out_name
    if rendered != final_path:
        rendered.rename(final_path)

    return {
        "localPath": final_path,
        "filename": out_name,
        "mime": "application/pdf",
        "previewKind": "pdf",
        "previewData": {
            "pageCount": pages,
            "originalByteSize": int(meta["byteSize"]),
            "outputByteSize": final_path.stat().st_size,
            "summaryText": f"LibreOffice Headless converted document into {pages}-page vector PDF.",
        },
    }


def _handle_pdf_to_office_pro(
    in_path: Path, meta: dict[str, str], params: dict[str, Any], out_dir: Path, progress
) -> dict[str, Any]:
    target = str(params.get("targetFormat", "docx")).lower()
    if target not in ("docx", "xlsx"):
        target = "docx"

    progress(35, f"Extracting layout into {target.upper()}")
    base = _stem_safe(in_path)

    if target == "xlsx":
        doc = fitz.open(str(in_path))
        rows: list[dict[str, str]] = []
        for idx, page in enumerate(doc):
            tables = page.find_tables() if hasattr(page, "find_tables") else None
            if tables and getattr(tables, "tables", None):
                for tbl in tables.tables:
                    for row in tbl.extract():
                        rows.append(
                            {
                                "page": str(idx + 1),
                                **{f"col_{c + 1}": str(val or "").strip() for c, val in enumerate(row)},
                            }
                        )
            else:
                for line_idx, line in enumerate(page.get_text("text").splitlines()):
                    if line.strip():
                        rows.append({"page": str(idx + 1), "line": str(line_idx + 1), "text": line.strip()})
        doc.close()
        df = pl.DataFrame(rows if rows else [{"page": "1", "text": "(No extractable text/table)"}])
        out_name = f"{base}.xlsx"
        out_path = out_dir / out_name
        try:
            df.write_excel(out_path)
        except Exception:
            out_name = f"{base}.csv"
            out_path = out_dir / out_name
            df.write_csv(out_path)
        preview_rows = df.head(50).to_dicts()
        return {
            "localPath": out_path,
            "filename": out_name,
            "mime": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            if out_path.suffix == ".xlsx"
            else "text/csv",
            "previewKind": "table",
            "previewData": {
                "columns": df.columns,
                "rows": preview_rows,
                "totalRowCount": df.height,
                "truncated": df.height > 50,
                "summaryText": f"Extracted {df.height} row(s) from PDF into {out_name}.",
            },
        }

    out_name = f"{base}.docx"
    out_path = out_dir / out_name
    try:
        from pdf2docx import Converter

        cv = Converter(str(in_path))
        try:
            cv.convert(str(out_path))
        finally:
            cv.close()
    except ImportError:
        from docx import Document

        doc_pdf = fitz.open(str(in_path))
        docx_doc = Document()
        for page_idx, page in enumerate(doc_pdf):
            page_has_content = False
            for blk in page.get_text("blocks", sort=True):
                if len(blk) >= 7 and blk[6] != 0:
                    continue
                lines = [ln.rstrip() for ln in str(blk[4] or "").splitlines() if ln.strip()]
                if lines:
                    docx_doc.add_paragraph("\n".join(lines))
                    page_has_content = True
            if page_has_content and page_idx < len(doc_pdf) - 1:
                docx_doc.add_page_break()
        doc_pdf.close()
        docx_doc.save(str(out_path))

    return {
        "localPath": out_path,
        "filename": out_name,
        "mime": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "previewKind": "file",
        "previewData": {
            "byteSize": out_path.stat().st_size,
            "summaryText": f"Converted PDF to editable Word document ({out_name}).",
        },
    }


def _handle_pdf_security_pro(
    in_path: Path, meta: dict[str, str], params: dict[str, Any], out_dir: Path, progress
) -> dict[str, Any]:
    action = str(params.get("action", "encrypt"))
    password = str(params.get("password", ""))
    owner_password = str(params.get("ownerPassword", "") or password)
    base = _stem_safe(in_path)
    out_name = f"{base}-{action}.pdf"
    out_path = out_dir / out_name

    progress(40, f"Running PyMuPDF/qpdf security pass ({action})")
    doc = fitz.open(str(in_path))
    try:
        if action == "unlock":
            if doc.is_encrypted and not doc.authenticate(password):
                raise ValueError("Supplied PDF password failed to unlock document.")
            doc.save(str(out_path), garbage=4, deflate=True, encryption=fitz.PDF_ENCRYPT_NONE)
            summary = "Unlocked password-protected PDF cleanly."
        elif action == "optimize":
            gs = shutil.which("gs") or shutil.which("gswin64c")
            if gs:
                doc.close()
                doc = None
                run_safe_cli(
                    [
                        gs,
                        "-dSAFER",
                        "-sDEVICE=pdfwrite",
                        "-dCompatibilityLevel=1.5",
                        "-dPDFSETTINGS=/ebook",
                        "-dNOPAUSE",
                        "-dQUIET",
                        "-dBATCH",
                        f"-sOutputFile={out_path}",
                        str(in_path),
                    ],
                    cwd=out_dir.parent,
                    timeout_sec=180,
                )
                doc = fitz.open(str(out_path))
            else:
                doc.save(str(out_path), garbage=4, deflate=True, clean=True)
            summary = f"Optimized PDF structure ({len(doc)} pages)."
        else:
            if not password:
                raise ValueError("Encryption password must not be empty.")
            perm = (
                fitz.PDF_PERM_ACCESSIBILITY
                | fitz.PDF_PERM_PRINT
                | fitz.PDF_PERM_COPY
            )
            doc.save(
                str(out_path),
                encryption=fitz.PDF_ENCRYPT_AES_256,
                user_pw=password,
                owner_pw=owner_password,
                permissions=perm,
                garbage=4,
                deflate=True,
            )
            summary = f"Protected {len(doc)}-page PDF with AES-256 encryption."

        out_pages = len(doc)
    finally:
        if doc is not None:
            doc.close()

    return {
        "localPath": out_path,
        "filename": out_name,
        "mime": "application/pdf",
        "previewKind": "pdf" if action != "encrypt" else "file",
        "previewData": {
            "pageCount": out_pages,
            "byteSize": out_path.stat().st_size,
            "originalByteSize": int(meta["byteSize"]),
            "outputByteSize": out_path.stat().st_size,
            "summaryText": summary,
        },
    }


def _handle_ebook_convert_calibre(
    in_path: Path, meta: dict[str, str], params: dict[str, Any], out_dir: Path, progress
) -> dict[str, Any]:
    target = str(params.get("targetFormat", "epub")).lower().strip(".")
    if target not in ("epub", "pdf", "docx", "txt", "html"):
        target = "epub"

    out_name = f"{_stem_safe(in_path)}.{target}"
    out_path = out_dir / out_name
    calibre = shutil.which("ebook-convert")
    pandoc = shutil.which("pandoc")

    progress(40, f"Converting e-book to .{target}")
    if calibre:
        run_safe_cli([calibre, str(in_path), str(out_path)], cwd=out_dir.parent, timeout_sec=240)
    elif pandoc and target in ("epub", "docx", "html", "txt"):
        run_safe_cli([pandoc, "--sandbox", str(in_path), "-o", str(out_path)], cwd=out_dir.parent, timeout_sec=180)
    else:
        raise RuntimeError(
            "Calibre CLI (ebook-convert) is required for MOBI/AZW3/FB2 conversion. "
            "Run via the worker-docs Docker container."
        )

    mime_map = {
        "epub": "application/epub+zip",
        "pdf": "application/pdf",
        "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "txt": "text/plain",
        "html": "text/html",
    }
    return {
        "localPath": out_path,
        "filename": out_name,
        "mime": mime_map.get(target, "application/octet-stream"),
        "previewKind": "pdf" if target == "pdf" else "file",
        "previewData": {
            "byteSize": out_path.stat().st_size,
            "originalByteSize": int(meta["byteSize"]),
            "outputByteSize": out_path.stat().st_size,
            "summaryText": f"Converted e-book into {out_name} via server Calibre pipeline.",
        },
    }


def _validate_7z_cli_listing(
    seven_z: str,
    archive_path: Path,
    dest_dir: Path,
    password: str | None,
    cwd: Path,
) -> None:
    """Inspect `7z l -slt` listing for traversal, symlinks, entry caps, and uncompressed size before extraction."""
    res = run_safe_cli(
        [seven_z, "l", "-slt", f"-p{password}" if password else "-p-", str(archive_path)],
        cwd=cwd,
        timeout_sec=120,
    )
    dest_root = dest_dir.resolve()
    lines = res.stdout.splitlines()
    try:
        start_idx = lines.index("----------") + 1
    except ValueError:
        start_idx = 0

    blocks: list[dict[str, str]] = []
    current: dict[str, str] = {}
    for line in lines[start_idx:]:
        stripped = line.strip()
        if not stripped:
            if current:
                blocks.append(current)
                current = {}
            continue
        if " = " in line:
            key, val = line.split(" = ", 1)
            current[key.strip()] = val.strip()
    if current:
        blocks.append(current)

    if len(blocks) > DEFAULT_MAX_ARCHIVE_ENTRIES:
        raise ValueError(
            f"Archive exceeds maximum allowed entry count ({len(blocks)} > {DEFAULT_MAX_ARCHIVE_ENTRIES})."
        )

    declared_total = 0
    for entry in blocks:
        raw_path = entry.get("Path", "")
        if not raw_path:
            continue
        mode = entry.get("Mode", "").strip()
        attrs = entry.get("Attributes", "").strip()
        if (
            entry.get("Symbolic Link")
            or entry.get("Hard Link")
            or mode.startswith("l")
            or attrs.lower().startswith("l")
        ):
            raise ValueError(f"Symbolic links inside archives are not permitted: {raw_path}")

        is_dir = entry.get("Folder") == "+"
        clean_path = raw_path.rstrip("/\\") if is_dir else raw_path
        if clean_path:
            _resolve_safe_member_path(dest_root, clean_path)
        if not is_dir:
            raw_size = entry.get("Size", "0")
            try:
                declared_total += max(0, int(raw_size or 0))
            except ValueError:
                pass
            if declared_total > DEFAULT_MAX_ARCHIVE_BYTES:
                raise ValueError(
                    f"Archive uncompressed size exceeds security limit ({DEFAULT_MAX_ARCHIVE_BYTES} bytes)."
                )


def _unique_archive_name(raw_name: str, idx: int, seen: set[str]) -> str:
    candidate = sanitize_filename(raw_name, f"file_{idx}.bin")
    if candidate not in seen:
        seen.add(candidate)
        return candidate
    stem = Path(candidate).stem
    suffix = Path(candidate).suffix
    counter = idx
    while True:
        deduped = f"{stem}_{counter}{suffix}"
        if deduped not in seen:
            seen.add(deduped)
            return deduped
        counter += 1


def _extract_with_7z_cli(
    seven_z: str,
    src_path: Path,
    extract_dir: Path,
    password: str,
    cwd: Path,
) -> None:
    if zipfile.is_zipfile(src_path):
        validate_zip_archive(src_path, extract_dir, password=password or None)
    _validate_7z_cli_listing(seven_z, src_path, extract_dir, password or None, cwd)
    cmd = [seven_z, "x", "-y", f"-o{extract_dir}"]
    cmd.append(f"-p{password}" if password else "-p-")
    cmd.append(str(src_path))
    run_safe_cli(cmd, cwd=cwd, timeout_sec=180)
    verify_extracted_tree(extract_dir, DEFAULT_MAX_ARCHIVE_BYTES)


def _handle_archive_pro_7z(
    inputs: list[tuple[Path, dict[str, str]]], params: dict[str, Any], out_dir: Path, progress
) -> dict[str, Any]:
    action = str(params.get("action", "create-7z"))
    password = str(params.get("password", "") or "")
    seven_z = shutil.which("7z")

    progress(40, f"Processing archive action ({action})")
    if action == "extract":
        src_path, meta = inputs[0]
        extract_dir = out_dir / "extracted"
        extract_dir.mkdir(parents=True, exist_ok=True)
        if zipfile.is_zipfile(src_path) or meta.get("mime") == "application/zip" or src_path.suffix.lower() == ".zip":
            safe_extract_zip(src_path, extract_dir, password=password or None)
        elif (
            tarfile.is_tarfile(src_path)
            or meta.get("mime") == "application/x-tar"
            or src_path.name.lower().endswith((".tar", ".tar.gz", ".tgz", ".tar.bz2", ".tbz2", ".tar.xz", ".txz"))
        ):
            safe_extract_tar(src_path, extract_dir)
        elif meta.get("mime") == "application/x-7z-compressed" or src_path.suffix.lower() == ".7z":
            try:
                safe_extract_7z(src_path, extract_dir, password=password or None)
            except (py7zr.exceptions.UnsupportedCompressionMethodError, NotImplementedError) as exc:
                if password:
                    raise RuntimeError(
                        "Encrypted .7z archive uses an unsupported compression codec; CLI fallback with passwords is disabled."
                    ) from exc
                if not seven_z:
                    raise
                shutil.rmtree(extract_dir, ignore_errors=True)
                extract_dir.mkdir(parents=True, exist_ok=True)
                _extract_with_7z_cli(seven_z, src_path, extract_dir, "", out_dir.parent)
        elif seven_z:
            _extract_with_7z_cli(seven_z, src_path, extract_dir, password, out_dir.parent)
        else:
            raise RuntimeError("7z CLI is required to extract RAR/ISO archives.")

        files = [p for p in extract_dir.rglob("*") if p.is_file() and not p.is_symlink()]
        if not files:
            raise ValueError("Archive extracted zero files.")
        out_zip = out_dir / f"{_stem_safe(src_path)}-extracted.zip"
        entries = []
        with zipfile.ZipFile(out_zip, "w", compression=zipfile.ZIP_DEFLATED) as zout:
            for fp in files:
                rel = str(fp.relative_to(extract_dir)).replace("\\", "/")
                zout.write(fp, rel)
                entries.append(
                    {"path": rel, "size": fp.stat().st_size, "compressedSize": fp.stat().st_size, "isDirectory": False}
                )
        return {
            "localPath": out_zip,
            "filename": out_zip.name,
            "mime": "application/zip",
            "previewKind": "archive",
            "previewData": {
                "operation": "extract",
                "totalEntries": len(entries),
                "totalUncompressedBytes": sum(e["size"] for e in entries),
                "totalCompressedBytes": out_zip.stat().st_size,
                "entries": entries[:200],
            },
        }

    # create-7z: always use in-process py7zr first so passwords never appear in process args
    out_name = sanitize_filename(str(params.get("archiveName") or "archive.7z"), "archive.7z")
    if not out_name.lower().endswith(".7z"):
        out_name = f"{out_name}.7z"
    out_7z = out_dir / out_name
    entries = []
    seen_names: set[str] = set()
    staged_inputs: list[tuple[Path, str]] = []
    for idx, (fp, meta) in enumerate(inputs):
        name = _unique_archive_name(meta["filename"], idx, seen_names)
        staged_inputs.append((fp, name))
        entries.append({"path": name, "size": fp.stat().st_size, "compressedSize": 0, "isDirectory": False})

    try:
        with py7zr.SevenZipFile(
            out_7z,
            mode="w",
            password=password or None,
            header_encryption=bool(password),
        ) as zf:
            for fp, name in staged_inputs:
                zf.write(fp, arcname=name)
    except (py7zr.exceptions.ArchiveError, NotImplementedError) as exc:
        out_7z.unlink(missing_ok=True)
        if password:
            raise RuntimeError(
                "Encrypted .7z archive creation failed in-process; CLI fallback is disabled when a password is set."
            ) from exc
        if not seven_z:
            raise
        staged = out_dir.parent / "stage"
        staged.mkdir(parents=True, exist_ok=True)
        for fp, name in staged_inputs:
            shutil.copyfile(fp, staged / name)
        cmd = [seven_z, "a", "-t7z", "-mx=5", "-y", "-p-", str(out_7z), "."]
        run_safe_cli(cmd, cwd=staged, timeout_sec=180)

    return {
        "localPath": out_7z,
        "filename": out_7z.name,
        "mime": "application/x-7z-compressed",
        "previewKind": "archive",
        "previewData": {
            "operation": "create",
            "totalEntries": len(entries),
            "totalUncompressedBytes": sum(e["size"] for e in entries),
            "totalCompressedBytes": out_7z.stat().st_size,
            "entries": entries,
        },
    }


def _handle_tabular_polars_pro(
    inputs: list[tuple[Path, dict[str, str]]], params: dict[str, Any], out_dir: Path, progress
) -> dict[str, Any]:
    target = str(params.get("targetFormat", "parquet")).lower()
    if target not in ("parquet", "csv", "tsv", "json", "xlsx"):
        target = "parquet"
    dedupe = bool(params.get("dedupeRows", False))

    progress(35, f"Scanning {len(inputs)} dataset(s) via Polars lazy engine")
    frames: list[pl.LazyFrame] = []
    for path, meta in inputs:
        mime = meta["mime"]
        suffix = path.suffix.lower()
        if mime == "application/vnd.apache.parquet" or suffix == ".parquet":
            frames.append(pl.scan_parquet(path))
        elif mime == "text/tab-separated-values" or suffix == ".tsv":
            frames.append(pl.scan_csv(path, separator="\t", infer_schema_length=2000))
        elif mime == "application/json" or suffix == ".json":
            frames.append(pl.read_json(path).lazy())
        elif suffix in (".xlsx", ".xls"):
            frames.append(pl.read_excel(path, engine="openpyxl").lazy())
        else:
            frames.append(pl.scan_csv(path, infer_schema_length=2000))

    lf = pl.concat(frames, how="diagonal_relaxed") if len(frames) > 1 else frames[0]
    if dedupe:
        lf = lf.unique(maintain_order=True)

    df = lf.collect()
    base = _stem_safe(inputs[0][0])
    out_name = f"{base}.{target}"
    out_path = out_dir / out_name

    progress(75, f"Writing {df.height} rows as .{target}")
    if target == "parquet":
        df.write_parquet(out_path, compression="snappy")
        out_mime = "application/vnd.apache.parquet"
    elif target == "tsv":
        df.write_csv(out_path, separator="\t")
        out_mime = "text/tab-separated-values"
    elif target == "json":
        df.write_json(out_path)
        out_mime = "application/json"
    elif target == "xlsx":
        df.write_excel(out_path)
        out_mime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    else:
        df.write_csv(out_path)
        out_mime = "text/csv"

    preview_rows = [
        {k: (v if isinstance(v, (str, int, float, bool)) or v is None else str(v)) for k, v in row.items()}
        for row in df.head(50).to_dicts()
    ]
    return {
        "localPath": out_path,
        "filename": out_name,
        "mime": out_mime,
        "previewKind": "table",
        "previewData": {
            "columns": df.columns,
            "rows": preview_rows,
            "totalRowCount": df.height,
            "truncated": df.height > 50,
            "summaryText": f"Polars processed {df.height} rows x {df.width} cols -> {out_name}.",
        },
    }


def _dispatch_docs_job(
    _job_id: str,
    tool_id: str,
    inputs: list[tuple[Path, dict[str, str]]],
    params: dict[str, Any],
    out_dir: Path,
    progress,
) -> dict[str, Any]:
    if tool_id == "office-to-pdf-pro":
        return _handle_office_to_pdf_pro(inputs[0][0], inputs[0][1], params, out_dir, progress)
    if tool_id == "pdf-to-office-pro":
        return _handle_pdf_to_office_pro(inputs[0][0], inputs[0][1], params, out_dir, progress)
    if tool_id == "pdf-security-pro":
        return _handle_pdf_security_pro(inputs[0][0], inputs[0][1], params, out_dir, progress)
    if tool_id == "ebook-convert-calibre":
        return _handle_ebook_convert_calibre(inputs[0][0], inputs[0][1], params, out_dir, progress)
    if tool_id == "archive-pro-7z":
        return _handle_archive_pro_7z(inputs, params, out_dir, progress)
    if tool_id == "tabular-polars-pro":
        return _handle_tabular_polars_pro(inputs, params, out_dir, progress)
    raise ValueError(f'Unsupported docs_books_archives tool "{tool_id}".')


def execute_docs_job(
    job_id: str,
    tool_id: str,
    input_refs: list[dict[str, str]],
    params: dict[str, Any],
    public_api_base: str,
) -> dict[str, Any]:
    return run_isolated_worker_job(
        job_id, tool_id, input_refs, params, public_api_base, _dispatch_docs_job
    )


@celery_app.task(name="purna.docs.office_to_pdf_pro")
def task_office_to_pdf_pro(job_id: str, tool_id: str, input_refs: list[dict[str, str]], params: dict[str, Any], public_api_base: str):
    return execute_docs_job(job_id, tool_id, input_refs, params, public_api_base)


@celery_app.task(name="purna.docs.pdf_to_office_pro")
def task_pdf_to_office_pro(job_id: str, tool_id: str, input_refs: list[dict[str, str]], params: dict[str, Any], public_api_base: str):
    return execute_docs_job(job_id, tool_id, input_refs, params, public_api_base)


@celery_app.task(name="purna.docs.pdf_security_pro")
def task_pdf_security_pro(job_id: str, tool_id: str, input_refs: list[dict[str, str]], params: dict[str, Any], public_api_base: str):
    return execute_docs_job(job_id, tool_id, input_refs, params, public_api_base)


@celery_app.task(name="purna.docs.ebook_convert_calibre")
def task_ebook_convert_calibre(job_id: str, tool_id: str, input_refs: list[dict[str, str]], params: dict[str, Any], public_api_base: str):
    return execute_docs_job(job_id, tool_id, input_refs, params, public_api_base)


@celery_app.task(name="purna.docs.archive_pro_7z")
def task_archive_pro_7z(job_id: str, tool_id: str, input_refs: list[dict[str, str]], params: dict[str, Any], public_api_base: str):
    return execute_docs_job(job_id, tool_id, input_refs, params, public_api_base)


@celery_app.task(name="purna.docs.tabular_polars_pro")
def task_tabular_polars_pro(job_id: str, tool_id: str, input_refs: list[dict[str, str]], params: dict[str, Any], public_api_base: str):
    return execute_docs_job(job_id, tool_id, input_refs, params, public_api_base)
