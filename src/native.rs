use crate::config::{self, Library};
use crate::model::{Playlist, now_ms};
use anyhow::{Context, Result, ensure};
use std::cell::RefCell;
use std::path::PathBuf;
use std::ptr::null_mut;
use windows::Win32::Media::MediaFoundation::{
    IMFPMediaPlayer, MFP_MEDIAPLAYER_STATE_PLAYING, MFP_OPTION_NONE, MFPCreateMediaPlayer,
};
use windows::Win32::System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx, CoUninitialize};
use windows::core::PCWSTR;
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::Graphics::Gdi::{DEFAULT_GUI_FONT, GetStockObject};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::WindowsAndMessaging::*;

const SONGS: usize = 100;
const PLAYLISTS: usize = 101;
const PLAYLIST_SONGS: usize = 102;
const NAME: usize = 103;
const CREATE: usize = 104;
const ADD: usize = 105;
const PLAY_SONG: usize = 106;
const PLAY_PLAYLIST_SONG: usize = 107;
const PAUSE: usize = 108;
const STATUS: usize = 109;

thread_local! {
    static APP: RefCell<Option<Preview>> = const { RefCell::new(None) };
}

struct Preview {
    library: Library,
    playlist_path: PathBuf,
    player: Option<IMFPMediaPlayer>,
    current_title: String,
}

impl Preview {
    fn load(folders: &[String]) -> Result<Self> {
        let path = config::state_path();
        let mut library = config::load_library(&path);
        if !folders.is_empty() {
            library.tracks =
                crate::scan::scan_folders(folders, &Default::default(), &Default::default());
            library.reindex();
        }
        let playlist_path = path.with_file_name("native-playlists.json");
        match std::fs::read_to_string(&playlist_path) {
            Ok(raw) => {
                library.playlists =
                    serde_json::from_str(&raw).context("Reading native playlists")?
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error).context("Reading native playlists"),
        }
        Ok(Self {
            library,
            playlist_path,
            player: None,
            current_title: String::new(),
        })
    }

    fn save_playlists(&mut self, playlists: Vec<Playlist>) -> Result<()> {
        config::write_state(&self.playlist_path, &serde_json::to_string(&playlists)?)?;
        self.library.playlists = playlists;
        Ok(())
    }

    fn play(&mut self, index: usize) -> Result<String> {
        let track = &self.library.tracks[index];
        let path = wide(&track.path);
        let mut player = None;
        // Media Foundation opens the local file and owns the decoder and audio output.
        unsafe {
            MFPCreateMediaPlayer(
                PCWSTR(path.as_ptr()),
                true,
                MFP_OPTION_NONE,
                None,
                None,
                Some(&mut player),
            )
            .context("Windows could not play this file")?;
        }
        let player = player.context("No Windows audio player was returned")?;
        self.stop();
        self.player = Some(player);
        self.current_title = track_label(&self.library.tracks[index]).to_owned();
        Ok(format!("Playing {}", self.current_title))
    }

    fn stop(&mut self) {
        if let Some(player) = self.player.take() {
            let _ = unsafe { player.Shutdown() };
        }
    }

    fn command(&mut self, window: HWND, id: usize, notification: u32) -> Result<()> {
        let list = child(window, PLAYLISTS);
        let result = match id {
            PLAYLISTS if notification == CBN_SELCHANGE => {
                self.render_playlist(window);
                return Ok(());
            }
            CREATE => {
                let name = window_text(child(window, NAME));
                let name = name.trim();
                ensure!(!name.is_empty(), "Enter a playlist name");
                let mut playlists = self.library.playlists.clone();
                let mut created_at = now_ms();
                while playlists
                    .iter()
                    .any(|p| p.id == format!("native-{created_at}"))
                {
                    created_at += 1;
                }
                playlists.push(Playlist {
                    id: format!("native-{created_at}"),
                    name: name.to_owned(),
                    tracks: Vec::new(),
                    created_at,
                });
                let index = playlists.len() - 1;
                self.save_playlists(playlists)?;
                add_string(list, CB_ADDSTRING, name);
                send(list, CB_SETCURSEL, index, 0);
                set_text(child(window, NAME), "");
                self.render_playlist(window);
                "Playlist created".to_owned()
            }
            ADD => {
                let song =
                    selection(child(window, SONGS), LB_GETCURSEL).context("Select a song first")?;
                let playlist =
                    selection(list, CB_GETCURSEL).context("Select or create a playlist first")?;
                let mut playlists = self.library.playlists.clone();
                playlists[playlist]
                    .tracks
                    .push(self.library.tracks[song].id.clone());
                self.save_playlists(playlists)?;
                self.render_playlist(window);
                "Song added to playlist".to_owned()
            }
            PLAY_SONG | SONGS if id == PLAY_SONG || notification == LBN_DBLCLK => self.play(
                selection(child(window, SONGS), LB_GETCURSEL).context("Select a song first")?,
            )?,
            PLAY_PLAYLIST_SONG | PLAYLIST_SONGS
                if id == PLAY_PLAYLIST_SONG || notification == LBN_DBLCLK =>
            {
                let item = selection(child(window, PLAYLIST_SONGS), LB_GETCURSEL)
                    .context("Select a playlist song")?;
                let index = send(child(window, PLAYLIST_SONGS), LB_GETITEMDATA, item, 0);
                self.play(usize::try_from(index).context("Song is unavailable")?)?
            }
            PAUSE => {
                let player = self.player.as_ref().context("Play a song first")?;
                unsafe {
                    if player.GetState()? == MFP_MEDIAPLAYER_STATE_PLAYING {
                        player.Pause()?;
                        format!("Paused {}", self.current_title)
                    } else {
                        player.Play()?;
                        format!("Playing {}", self.current_title)
                    }
                }
            }
            _ => return Ok(()),
        };
        set_text(child(window, STATUS), &result);
        Ok(())
    }

    fn render_playlist(&self, window: HWND) {
        let songs = child(window, PLAYLIST_SONGS);
        send(songs, LB_RESETCONTENT, 0, 0);
        let Some(index) = selection(child(window, PLAYLISTS), CB_GETCURSEL) else {
            return;
        };
        for id in &self.library.playlists[index].tracks {
            if let Some(&index) = self.library.index.get(id) {
                let item = add_string(
                    songs,
                    LB_ADDSTRING,
                    track_label(&self.library.tracks[index]),
                );
                if let Ok(item) = usize::try_from(item) {
                    send(songs, LB_SETITEMDATA, item, index as LPARAM);
                }
            }
        }
    }
}

fn track_label(track: &crate::model::Track) -> &str {
    if track.title.trim().is_empty() {
        &track.file_name
    } else {
        &track.title
    }
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16()
        .filter(|unit| *unit != 0)
        .chain([0])
        .collect()
}

fn send(window: HWND, message: u32, param: usize, value: LPARAM) -> LRESULT {
    unsafe { SendMessageW(window, message, param, value) }
}

fn child(parent: HWND, id: usize) -> HWND {
    unsafe { GetDlgItem(parent, id as i32) }
}

fn selection(window: HWND, message: u32) -> Option<usize> {
    send(window, message, 0, 0).try_into().ok()
}

fn add_string(window: HWND, message: u32, text: &str) -> LRESULT {
    send(window, message, 0, wide(text).as_ptr() as LPARAM)
}

fn set_text(window: HWND, text: &str) {
    unsafe {
        SetWindowTextW(window, wide(text).as_ptr());
    }
}

fn window_text(window: HWND) -> String {
    let mut buffer = vec![0; unsafe { GetWindowTextLengthW(window) } as usize + 1];
    let length = unsafe { GetWindowTextW(window, buffer.as_mut_ptr(), buffer.len() as i32) };
    String::from_utf16_lossy(&buffer[..length as usize])
}

fn control(
    parent: HWND,
    id: usize,
    class: &str,
    text: &str,
    style: u32,
    geometry: [i32; 4],
) -> HWND {
    let [x, y, width, height] = geometry;
    let handle = unsafe {
        CreateWindowExW(
            0,
            wide(class).as_ptr(),
            wide(text).as_ptr(),
            WS_CHILD | WS_VISIBLE | style,
            x,
            y,
            width,
            height,
            parent,
            id as HMENU,
            GetModuleHandleW(std::ptr::null()),
            null_mut(),
        )
    };
    send(
        handle,
        WM_SETFONT,
        unsafe { GetStockObject(DEFAULT_GUI_FONT) } as usize,
        1,
    );
    handle
}

unsafe extern "system" fn window_proc(
    window: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match message {
        WM_CREATE => {
            let list_style = WS_BORDER | WS_VSCROLL | WS_TABSTOP | LBS_NOTIFY as u32;
            control(window, 0, "STATIC", "Music library", 0, [16, 17, 345, 21]);
            let songs = control(window, SONGS, "LISTBOX", "", list_style, [16, 45, 350, 280]);
            control(window, 0, "STATIC", "Playlists", 0, [384, 17, 345, 21]);
            let playlists = control(
                window,
                PLAYLISTS,
                "COMBOBOX",
                "",
                WS_TABSTOP | WS_VSCROLL | CBS_DROPDOWNLIST as u32,
                [384, 42, 350, 210],
            );
            control(
                window,
                PLAYLIST_SONGS,
                "LISTBOX",
                "",
                list_style,
                [384, 77, 350, 248],
            );
            control(
                window,
                NAME,
                "EDIT",
                "",
                WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL as u32,
                [384, 367, 214, 29],
            );
            control(
                window,
                CREATE,
                "BUTTON",
                "New playlist",
                WS_TABSTOP,
                [606, 367, 128, 29],
            );
            control(
                window,
                ADD,
                "BUTTON",
                "Add to playlist",
                WS_TABSTOP,
                [130, 329, 132, 29],
            );
            control(
                window,
                PLAY_SONG,
                "BUTTON",
                "Play song",
                WS_TABSTOP,
                [16, 329, 106, 29],
            );
            control(
                window,
                PLAY_PLAYLIST_SONG,
                "BUTTON",
                "Play playlist song",
                WS_TABSTOP,
                [384, 329, 151, 29],
            );
            control(
                window,
                PAUSE,
                "BUTTON",
                "Pause / resume",
                WS_TABSTOP,
                [16, 367, 145, 29],
            );
            control(
                window,
                STATUS,
                "STATIC",
                "Select a song to play",
                0,
                [16, 412, 718, 27],
            );
            APP.with(|cell| {
                let app = cell.borrow();
                if let Some(app) = app.as_ref() {
                    for t in &app.library.tracks {
                        add_string(songs, LB_ADDSTRING, track_label(t));
                    }
                    for p in &app.library.playlists {
                        add_string(playlists, CB_ADDSTRING, &p.name);
                    }
                    if !app.library.playlists.is_empty() {
                        send(playlists, CB_SETCURSEL, 0, 0);
                        app.render_playlist(window);
                    }
                }
            });
            0
        }
        WM_COMMAND => {
            APP.with(|cell| {
                if let Ok(mut app) = cell.try_borrow_mut() {
                    if let Some(app) = app.as_mut() {
                        let id = wparam & 0xffff;
                        let notification = ((wparam >> 16) & 0xffff) as u32;
                        if let Err(error) = app.command(window, id, notification) {
                            set_text(child(window, STATUS), &format!("{error:#}"));
                        }
                    }
                }
            });
            0
        }
        WM_DESTROY => {
            APP.with(|cell| {
                if let Some(mut app) = cell.take() {
                    app.stop();
                }
            });
            unsafe { PostQuitMessage(0) };
            0
        }
        _ => unsafe { DefWindowProcW(window, message, wparam, lparam) },
    }
}

pub fn run(folders: &[String]) -> Result<()> {
    let preview = Preview::load(folders)?;
    unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()? };
    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe { CoUninitialize() };
        }
    }
    let _apartment = Apartment;
    let class_name = wide("LatteMusicNativePreview");
    let instance = unsafe { GetModuleHandleW(std::ptr::null()) };
    let class = WNDCLASSW {
        lpfnWndProc: Some(window_proc),
        hInstance: instance,
        lpszClassName: class_name.as_ptr(),
        hCursor: unsafe { LoadCursorW(null_mut(), IDC_ARROW) },
        hbrBackground: 16usize as _,
        ..Default::default()
    };
    ensure!(
        unsafe { RegisterClassW(&class) } != 0,
        "Could not register the native window"
    );
    APP.with(|cell| cell.replace(Some(preview)));
    let window = unsafe {
        CreateWindowExW(
            0,
            class_name.as_ptr(),
            wide("Latte Music - Native Preview").as_ptr(),
            WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX | WS_VISIBLE,
            CW_USEDEFAULT,
            CW_USEDEFAULT,
            770,
            500,
            null_mut(),
            null_mut(),
            instance,
            null_mut(),
        )
    };
    ensure!(!window.is_null(), "Could not create the native window");
    let mut msg = MSG::default();
    loop {
        match unsafe { GetMessageW(&mut msg, null_mut(), 0, 0) } {
            -1 => anyhow::bail!("Windows message loop failed"),
            0 => break,
            _ => unsafe {
                if IsDialogMessageW(window, &msg) == 0 {
                    TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
            },
        }
    }
    Ok(())
}
