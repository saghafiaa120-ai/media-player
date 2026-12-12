//! Latte Music - a fast, local-first music player.
//!
//! The binary does two things:
//!   1. serves a small HTTP API + an embedded single-page UI on 127.0.0.1
//!   2. optionally opens a native WebView window (`--features desktop -- --app`)
//!
//! Run `lattemusic --help` for the command line flags.

mod api;
mod config;
mod model;
mod scan;
mod server;
mod state;
mod stream;

#[cfg(feature = "desktop")]
mod desktop;

use anyhow::Result;

fn main() -> Result<()> {
    let args = match config::Args::parse(std::env::args().skip(1))? {
        Some(args) => args,
        None => return Ok(()),
    };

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

    if !args.no_open {
        let _ = webbrowser::open(&url);
    }

    #[cfg(feature = "desktop")]
    if args.app {
        desktop::run_window(&url)?;
        return Ok(());
    }

    #[cfg(not(feature = "desktop"))]
    if args.app {
        eprintln!(
            "[latte] --app needs a build with `--features desktop`; using the browser instead"
        );
    }

    runtime.block_on(async {
        let _ = tokio::signal::ctrl_c().await;
    });
    println!("bye \u{1f44b}");
    Ok(())
}
