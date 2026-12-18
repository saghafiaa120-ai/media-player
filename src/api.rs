//! JSON + binary HTTP API consumed by the front-end.

use crate::model::{Playlist, Settings, Track, now_ms};
use crate::scan::ScanView;
use crate::state::AppState;
use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path as FsPath, PathBuf};
use std::sync::Arc;
use std::sync::atomic::Ordering;

type App = State<Arc<AppState>>;

// ---------------------------------------------------------------------------
// state
// ---------------------------------------------------------------------------

#[derive(Serialize)]
struct Snapshot<'a> {
    version: &'static str,
    tracks: &'a [Track],
    playlists: &'a [Playlist],
    favorites: &'a [String],
    folders: &'a [String],
    settings: &'a Settings,
    scan: ScanView,
}

pub async fn get_state(State(st): App) -> Response {
    let lib = st.lib.read().await;
    let payload = Snapshot {
        version: env!("CARGO_PKG_VERSION"),
        tracks: &lib.tracks,
        playlists: &lib.playlists,
        favorites: &lib.favorites,
        folders: &lib.folders,
        settings: &lib.settings,
        scan: st.scan.view(),
    };
    match serde_json::to_vec(&payload) {
        Ok(bytes) => (
            [
                (header::CONTENT_TYPE, "application/json; charset=utf-8"),
                (header::CACHE_CONTROL, "no-store"),
            ],
            bytes,
        )
            .into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

// ---------------------------------------------------------------------------
// scanning
// ---------------------------------------------------------------------------

/// Kick off a full re-scan in the background. Returns immediately.
pub fn spawn_scan(st: Arc<AppState>) {
    if st.scan.running.swap(true, Ordering::SeqCst) {
        return;
    }
    st.scan.begin();

    tokio::spawn(async move {
        let (folders, existing) = {
            let lib = st.lib.read().await;
            let map: HashMap<String, Track> = lib
                .tracks
                .iter()
                .map(|t| (t.id.clone(), t.clone()))
                .collect();
            (lib.folders.clone(), map)
        };

        let status = st.scan.clone();
        let result = tokio::task::spawn_blocking(move || {
            crate::scan::scan_folders(&folders, &existing, &status)
        })
        .await;

        match result {
            Ok(tracks) => {
                let mut lib = st.lib.write().await;
                lib.tracks = tracks;
                lib.reindex();
                let valid: std::collections::HashSet<String> =
                    lib.tracks.iter().map(|t| t.id.clone()).collect();
                lib.favorites.retain(|id| valid.contains(id));
                for pl in &mut lib.playlists {
                    pl.tracks.retain(|id| valid.contains(id));
                }
                drop(lib);
                // Files may have gained/lost artwork since the last scan.
                st.clear_art().await;
                st.mark_dirty();
            }
            Err(err) => {
                if let Ok(mut slot) = st.scan.error.lock() {
                    *slot = Some(err.to_string());
                }
            }
        }
        st.scan.finish();
        let _ = st.persist().await;
    });
}

pub async fn start_scan(State(st): App) -> StatusCode {
    spawn_scan(st);
    StatusCode::ACCEPTED
}

pub async fn scan_status(State(st): App) -> Json<ScanView> {
    Json(st.scan.view())
}

#[derive(Deserialize)]
pub struct FolderReq {
    pub path: String,
}

pub async fn pick_folder(Json(_request): Json<serde_json::Value>) -> Response {
    #[cfg(windows)]
    {
        match tokio::task::spawn_blocking(crate::folder_picker::pick).await {
            Ok(Ok(path)) => Json(serde_json::json!({ "path": path })).into_response(),
            Ok(Err(error)) => (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()).into_response(),
            Err(error) => (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()).into_response(),
        }
    }
    #[cfg(not(windows))]
    Json(serde_json::json!({})).into_response()
}

pub async fn add_folder(State(st): App, Json(req): Json<FolderReq>) -> Response {
    let raw = req.path.trim().trim_matches('"').to_string();
    if raw.is_empty() {
        return (StatusCode::BAD_REQUEST, "empty path").into_response();
    }
    let path = FsPath::new(&raw);
    if !path.is_dir() {
        return (StatusCode::BAD_REQUEST, "not a directory").into_response();
    }
    let normalized = path
        .canonicalize()
        .map(|p| strip_extended(&p))
        .unwrap_or_else(|_| path.to_path_buf())
        .to_string_lossy()
        .to_string();

    {
        let mut lib = st.lib.write().await;
        if lib
            .folders
            .iter()
            .any(|f| f.eq_ignore_ascii_case(&normalized))
        {
            return (StatusCode::OK, "already added").into_response();
        }
        lib.folders.push(normalized);
    }
    st.mark_dirty();
    spawn_scan(st);
    StatusCode::OK.into_response()
}

pub async fn remove_folder(State(st): App, Json(req): Json<FolderReq>) -> StatusCode {
    let target = req.path.trim().to_lowercase();
    // Match the folder itself and anything below it, but not sibling folders
    // whose name merely starts with the same characters (Music vs Music2).
    let prefix = format!("{}\\", target.trim_end_matches('\\'));
    {
        let mut lib = st.lib.write().await;
        lib.folders.retain(|f| f.to_lowercase() != target);
        lib.tracks.retain(|t| {
            let p = t.path.to_lowercase();
            p != target && !p.starts_with(&prefix)
        });
        lib.reindex();
        let valid: std::collections::HashSet<String> =
            lib.tracks.iter().map(|t| t.id.clone()).collect();
        lib.favorites.retain(|id| valid.contains(id));
        for pl in &mut lib.playlists {
            pl.tracks.retain(|id| valid.contains(id));
        }
    }
    st.mark_dirty();
    let _ = st.persist().await;
    StatusCode::OK
}

/// `\\?\C:\Music` -> `C:\Music` so paths look sane in the UI.
fn strip_extended(p: &FsPath) -> PathBuf {
    let s = p.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\") {
        return PathBuf::from(rest);
    }
    p.to_path_buf()
}

// ---------------------------------------------------------------------------
// favorites
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct FavoriteReq {
    pub id: String,
    pub value: bool,
}

#[derive(Deserialize)]
pub struct IdReq {
    pub id: String,
}

pub async fn set_favorite(State(st): App, Json(req): Json<FavoriteReq>) -> StatusCode {
    {
        let mut lib = st.lib.write().await;
        lib.favorites.retain(|f| f != &req.id);
        if req.value {
            lib.favorites.push(req.id);
        }
    }
    st.mark_dirty();
    StatusCode::OK
}

// ---------------------------------------------------------------------------
// media
// ---------------------------------------------------------------------------

pub async fn stream_track(State(st): App, Path(id): Path<String>, headers: HeaderMap) -> Response {
    let track = {
        let lib = st.lib.read().await;
        lib.track(&id).cloned()
    };
    let Some(track) = track else {
        return StatusCode::NOT_FOUND.into_response();
    };
    crate::stream::serve_file(&track.path, &track.format, &headers).await
}

#[derive(Deserialize)]
pub struct ArtQuery {
    #[serde(default)]
    pub size: Option<String>,
}

pub async fn track_art(
    State(st): App,
    Path(id): Path<String>,
    Query(q): Query<ArtQuery>,
) -> Response {
    let track = {
        let lib = st.lib.read().await;
        lib.track(&id).cloned()
    };
    let Some(track) = track else {
        return StatusCode::NOT_FOUND.into_response();
    };
    use crate::state::ArtSize;
    let size = match q.size.as_deref() {
        Some("small") => ArtSize::Small,
        Some("thumb") => ArtSize::Thumb,
        Some("preview") => ArtSize::Preview,
        _ => ArtSize::Full,
    };
    match st.art_for(&track, size).await {
        Some(art) => (
            [
                (header::CONTENT_TYPE, art.mime.as_str()),
                (header::CACHE_CONTROL, "public, max-age=86400"),
            ],
            art.data.clone(),
        )
            .into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

pub async fn track_lyrics(State(st): App, Path(id): Path<String>) -> Response {
    let track = {
        let lib = st.lib.read().await;
        lib.track(&id).cloned()
    };
    let Some(track) = track else {
        return StatusCode::NOT_FOUND.into_response();
    };
    match tokio::task::spawn_blocking(move || crate::scan::read_lyrics(&track)).await {
        Ok(Some(text)) => {
            ([(header::CONTENT_TYPE, "text/plain; charset=utf-8")], text).into_response()
        }
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}

/// Open the containing folder in the OS file manager.
pub async fn reveal(State(st): App, Json(req): Json<IdReq>) -> StatusCode {
    let track = {
        let lib = st.lib.read().await;
        lib.track(&req.id).cloned()
    };
    let Some(track) = track else {
        return StatusCode::NOT_FOUND;
    };
    let path = PathBuf::from(&track.path);
    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("explorer.exe")
            .arg(format!("/select,{}", path.display()))
            .spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("open")
            .arg("-R")
            .arg(&path)
            .spawn();
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        if let Some(dir) = path.parent() {
            let _ = std::process::Command::new("xdg-open").arg(dir).spawn();
        }
    }
    StatusCode::OK
}

// ---------------------------------------------------------------------------
// playlists
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct PlaylistName {
    pub name: String,
}

#[derive(Deserialize)]
pub struct PlaylistTrack {
    pub id: String,
    #[serde(default)]
    pub position: Option<usize>,
}

#[derive(Deserialize)]
pub struct ReorderReq {
    pub ids: Vec<String>,
}

fn new_id() -> String {
    format!("pl_{:x}", now_ms() as u64 ^ (rand_seed() << 12))
}

fn rand_seed() -> u64 {
    use std::sync::atomic::AtomicU64;
    static COUNTER: AtomicU64 = AtomicU64::new(0x9e37_79b9_7f4a_7c15);
    let x = COUNTER.fetch_add(0x9e37_79b9_7f4a_7c15, Ordering::Relaxed);
    x ^ (now_ms() as u64)
}

pub async fn create_playlist(State(st): App, Json(req): Json<PlaylistName>) -> Json<Playlist> {
    let mut pl = Playlist {
        id: new_id(),
        name: if req.name.trim().is_empty() {
            "New playlist".to_string()
        } else {
            req.name.trim().to_string()
        },
        tracks: Vec::new(),
        created_at: now_ms(),
    };
    {
        let mut lib = st.lib.write().await;
        while lib.playlists.iter().any(|p| p.id == pl.id) {
            pl.id = new_id();
        }
        lib.playlists.push(pl.clone());
    }
    st.mark_dirty();
    let _ = st.persist().await;
    Json(pl)
}

pub async fn rename_playlist(
    State(st): App,
    Path(id): Path<String>,
    Json(req): Json<PlaylistName>,
) -> StatusCode {
    {
        let mut lib = st.lib.write().await;
        if let Some(pl) = lib.playlists.iter_mut().find(|p| p.id == id) {
            pl.name = req.name.trim().to_string();
        }
    }
    st.mark_dirty();
    let _ = st.persist().await;
    StatusCode::OK
}

pub async fn delete_playlist(State(st): App, Path(id): Path<String>) -> StatusCode {
    {
        let mut lib = st.lib.write().await;
        lib.playlists.retain(|p| p.id != id);
    }
    st.mark_dirty();
    let _ = st.persist().await;
    StatusCode::OK
}

pub async fn add_to_playlist(
    State(st): App,
    Path(id): Path<String>,
    Json(req): Json<PlaylistTrack>,
) -> StatusCode {
    {
        let mut lib = st.lib.write().await;
        let Some(pl) = lib.playlists.iter_mut().find(|p| p.id == id) else {
            return StatusCode::NOT_FOUND;
        };
        let pos = req.position.unwrap_or(pl.tracks.len()).min(pl.tracks.len());
        pl.tracks.insert(pos, req.id);
    }
    st.mark_dirty();
    let _ = st.persist().await;
    StatusCode::OK
}

pub async fn remove_from_playlist(
    State(st): App,
    Path((id, track_id)): Path<(String, String)>,
) -> StatusCode {
    {
        let mut lib = st.lib.write().await;
        if let Some(pl) = lib.playlists.iter_mut().find(|p| p.id == id)
            && let Some(pos) = pl.tracks.iter().position(|t| t == &track_id)
        {
            pl.tracks.remove(pos);
        }
    }
    st.mark_dirty();
    let _ = st.persist().await;
    StatusCode::OK
}

pub async fn reorder_playlist(
    State(st): App,
    Path(id): Path<String>,
    Json(req): Json<ReorderReq>,
) -> StatusCode {
    {
        let mut lib = st.lib.write().await;
        let valid: std::collections::HashSet<String> =
            lib.tracks.iter().map(|t| t.id.clone()).collect();
        if let Some(pl) = lib.playlists.iter_mut().find(|p| p.id == id) {
            pl.tracks = req.ids.into_iter().filter(|t| valid.contains(t)).collect();
        }
    }
    st.mark_dirty();
    let _ = st.persist().await;
    StatusCode::OK
}

// ---------------------------------------------------------------------------
// settings
// ---------------------------------------------------------------------------

pub async fn update_settings(State(st): App, Json(mut s): Json<Settings>) -> Json<Settings> {
    s.volume = s.volume.clamp(0.0, 1.0);
    s.rate = s.rate.clamp(0.5, 2.0);
    if s.eq_gains.len() != 10 {
        s.eq_gains = vec![0.0; 10];
    }
    for g in &mut s.eq_gains {
        *g = g.clamp(-12.0, 12.0);
    }
    if !matches!(s.repeat.as_str(), "off" | "all" | "one") {
        s.repeat = "off".into();
    }
    {
        let mut lib = st.lib.write().await;
        lib.settings = s.clone();
    }
    st.mark_dirty();
    Json(s)
}

// ---------------------------------------------------------------------------
// filesystem browser (for the "add folder" dialog)
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
pub struct FsQuery {
    #[serde(default)]
    pub path: Option<String>,
}

#[derive(Serialize)]
pub struct FsEntry {
    name: String,
    path: String,
    is_dir: bool,
}

#[derive(Serialize)]
pub struct FsListing {
    path: String,
    parent: Option<String>,
    drives: Vec<String>,
    entries: Vec<FsEntry>,
    home: String,
}

fn windows_drives() -> Vec<String> {
    let mut out = Vec::new();
    for letter in b'A'..=b'Z' {
        let candidate = format!("{}:\\", letter as char);
        if FsPath::new(&candidate).exists() {
            out.push(candidate);
        }
    }
    out
}

pub async fn fs_list(State(_st): App, Query(q): Query<FsQuery>) -> Json<FsListing> {
    let drives = windows_drives();
    let home = dirs::audio_dir()
        .or_else(dirs::home_dir)
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();
    let raw = q.path.unwrap_or_default().trim().to_string();

    let listing = tokio::task::spawn_blocking(move || {
        let base = if raw.is_empty() {
            None
        } else {
            Some(PathBuf::from(&raw))
        };
        let mut entries: Vec<FsEntry> = Vec::new();

        if let Some(base) = &base
            && let Ok(read) = std::fs::read_dir(base)
        {
            for entry in read.flatten() {
                let path = entry.path();
                let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
                if !is_dir {
                    continue;
                }
                let name = entry.file_name().to_string_lossy().to_string();
                if name.starts_with('.') || name.starts_with('$') {
                    continue;
                }
                entries.push(FsEntry {
                    name,
                    path: path.to_string_lossy().to_string(),
                    is_dir,
                });
            }
        }

        entries.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
        let parent = base.as_ref().and_then(|p| p.parent()).map(|p| {
            let s = p.to_string_lossy().to_string();
            if s.is_empty() { "".to_string() } else { s }
        });

        FsListing {
            path: base
                .as_ref()
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_default(),
            parent,
            drives: Vec::new(),
            entries,
            home: String::new(),
        }
    })
    .await
    .unwrap_or(FsListing {
        path: String::new(),
        parent: None,
        drives: Vec::new(),
        entries: Vec::new(),
        home: String::new(),
    });

    Json(FsListing {
        drives,
        home,
        ..listing
    })
}
