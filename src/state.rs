//! Shared application state.
//!
//! Memory notes:
//! * the library lives in RAM as plain structs (~250 bytes per track),
//! * artwork is cached with a hard **byte budget** instead of "N items",
//!   because one 3000x3000 cover can be 36 MB once decoded,
//! * list thumbnails are downscaled on the server to 180 px JPEGs (a few KB),
//! * persisting the state serialises under a read lock - no full library clone.

use crate::config::{Library, state_path, write_state};
use crate::model::Track;
use crate::scan::ScanStatus;
use anyhow::Result;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use tokio::sync::{Mutex, RwLock};

pub struct ArtCache {
    pub mime: String,
    pub data: Vec<u8>,
}

/// 8 MB of thumbnails is ~3000 covers; 24 MB of full covers is a handful of
/// albums (only the now-playing panel and detail headers use them).
const THUMB_BUDGET: usize = 8 * 1024 * 1024;
const FULL_BUDGET: usize = 24 * 1024 * 1024;

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub enum ArtSize {
    Small,
    Thumb,
    Preview,
    Full,
}

type ArtEntries = HashMap<(String, ArtSize), Option<Arc<ArtCache>>>;

#[derive(Default)]
struct ArtStore {
    /// `None` means "this track has no artwork" - cached to avoid re-reading.
    thumbs: ArtEntries,
    full: ArtEntries,
    thumb_bytes: usize,
    full_bytes: usize,
}

impl ArtStore {
    fn insert(&mut self, key: (String, ArtSize), value: Option<Arc<ArtCache>>) {
        let size = value.as_ref().map(|a| a.data.len()).unwrap_or(0);
        if matches!(key.1, ArtSize::Small | ArtSize::Thumb) {
            if size > THUMB_BUDGET {
                return;
            }
            if self.thumb_bytes + size > THUMB_BUDGET || self.thumbs.len() >= 4096 {
                self.thumbs.clear();
                self.thumb_bytes = 0;
            }
            self.thumb_bytes += size;
            if let Some(Some(previous)) = self.thumbs.insert(key, value) {
                self.thumb_bytes -= previous.data.len();
            }
        } else {
            if size > FULL_BUDGET {
                return;
            }
            if self.full_bytes + size > FULL_BUDGET || self.full.len() >= 256 {
                self.full.clear();
                self.full_bytes = 0;
            }
            self.full_bytes += size;
            if let Some(Some(previous)) = self.full.insert(key, value) {
                self.full_bytes -= previous.data.len();
            }
        }
    }

    fn clear(&mut self) {
        self.thumbs.clear();
        self.full.clear();
        self.thumb_bytes = 0;
        self.full_bytes = 0;
    }
}

pub struct AppState {
    pub lib: RwLock<Library>,
    art: RwLock<ArtStore>,
    pub scan: Arc<ScanStatus>,
    pub dirty: AtomicBool,
    pub state_file: PathBuf,
    state_write: Mutex<()>,
}

impl AppState {
    pub fn load() -> Arc<Self> {
        let state_file = state_path();
        let lib = crate::config::load_library(&state_file);
        Arc::new(Self {
            lib: RwLock::new(lib),
            art: RwLock::new(ArtStore::default()),
            scan: Arc::new(ScanStatus::default()),
            dirty: AtomicBool::new(false),
            state_file,
            state_write: Mutex::new(()),
        })
    }

    pub fn mark_dirty(&self) {
        self.dirty.store(true, Ordering::Relaxed);
    }

    /// Persist to disk. The JSON is built while holding the read lock and then
    /// written on a blocking thread, so there is no second copy of the library.
    pub async fn persist(self: &Arc<Self>) -> Result<()> {
        let state = Arc::clone(self);
        tokio::task::spawn_blocking(move || {
            // Serialize snapshots and writes so concurrent edits cannot overwrite
            // a new playlist with an older snapshot or race on the temporary file.
            let _write = state.state_write.blocking_lock();
            state.dirty.swap(false, Ordering::AcqRel);
            let json = serde_json::to_string(&*state.lib.blocking_read());
            let result = json
                .map_err(anyhow::Error::from)
                .and_then(|json| write_state(&state.state_file, &json));
            if result.is_err() {
                state.mark_dirty();
            }
            result
        })
        .await?
    }

    /// Drop every cached image (called after a re-scan).
    pub async fn clear_art(&self) {
        self.art.write().await.clear();
    }

    /// Cached artwork lookup. `thumb` asks for the 180 px version.
    /// `None` means "no artwork available".
    pub async fn art_for(&self, track: &Track, size: ArtSize) -> Option<Arc<ArtCache>> {
        let key = (track.id.clone(), size);
        {
            let store = self.art.read().await;
            let map = if matches!(size, ArtSize::Small | ArtSize::Thumb) {
                &store.thumbs
            } else {
                &store.full
            };
            if let Some(hit) = map.get(&key) {
                return hit.clone();
            }
        }

        let path = track.path.clone();
        let found = tokio::task::spawn_blocking(move || {
            let (mime, data) = crate::scan::extract_art_by_path(&path)?;
            let edge = match size {
                ArtSize::Small => 80,
                ArtSize::Thumb => 180,
                ArtSize::Preview => 600,
                ArtSize::Full => return Some((mime, data)),
            };
            let resized = crate::scan::make_thumbnail(&data, edge)?;
            Some(("image/jpeg".to_string(), resized))
        })
        .await
        .ok()
        .flatten()
        .map(|(mime, data)| Arc::new(ArtCache { mime, data }));

        self.art.write().await.insert(key, found.clone());
        found
    }
}
