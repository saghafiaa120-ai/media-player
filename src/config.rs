//! Command line arguments, on-disk locations and state (de)serialisation.

use crate::model::{Playlist, Settings, Track};
use anyhow::{Context, Result};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

pub const APP_NAME: &str = "Latte Music";
pub const DEFAULT_PORT: u16 = 4765;

#[derive(Debug, Clone)]
pub struct Args {
    pub port: u16,
    pub no_open: bool,
    pub app: bool,
    pub native: bool,
    pub folders: Vec<String>,
}

impl Default for Args {
    fn default() -> Self {
        Self {
            port: DEFAULT_PORT,
            no_open: false,
            app: false,
            native: false,
            folders: Vec::new(),
        }
    }
}

impl Args {
    pub fn parse<I: IntoIterator<Item = String>>(iter: I) -> Result<Option<Self>> {
        let mut args = Args::default();
        let mut it = iter.into_iter();
        while let Some(arg) = it.next() {
            match arg.as_str() {
                "--port" | "-p" => {
                    let v = it.next().context("--port needs a value")?;
                    args.port = v.parse().context("invalid port")?;
                }
                "--no-open" => args.no_open = true,
                "--app" => args.app = true,
                "--folder" | "-f" => {
                    let v = it.next().context("--folder needs a path")?;
                    args.folders.push(v);
                }
                "--native" => args.native = true,
                "--help" | "-h" => {
                    print_help();
                    return Ok(None);
                }
                "--version" | "-V" => {
                    println!("{} {}", APP_NAME, env!("CARGO_PKG_VERSION"));
                    return Ok(None);
                }
                other => {
                    // Treat a bare argument as a folder: `lattemusic "D:\Music"`
                    if !other.starts_with('-') {
                        args.folders.push(other.to_string());
                    }
                }
            }
        }
        Ok(Some(args))
    }
}

pub fn print_help() {
    println!(
        "{name} {version} - local music player\n\n\
         USAGE:\n    lattemusic [OPTIONS] [FOLDER]...\n\n\
         OPTIONS:\n\
         \x20   -p, --port <PORT>   HTTP port to listen on (default {port})\n\
         \x20   -f, --folder <DIR>  Music folder to add on startup (repeatable)\n\
         \x20       --no-open       Do not launch the browser automatically\n\
         \x20       --app           Open a native window (requires --features desktop)\n\
         \x20   -h, --help          Show this help\n\
         \x20   -V, --version       Show version\n",
        name = APP_NAME,
        version = env!("CARGO_PKG_VERSION"),
        port = DEFAULT_PORT
    );
}

/// Where the state file lives. On Windows: %APPDATA%\LatteMusic\state.json
pub fn state_path() -> PathBuf {
    dirs::config_dir()
        .or_else(dirs::data_dir)
        .unwrap_or_else(|| PathBuf::from("."))
        .join("LatteMusic")
        .join("state.json")
}

pub fn normalize_folder(path: &Path) -> String {
    let canonical = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    let text = canonical.to_string_lossy();
    #[cfg(windows)]
    if let Some(rest) = text.strip_prefix(r"\\?\") {
        if let Some(share) = rest.strip_prefix(r"UNC\") {
            return format!(r"\\{share}");
        }
        if rest.as_bytes().get(1) == Some(&b':') {
            return rest.to_owned();
        }
    }
    text.into_owned()
}

/// Runtime library: persisted fields plus an in-memory id -> index map.
#[derive(Debug, Default, Clone, serde::Serialize, serde::Deserialize)]
pub struct Library {
    #[serde(default)]
    pub folders: Vec<String>,
    #[serde(default)]
    pub tracks: Vec<Track>,
    #[serde(skip)]
    pub index: HashMap<String, usize>,
    #[serde(default)]
    pub playlists: Vec<Playlist>,
    #[serde(default)]
    pub favorites: Vec<String>,
    #[serde(default)]
    pub settings: Settings,
}

impl Library {
    pub fn reindex(&mut self) {
        self.index.clear();
        self.index.reserve(self.tracks.len());
        for (i, t) in self.tracks.iter().enumerate() {
            self.index.insert(t.id.clone(), i);
        }
    }

    pub fn track(&self, id: &str) -> Option<&Track> {
        self.index.get(id).and_then(|i| self.tracks.get(*i))
    }
}

pub fn load_library(path: &Path) -> Library {
    match std::fs::read_to_string(path) {
        Ok(text) => match serde_json::from_str::<Library>(&text) {
            Ok(mut lib) => {
                lib.reindex();
                lib
            }
            Err(err) => {
                eprintln!("[latte] state file is unreadable ({err}); starting fresh");
                Library::default()
            }
        },
        Err(_) => Library::default(),
    }
}

/// Atomic-ish write: dump to a temp file then rename over the target.
pub fn write_state(path: &Path, json: &str) -> Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).ok();
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, json).with_context(|| format!("writing {}", tmp.display()))?;
    std::fs::rename(&tmp, path).with_context(|| format!("replacing {}", path.display()))?;
    Ok(())
}
