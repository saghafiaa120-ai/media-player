//! Library scanning: walk the configured folders, read tags with `lofty`
//! (in parallel, via rayon) and build [`Track`] records.
//!
//! Scanning is incremental: a track whose size *and* mtime are unchanged is
//! reused from the previous scan, which makes re-scans almost instant.

use crate::model::{Track, is_audio_path, now_ms, track_id};
use rayon::prelude::*;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::UNIX_EPOCH;
use walkdir::WalkDir;

/// Shared, lock-free progress counter for the UI.
#[derive(Debug, Default)]
pub struct ScanStatus {
    pub running: AtomicBool,
    pub total: AtomicUsize,
    pub done: AtomicUsize,
    pub error: Mutex<Option<String>>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ScanView {
    pub running: bool,
    pub total: usize,
    pub done: usize,
    pub error: Option<String>,
}

impl ScanStatus {
    pub fn view(&self) -> ScanView {
        ScanView {
            running: self.running.load(Ordering::Relaxed),
            total: self.total.load(Ordering::Relaxed),
            done: self.done.load(Ordering::Relaxed),
            error: self.error.lock().ok().and_then(|g| g.clone()),
        }
    }

    pub fn begin(&self) {
        self.running.store(true, Ordering::Relaxed);
        self.total.store(0, Ordering::Relaxed);
        self.done.store(0, Ordering::Relaxed);
        if let Ok(mut g) = self.error.lock() {
            *g = None;
        }
    }

    pub fn finish(&self) {
        self.running.store(false, Ordering::Relaxed);
    }
}

/// Depth-first walk that de-duplicates paths case-insensitively (Windows).
pub fn collect_files(folders: &[String]) -> Vec<PathBuf> {
    let mut seen: HashSet<String> = HashSet::new();
    let mut files: Vec<PathBuf> = Vec::new();

    for folder in folders {
        let root = Path::new(folder);
        if !root.exists() {
            continue;
        }
        for entry in WalkDir::new(root)
            .follow_links(false)
            .max_depth(32)
            .into_iter()
            .filter_map(|e| e.ok())
        {
            if !entry.file_type().is_file() {
                continue;
            }
            let path = entry.path();
            if !is_audio_path(path) {
                continue;
            }
            let key = path.to_string_lossy().to_lowercase();
            if seen.insert(key) {
                files.push(path.to_path_buf());
            }
        }
    }
    files
}

/// Read (or reuse) metadata for every file. Ordering is stable for a given
/// folder list because `collect_files` is deterministic.
pub fn scan_folders(
    folders: &[String],
    existing: &HashMap<String, Track>,
    status: &ScanStatus,
) -> Vec<Track> {
    let files = collect_files(folders);
    status.total.store(files.len(), Ordering::Relaxed);

    let done = AtomicUsize::new(0);
    let mut tracks: Vec<Track> = files
        .par_iter()
        .filter_map(|path| {
            let track = read_track(path, existing);
            done.fetch_add(1, Ordering::Relaxed);
            status
                .done
                .store(done.load(Ordering::Relaxed), Ordering::Relaxed);
            track
        })
        .collect();

    tracks.sort_by(|a, b| {
        a.artist
            .to_lowercase()
            .cmp(&b.artist.to_lowercase())
            .then(a.album.to_lowercase().cmp(&b.album.to_lowercase()))
            .then(a.disc_no.cmp(&b.disc_no))
            .then(a.track_no.cmp(&b.track_no))
            .then(a.path.cmp(&b.path))
    });
    tracks
}

fn mtime_ms(meta: &std::fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// One file -> one track. Falls back to the file name when tags are absent.
pub fn read_track(path: &Path, existing: &HashMap<String, Track>) -> Option<Track> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() {
        return None;
    }
    let size = meta.len();
    let mtime = mtime_ms(&meta);
    let id = track_id(path);

    if let Some(cached) = existing.get(&id)
        && cached.mtime == mtime
        && cached.size == size
    {
        return Some(cached.clone());
    }

    let file_name = path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let stem = path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| file_name.clone());

    let mut track = Track {
        id,
        path: path.to_string_lossy().to_string(),
        file_name,
        title: stem.clone(),
        format: path
            .extension()
            .map(|e| e.to_string_lossy().to_uppercase())
            .unwrap_or_default(),
        size,
        mtime,
        added_at: now_ms(),
        ..Default::default()
    };

    if let Ok(tagged) = lofty::read_from_path(path) {
        use lofty::file::{AudioFile, TaggedFileExt};

        let props = tagged.properties();
        track.duration_ms = props.duration().as_millis() as u64;
        track.bitrate = props
            .audio_bitrate()
            .or(props.overall_bitrate())
            .unwrap_or(0);
        track.sample_rate = props.sample_rate().unwrap_or(0);
        track.channels = props.channels().unwrap_or(0);
        track.bit_depth = props.bit_depth().unwrap_or(0);

        if let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag()) {
            use lofty::tag::{Accessor, ItemKey};

            if let Some(v) = tag.title() {
                track.title = v.to_string();
            }
            if let Some(v) = tag.artist() {
                track.artist = v.to_string();
            }
            if let Some(v) = tag.album() {
                track.album = v.to_string();
            }
            if let Some(v) = tag.genre() {
                track.genre = v.to_string();
            }
            if let Some(v) = tag.get_string(ItemKey::AlbumArtist) {
                track.album_artist = v.to_string();
            }
            track.track_no = tag.track().unwrap_or(0);
            track.disc_no = tag.disk().unwrap_or(0);
            track.year = tag.date().map(|d| d.year).unwrap_or(0);
            track.has_art = !tag.pictures().is_empty();
        }
    }

    if track.title.trim().is_empty() {
        track.title = stem;
    }
    Some(track)
}

/// Cover art for a track: embedded picture first, then a sibling cover file.
pub fn extract_art_by_path(track_path: &str) -> Option<(String, Vec<u8>)> {
    use lofty::file::TaggedFileExt;

    if let Ok(tagged) = lofty::read_from_path(track_path)
        && let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag())
        && let Some(pic) = tag.pictures().first()
    {
        let mime = pic
            .mime_type()
            .map(|m| m.as_str().to_string())
            .unwrap_or_else(|| "image/jpeg".to_string());
        return Some((mime, pic.data().to_vec()));
    }

    // Fallback: common cover file names next to the audio file.
    let dir = Path::new(track_path).parent()?;
    const NAMES: &[&str] = &[
        "cover", "folder", "front", "album", "albumart", "artwork", "thumb",
    ];
    const EXTS: &[&str] = &["jpg", "jpeg", "png", "webp", "bmp"];
    let entries = std::fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        let stem = path
            .file_stem()
            .map(|s| s.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        let ext = path
            .extension()
            .map(|e| e.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        if NAMES.contains(&stem.as_str()) && EXTS.contains(&ext.as_str()) {
            let mime = mime_guess::from_path(&path)
                .first_raw()
                .unwrap_or("image/jpeg")
                .to_string();
            let data = std::fs::read(&path).ok()?;
            return Some((mime, data));
        }
    }
    None
}

/// Downscale cover art to a small JPEG for list/grid thumbnails.
/// Keeping thumbs at 180 px means the browser decodes a few KB instead of
/// tens of megabytes per row.
pub fn make_thumbnail(data: &[u8], edge: u32) -> Option<Vec<u8>> {
    // Refuse absurd inputs: decoding a 50 MB bitmap to save memory is a bad trade.
    if data.len() > 12 * 1024 * 1024 {
        return None;
    }
    let img = image::load_from_memory(data).ok()?;
    let thumb = img.thumbnail(edge, edge);
    let mut out: Vec<u8> = Vec::with_capacity(16 * 1024);
    thumb
        .write_to(
            &mut std::io::Cursor::new(&mut out),
            image::ImageFormat::Jpeg,
        )
        .ok()?;
    Some(out)
}

/// Look for a `.lrc` file next to the audio file (same stem, case-insensitive).
pub fn read_lyrics(track: &Track) -> Option<String> {
    let path = Path::new(&track.path);
    let dir = path.parent()?;
    let stem = path.file_stem()?.to_string_lossy().to_lowercase();

    for entry in std::fs::read_dir(dir).ok()?.flatten() {
        let candidate = entry.path();
        let ext = candidate
            .extension()
            .map(|e| e.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        if ext != "lrc" {
            continue;
        }
        let cstem = candidate
            .file_stem()
            .map(|s| s.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        if cstem == stem || cstem.starts_with(&stem) {
            if let Ok(bytes) = std::fs::read(&candidate) {
                return Some(decode_text(&bytes));
            }
        }
    }
    None
}

/// LRC files are often GBK/CP1256 encoded; try UTF-8 first, then latin-1-ish.
fn decode_text(bytes: &[u8]) -> String {
    match std::str::from_utf8(bytes) {
        Ok(s) => s.trim_start_matches('\u{feff}').to_string(),
        Err(_) => bytes.iter().map(|b| *b as char).collect(),
    }
}
