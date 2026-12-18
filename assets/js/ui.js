/**
 * All DOM rendering and interaction: sidebar, views, rows, now-playing panel,
 * context menu, dialogs and keyboard shortcuts.
 */

import { api } from "./api.js";
import { LyricsView } from "./lyrics.js";
import { EQ_FREQS, EQ_PRESETS } from "./player.js";
import {
  activePlaylist,
  albumOf,
  applyTheme,
  artistOf,
  fmtBytes,
  fmtLongDuration,
  fmtTime,
  groups,
  hydrate,
  isFavorite,
  qualityOf,
  saveSettings,
  store,
  totalDuration,
  track,
  visibleTracks,
} from "./store.js";

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
const icon = (name, cls = "i") => `<svg class="${cls}"><use href="#i-${name}"/></svg>`;
const num = (n) => Number(n || 0).toLocaleString();
const baseName = (p) => String(p || "").split(/[\\/]/).filter(Boolean).pop() || p;

const el = {};
let player = null;
let lyrics = null;

const ui = {
  list: [],
  rowStart: -1,
  rowEnd: -1,
  tab: "queue",
  selectedId: null,
  lastScanRunning: false,
};

/* ══════════════════════════════════════════════════════════════════════════
   boot
   ══════════════════════════════════════════════════════════════════════════ */

export function initUI(playerInstance) {
  player = playerInstance;
  lyrics = new LyricsView($("#tabBody"));
  lyrics.onSeek = (t) => player.seekTo(t);

  Object.assign(el, {
    app: $("#app"),
    content: $("#content"),
    page: $("#page"),
    search: $("#search"),
    nav: $("#nav"),
    playlistList: $("#playlistList"),
    folderList: $("#folderList"),
    countSongs: $("#countSongs"),
    countAlbums: $("#countAlbums"),
    countArtists: $("#countArtists"),
    countFav: $("#countFav"),
    scanbar: $("#scanbar"),
    scanFill: $("#scanFill"),
    scanText: $("#scanText"),
    sortSelect: $("#sortSelect"),
    viewToggle: $("#viewToggle"),
    nowPanel: $("#nowPanel"),
    npArt: $("#npArt"),
    npTitle: $("#npTitle"),
    npArtist: $("#npArtist"),
    npTags: $("#npTags"),
    nowArt: $("#nowArt"),
    artGlow: $("#artGlow"),
    tabBody: $("#tabBody"),
    nowTabs: $("#nowTabs"),
    pArt: $("#pArt"),
    pTitle: $("#pTitle"),
    pArtist: $("#pArtist"),
    btnFav: $("#btnFav"),
    btnPlay: $("#btnPlay"),
    btnShuffle: $("#btnShuffle"),
    btnRepeat: $("#btnRepeat"),
    btnMute: $("#btnMute"),
    btnRate: $("#btnRate"),
    seek: $("#seek"),
    seekFill: $("#seekFill"),
    seekBuf: $("#seekBuf"),
    seekKnob: $("#seekKnob"),
    tCur: $("#tCur"),
    tDur: $("#tDur"),
    vol: $("#vol"),
    volFill: $("#volFill"),
    ctx: $("#ctxMenu"),
    modalRoot: $("#modalRoot"),
    toasts: $("#toasts"),
    eqPanel: $("#eqPanel"),
    eqBands: $("#eqBands"),
    eqPresets: $("#eqPresets"),
    eqEnable: $("#eqEnable"),
    btnEq: $("#btnEq"),
    viz: $("#viz"),
    appVersion: $("#appVersion"),
    btnSortDir: $("#btnSortDir"),
  });

  buildEq();
  bindEvents();
  syncSettingsUI();
  renderAll();
  return { refresh: renderAll };
}

/* ══════════════════════════════════════════════════════════════════════════
   rendering
   ══════════════════════════════════════════════════════════════════════════ */

export function renderAll() {
  el.appVersion.textContent = store.version ? `v${store.version}` : "";
  el.countSongs.textContent = num(store.tracks.length);
  el.countFav.textContent = num(store.favorites.size);
  const albums = groups("album");
  const artists = groups("artist");
  el.countAlbums.textContent = num(albums.length);
  el.countArtists.textContent = num(artists.length);

  renderSidebar();
  renderView();
  renderNowPlaying(player?.current || null);
  renderTransport();
  renderQueue();
}

function renderSidebar() {
  el.nav.querySelectorAll(".nav-item").forEach((b) => {
    b.classList.toggle("is-active", b.dataset.view === store.view);
  });

  el.playlistList.innerHTML =
    store.playlists
      .map(
        (p) => `
        <button class="side-row ${store.view === "playlist" && store.playlistId === p.id ? "is-active" : ""}" data-playlist="${esc(p.id)}">
          ${icon("list")}
          <span class="label">${esc(p.name || "Playlist")}</span>
          <span class="sub">${p.tracks.length}</span>
        </button>`,
      )
      .join("");

  el.folderList.innerHTML =
    store.folders
      .map(
        (f) => `
        <div class="side-row" data-folder="${esc(f)}" title="${esc(f)}">
          ${icon("folder")}
          <span class="label">${esc(baseName(f))}</span>
          <button class="icon-btn sm row-x" data-remove-folder="${esc(f)}" title="Remove folder">${icon("x")}</button>
        </div>`,
      )
      .join("") || `<div class="side-empty">No folders yet</div>`;
}

function pageHead(title, sub, actions = "") {
  return `
    <div class="page-head">
      <div>
        <div class="page-title">${esc(title)}</div>
        <div class="page-sub">${sub}</div>
      </div>
      <div class="page-actions">${actions}</div>
    </div>`;
}

function tableHead() {
  const arrow = (k) =>
    store.sortKey === k ? `<span>${store.sortDir === "asc" ? "↑" : "↓"}</span>` : "";
  const cls = (k) => (store.sortKey === k ? "sorted" : "");
  return `
    <div class="table-head">
      <div>#</div>
      <button data-sort="title" class="${cls("title")}">Title ${arrow("title")}</button>
      <button data-sort="artist" class="th-artist ${cls("artist")}">Artist ${arrow("artist")}</button>
      <button data-sort="album" class="th-album ${cls("album")}">Album ${arrow("album")}</button>
      <div class="th-fmt">Format</div>
      <button data-sort="duration" class="th-right ${cls("duration")}">Time ${arrow("duration")}</button>
      <div></div>
    </div>`;
}

function renderView() {
  const view = store.view;

  if (view === "albums" || view === "artists") return renderCards(view === "albums" ? "album" : "artist");
  if (view === "collection") return renderCollection();
  return renderTracksView();
}

function renderTracksView() {
  const list = visibleTracks();
  ui.list = list;
  const playingId = player?.current?.id;

  let title = "All songs";
  let actions = "";
  let sub = `${num(list.length)} tracks · ${fmtLongDuration(totalDuration(list))}`;

  if (store.view === "favorites") {
    title = "Favorites";
    sub = `${num(list.length)} liked · ${fmtLongDuration(totalDuration(list))}`;
  } else if (store.view === "playlist") {
    const pl = activePlaylist();
    title = pl?.name || "Playlist";
    sub = `${num(list.length)} tracks · ${fmtLongDuration(totalDuration(list))}`;
    actions = `
      <button class="icon-btn" data-act="rename-playlist" title="Rename">${icon("edit")}</button>
      <button class="icon-btn" data-act="delete-playlist" title="Delete">${icon("trash")}</button>`;
  }

  if (store.query.trim()) {
    sub = `${num(list.length)} result${list.length === 1 ? "" : "s"} for “${esc(store.query.trim())}”`;
  }

  actions =
    `<button class="primary-btn" data-act="play-all">${icon("play")}Play all</button>` +
    `<button class="btn" data-act="shuffle-all">${icon("shuffle")}Shuffle</button>` +
    actions;

  el.page.innerHTML =
    pageHead(title, sub, actions) +
    (store.viewMode === "grid" ? "" : tableHead()) +
    `<div id="rows"></div>`;

  if (store.viewMode === "grid") renderTrackGrid(list);
  else paintRows(true);

  if (!list.length) {
    const emptyLib = store.tracks.length === 0;
    el.page.insertAdjacentHTML(
      "beforeend",
      `<div class="empty">
        <div class="empty-art">${icon(emptyLib ? "music" : "search")}</div>
        <h2>${emptyLib ? "Your library is empty" : "Nothing here"}</h2>
        <p>${
          store.query.trim()
            ? "No track matches your search."
            : store.view === "playlist"
              ? "Open a song’s menu and choose Add to playlist to add it here."
              : store.view === "favorites"
              ? "Hit the heart on a song to keep it here."
              : "Point Latte Music at a folder full of audio files — MP3, FLAC, M4A, OGG, WAV and friends."
        }</p>
        ${emptyLib ? `<button class="primary-btn" data-act="add-folder">${icon("folder")}Add a music folder</button>` : ""}
      </div>`,
    );
  }
  markPlaying(playingId);
}

function renderTrackGrid(list) {
  const cards = list
    .slice(0, 600)
    .map(
      (t) => `
      <div class="card" data-id="${t.id}" data-grid="1">
        <div class="card-art">
          ${
            t.has_art
              ? `<img src="${api.artUrl(t.id, "thumb")}" loading="lazy" decoding="async" alt="" onerror="this.style.visibility='hidden'">`
              : `<div class="ph">${icon("music")}</div>`
          }
          <button type="button" class="play-fab" data-track-control aria-label="Play">${icon("play")}</button>
        </div>
        <div class="card-title">${esc(t.title || t.file_name)}</div>
        <div class="card-sub">${esc(artistOf(t))}</div>
      </div>`,
    )
    .join("");
  el.page.insertAdjacentHTML("beforeend", `<div class="cards">${cards}</div>`);
}

function renderCards(kind) {
  const list = groups(kind);
  const q = store.query.trim().toLowerCase();
  const filtered = q ? list.filter((g) => g.title.toLowerCase().includes(q)) : list;
  ui.list = filtered.flatMap((group) => group.ids.map(track).filter(Boolean));

  el.page.innerHTML =
    pageHead(
      kind === "album" ? "Albums" : "Artists",
      `${num(filtered.length)} ${kind}${filtered.length === 1 ? "" : "s"}`,
      `<button class="primary-btn" data-act="shuffle-all">${icon("shuffle")}Shuffle all</button>`,
    ) +
    `<div class="cards">${filtered
      .map(
        (g, i) => `
        <div class="card ${kind === "artist" ? "is-round" : ""}" data-group="${i}">
          <div class="card-art">
            ${
              g.artId
                ? `<img src="${api.artUrl(g.artId, "thumb")}" loading="lazy" decoding="async" alt="" onerror="this.style.visibility='hidden'">`
                : `<div class="ph">${icon(kind === "album" ? "disc" : "mic")}</div>`
            }
            <button type="button" class="play-fab" aria-label="Play ${esc(g.title)}">${icon("play")}</button>
          </div>
          <div class="card-title">${esc(g.title)}</div>
          <div class="card-sub">${kind === "album" ? esc(g.subtitle || "Various artists") : `${g.ids.length} song${g.ids.length === 1 ? "" : "s"}`}</div>
        </div>`,
      )
      .join("")}</div>`;

  el.page.querySelectorAll("[data-group]").forEach((node) => {
    node.addEventListener("click", (e) => {
      const g = filtered[Number(node.dataset.group)];
      if (!g) return;
      if (e.target.closest(".play-fab")) {
        player.setQueue(g.ids, 0, true);
        return;
      }
      openCollection(kind, g);
    });
  });
}

function openCollection(kind, g) {
  store.view = "collection";
  store.collection = {
    kind,
    title: g.title,
    subtitle: g.subtitle,
    ids: g.ids,
    artId: g.artId,
    duration: g.duration,
  };
  renderView();
}

function renderCollection() {
  const c = store.collection;
  if (!c) return;
  const list = c.ids.map((id) => track(id)).filter(Boolean);
  ui.list = list;

  el.page.innerHTML = `
    <div class="collection-head">
      <div class="collection-art">
        ${
          c.artId
            ? `<img src="${api.artUrl(c.artId, "preview")}" alt="" onerror="this.style.visibility='hidden'">`
            : `<div class="ph">${icon(c.kind === "album" ? "disc" : "mic")}</div>`
        }
      </div>
      <div class="collection-info">
        <div class="collection-kicker">${c.kind === "album" ? "Album" : "Artist"}</div>
        <div class="collection-title">${esc(c.title)}</div>
        <div class="collection-sub">
          ${c.subtitle ? `${esc(c.subtitle)} · ` : ""}${num(list.length)} songs · ${fmtLongDuration(totalDuration(list))}
        </div>
        <div class="collection-actions">
          <button class="primary-btn" data-act="play-all">${icon("play")}Play</button>
          <button class="btn" data-act="shuffle-all">${icon("shuffle")}Shuffle</button>
          <button class="btn" data-act="back">${icon("chevron-left")}Back</button>
        </div>
      </div>
    </div>
    ${tableHead()}
    <div id="rows"></div>`;

  paintRows(true);
  markPlaying(player?.current?.id);
}

function rowHTML(t, i, playingId) {
  const thumb = t.has_art
    ? `<img class="thumb" src="${api.artUrl(t.id, "small")}" loading="lazy" decoding="async" alt="" onerror="this.style.visibility='hidden'">`
    : `<div class="thumb-ph">${icon("music")}</div>`;
  return `<div class="row ${t.id === playingId ? "is-playing" : ""} ${t.id === ui.selectedId ? "is-sel" : ""}" data-id="${t.id}" data-index="${i}">
    <div class="c-idx"><span class="idx">${i + 1}</span><button class="row-play" data-play data-track-control aria-label="Play">${icon("play")}</button></div>
    <div class="c-title">
      ${thumb}
      <div class="t-meta">
        <span class="t-name">${esc(t.title || t.file_name)}</span>
        <span class="t-sub">${esc(artistOf(t))}</span>
      </div>
    </div>
    <div class="c-text c-artist link" data-artist="${esc(artistOf(t))}">${esc(artistOf(t))}</div>
    <div class="c-text c-album link" data-album="${esc(albumOf(t))}">${esc(albumOf(t))}</div>
    <div><span class="chip">${esc(t.format || "—")}</span></div>
    <div class="c-dur">${fmtTime((t.duration_ms || 0) / 1000)}</div>
    <div class="c-more"><button class="icon-btn sm" data-more>${icon("more")}</button></div>
  </div>`;
}

const ROW_HEIGHT = 56;
const OVERSCAN = 8;

function paintRows(reset = false) {
  const holder = $("#rows");
  if (!holder) return;
  const viewport = el.content.getBoundingClientRect();
  const top = holder.getBoundingClientRect().top;
  const last = ui.list.length;
  const start = Math.max(0, Math.min(last, Math.floor((viewport.top - top) / ROW_HEIGHT) - OVERSCAN));
  const end = Math.max(start, Math.min(last, Math.ceil((viewport.bottom - top) / ROW_HEIGHT) + OVERSCAN));
  if (!reset && start === ui.rowStart && end === ui.rowEnd) return;

  holder.style.paddingTop = `${start * ROW_HEIGHT}px`;
  holder.style.paddingBottom = `${(last - end) * ROW_HEIGHT}px`;
  const playingId = player?.current?.id;
  const rows = (first, stop) => {
    let html = "";
    for (let i = first; i < stop; i++) html += rowHTML(ui.list[i], i, playingId);
    return html;
  };
  if (reset || start >= ui.rowEnd || end <= ui.rowStart) {
    holder.innerHTML = rows(start, end);
  } else {
    for (let i = ui.rowStart; i < start; i++) holder.firstElementChild.remove();
    for (let i = end; i < ui.rowEnd; i++) holder.lastElementChild.remove();
    if (start < ui.rowStart) holder.insertAdjacentHTML("afterbegin", rows(start, ui.rowStart));
    if (end > ui.rowEnd) holder.insertAdjacentHTML("beforeend", rows(ui.rowEnd, end));
  }
  ui.rowStart = start;
  ui.rowEnd = end;
  markPlaying(playingId);
}

function markPlaying(id) {
  el.page.querySelectorAll(".row, [data-grid]").forEach((item) => {
    const current = item.dataset.id === id;
    item.classList.toggle("is-playing", current);
    setPlayIcon(item.querySelector("[data-track-control]"), current && player.playing);
  });
}

function setPlayIcon(button, playing) {
  const action = playing ? "Pause" : "Play";
  button.querySelector("use").setAttribute("href", playing ? "#i-pause" : "#i-play");
  button.setAttribute("aria-label", action);
}

/* ── now playing ─────────────────────────────────────────────────────────── */

function renderNowPlaying(t) {
  const art = t?.has_art ? t.id : null;
  const panelVisible = !!el.nowArt.getClientRects().length;
  const preview = art && panelVisible ? api.artUrl(art, "preview") : null;
  const small = art ? api.artUrl(art, "small") : null;
  el.npArt.hidden = !preview;
  el.pArt.hidden = !small;
  for (const [img, url] of [[el.npArt, preview], [el.pArt, small]]) {
    if (url && img.getAttribute("src") !== url) img.src = url;
    if (!url) img.removeAttribute("src");
  }
  el.artGlow.style.backgroundImage = preview ? `url("${preview}")` : "";
  el.nowArt.classList.toggle("has-art", !!preview);

  el.npTitle.textContent = t ? t.title || t.file_name : "Nothing playing";
  el.npArtist.textContent = t ? artistOf(t) : "Pick a song to get started";
  el.npTitle.title = el.npTitle.textContent;

  el.pTitle.textContent = t ? t.title || t.file_name : "";
  el.pArtist.textContent = t ? artistOf(t) : "";
  el.pTitle.title = el.pTitle.textContent;

  el.npTags.innerHTML = t
    ? [
        t.format,
        t.year ? String(t.year) : "",
        t.sample_rate ? `${Math.round(t.sample_rate / 1000)} kHz` : "",
        t.bitrate ? `${Math.round(t.bitrate)} kbps` : "",
        t.genre,
      ]
        .filter(Boolean)
        .map((x) => `<span class="chip">${esc(x)}</span>`)
        .join("")
    : "";

  el.btnFav.classList.toggle("is-on", !!(t && isFavorite(t.id)));
  el.viz.classList.toggle("is-off", !t);
  document.title = t ? `${t.title || t.file_name} · ${artistOf(t)} — Latte Music` : "Latte Music";

  if (panelVisible) renderPanel();
  else {
    lyrics.load(null);
    el.tabBody.replaceChildren();
  }
  markPlaying(t?.id);
}

function renderTransport() {
  const t = player?.current;
  const playing = !!player?.playing;
  setPlayIcon(el.btnPlay, playing);
  el.app.classList.toggle("is-audio-playing", playing);
  markPlaying(t?.id);
  el.btnShuffle.classList.toggle("is-on", !!player?.shuffle);
  const repeat = player?.repeat || "off";
  el.btnRepeat.innerHTML = icon(repeat === "one" ? "repeat1" : "repeat");
  el.btnRepeat.classList.toggle("is-on", repeat !== "off");
  el.btnRepeat.title = "Repeat this song (R)";
  el.btnRepeat.setAttribute("aria-label", "Repeat this song");
  el.btnRepeat.setAttribute("aria-pressed", repeat === "one");
  el.btnRate.textContent = `${(player?.rate || 1).toFixed(1)}×`;
  el.btnRate.classList.toggle("is-on", Math.abs((player?.rate || 1) - 1) > 0.001);

  const dur = Number.isFinite(player?.audio.duration) ? player.audio.duration : (t?.duration_ms || 0) / 1000;
  const cur = player?.audio.currentTime || 0;
  el.tDur.textContent = fmtTime(dur);
  el.tCur.textContent = fmtTime(cur);
  setProgress(dur > 0 ? cur / dur : 0);
  renderVolume();
}

function setProgress(ratio) {
  const r = Math.max(0, Math.min(1, ratio || 0));
  el.seekFill.style.width = `${r * 100}%`;
  el.seekKnob.style.left = `${r * 100}%`;
}

function renderVolume() {
  const vol = player?.audio.muted ? 0 : player?.audio.volume ?? 0.8;
  el.volFill.style.width = `${vol * 100}%`;
  el.btnMute.innerHTML = icon(vol === 0 ? "mute" : "volume");
}

/* ── tabs ────────────────────────────────────────────────────────────────── */

function setTab(tab) {
  if (tab !== ui.tab) el.tabBody.replaceChildren();
  ui.tab = tab;
  el.nowTabs.querySelectorAll("button").forEach((b) => b.classList.toggle("is-active", b.dataset.tab === tab));
  if (tab !== "lyrics") lyrics.load(null);
  renderPanel();
}

function renderPanel() {
  if (!el.nowArt.getClientRects().length) return;
  if (ui.tab === "queue") renderQueue();
  else if (ui.tab === "lyrics") lyrics.load(player?.current?.id || null);
  else renderInfo();
}

function renderQueue() {
  if (ui.tab !== "queue" || !el.nowArt.getClientRects().length) return;
  const queue = player?.queue || [];
  const cur = player?.index ?? -1;
  const upNext = queue.slice(Math.max(0, cur + 1));
  const items = queue
    .map((id, i) => {
      const t = track(id);
      if (!t) return "";
      return `<div class="q-row ${i === cur ? "is-current" : ""}" data-q="${i}">
        <span class="q-idx">${i === cur ? "▶" : i + 1}</span>
        <div class="q-meta">
          <div class="q-name">${esc(t.title || t.file_name)}</div>
          <div class="q-artist">${esc(artistOf(t))}</div>
        </div>
        <span class="q-dur">${fmtTime((t.duration_ms || 0) / 1000)}</span>
        <button class="icon-btn sm row-x" data-q-remove="${i}" title="Remove">${icon("x")}</button>
      </div>`;
    })
    .join("");

  el.tabBody.innerHTML = queue.length
    ? `<div class="q-head" style="display:flex;justify-content:space-between;padding:2px 8px 8px;font-size:10.5px;letter-spacing:.1em;text-transform:uppercase;color:var(--faint)">
         <span>Queue · ${upNext.length} up next</span>
         <button data-act="clear-queue" style="color:var(--faint)">Clear</button>
       </div>${items}`
    : `<div class="lyrics-empty">Queue is empty.<br>Double-click a song to start.</div>`;
}

function renderInfo() {
  if (ui.tab !== "info") return;
  const t = player?.current;
  if (!t) {
    el.tabBody.innerHTML = `<div class="lyrics-empty">Nothing playing.</div>`;
    return;
  }
  const rows = [
    ["Title", t.title || t.file_name],
    ["Artist", t.artist || "—"],
    ["Album artist", t.album_artist || "—"],
    ["Album", t.album || "—"],
    ["Genre", t.genre || "—"],
    ["Year", t.year || "—"],
    ["Track", t.track_no ? `${t.track_no}${t.disc_no ? ` (disc ${t.disc_no})` : ""}` : "—"],
    ["Format", t.format || "—"],
    ["Quality", qualityOf(t) || "—"],
    ["Channels", t.channels ? `${t.channels} ch` : "—"],
    ["Size", fmtBytes(t.size)],
    ["File", t.file_name],
    ["Path", t.path],
  ];
  el.tabBody.innerHTML = `<dl class="info-list">${rows
    .map(
      ([k, v]) =>
        `<div class="info-row"><dt>${esc(k)}</dt><dd title="${esc(v)}">${esc(v)}</dd></div>`,
    )
    .join("")}</dl>`;
}

/* ══════════════════════════════════════════════════════════════════════════
   context menu / dialogs / toasts
   ══════════════════════════════════════════════════════════════════════════ */

function closeCtx() {
  el.ctx.hidden = true;
  el.ctx.innerHTML = "";
}

function openCtx(x, y, items) {
  el.ctx.innerHTML = items
    .map((it, i) =>
      it.sep
        ? `<div class="ctx-sep"></div>`
        : `<button class="ctx-item ${it.danger ? "danger" : ""}" data-i="${i}">${icon(it.icon || "chevron-right")}<span>${esc(it.label)}</span></button>`,
    )
    .join("");
  el.ctx.hidden = false;
  el.ctx.style.left = "0px";
  el.ctx.style.top = "0px";
  const rect = el.ctx.getBoundingClientRect();
  el.ctx.style.left = `${Math.min(x, window.innerWidth - rect.width - 8)}px`;
  el.ctx.style.top = `${Math.min(y, window.innerHeight - rect.height - 8)}px`;

  el.ctx.querySelectorAll(".ctx-item").forEach((btn) => {
    btn.addEventListener("click", () => {
      const item = items[Number(btn.dataset.i)];
      closeCtx();
      item?.action?.();
    });
  });
}

function trackMenu(t) {
  const liked = isFavorite(t.id);
  return [
    { label: "Play now", icon: "play", action: () => player.setQueue([t.id], 0, true) },
    { label: "Play next", icon: "queue", action: () => player.addToQueue(t.id, true) },
    { label: "Add to queue", icon: "plus", action: () => player.addToQueue(t.id, false) },
    { label: "Add to playlist…", icon: "list", action: () => openPlaylistPicker(t.id) },
    { sep: true },
    {
      label: liked ? "Remove from favorites" : "Add to favorites",
      icon: "heart",
      action: () => toggleFavorite(t.id),
    },
    { label: "Show in folder", icon: "folder-open", action: () => api.reveal(t.id).catch(() => {}) },
    {
      label: "Copy file path",
      icon: "edit",
      action: () => {
        navigator.clipboard?.writeText(t.path).then(
          () => toast("Path copied"),
          () => toast("Could not copy"),
        );
      },
    },
    ...(store.view === "playlist"
      ? [
          { sep: true },
          {
            label: "Remove from playlist",
            icon: "trash",
            danger: true,
            action: () => removeFromCurrentPlaylist(t.id),
          },
        ]
      : []),
  ];
}

let closeModal;

function modal({ title, body, footer, width, onClose }) {
  closeModal?.();
  el.modalRoot.hidden = false;
  el.modalRoot.innerHTML = "";
  const card = document.createElement("div");
  card.className = "modal";
  if (width) card.style.width = width;

  const head = document.createElement("div");
  head.className = "modal-head";
  head.innerHTML = `<h3>${esc(title)}</h3>`;
  const closeBtn = document.createElement("button");
  closeBtn.className = "icon-btn sm";
  closeBtn.setAttribute("aria-label", "Close dialog");
  closeBtn.innerHTML = icon("x");
  head.appendChild(closeBtn);

  const bodyEl = document.createElement("div");
  bodyEl.className = "modal-body";
  if (typeof body === "string") bodyEl.innerHTML = body;
  else if (body) bodyEl.appendChild(body);

  card.append(head, bodyEl);
  if (footer) {
    const foot = document.createElement("div");
    foot.className = "modal-foot";
    foot.append(...footer);
    card.appendChild(foot);
  }
  el.modalRoot.appendChild(card);

  function close(value) {
    if (closeModal !== close) return;
    closeModal = null;
    el.modalRoot.hidden = true;
    el.modalRoot.innerHTML = "";
    el.modalRoot.onclick = null;
    onClose?.(value);
  }
  closeModal = close;
  closeBtn.onclick = () => close();
  el.modalRoot.onclick = (e) => {
    if (e.target === el.modalRoot) close();
  };
  return { card, body: bodyEl, close };
}

function promptDialog({ title, label = "", value = "", placeholder = "", confirmText = "Save" }) {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.className = "text-input";
    input.value = value;
    input.placeholder = placeholder;
    input.spellcheck = false;

    const wrap = document.createElement("div");
    if (label) {
      const p = document.createElement("p");
      p.textContent = label;
      p.style.marginBottom = "8px";
      wrap.appendChild(p);
    }
    wrap.appendChild(input);

    const cancel = document.createElement("button");
    cancel.className = "btn";
    cancel.textContent = "Cancel";
    const ok = document.createElement("button");
    ok.className = "btn accent";
    ok.textContent = confirmText;

    const m = modal({
      title, body: wrap, footer: [cancel, ok], width: "400px",
      onClose: (value) => resolve(value ?? null),
    });
    input.focus();
    cancel.onclick = () => m.close();
    ok.onclick = () => m.close(input.value.trim());
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") m.close(input.value.trim());
    });
  });
}

function confirmDialog({ title, message, confirmText = "Delete", danger = true }) {
  return new Promise((resolve) => {
    const p = document.createElement("p");
    p.textContent = message;
    const cancel = document.createElement("button");
    cancel.className = "btn";
    cancel.textContent = "Cancel";
    const ok = document.createElement("button");
    ok.className = "btn accent";
    if (danger) ok.style.background = "var(--danger)";
    ok.textContent = confirmText;
    const m = modal({
      title, body: p, footer: [cancel, ok], width: "400px",
      onClose: (value) => resolve(value ?? false),
    });
    cancel.onclick = () => m.close();
    ok.onclick = () => m.close(true);
  });
}

function toast(message) {
  const node = document.createElement("div");
  node.className = "toast";
  node.innerHTML = `${icon("check")}<span>${esc(message)}</span>`;
  el.toasts.appendChild(node);
  setTimeout(() => {
    node.classList.add("out");
    setTimeout(() => node.remove(), 260);
  }, 2200);
}

/* ── folder browser ──────────────────────────────────────────────────────── */

let choosingFolder = false;

async function addMusicFolder(path) {
  const result = await api.addFolder(path);
  if (result === "already added") {
    toast("This folder is already in your library");
    return;
  }
  toast("Folder added — scanning…");
  startScanWatch();
}

async function chooseMusicFolder() {
  if (choosingFolder) return;
  choosingFolder = true;
  try {
    const { path } = await api.pickFolder();
    if (path === undefined) openFolderBrowser();
    else if (path !== null) await addMusicFolder(path);
  } catch (err) {
    toast(`Could not add folder: ${err.message}`);
  } finally {
    choosingFolder = false;
  }
}

function openFolderBrowser() {
  const body = document.createElement("div");
  body.innerHTML = `
    <div class="fs-drives"></div>
    <div class="fs-path">${icon("folder")}<code></code></div>
    <div class="fs-list"></div>`;

  const cancel = document.createElement("button");
  cancel.className = "btn";
  cancel.textContent = "Cancel";
  const pick = document.createElement("button");
  pick.className = "btn accent";
  pick.textContent = "Add this folder";
  pick.disabled = true;

  const m = modal({ title: "Add music folder", body, footer: [cancel, pick], width: "520px" });
  const drivesEl = body.querySelector(".fs-drives");
  const pathEl = body.querySelector(".fs-path code");
  const listEl = body.querySelector(".fs-list");

  let current = "";
  let navigation = 0;

  async function go(path) {
    const request = ++navigation;
    pick.disabled = true;
    listEl.innerHTML = `<div class="side-empty">Loading…</div>`;
    try {
      const listing = await api.fs(path);
      if (request !== navigation) return;
      current = listing.path || "";
      pathEl.textContent = current || "This PC";
      pick.disabled = !current;

      drivesEl.innerHTML = (listing.drives || [])
        .map((d) => `<button data-drive="${esc(d)}">${esc(d)}</button>`)
        .join("");

      const up = current
        ? `<button type="button" class="fs-row" data-up>${icon("chevron-left")}<span>Up one level</span></button>`
        : "";
      const rows = listing.entries
        .map(
          (e) =>
            `<button type="button" class="fs-row" data-dir="${esc(e.path)}">${icon("folder")}<span>${esc(e.name)}</span></button>`,
        )
        .join("");
      listEl.innerHTML = up + rows || `<div class="side-empty">No sub-folders</div>`;

      drivesEl.querySelectorAll("[data-drive]").forEach((b) =>
        b.addEventListener("click", () => go(b.dataset.drive)),
      );
      listEl.querySelectorAll("[data-dir]").forEach((r) =>
        r.addEventListener("click", () => go(r.dataset.dir)),
      );
      listEl.querySelector("[data-up]")?.addEventListener("click", () => go(listing.parent ?? ""));
    } catch {
      if (request === navigation) {
        listEl.innerHTML = `<div class="side-empty">Cannot read this folder.</div>`;
      }
    }
  }

  cancel.onclick = m.close;
  pick.onclick = async () => {
    if (!current) return;
    m.close();
    try {
      await addMusicFolder(current);
    } catch (err) {
      toast(`Could not add folder: ${err.message}`);
    }
  };

  api.fs("").then((listing) => go(listing.home || listing.path || "")).catch(() => go(""));
}

/* ── playlists ───────────────────────────────────────────────────────────── */

function openPlaylistPicker(trackId) {
  const wrap = document.createElement("div");
  wrap.className = "pick-list";
  wrap.innerHTML =
    store.playlists
      .map(
        (p) => `<button class="pick-row" data-pl="${esc(p.id)}">${icon("list")}<span>${esc(p.name)}</span>
        <span style="margin-left:auto;color:var(--faint);font-size:11px">${p.tracks.length}</span></button>`,
      )
      .join("") +
    `<button class="pick-row" data-new="1">${icon("plus")}<span>New playlist…</span></button>`;

  const m = modal({ title: "Add to playlist", body: wrap, width: "380px" });

  wrap.querySelectorAll("[data-pl]").forEach((b) =>
    b.addEventListener("click", async () => {
      const pl = store.playlists.find((p) => p.id === b.dataset.pl);
      m.close();
      if (!pl) return;
      await api.addToPlaylist(pl.id, trackId);
      pl.tracks.push(trackId);
      renderSidebar();
      toast(`Added to “${pl.name}”`);
    }),
  );

  wrap.querySelector("[data-new]").addEventListener("click", async () => {
    m.close();
    const name = await promptDialog({ title: "New playlist", placeholder: "Playlist name", confirmText: "Create" });
    if (name == null) return;
    const pl = await api.createPlaylist(name || "New playlist");
    store.playlists.push(pl);
    await api.addToPlaylist(pl.id, trackId);
    pl.tracks.push(trackId);
    renderSidebar();
    toast(`Created “${pl.name}”`);
  });
}

async function removeFromCurrentPlaylist(trackId) {
  const pl = activePlaylist();
  if (!pl) return;
  await api.removeFromPlaylist(pl.id, trackId);
  pl.tracks = pl.tracks.filter((id) => id !== trackId);
  renderAll();
  toast("Removed from playlist");
}

async function toggleFavorite(id) {
  const next = !isFavorite(id);
  if (next) store.favorites.add(id);
  else store.favorites.delete(id);
  api.favorite(id, next).catch(() => {});
  el.countFav.textContent = num(store.favorites.size);
  if (player?.current?.id === id) el.btnFav.classList.toggle("is-on", next);
  if (store.view === "favorites") renderView();
}

/* ── equalizer ───────────────────────────────────────────────────────────── */

function buildEq() {
  el.eqPresets.innerHTML = Object.keys(EQ_PRESETS)
    .map((k) => `<button data-preset="${k}">${k}</button>`)
    .join("");
  el.eqBands.innerHTML = EQ_FREQS.map(
    (f, i) => `
      <div class="eq-band">
        <output data-out="${i}">0</output>
        <input type="range" min="-12" max="12" step="0.5" value="0" data-band="${i}" aria-label="${f} Hz">
        <label>${f >= 1000 ? `${f / 1000}k` : f}</label>
      </div>`,
  ).join("");

  el.eqBands.querySelectorAll("[data-band]").forEach((input) => {
    input.addEventListener("input", () => {
      const i = Number(input.dataset.band);
      const v = Number(input.value);
      player.setEqGain(i, v);
      el.eqBands.querySelector(`[data-out="${i}"]`).textContent = v > 0 ? `+${v}` : String(v);
      markPreset(null);
    });
  });

  el.eqPresets.querySelectorAll("[data-preset]").forEach((b) =>
    b.addEventListener("click", () => {
      player.setEqPreset(b.dataset.preset);
      syncEqUI();
    }),
  );

  el.eqEnable.addEventListener("change", () => {
    player.setEqEnabled(el.eqEnable.checked);
  });

  $("#eqReset").addEventListener("click", () => {
    player.setEqPreset("flat");
    player.setEqEnabled(true);
    syncEqUI();
  });
}

function syncEqUI() {
  el.eqEnable.checked = player.eqEnabled;
  player.gains.forEach((v, i) => {
    const input = el.eqBands.querySelector(`[data-band="${i}"]`);
    const out = el.eqBands.querySelector(`[data-out="${i}"]`);
    if (input) input.value = v;
    if (out) out.textContent = v > 0 ? `+${v}` : String(v);
  });
  markPreset(store.settings.eq_preset || "flat");
}

function markPreset(name) {
  el.eqPresets.querySelectorAll("button").forEach((b) => b.classList.toggle("is-active", b.dataset.preset === name));
}

/* ══════════════════════════════════════════════════════════════════════════
   events
   ══════════════════════════════════════════════════════════════════════════ */

function bindEvents() {
  /* navigation */
  el.nav.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-view]");
    if (!btn) return;
    store.view = btn.dataset.view;
    store.playlistId = null;
    store.collection = null;
    store.query = "";
    el.search.value = "";
    renderAll();
    el.content.scrollTop = 0;
  });

  el.playlistList.addEventListener("click", (e) => {
    const rm = e.target.closest("[data-remove-folder]");
    if (rm) return;
    const btn = e.target.closest("[data-playlist]");
    if (!btn) return;
    store.view = "playlist";
    store.playlistId = btn.dataset.playlist;
    store.collection = null;
    renderAll();
  });

  el.playlistList.addEventListener("contextmenu", (e) => {
    const btn = e.target.closest("[data-playlist]");
    if (!btn) return;
    e.preventDefault();
    const pl = store.playlists.find((p) => p.id === btn.dataset.playlist);
    if (!pl) return;
    openCtx(e.clientX, e.clientY, [
      {
        label: "Rename",
        icon: "edit",
        action: async () => {
          const name = await promptDialog({ title: "Rename playlist", value: pl.name });
          if (name == null || !name) return;
          await api.renamePlaylist(pl.id, name);
          pl.name = name;
          renderAll();
        },
      },
      {
        label: "Delete",
        icon: "trash",
        danger: true,
        action: async () => {
          if (!(await confirmDialog({ title: "Delete playlist", message: `Delete “${pl.name}”? The files stay on disk.` })))
            return;
          await api.deletePlaylist(pl.id);
          store.playlists = store.playlists.filter((p) => p.id !== pl.id);
          if (store.playlistId === pl.id) {
            store.view = "songs";
            store.playlistId = null;
          }
          renderAll();
        },
      },
    ]);
  });

  el.folderList.addEventListener("click", async (e) => {
    const rm = e.target.closest("[data-remove-folder]");
    if (!rm) return;
    e.stopPropagation();
    const path = rm.dataset.removeFolder;
    if (!(await confirmDialog({ title: "Remove folder", message: `Stop watching “${path}”? Files are not deleted.`, confirmText: "Remove" })))
      return;
    await api.removeFolder(path);
    store.folders = store.folders.filter((f) => f !== path);
    const raw = await api.state();
    hydrate(raw);
    renderAll();
    toast("Folder removed");
  });

  $("#btnNewPlaylist").addEventListener("click", async () => {
    const name = await promptDialog({ title: "New playlist", placeholder: "Late night drive", confirmText: "Create" });
    if (name == null) return;
    try {
      const pl = await api.createPlaylist(name);
      store.playlists.push(pl);
      store.view = "playlist";
      store.playlistId = pl.id;
      store.query = "";
      el.search.value = "";
      renderAll();
      toast(`Created “${pl.name}”`);
    } catch (error) {
      toast(error.message || "Could not create playlist");
    }
  });

  $("#btnAddFolder").addEventListener("click", chooseMusicFolder);
  $("#btnAddFolderCompact").addEventListener("click", chooseMusicFolder);

  /* search / sort / view mode */
  let searchTimer = null;
  el.search.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      store.query = el.search.value;
      renderView();
    }, 120);
  });

  el.sortSelect.addEventListener("change", () => {
    store.sortKey = el.sortSelect.value;
    saveSettings({ sort: store.sortKey });
    renderView();
  });

  $("#btnSortDir").addEventListener("click", () => {
    store.sortDir = store.sortDir === "asc" ? "desc" : "asc";
    saveSettings({ sort_dir: store.sortDir });
    el.btnSortDir.innerHTML = icon(store.sortDir === "asc" ? "arrow-up" : "arrow-down");
    renderView();
  });

  el.viewToggle.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-mode]");
    if (!btn) return;
    store.viewMode = btn.dataset.mode;
    saveSettings({ view: store.viewMode });
    el.viewToggle.querySelectorAll("button").forEach((b) => b.classList.toggle("is-active", b === btn));
    renderView();
  });

  $("#btnRescan").addEventListener("click", () => {
    api.scan().catch(() => {});
    startScanWatch();
    toast("Rescanning library…");
  });

  $("#btnNow").addEventListener("click", () => toggleNowPanel());
  $("#btnCloseNow").addEventListener("click", () => toggleNowPanel(false));

  /* page interactions */
  el.page.addEventListener("click", (e) => {
    const sortBtn = e.target.closest("[data-sort]");
    if (sortBtn) {
      const key = sortBtn.dataset.sort;
      if (store.sortKey === key) store.sortDir = store.sortDir === "asc" ? "desc" : "asc";
      else {
        store.sortKey = key;
        store.sortDir = "asc";
      }
      el.sortSelect.value = key;
      saveSettings({ sort: store.sortKey, sort_dir: store.sortDir });
      renderView();
      return;
    }

    const act = e.target.closest("[data-act]");
    if (act) {
      handleAction(act.dataset.act);
      return;
    }

    const artist = e.target.closest("[data-artist]");
    if (artist) {
      store.query = artist.dataset.artist;
      el.search.value = store.query;
      renderView();
      return;
    }
    const album = e.target.closest("[data-album]");
    if (album) {
      store.query = album.dataset.album;
      el.search.value = store.query;
      renderView();
      return;
    }

    const more = e.target.closest("[data-more]");
    if (more) {
      const row = more.closest(".row");
      const t = track(row?.dataset.id);
      if (t) {
        const r = more.getBoundingClientRect();
        openCtx(r.left - 180, r.bottom + 4, trackMenu(t));
      }
      return;
    }

    const gridCard = e.target.closest("[data-grid]");
    if (gridCard) {
      const idx = ui.list.findIndex((t) => t.id === gridCard.dataset.id);
      toggleTrack(ui.list, idx);
      return;
    }

    const playBtn = e.target.closest("[data-play]");
    if (playBtn) {
      const row = playBtn.closest(".row");
      const idx = Number(row.dataset.index);
      toggleTrack(ui.list, idx);
      return;
    }

    const row = e.target.closest(".row");
    if (row) {
      ui.selectedId = row.dataset.id;
      el.page.querySelectorAll(".row.is-sel").forEach((r) => r.classList.remove("is-sel"));
      row.classList.add("is-sel");
    }
  });

  el.page.addEventListener("dblclick", (e) => {
    if (e.target.closest("button, [data-artist], [data-album]")) return;
    const row = e.target.closest(".row");
    if (!row) return;
    playFromList(ui.list, Number(row.dataset.index));
  });

  el.page.addEventListener("contextmenu", (e) => {
    const row = e.target.closest(".row");
    if (!row) return;
    e.preventDefault();
    const t = track(row.dataset.id);
    if (t) openCtx(e.clientX, e.clientY, trackMenu(t));
  });

  el.content.addEventListener("scroll", () => paintRows(), { passive: true });
  new ResizeObserver(() => paintRows()).observe(el.content);
  window.matchMedia("(max-width: 1080px)").addEventListener("change", () => renderNowPlaying(player.current));

  /* transport */
  el.btnPlay.addEventListener("click", () => player.toggle());
  $("#btnNext").addEventListener("click", () => player.next());
  $("#btnPrev").addEventListener("click", () => player.prev());
  el.btnShuffle.addEventListener("click", () => player.setShuffle(!player.shuffle));
  el.btnRepeat.addEventListener("click", () => player.cycleRepeat());
  el.btnFav.addEventListener("click", () => player.current && toggleFavorite(player.current.id));
  el.btnMute.addEventListener("click", () => player.toggleMute());

  el.btnRate.addEventListener("click", () => {
    const steps = [1, 1.25, 1.5, 2, 0.75, 0.5];
    const idx = steps.findIndex((s) => Math.abs(s - player.rate) < 0.01);
    const next = steps[(idx + 1) % steps.length];
    player.setRate(next);
    renderTransport();
    toast(`Speed ${next.toFixed(2)}×`);
  });

  $("#btnLyrics").addEventListener("click", () => {
    toggleNowPanel(true);
    setTab("lyrics");
  });
  $("#btnQueue").addEventListener("click", () => {
    toggleNowPanel(true);
    setTab("queue");
  });

  el.nowTabs.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-tab]");
    if (btn) setTab(btn.dataset.tab);
  });

  el.tabBody.addEventListener("click", (e) => {
    const rm = e.target.closest("[data-q-remove]");
    if (rm) {
      player.removeFromQueue(Number(rm.dataset.qRemove));
      return;
    }
    const clear = e.target.closest('[data-act="clear-queue"]');
    if (clear) {
      player.clearQueue(true);
      return;
    }
    const q = e.target.closest("[data-q]");
    if (q) player.playAt(Number(q.dataset.q));
  });

  /* sliders */
  bindSeek();
  bindVolume();

  /* eq panel */
  el.btnEq.addEventListener("click", (e) => {
    e.stopPropagation();
    el.eqPanel.hidden = !el.eqPanel.hidden;
    if (!el.eqPanel.hidden) syncEqUI();
  });
  document.addEventListener("click", (e) => {
    if (!el.eqPanel.hidden && !e.target.closest("#eqPanel") && !e.target.closest("#btnEq")) {
      el.eqPanel.hidden = true;
    }
    if (!el.ctx.hidden && !e.target.closest("#ctxMenu, [data-more]")) closeCtx();
  });

  /* theme + shortcuts */
  $("#btnTheme").addEventListener("click", () => {
    const next = (store.settings.theme === "mocha" ? "latte" : "mocha");
    store.settings.theme = next;
    saveSettings({ theme: next });
    syncThemeButton();
    applyTheme();
    player.drawVisualizer();
  });

  $("#btnShortcuts").addEventListener("click", openShortcuts);
  $("#btnExpand").addEventListener("click", () => {
    if (!document.fullscreenElement) document.documentElement.requestFullscreen?.();
    else document.exitFullscreen?.();
  });

  document.addEventListener("keydown", onKeyDown);
  window.addEventListener("resize", closeCtx);
}

function handleAction(act) {
  if (act === "add-folder") {
    chooseMusicFolder();
  } else if (act === "play-all") {
    if (!ui.list.length) return;
    player.setQueue(ui.list.map((t) => t.id), 0, true);
  } else if (act === "shuffle-all") {
    if (!ui.list.length) return;
    if (!player.shuffle) player.setShuffle(true);
    const ids = ui.list.map((t) => t.id);
    const start = Math.floor(Math.random() * ids.length);
    player.setQueue(ids, start, true);
  } else if (act === "back") {
    store.view = store.collection?.kind === "artist" ? "artists" : "albums";
    store.collection = null;
    renderAll();
  } else if (act === "rename-playlist") {
    const pl = activePlaylist();
    if (!pl) return;
    promptDialog({ title: "Rename playlist", value: pl.name }).then(async (name) => {
      if (name == null || !name) return;
      await api.renamePlaylist(pl.id, name);
      pl.name = name;
      renderAll();
    });
  } else if (act === "delete-playlist") {
    const pl = activePlaylist();
    if (!pl) return;
    confirmDialog({ title: "Delete playlist", message: `Delete “${pl.name}”? The files stay on disk.` }).then(async (ok) => {
      if (!ok) return;
      await api.deletePlaylist(pl.id);
      store.playlists = store.playlists.filter((p) => p.id !== pl.id);
      store.view = "songs";
      store.playlistId = null;
      renderAll();
      toast("Playlist deleted");
    });
  }
}

function playFromList(list, index) {
  if (!list.length || index < 0) return;
  player.setQueue(list.map((t) => t.id), index, true);
}

function toggleTrack(list, index) {
  const selected = list[index];
  if (!selected) return;
  if (selected.id === player.current?.id) player.toggle();
  else playFromList(list, index);
}

function toggleNowPanel(force) {
  if (window.matchMedia("(max-width: 1080px)").matches) {
    el.app.classList.toggle("show-compact-now", force ?? !el.app.classList.contains("show-compact-now"));
  } else {
    const hidden = force === undefined ? !el.app.classList.contains("no-now") : !force;
    el.app.classList.toggle("no-now", hidden);
  }
  renderNowPlaying(player.current);
}

/* ── sliders ─────────────────────────────────────────────────────────────── */

function bindSeek() {
  let dragging = false;
  const ratioFrom = (clientX) => {
    const rect = el.seek.getBoundingClientRect();
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  };
  el.seek.addEventListener("pointerdown", (e) => {
    dragging = true;
    el.seek.classList.add("is-drag");
    el.seek.setPointerCapture?.(e.pointerId);
    setProgress(ratioFrom(e.clientX));
  });
  el.seek.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    setProgress(ratioFrom(e.clientX));
  });
  el.seek.addEventListener("pointerup", (e) => {
    if (!dragging) return;
    dragging = false;
    el.seek.classList.remove("is-drag");
    const dur = player.audio.duration;
    if (Number.isFinite(dur)) player.seekTo(ratioFrom(e.clientX) * dur);
  });
  el.seek.addEventListener("pointercancel", () => {
    dragging = false;
    el.seek.classList.remove("is-drag");
  });
}

function bindVolume() {
  let dragging = false;
  const ratioFrom = (clientX) => {
    const rect = el.vol.getBoundingClientRect();
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  };
  el.vol.addEventListener("pointerdown", (e) => {
    dragging = true;
    el.vol.setPointerCapture?.(e.pointerId);
    player.setVolume(ratioFrom(e.clientX));
  });
  el.vol.addEventListener("pointermove", (e) => {
    if (dragging) player.setVolume(ratioFrom(e.clientX));
  });
  el.vol.addEventListener("pointerup", () => (dragging = false));
  el.vol.addEventListener("wheel", (e) => {
    e.preventDefault();
    player.setVolume(player.audio.volume + (e.deltaY < 0 ? 0.05 : -0.05));
  });
}

/* ── keyboard ────────────────────────────────────────────────────────────── */

function onKeyDown(e) {
  const tag = (e.target.tagName || "").toLowerCase();
  const typing = tag === "input" || tag === "textarea" || tag === "select" || e.target.isContentEditable;

  if (e.key === "Escape") {
    closeCtx();
    closeModal?.();
    el.eqPanel.hidden = true;
    if (typing) e.target.blur();
    return;
  }

  if (typing) return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === " " && e.target.closest("button, a")) return;

  switch (e.key) {
    case " ":
      e.preventDefault();
      player.toggle();
      break;
    case "ArrowRight":
      e.preventDefault();
      e.shiftKey ? player.next() : player.seekTo(player.audio.currentTime + 5);
      break;
    case "ArrowLeft":
      e.preventDefault();
      e.shiftKey ? player.prev() : player.seekTo(player.audio.currentTime - 5);
      break;
    case "ArrowUp":
      e.preventDefault();
      player.setVolume(player.audio.volume + 0.05);
      break;
    case "ArrowDown":
      e.preventDefault();
      player.setVolume(player.audio.volume - 0.05);
      break;
    case "/":
      e.preventDefault();
      el.search.focus();
      el.search.select();
      break;
    default:
      break;
  }

  const k = e.key.toLowerCase();
  if (k === "m") player.toggleMute();
  else if (k === "s") player.setShuffle(!player.shuffle);
  else if (k === "r") player.cycleRepeat();
  else if (k === "f" && player.current) toggleFavorite(player.current.id);
  else if (k === "q") {
    toggleNowPanel(true);
    setTab("queue");
  } else if (k === "e") {
    el.eqPanel.hidden = !el.eqPanel.hidden;
    if (!el.eqPanel.hidden) syncEqUI();
  }
}

function openShortcuts() {
  const rows = [
    ["Play / pause", "Space"],
    ["Next / previous", "Shift + → / ←"],
    ["Seek ±5s", "→ / ←"],
    ["Volume", "↑ / ↓"],
    ["Mute", "M"],
    ["Shuffle", "S"],
    ["Repeat", "R"],
    ["Favorite", "F"],
    ["Search", "/"],
    ["Queue", "Q"],
    ["Equalizer", "E"],
    ["Close / dismiss", "Esc"],
  ];
  const body = `<div class="keys">${rows
    .map(([label, key]) => `<div class="key-row"><span>${esc(label)}</span><kbd>${esc(key)}</kbd></div>`)
    .join("")}</div>`;
  modal({ title: "Keyboard shortcuts", body, width: "520px" });
}

/* ── misc ────────────────────────────────────────────────────────────────── */

function syncThemeButton() {
  const dark = store.settings.theme === "mocha";
  $("#btnTheme").innerHTML = `${icon(dark ? "moon" : "sun")}<span>${dark ? "Mocha" : "Latte"}</span>`;
}

function syncSettingsUI() {
  applyTheme();
  syncThemeButton();
  el.sortSelect.value = store.sortKey;
  el.btnSortDir.innerHTML = icon(store.sortDir === "asc" ? "arrow-up" : "arrow-down");
  el.viewToggle.querySelectorAll("button").forEach((b) =>
    b.classList.toggle("is-active", b.dataset.mode === store.viewMode),
  );
}

/* ── scan progress ───────────────────────────────────────────────────────── */

export function startScanWatch() {
  ui.lastScanRunning = true;
  const tick = async () => {
    try {
      const s = await api.scanStatus();
      if (s.running) {
        el.scanbar.classList.add("is-on");
        const pct = s.total ? Math.min(100, (s.done / s.total) * 100) : 0;
        el.scanFill.style.width = `${pct}%`;
        el.scanText.textContent = `Scanning… ${s.done}${s.total ? ` / ${s.total}` : ""}`;
        setTimeout(tick, 500);
      } else {
        const was = el.scanbar.classList.contains("is-on");
        el.scanbar.classList.remove("is-on");
        el.scanFill.style.width = "0%";
        if (was || ui.lastScanRunning) {
          ui.lastScanRunning = false;
          const raw = await api.state();
          hydrate(raw);
          renderAll();
          toast(`Library ready — ${store.tracks.length} tracks`);
        }
      }
    } catch {
      el.scanbar.classList.remove("is-on");
    }
  };
  tick();
}

/* ── player wiring ───────────────────────────────────────────────────────── */

export function bindPlayer() {
  player.on("track", (t) => {
    el.seekBuf.style.width = "0%";
    renderNowPlaying(t);
    renderTransport();
  });
  player.on("playing", () => renderTransport());
  player.on("time", (time) => {
    const dur = player.audio.duration;
    if (Number.isFinite(dur) && dur > 0) setProgress(time / dur);
    el.tCur.textContent = fmtTime(time);
    lyrics.update(time);
  });
  player.on("progress", () => {
    const a = player.audio;
    if (!a.buffered.length || !Number.isFinite(a.duration) || !a.duration) return;
    const end = a.buffered.end(a.buffered.length - 1);
    el.seekBuf.style.width = `${Math.min(100, (end / a.duration) * 100)}%`;
  });
  player.on("meta", () => {
    el.tDur.textContent = fmtTime(player.audio.duration || 0);
  });
  player.on("queue", () => {
    renderQueue();
    if (store.view === "playlist") renderSidebar();
  });
  player.on("modes", () => renderTransport());
  player.on("volume", () => renderVolume());
  player.on("error", () => toast("This file cannot be played by the browser engine"));
}

export { toast, promptDialog, confirmDialog, openFolderBrowser };
