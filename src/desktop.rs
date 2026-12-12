//! Optional native window (Windows/macOS/Linux) built on `wry` + `tao`.
//!
//! Enabled with the `desktop` feature. The HTTP server keeps running on a
//! background tokio runtime; the window simply points at `http://127.0.0.1:PORT`.
//!
//!     cargo run --release --features desktop -- --app

use anyhow::Result;
use tao::dpi::LogicalSize;
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoop};
use tao::window::{Icon, WindowBuilder};
use wry::{WebContext, WebViewBuilder};

pub fn run_window(url: &str) -> Result<()> {
    let event_loop = EventLoop::new();
    let logo = image::load_from_memory(include_bytes!("../assets/latte-logo.png"))?.into_rgba8();
    let (width, height) = logo.dimensions();
    let icon = Icon::from_rgba(logo.into_raw(), width, height)?;
    let window = WindowBuilder::new()
        .with_title("Latte Music")
        .with_inner_size(LogicalSize::new(1280.0, 840.0))
        .with_min_inner_size(LogicalSize::new(880.0, 560.0))
        .with_window_icon(Some(icon.clone()));

    #[cfg(target_os = "windows")]
    let window = {
        use tao::platform::windows::WindowBuilderExtWindows;
        window.with_taskbar_icon(Some(icon))
    };
    let window = window.build(&event_loop)?;
    let data_dir = dirs::data_local_dir().map(|dir| dir.join("LatteMusic").join("WebView"));
    let mut web_context = WebContext::new(data_dir);
    let _webview = WebViewBuilder::new_with_web_context(&mut web_context)
        .with_url(url)
        .with_devtools(cfg!(debug_assertions))
        .with_background_color((244, 236, 225, 255))
        .build(&window)?;

    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
        if let Event::WindowEvent {
            event: WindowEvent::CloseRequested,
            ..
        } = event
        {
            *control_flow = ControlFlow::Exit;
        }
    })
}
