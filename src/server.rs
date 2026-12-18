//! HTTP server: JSON API + the embedded front-end.
//!
//! The whole UI is compiled into the binary with `rust-embed`, so a release
//! build is a single self-contained `.exe` - no asset folder to ship.

use crate::api;
use crate::config::Args;
use crate::state::AppState;
use axum::Router;
use axum::body::Body;
use axum::http::{StatusCode, Uri, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, patch, post, put};
use rust_embed::RustEmbed;
use std::net::TcpListener as StdListener;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Duration;

#[derive(RustEmbed)]
#[folder = "assets/"]
struct Assets;

async fn asset(uri: Uri) -> Response {
    let path = uri.path().trim_start_matches('/');
    let path = if path.is_empty() { "index.html" } else { path };

    if let Some(file) = Assets::get(path) {
        let mime = mime_guess::from_path(path).first_or_octet_stream();
        let cache = if path.starts_with("js/") || path.starts_with("css/") {
            "no-cache"
        } else {
            "public, max-age=3600"
        };
        return Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, mime.as_ref())
            .header(header::CACHE_CONTROL, cache)
            .body(Body::from(file.data.into_owned()))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
    }

    // Unknown asset with an extension -> real 404. Anything else -> SPA entry.
    if path.contains('.') {
        return StatusCode::NOT_FOUND.into_response();
    }
    match Assets::get("index.html") {
        Some(file) => Response::builder()
            .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
            .body(Body::from(file.data.into_owned()))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response()),
        None => (StatusCode::NOT_FOUND, "UI assets missing").into_response(),
    }
}

fn router(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/api/state", get(api::get_state))
        .route("/api/scan", post(api::start_scan))
        .route("/api/scan/status", get(api::scan_status))
        .route("/api/folders", post(api::add_folder))
        .route("/api/folders", delete(api::remove_folder))
        .route("/api/folders/pick", post(api::pick_folder))
        .route("/api/favorite", post(api::set_favorite))
        .route("/api/stream/{id}", get(api::stream_track))
        .route("/api/art/{id}", get(api::track_art))
        .route("/api/lyrics/{id}", get(api::track_lyrics))
        .route("/api/reveal", post(api::reveal))
        .route("/api/playlists", post(api::create_playlist))
        .route("/api/playlists/{id}", patch(api::rename_playlist))
        .route("/api/playlists/{id}", delete(api::delete_playlist))
        .route("/api/playlists/{id}/tracks", post(api::add_to_playlist))
        .route("/api/playlists/{id}/tracks", put(api::reorder_playlist))
        .route(
            "/api/playlists/{id}/tracks/{track_id}",
            delete(api::remove_from_playlist),
        )
        .route("/api/settings", put(api::update_settings))
        .route("/api/fs", get(api::fs_list))
        .route("/api/health", get(|| async { "ok" }))
        .fallback(asset)
        .with_state(state)
}

/// Persist dirty state at most every couple of seconds instead of on every click.
async fn autosave(state: Arc<AppState>) {
    loop {
        tokio::time::sleep(Duration::from_secs(2)).await;
        if state.dirty.load(Ordering::Relaxed) {
            let _ = state.persist().await;
        }
    }
}

async fn bind(port: u16) -> anyhow::Result<tokio::net::TcpListener> {
    for offset in 0..24u16 {
        let candidate = port.saturating_add(offset);
        if StdListener::bind(("127.0.0.1", candidate)).is_ok() {
            return Ok(tokio::net::TcpListener::bind(("127.0.0.1", candidate)).await?);
        }
    }
    anyhow::bail!("no free port in range {port}..{}", port + 24)
}

pub async fn start(args: Args) -> anyhow::Result<String> {
    let state = AppState::load();

    // Folders passed on the command line are merged into the saved library.
    if !args.folders.is_empty() {
        let mut lib = state.lib.write().await;
        for f in &args.folders {
            let path = std::path::Path::new(f);
            if path.is_dir() {
                let normalized = path
                    .canonicalize()
                    .unwrap_or_else(|_| path.to_path_buf())
                    .to_string_lossy()
                    .to_string();
                let normalized = normalized
                    .strip_prefix(r"\\?\")
                    .unwrap_or(&normalized)
                    .to_string();
                if !lib
                    .folders
                    .iter()
                    .any(|x| x.eq_ignore_ascii_case(&normalized))
                {
                    lib.folders.push(normalized);
                }
            }
        }
        state.mark_dirty();
    }

    let listener = bind(args.port).await?;
    let port = listener.local_addr()?.port();
    let url = format!("http://127.0.0.1:{port}");

    tokio::spawn(autosave(state.clone()));

    let app = router(state.clone());
    tokio::spawn(async move {
        if let Err(err) = axum::serve(listener, app).await {
            eprintln!("[latte] server stopped: {err}");
        }
    });

    let has_folders = !state.lib.read().await.folders.is_empty();
    if has_folders {
        api::spawn_scan(state.clone());
    }

    Ok(url)
}
