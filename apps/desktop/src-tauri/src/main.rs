#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

const ALLOWED_FFMPEG_FLAGS: &[&str] = &[
    "-c:v",
    "-c:a",
    "-b:v",
    "-b:a",
    "-crf",
    "-preset",
    "-vf",
    "-af",
    "-r",
    "-ar",
    "-ac",
    "-vn",
    "-an",
    "-pix_fmt",
    "-movflags",
    "-f",
];

fn probe_binary(program: &str, args: &[&str]) -> bool {
    Command::new(program)
        .args(args)
        .output()
        .map(|out| out.status.success())
        .unwrap_or(false)
}

#[tauri::command]
fn detect_native_binaries() -> HashMap<String, bool> {
    let mut map = HashMap::new();
    map.insert("ffmpeg".to_string(), probe_binary("ffmpeg", &["-version"]));
    map.insert("sevenZip".to_string(), probe_binary("7z", &["--help"]));
    map.insert(
        "libreoffice".to_string(),
        probe_binary("soffice", &["--version"]),
    );
    map.insert("pandoc".to_string(), probe_binary("pandoc", &["--version"]));
    map.insert(
        "imagemagick".to_string(),
        probe_binary("magick", &["-version"]),
    );
    map
}

fn validate_existing_file(path_str: &str) -> Result<PathBuf, String> {
    let path = Path::new(path_str);
    if path_str.trim().is_empty() || !path.is_file() {
        return Err(format!("Input file does not exist: {path_str}"));
    }
    Ok(path.to_path_buf())
}

fn validate_ffmpeg_args(extra_args: &[String]) -> Result<(), String> {
    let mut expect_value_for: Option<&str> = None;
    for token in extra_args {
        if let Some(flag) = expect_value_for {
            if token.trim().is_empty() {
                return Err("Empty ffmpeg option value is not allowed.".to_string());
            }
            if flag == "-vf" || flag == "-af" {
                let lower = token.to_ascii_lowercase();
                if lower.contains("movie=")
                    || lower.contains("amovie=")
                    || lower.contains("textfile=")
                    || lower.contains("subtitles=")
                    || lower.contains("ass=")
                    || lower.contains("lut3d=")
                    || lower.contains("sendcmd=")
                    || lower.contains("://")
                {
                    return Err("Disallowed external filter source in ffmpeg filter expression.".to_string());
                }
            }
            expect_value_for = None;
            continue;
        }
        if !ALLOWED_FFMPEG_FLAGS.contains(&token.as_str()) {
            return Err(format!("Disallowed ffmpeg flag: {token}"));
        }
        if token != "-vn" && token != "-an" {
            expect_value_for = Some(token.as_str());
        }
    }
    if expect_value_for.is_some() {
        return Err("Dangling ffmpeg flag without value.".to_string());
    }
    Ok(())
}

fn validate_safe_path_token(raw: &str, label: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.starts_with('-') || trimmed.starts_with('@') {
        return Err(format!("Invalid {label}: empty or flag prefix rejected."));
    }
    Ok(trimmed.to_string())
}

#[tauri::command]
fn run_native_ffmpeg(
    input_path: String,
    output_path: String,
    extra_args: Vec<String>,
) -> Result<String, String> {
    let input = validate_existing_file(&input_path)?;
    let safe_out = validate_safe_path_token(&output_path, "output path")?;
    validate_ffmpeg_args(&extra_args)?;

    let mut cmd = Command::new("ffmpeg");
    cmd.arg("-y")
        .args(["-protocol_whitelist", "file,pipe"])
        .arg("-i")
        .arg(&input);
    for arg in &extra_args {
        cmd.arg(arg);
    }
    cmd.arg("--").arg(&safe_out);

    let output = cmd
        .output()
        .map_err(|err| format!("Failed to invoke ffmpeg: {err}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("ffmpeg exited with error: {stderr}"));
    }
    Ok(safe_out)
}

#[tauri::command]
fn run_native_7z(archive_path: String, output_dir: String) -> Result<String, String> {
    let archive = validate_existing_file(&archive_path)?;
    let safe_out_dir = validate_safe_path_token(&output_dir, "output directory")?;

    let list_out = Command::new("7z")
        .args(["l", "-slt", "-p-", "--"])
        .arg(&archive)
        .output()
        .map_err(|err| format!("Failed to inspect 7z archive: {err}"))?;
    if !list_out.status.success() {
        let stderr = String::from_utf8_lossy(&list_out.stderr);
        return Err(format!("7z listing failed: {stderr}"));
    }
    let listing = String::from_utf8_lossy(&list_out.stdout);
    let mut entry_count: usize = 0;
    for line in listing.lines() {
        let trimmed = line.trim();
        if let Some(rel) = trimmed.strip_prefix("Path = ") {
            entry_count += 1;
            if entry_count > 2000 {
                return Err("Archive exceeds safe entry limit (2000).".to_string());
            }
            if rel.starts_with('/')
                || rel.starts_with('\\')
                || rel.contains(':')
                || rel.split(['/', '\\']).any(|seg| seg == "..")
            {
                return Err(format!("Unsafe archive entry path rejected: {rel}"));
            }
        } else if trimmed.starts_with("Symbolic Link = ") || trimmed.starts_with("Hard Link = ") {
            return Err("Symbolic or hard links inside archives are not permitted.".to_string());
        }
    }

    fs::create_dir_all(&safe_out_dir)
        .map_err(|err| format!("Unable to create extraction directory: {err}"))?;

    let out_flag = format!("-o{safe_out_dir}");
    let output = Command::new("7z")
        .args(["x", "-y", "-p-", &out_flag, "--"])
        .arg(&archive)
        .output()
        .map_err(|err| format!("Failed to invoke 7z: {err}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("7z extraction failed: {stderr}"));
    }
    Ok(safe_out_dir)
}

#[tauri::command]
fn batch_convert_folder(folder_path: String, target_ext: String) -> Result<Vec<String>, String> {
    let clean_ext = target_ext.trim().trim_start_matches('.');
    if clean_ext.is_empty() || !clean_ext.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err("target_ext must be an alphanumeric extension like mp4 or webp.".to_string());
    }

    let dir = Path::new(&folder_path);
    if !dir.is_dir() {
        return Err(format!("Folder does not exist: {folder_path}"));
    }

    let out_dir = dir.join(format!("purna_converted_{clean_ext}"));
    fs::create_dir_all(&out_dir)
        .map_err(|err| format!("Failed to create output directory: {err}"))?;

    let mut converted = Vec::new();
    let entries =
        fs::read_dir(dir).map_err(|err| format!("Failed to read folder entries: {err}"))?;

    for entry in entries.flatten() {
        let src = entry.path();
        if !src.is_file() {
            continue;
        }
        let stem = match src.file_stem().and_then(|s| s.to_str()) {
            Some(name) => name,
            None => continue,
        };
        let dst = out_dir.join(format!("{stem}.{clean_ext}"));
        let dst_str = dst.to_string_lossy().to_string();
        let src_str = src.to_string_lossy().to_string();
        run_native_ffmpeg(src_str, dst_str.clone(), Vec::new())?;
        converted.push(dst_str);
    }

    Ok(converted)
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            detect_native_binaries,
            run_native_ffmpeg,
            run_native_7z,
            batch_convert_folder
        ])
        .run(tauri::generate_context!())
        .expect("error while running Purna Tauri application");
}

#[cfg(test)]
mod tests {
    use super::validate_ffmpeg_args;

    #[test]
    fn allows_safe_ffmpeg_flags() {
        let args = vec!["-crf".to_string(), "23".to_string(), "-an".to_string()];
        assert!(validate_ffmpeg_args(&args).is_ok());
    }

    #[test]
    fn rejects_unknown_ffmpeg_flags() {
        let args = vec!["-filter_complex_script".to_string(), "evil.txt".to_string()];
        assert!(validate_ffmpeg_args(&args).is_err());
    }

    #[test]
    fn rejects_amovie_filter_source_injection() {
        let args = vec!["-af".to_string(), "amovie=/etc/passwd".to_string()];
        assert!(validate_ffmpeg_args(&args).is_err());
    }
}
