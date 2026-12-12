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
use tokio::sync::RwLock;

pub struct ArtCache {
    pub mime: String,
    pub data: Vec<u8>,
}

/// 8 MB of thumbnails is ~3000 covers; 24 MB of full covers is a handful of
/// albums (only the now-playing panel and detail headers use them).
const THUMB_BUDGET: usize = 8 * 1024 * 1024;
const FULL_BUDGET: usize = 24 * 1024 * 1024;

#[derive(Default)]
struct ArtStore {
    /// `None` means "this track has no artwork" - cached to avoid re-reading.
    thumbs: HashMap<String, Option<Arc<ArtCache>>>,
    full: HashMap<String, Option<Arc<ArtCache>>>,
    thumb_bytes: usize,
    full_bytes: usize,
}

impl ArtStore {
    fn insert(&mut self, id: String, thumb: bool, value: Option<Arc<ArtCache>>) {
        let size = value.as_ref().map(|a| a.data.len()).unwrap_or(0);
        if thumb {
            if self.thumb_bytes + size > THUMB_BUDGET {
                self.thumbs.clear();
                self.thumb_bytes = 0;
            }
            self.thumb_bytes += size;
            self.thumbs.insert(id, value);
        } else {
            if self.full_bytes + size > FULL_BUDGET {
                self.full.clear();
                self.full_bytes = 0;
            }
            self.full_bytes += size;
            self.full.insert(id, value);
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
        })
    }

    pub fn mark_dirty(&self) {
        self.dirty.store(true, Ordering::Relaxed);
    }

    /// Persist to disk. The JSON is built while holding the read lock and then
    /// written on a blocking thread, so there is no second copy of the library.
    pub async fn persist(&self) -> Result<()> {
        let json = {
            let lib = self.lib.read().await;
            serde_json::to_string(&*lib)?
        };
        let path = self.state_file.clone();
        tokio::task::spawn_blocking(move || write_state(&path, &json)).await??;
        self.dirty.store(false, Ordering::Relaxed);
        Ok(())
    }

    /// Drop every cached image (called after a re-scan).
    pub async fn clear_art(&self) {
        self.art.write().await.clear();
    }

    /// Cached artwork lookup. `thumb` asks for the 180 px version.
    /// `None` means "no artwork available".
    pub async fn art_for(&self, track: &Track, thumb: bool) -> Option<Arc<ArtCache>> {
        {
            let store = self.art.read().await;
            let map = if thumb { &store.thumbs } else { &store.full };
            if let Some(hit) = map.get(&track.id) {
                return hit.clone();
            }
        }

        let path = track.path.clone();
        let found = tokio::task::spawn_blocking(move || {
            let (mime, data) = crate::scan::extract_art_by_path(&path)?;
            if thumb {
                match crate::scan::make_thumbnail(&data) {
                    Some(small) => Some(("image/jpeg".to_string(), small)),
                    None => Some((mime, data)),
                }
            } else {
                Some((mime, data))
            }
        })
        .await
        .ok()
        .flatten()
        .map(|(mime, data)| Arc::new(ArtCache { mime, data }));

        self.art
            .write()
            .await
            .insert(track.id.clone(), thumb, found.clone());
        found
    }
}
