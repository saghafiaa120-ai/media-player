//! Audio streaming with HTTP range support.
//!
//! Range support is what makes instant seeking possible: the browser asks for
//! the bytes around the new position instead of re-downloading the file.

use axum::body::Body;
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use tokio::io::{AsyncReadExt, AsyncSeekExt, SeekFrom};
use tokio_util::io::ReaderStream;

pub fn mime_for(ext: &str) -> &'static str {
    match ext.to_ascii_lowercase().as_str() {
        "mp3" | "mp2" => "audio/mpeg",
        "flac" => "audio/flac",
        "m4a" | "m4b" | "mp4" | "alac" => "audio/mp4",
        "aac" => "audio/aac",
        "ogg" | "oga" | "opus" | "spx" => "audio/ogg",
        "wav" | "wave" => "audio/wav",
        "wma" => "audio/x-ms-wma",
        "aiff" | "aif" | "aifc" => "audio/aiff",
        "ape" => "audio/x-ape",
        "wv" => "audio/x-wavpack",
        "mka" => "audio/x-matroska",
        "amr" => "audio/amr",
        "au" => "audio/basic",
        "caf" => "audio/x-caf",
        _ => "application/octet-stream",
    }
}

struct RangeSpec {
    start: u64,
    end: u64,
}

/// Parses a single `bytes=` range. Returns `None` for "no/unsupported range",
/// and `Some(Err(()))` for a syntactically valid but unsatisfiable range.
fn parse_range(headers: &HeaderMap, len: u64) -> Option<Result<RangeSpec, ()>> {
    let raw = headers.get(header::RANGE)?.to_str().ok()?;
    let spec = raw.strip_prefix("bytes=")?;
    let first = spec.split(',').next()?.trim();
    let (a, b) = first.split_once('-')?;

    if a.is_empty() {
        // Suffix range: last N bytes.
        let n: u64 = b.trim().parse().ok()?;
        if n == 0 {
            return Some(Err(()));
        }
        let start = len.saturating_sub(n);
        return Some(Ok(RangeSpec {
            start,
            end: len.saturating_sub(1),
        }));
    }

    let start: u64 = a.trim().parse().ok()?;
    if start >= len {
        return Some(Err(()));
    }
    let end = if b.trim().is_empty() {
        len - 1
    } else {
        b.trim().parse::<u64>().ok()?.min(len - 1)
    };
    if end < start {
        return Some(Err(()));
    }
    Some(Ok(RangeSpec { start, end }))
}

pub async fn serve_file(path: &str, ext: &str, headers: &HeaderMap) -> Response {
    let mut file = match tokio::fs::File::open(path).await {
        Ok(f) => f,
        Err(err) => {
            return (StatusCode::NOT_FOUND, format!("cannot open file: {err}")).into_response();
        }
    };

    let len = match file.metadata().await {
        Ok(m) => m.len(),
        Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    };

    let content_type = HeaderValue::from_static(mime_for(ext));

    match parse_range(headers, len) {
        Some(Err(())) => Response::builder()
            .status(StatusCode::RANGE_NOT_SATISFIABLE)
            .header(header::CONTENT_RANGE, format!("bytes */{len}"))
            .body(Body::empty())
            .unwrap_or_else(|_| StatusCode::RANGE_NOT_SATISFIABLE.into_response()),

        Some(Ok(range)) => {
            let count = range.end - range.start + 1;
            if file.seek(SeekFrom::Start(range.start)).await.is_err() {
                return StatusCode::INTERNAL_SERVER_ERROR.into_response();
            }
            let stream = ReaderStream::with_capacity(file.take(count), 64 * 1024);
            Response::builder()
                .status(StatusCode::PARTIAL_CONTENT)
                .header(header::CONTENT_TYPE, content_type)
                .header(header::ACCEPT_RANGES, "bytes")
                .header(header::CONTENT_LENGTH, count)
                .header(
                    header::CONTENT_RANGE,
                    format!("bytes {}-{}/{}", range.start, range.end, len),
                )
                .header(header::CACHE_CONTROL, "no-store")
                .body(Body::from_stream(stream))
                .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
        }

        None => {
            let stream = ReaderStream::with_capacity(file, 64 * 1024);
            Response::builder()
                .status(StatusCode::OK)
                .header(header::CONTENT_TYPE, content_type)
                .header(header::ACCEPT_RANGES, "bytes")
                .header(header::CONTENT_LENGTH, len)
                .header(header::CACHE_CONTROL, "no-store")
                .body(Body::from_stream(stream))
                .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
        }
    }
}
