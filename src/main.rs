//! Latte Music - a fast, local-first music player.
//!
//! The binary does two things:
//!   1. serves a small HTTP API + an embedded single-page UI on 127.0.0.1
//!   2. optionally opens a native WebView window (`--features desktop -- --app`)
//!
//! Run `lattemusic --help` for the command line flags.

#![cfg_attr(
    all(
        target_os = "windows",
        any(
            all(feature = "desktop", not(debug_assertions)),
            all(feature = "native-preview", not(feature = "desktop"))
        )
    ),
    windows_subsystem = "windows"
)]

mod api;
mod config;
#[cfg(windows)]
mod folder_picker;
mod model;
mod scan;
mod server;
mod state;
mod stream;

#[cfg(feature = "desktop")]
mod desktop;
#[cfg(all(windows, feature = "native-preview"))]
mod native;

use anyhow::Result;

fn main() -> Result<()> {
    let args = match config::Args::parse(std::env::args().skip(1))? {
        Some(args) => args,
        None => return Ok(()),
    };

    let launch_preview = cfg!(all(
        windows,
        feature = "native-preview",
        not(feature = "desktop")
    )) && !args.no_open
        && !args.app;
    if args.native || launch_preview {
        #[cfg(all(windows, feature = "native-preview"))]
        return native::run(&args.folders);
        #[cfg(not(all(windows, feature = "native-preview")))]
        anyhow::bail!("--native requires Windows and --features native-preview");
    }

    // Two worker threads are plenty for a localhost HTTP server and keep the
    // resident set small; heavy tag parsing runs on the blocking pool instead.
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .worker_threads(2)
        .max_blocking_threads(8)
        .build()?;

    let url = runtime.block_on(server::start(args.clone()))?;

    println!();
    println!("  \u{2615}  Latte Music {}", env!("CARGO_PKG_VERSION"));
    println!("     listening on  {url}");
    println!("     state file    {}", config::state_path().display());
    println!();

    #[cfg(feature = "desktop")]
    if args.app || (cfg!(target_os = "windows") && !args.no_open) {
        return desktop::run_window(&url);
    }

    #[cfg(not(feature = "desktop"))]
    if args.app {
        eprintln!(
            "[latte] --app needs a build with `--features desktop`; using the browser instead"
        );
    }

    if !args.no_open {
        let _ = webbrowser::open(&url);
    }

    runtime.block_on(async {
        let _ = tokio::signal::ctrl_c().await;
    });
    println!("bye \u{1f44b}");
    Ok(())
}
