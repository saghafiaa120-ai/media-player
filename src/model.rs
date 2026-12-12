//! Core data types shared by the scanner, the store and the HTTP API.
//!
//! Everything here is plain-old-data so it can be (de)serialised to JSON
//! both for the on-disk state file and for the browser front-end.

use serde::{Deserialize, Serialize};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

/// File extensions the scanner will pick up.
/// The front-end can still *list* unsupported containers, but playback
/// depends on the codecs available in the WebView / browser.
pub const AUDIO_EXTS: &[&str] = &[
    "mp3", "flac", "m4a", "m4b", "aac", "ogg", "oga", "opus", "wav", "wave", "wma", "aiff", "aif",
    "aifc", "alac", "ape", "wv", "mpc", "dsf", "dff", "spx", "mp4", "mka", "ac3", "amr", "au",
    "caf", "tta",
];

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// FNV-1a 64 bit. Cheap, stable, dependency free - perfect for file ids.
pub fn fnv1a64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for b in bytes {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

/// A track id is derived from the (lower-cased) absolute path, so it survives
/// restarts and library re-scans without needing a database.
pub fn track_id(path: &Path) -> String {
    let key = path.to_string_lossy().to_lowercase();
    format!("{:016x}", fnv1a64(key.as_bytes()))
}

pub fn is_audio_path(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| AUDIO_EXTS.contains(&e.to_lowercase().as_str()))
        .unwrap_or(false)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Track {
    pub id: String,
    pub path: String,
    pub file_name: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub album_artist: String,
    pub genre: String,
    pub year: u16,
    pub track_no: u32,
    pub disc_no: u32,
    pub duration_ms: u64,
    pub bitrate: u32,
    pub sample_rate: u32,
    pub channels: u8,
    pub bit_depth: u8,
    pub format: String,
    pub size: u64,
    pub mtime: i64,
    pub has_art: bool,
    pub added_at: i64,
}

impl Default for Track {
    fn default() -> Self {
        Self {
            id: String::new(),
            path: String::new(),
            file_name: String::new(),
            title: String::new(),
            artist: String::new(),
            album: String::new(),
            album_artist: String::new(),
            genre: String::new(),
            year: 0,
            track_no: 0,
            disc_no: 0,
            duration_ms: 0,
            bitrate: 0,
            sample_rate: 0,
            channels: 0,
            bit_depth: 0,
            format: String::new(),
            size: 0,
            mtime: 0,
            has_art: false,
            added_at: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Playlist {
    pub id: String,
    pub name: String,
    pub tracks: Vec<String>,
    pub created_at: i64,
}

impl Default for Playlist {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: String::new(),
            tracks: Vec::new(),
            created_at: 0,
        }
    }
}

/// Everything the UI persists between runs.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    pub volume: f32,
    pub muted: bool,
    pub theme: String,
    pub eq_enabled: bool,
    pub eq_preset: String,
    pub eq_gains: Vec<f32>,
    pub repeat: String,
    pub shuffle: bool,
    pub rate: f32,
    pub visualizer: bool,
    pub view: String,
    pub sort: String,
    pub sort_dir: String,
    pub last_track: String,
    pub last_position: f64,
    pub accent: String,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            volume: 0.8,
            muted: false,
            theme: "latte".into(),
            eq_enabled: false,
            eq_preset: "flat".into(),
            eq_gains: vec![0.0; 10],
            repeat: "off".into(),
            shuffle: false,
            rate: 1.0,
            visualizer: true,
            view: "list".into(),
            sort: "title".into(),
            sort_dir: "asc".into(),
            last_track: String::new(),
            last_position: 0.0,
            accent: "latte".into(),
        }
    }
}
