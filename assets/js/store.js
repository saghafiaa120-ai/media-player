/**
 * Client-side state: the library snapshot plus everything derived from it
 * (filtering, sorting, album/artist grouping, persistence of settings).
 */

import { api } from "./api.js";

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export const store = {
  ready: false,
  version: "",
  tracks: [],
  byId: new Map(),
  playlists: [],
  favorites: new Set(),
  folders: [],
  settings: {},
  scan: { running: false, total: 0, done: 0, error: null },

  // ui state (not persisted, except sort/viewMode which live in settings)
  view: "songs",
  playlistId: null,
  collection: null,
  query: "",
  sortKey: "title",
  sortDir: "asc",
  viewMode: "list",
  selection: new Set(),
};

const listeners = new Set();
export const subscribe = (fn) => (listeners.add(fn), () => listeners.delete(fn));
export const emit = () => listeners.forEach((fn) => fn());

export function hydrate(raw) {
  store.version = raw.version || "";
  store.tracks = raw.tracks || [];
  store.byId = new Map(store.tracks.map((t) => [t.id, t]));
  store.playlists = raw.playlists || [];
  store.favorites = new Set(raw.favorites || []);
  store.folders = raw.folders || [];
  store.settings = raw.settings || {};
  store.scan = raw.scan || store.scan;
  store.sortKey = store.settings.sort || "title";
  store.sortDir = store.settings.sort_dir || "asc";
  store.viewMode = store.settings.view === "grid" ? "grid" : "list";
  store.ready = true;
}

/* ── helpers ─────────────────────────────────────────────────────────────── */

export const track = (id) => store.byId.get(id);
export const isFavorite = (id) => store.favorites.has(id);
export const artistOf = (t) => t.artist?.trim() || t.album_artist?.trim() || "Unknown artist";
export const albumOf = (t) => t.album?.trim() || "Unknown album";

export function fmtTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const s = Math.floor(seconds % 60);
  const m = Math.floor((seconds / 60) % 60);
  const h = Math.floor(seconds / 3600);
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${m}:${String(s).padStart(2, "0")}`;
}

export function fmtLongDuration(ms) {
  const total = Math.round(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.round((total % 3600) / 60);
  if (h > 0) return `${h} hr ${m} min`;
  return `${m} min`;
}

export function fmtBytes(bytes) {
  if (!bytes) return "—";
  const units = ["B", "KB", "MB", "GB"];
  let i = 0;
  let n = bytes;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(n >= 10 || i === 0 ? 0 : 1)} ${units[i]}`;
}

export function qualityOf(t) {
  if (!t) return "";
  const bits = [];
  if (t.bit_depth && t.bit_depth > 16) bits.push(`${t.bit_depth}-bit`);
  if (t.sample_rate) bits.push(`${(t.sample_rate / 1000).toFixed(t.sample_rate % 1000 ? 1 : 0)} kHz`);
  if (t.bitrate) bits.push(`${Math.round(t.bitrate)} kbps`);
  return bits.join(" · ");
}

/* ── selectors ───────────────────────────────────────────────────────────── */

export function activePlaylist() {
  return store.playlists.find((p) => p.id === store.playlistId) || null;
}

export function playlistTracks(pl) {
  if (!pl) return [];
  return pl.tracks.map((id) => store.byId.get(id)).filter(Boolean);
}

function baseList() {
  switch (store.view) {
    case "favorites":
      return store.tracks.filter((t) => store.favorites.has(t.id));
    case "playlist":
      return playlistTracks(activePlaylist());
    case "collection":
      return (store.collection?.ids || []).map((id) => store.byId.get(id)).filter(Boolean);
    default:
      return store.tracks;
  }
}

function sortValue(t, key) {
  switch (key) {
    case "artist":
      return t.artist || t.album_artist || "";
    case "album":
      return t.album || "";
    case "duration":
      return t.duration_ms;
    case "year":
      return t.year || 0;
    case "added":
      return t.added_at || 0;
    case "format":
      return t.format || "";
    default:
      return t.title || t.file_name || "";
  }
}

export function visibleTracks() {
  let list = baseList();

  const q = store.query.trim().toLowerCase();
  if (q) {
    list = list.filter((t) =>
      `${t.title} ${t.artist} ${t.album} ${t.album_artist} ${t.genre} ${t.file_name}`
        .toLowerCase()
        .includes(q),
    );
  }

  const dir = store.sortDir === "desc" ? -1 : 1;
  const key = store.sortKey;
  const sorted = [...list].sort((a, b) => {
    const va = sortValue(a, key);
    const vb = sortValue(b, key);
    let cmp;
    if (typeof va === "number" || typeof vb === "number") cmp = (va || 0) - (vb || 0);
    else cmp = collator.compare(String(va || ""), String(vb || ""));
    if (cmp !== 0) return cmp * dir;
    // Stable, musical tie-breakers.
    return (
      collator.compare(a.artist || "", b.artist || "") ||
      collator.compare(a.album || "", b.album || "") ||
      (a.disc_no || 0) - (b.disc_no || 0) ||
      (a.track_no || 0) - (b.track_no || 0) ||
      collator.compare(a.path || "", b.path || "")
    );
  });
  return sorted;
}

export function groups(kind) {
  const map = new Map();
  for (const t of store.tracks) {
    const title = kind === "album" ? albumOf(t) : artistOf(t);
    const sub = kind === "album" ? t.album_artist?.trim() || artistOf(t) : "";
    const key = `${title.toLowerCase()}\u0000${sub.toLowerCase()}`;
    let g = map.get(key);
    if (!g) {
      g = { key, title, subtitle: sub, ids: [], artId: null, duration: 0, year: t.year || 0 };
      map.set(key, g);
    }
    g.ids.push(t.id);
    g.duration += t.duration_ms || 0;
    if (!g.artId && t.has_art) g.artId = t.id;
    if (!g.year && t.year) g.year = t.year;
  }
  const out = [...map.values()];
  out.sort((a, b) => collator.compare(a.title, b.title));
  for (const g of out) g.duration = Math.round(g.duration / 1000);
  return out;
}

export function totalDuration(list) {
  return list.reduce((sum, t) => sum + (t.duration_ms || 0), 0);
}

/* ── settings ────────────────────────────────────────────────────────────── */

let saveTimer = null;
export function saveSettings(patch = {}) {
  Object.assign(store.settings, patch);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    api.settings(store.settings).catch(() => {});
  }, 450);
}

export function applyTheme() {
  const theme = store.settings.theme === "mocha" ? "mocha" : "latte";
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme === "mocha" ? "dark" : "light";
  return theme;
}
