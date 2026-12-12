# ☕ Latte Music

<div dir="rtl" align="right">

**پخش‌کنندهٔ موسیقی محلی، سریع و سبک — نوشته‌شده با Rust + رابط وب**

یک فایل اجرایی تک‌فایلی: کتابخانهٔ موسیقی را ایندکس می‌کند، آهنگ‌ها را با پشتیبانی از Seek آنی استریم می‌کند و یک رابط کاربری قهوه‌ای/کرم و آرام را داخل خودش جای داده است.

</div>

<p align="center">
  <img alt="Rust" src="https://img.shields.io/badge/Rust-1.85%2B-b7410e?logo=rust&logoColor=white">
  <img alt="License" src="https://img.shields.io/badge/license-MIT-a9744f">
  <img alt="Platform" src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-c69a6e">
  <img alt="Size" src="https://img.shields.io/badge/binary-single%20exe-8d5c3c">
</p>

---

## ✨ Features

- **Fast by design** — Rust + `axum`, embedded UI (no asset folder), parallel tag scanning with `rayon`, incremental re-scans (unchanged files are skipped by size + mtime).
- **Instant seeking** — audio is streamed over HTTP with full `Range` support, so jumping around a 90-minute FLAC is immediate.
- **Reads real tags** — `lofty` extracts title, artist, album, album artist, genre, year, track/disc number, duration, bitrate, sample rate, bit depth, channels and embedded cover art.
- **Wide format support** — MP3, FLAC, M4A/ALAC, AAC, OGG, Opus, WAV, AIFF, WMA, APE, WavPack, DSF and more.
- **Library views** — songs, albums, artists, favorites, playlists, plus grid/list modes and instant search.
- **Full transport** — play/pause, next/prev, seek, volume, mute, shuffle, repeat the current song, playback speed (0.5×–2×).
- **Queue** — play next, add to queue, remove, clear, jump to any item.
- **Playlists** — create, rename, delete, add/remove tracks; stored as JSON.
- **10-band equalizer** — Web Audio biquad filters with presets (flat, warm, bass, vocal, rock, pop, jazz, electronic, classical, night).
- **Synced lyrics** — reads `.lrc` files next to the audio file and highlights the current line.
- **Live visualizer** — analyser-driven bars that follow the music.
- **Media keys** — Media Session API integration (Windows media overlay, keyboard media buttons).
- **Two themes** — *Latte* (light brown) and *Mocha* (dark roast).
- **Drag-free folder picker** — a built-in filesystem browser backed by the Rust API, so adding a library never needs typing a path.
- **Remembers everything** — volume, theme, EQ, sort order, last track and playback position.
- **Low memory footprint** — byte-budgeted artwork cache, server-side 180 px thumbnails, chunked list rendering (140 rows) and lazy image loading.

---

<div dir="rtl" align="right">

## 🚀 نصب و اجرا

### ۱) پیش‌نیاز

فقط [Rust](https://rustup.rs) را نصب کنید (نسخهٔ ۱.۸۸ یا بالاتر). در ویندوز، نصب‌کنندهٔ rustup ابزارهای لازم (MSVC) را هم نصب می‌کند.

بررسی نصب:

```bash
cargo --version
```

### ۲) اجرا در حالت توسعه

```bash
git clone https://github.com/saghafiaa120-ai/media-player.git
cd media-player
cargo run --release
```

مرورگر به‌طور خودکار روی `http://127.0.0.1:4765` باز می‌شود.

### ۳) ساخت فایل اجرایی ویندوز

```bash
cargo build --release
```

فایل خروجی:

```
target\release\lattemusic.exe
```

همین یک فایل کافی است؛ رابط کاربری داخل خودِ فایل اجرایی کامپایل شده است.

### ۴) ساخت اپ دسکتاپ (پنجرهٔ بومی، بدون مرورگر)

```bash
cargo run --release --features desktop -- --app
```

این حالت یک پنجرهٔ ویندوز واقعی با WebView2 باز می‌کند. (WebView2 روی ویندوز ۱۰/۱۱ به‌صورت پیش‌فرض نصب است.)

> ⚠️ برای این حالت به **تولچین MSVC** نیاز است:
> ```bash
> rustup toolchain install stable-x86_64-pc-windows-msvc
> rustup default stable-x86_64-pc-windows-msvc
> ```
> (نصب MSVC به Visual Studio Build Tools نیاز دارد.) با تولچین GNU مثل `stable-x86_64-pc-windows-gnu` حالت مرورگر را استفاده کنید؛ خودِ سرور و رابط کامل کار می‌کند.
>
> اولین بیلد این حالت چند دقیقه طول می‌کشد چون بایندینگ‌های WebView2 کامپایل می‌شوند.

### ۵) گزینه‌های خط فرمان

```bash
lattemusic --help
```

| سوییچ | کار |
| --- | --- |
| `-p, --port <PORT>` | پورت سرور (پیش‌فرض ۴۷۶۵) |
| `-f, --folder <DIR>` | افزودن پوشهٔ موسیقی در شروع (قابل تکرار) |
| `--no-open` | باز نکردن خودکار مرورگر |
| `--app` | اجرا در پنجرهٔ بومی (نیازمند build با `--features desktop`) |

مثال:

```bash
lattemusic "D:\Music" "E:\FLAC" --port 5000
```

---

## 🎧 نحوهٔ استفاده

1. **افزودن موسیقی** — از نوار کناری روی `+` کنار *Folders* بزنید، در پنجرهٔ مرورگر پوشهٔ موسیقی را انتخاب کنید و **Add this folder** را بزنید. اسکن خودکار شروع می‌شود و نوار پیشرفت بالای صفحه نشان داده می‌شود.
2. **پخش** — روی آهنگ دوبار کلیک کنید (یا دکمهٔ ▶ کنار شمارهٔ آهنگ). `Play all` کل لیست را پخش می‌کند و `Shuffle` با ترتیب تصادفی.
3. **جست‌وجو** — کادر بالای صفحه یا کلید `/`. روی نام خواننده یا آلبوم کلیک کنید تا فقط همان فیلتر شود.
4. **مرتب‌سازی** — روی سرستون‌های *Title / Artist / Album / Time* کلیک کنید؛ کلیک دوم جهت را برعکس می‌کند. منوی کنار جست‌وجو هم گزینه‌های بیشتری دارد.
5. **صف پخش** — کلیک راست روی آهنگ → `Play next` یا `Add to queue`. در پنل راست، تب *Queue* صف را نشان می‌دهد.
6. **پلی‌لیست** — `+` کنار *Playlists*، سپس کلیک راست روی آهنگ → `Add to playlist…`.
7. **علاقه‌مندی‌ها** — قلب کنار آهنگ در نوار پخش یا کلیک راست → `Add to favorites`.
8. **اکولایزر** — دکمهٔ EQ در نوار پخش؛ ۱۰ باند با پریست‌های آماده.
9. **متن آهنگ** — فایل `.lrc` هم‌نام را کنار فایل صوتی بگذارید؛ تب *Lyrics* آن را هم‌زمان با پخش هایلایت می‌کند.
10. **تم** — دکمهٔ پایین نوار کناری بین *Latte* (روشن) و *Mocha* (تیره) جابه‌جا می‌کند.

### میان‌برهای صفحه‌کلید

| کلید | کار |
| --- | --- |
| `Space` | پخش / توقف |
| `→` / `←` | ۵ ثانیه جلو / عقب |
| `Shift + →` / `←` | آهنگ بعد / قبل |
| `↑` / `↓` | صدا |
| `M` | بی‌صدا |
| `S` | پخش تصادفی |
| `R` | حالت تکرار |
| `F` | افزودن به علاقه‌مندی‌ها |
| `/` | جست‌وجو |
| `Q` | صف پخش |
| `E` | اکولایزر |
| `Esc` | بستن پنجره‌ها |

---

## 📁 محل ذخیرهٔ اطلاعات

فایل وضعیت (کتابخانه، پلی‌لیست‌ها، تنظیمات):

```
Windows:  %APPDATA%\LatteMusic\state.json
macOS:    ~/Library/Application Support/LatteMusic/state.json
Linux:    ~/.config/LatteMusic/state.json
```

این فایل فقط مسیرها و متادیتا را نگه می‌دارد؛ هیچ آهنگی کپی یا تغییر داده نمی‌شود.

</div>


<div dir="rtl" align="right">

## 🪶 مصرف رم (کم‌ترین حالت ممکن)

این پروژه برای کم‌ترین مصرف حافظه طراحی شده است:

| بخش | مصرف |
| --- | --- |
| سرور Rust (بدون کتابخانه) | حدود ۱۵ تا ۲۵ مگابایت |
| هر ۱۰٬۰۰۰ آهنگ ایندکس‌شده | حدود ۳ تا ۵ مگابایت (فقط متادیتا، بدون کاور) |
| کش کاورها | سقف سخت ۸ مگابایت برای بندانگشتی‌ها + ۲۴ مگابایت برای کاور بزرگ |
| لیست آهنگ‌ها در مرورگر | فقط ۱۴۰ ردیف در هر لحظه (بقیه با اسکرول ساخته می‌شود) |

کارهایی که برای کم‌کردن مصرف انجام شده:

- **بندانگشتی ۱۸۰ پیکسلی سمت سرور**: کاور ۳۰۰۰×۳۰۰۰ اگر خام به مرورگر برود، ۳۶ مگابایت رم می‌گیرد؛ سرور آن را به JPEG کوچک تبدیل می‌کند (چند کیلوبایت).
- **کش با سقف بایتی** (نه تعداد آیتم) و پاک‌سازی خودکار.
- **رندر تدریجی فهرست**: فقط ردیف‌های نزدیک به دید ساخته می‌شوند و تصاویر با `loading="lazy"` بارگذاری می‌شوند.
- **بدون دیتابیس و بدون watcher**: فایل `state.json` تنها منبع ذخیره‌سازی است.
- **ذخیره‌سازی بدون کپی**: هنگام نوشتن وضعیت، کتابخانه دوباره در رم کپی نمی‌شود.
- **دو ترد کاری** برای سرور (به‌جای چهار) و بیلد ریلیز با LTO و `strip`.

نکته: بخش اصلی مصرف رم مربوط به موتور مرورگر/WebView2 است (معمولاً ۱۰۰ تا ۱۵۰ مگابایت) که خارج از کنترل برنامه است. برای سبک‌ترین حالت، از مرورگر خودتان با حالت کم‌مصرف استفاده کنید.

</div>

---

## 🧱 Project structure

```
latte-music/
├── Cargo.toml
├── assets/                 # the whole front-end (embedded into the binary)
│   ├── index.html
│   ├── css/
│   │   ├── theme.css       # design tokens: latte + mocha palettes
│   │   └── app.css         # layout & components
│   └── js/
│       ├── api.js          # typed-ish fetch wrapper
│       ├── store.js        # state, selectors, settings persistence
│       ├── player.js       # audio engine, queue, EQ, visualizer
│       ├── lyrics.js       # LRC parser + synced view
│       ├── ui.js           # rendering & interactions
│       └── main.js         # bootstrap
└── src/
    ├── main.rs             # CLI, runtime, entry point
    ├── server.rs           # axum router + embedded assets
    ├── api.rs              # JSON endpoints
    ├── stream.rs           # range-request audio streaming
    ├── scan.rs             # folder walk + tag reading (lofty, rayon)
    ├── state.rs            # shared state, artwork cache
    ├── config.rs           # args, state file I/O
    └── desktop.rs          # optional native window (feature = "desktop")
```

### HTTP API (used by the UI, usable by anything else)

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/state` | full library snapshot |
| `POST` | `/api/scan` | start a re-scan |
| `GET` | `/api/scan/status` | scan progress |
| `POST` / `DELETE` | `/api/folders` | add / remove a music folder |
| `GET` | `/api/stream/{id}` | audio bytes (supports `Range`) |
| `GET` | `/api/art/{id}` | cover art |
| `GET` | `/api/lyrics/{id}` | `.lrc` contents |
| `POST` | `/api/favorite` | toggle favorite |
| `POST` | `/api/playlists` | create playlist |
| `PATCH` / `DELETE` | `/api/playlists/{id}` | rename / delete |
| `POST` | `/api/playlists/{id}/tracks` | add track |
| `PUT` | `/api/playlists/{id}/tracks` | reorder |
| `PUT` | `/api/settings` | persist settings |
| `POST` | `/api/reveal` | show file in Explorer/Finder |
| `GET` | `/api/fs?path=` | directory listing for the folder picker |

---

## 🗺 Roadmap

- [ ] Gapless playback / crossfade
- [ ] Global hotkeys in desktop mode
- [ ] ReplayGain / normalization
- [ ] Folder watching (`notify`)
- [ ] Cast / remote control over LAN
- [ ] SQLite index for 100k+ libraries

## ⚠️ Notes

- Playback uses the codecs of the WebView/browser engine. MP3, FLAC, WAV, OGG/Opus and AAC/M4A work everywhere; **WMA/APE/DSF** are indexed and listed but may not decode.
- The server binds to `127.0.0.1` only — it is not exposed to the network.

## 📄 License

MIT — see [LICENSE](LICENSE).
