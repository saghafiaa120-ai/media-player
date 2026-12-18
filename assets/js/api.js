/**
 * Thin wrapper around the Rust HTTP API.
 * Every call throws on non-2xx so callers can `.catch()` once.
 */

async function request(url, options = {}) {
  const res = await fetch(url, {
    headers: options.body ? { "Content-Type": "application/json" } : undefined,
    ...options,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`${res.status} ${res.statusText}${text ? ` — ${text}` : ""}`);
  }
  const type = res.headers.get("Content-Type") || "";
  if (type.includes("application/json")) return res.json();
  return res.text();
}

const get = (url) => request(url);
const post = (url, body) => request(url, { method: "POST", body: JSON.stringify(body ?? {}) });
const put = (url, body) => request(url, { method: "PUT", body: JSON.stringify(body ?? {}) });
const patch = (url, body) => request(url, { method: "PATCH", body: JSON.stringify(body ?? {}) });
const del = (url, body) =>
  request(url, {
    method: "DELETE",
    body: body ? JSON.stringify(body) : undefined,
  });

export const api = {
  state: () => get("/api/state"),

  scan: () => post("/api/scan"),
  scanStatus: () => get("/api/scan/status"),

  addFolder: (path) => post("/api/folders", { path }),
  pickFolder: () => post("/api/folders/pick"),
  removeFolder: (path) => del("/api/folders", { path }),

  favorite: (id, value) => post("/api/favorite", { id, value }),

  createPlaylist: (name) => post("/api/playlists", { name }),
  renamePlaylist: (id, name) => patch(`/api/playlists/${id}`, { name }),
  deletePlaylist: (id) => del(`/api/playlists/${id}`),
  addToPlaylist: (id, trackId, position) =>
    post(`/api/playlists/${id}/tracks`, { id: trackId, position }),
  removeFromPlaylist: (id, trackId) => del(`/api/playlists/${id}/tracks/${trackId}`),
  reorderPlaylist: (id, ids) => put(`/api/playlists/${id}/tracks`, { ids }),

  settings: (settings) => put("/api/settings", settings),
  reveal: (id) => post("/api/reveal", { id }),

  fs: (path) => get(`/api/fs?path=${encodeURIComponent(path ?? "")}`),

  streamUrl: (id) => `/api/stream/${id}`,
  artUrl: (id, size) => `/api/art/${id}${size ? `?size=${size}` : ""}`,
  lyrics: (id) => get(`/api/lyrics/${id}`),
};
