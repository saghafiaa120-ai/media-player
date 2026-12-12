/**
 * LRC parsing + a small synced-lyrics view.
 * Falls back to plain text when the file has no timestamps.
 */

import { api } from "./api.js";

const TIME_TAG = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;

export function parseLrc(text) {
  const lines = [];
  let synced = false;

  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (/^\[(ar|ti|al|by|offset|re|ve|length):/i.test(line)) continue;

    TIME_TAG.lastIndex = 0;
    const stamps = [];
    let m;
    while ((m = TIME_TAG.exec(line))) {
      const min = Number(m[1]);
      const sec = Number(m[2]);
      const frac = m[3] ? Number(m[3].padEnd(3, "0").slice(0, 3)) / 1000 : 0;
      stamps.push(min * 60 + sec + frac);
    }
    const content = line.replace(TIME_TAG, "").trim();
    if (!content) continue;

    if (stamps.length) {
      synced = true;
      for (const t of stamps) lines.push({ t, text: content });
    } else {
      lines.push({ t: null, text: content });
    }
  }

  if (synced) lines.sort((a, b) => a.t - b.t);
  return { lines, synced };
}

export class LyricsView {
  constructor(root) {
    this.root = root;
    this.lines = [];
    this.synced = false;
    this.active = -1;
    this.nodes = [];
    this.trackId = null;
  }

  async load(trackId) {
    if (this.trackId === trackId) return;
    this.trackId = trackId;
    const request = this.request = Symbol();
    this.reset();
    if (!trackId) return;

    this.root.innerHTML = `<div class="lyrics-empty">Looking for lyrics…</div>`;
    try {
      const text = await api.lyrics(trackId);
      if (this.request === request) this.set(text);
    } catch {
      if (this.request === request) {
        this.root.innerHTML = `<div class="lyrics-empty">No lyrics found.<br>Drop a <code>.lrc</code> file next to the song.</div>`;
      }
    }
  }

  reset() {
    this.lines = [];
    this.nodes = [];
    this.active = -1;
    this.root.innerHTML = "";
  }

  set(text) {
    const { lines, synced } = parseLrc(text);
    this.lines = lines;
    this.synced = synced;
    this.active = -1;
    this.root.innerHTML = "";

    if (!lines.length) {
      this.root.innerHTML = `<div class="lyrics-empty">Lyrics file is empty.</div>`;
      return;
    }

    const wrap = document.createElement("div");
    wrap.className = "lyrics";
    this.nodes = lines.map((line, i) => {
      const el = document.createElement("div");
      el.className = "lyric-line";
      el.textContent = line.text;
      if (line.t != null) {
        el.dataset.time = String(line.t);
        el.addEventListener("click", () => this.onSeek?.(line.t));
      }
      wrap.appendChild(el);
      return el;
    });
    this.root.appendChild(wrap);
  }

  update(time) {
    if (!this.synced || !this.lines.length) return;
    let idx = -1;
    for (let i = 0; i < this.lines.length; i++) {
      if (this.lines[i].t <= time + 0.25) idx = i;
      else break;
    }
    if (idx === this.active) return;
    this.active = idx;
    this.nodes.forEach((n, i) => n.classList.toggle("is-active", i === idx));
    const node = this.nodes[idx];
    if (node) {
      const box = this.root;
      const top = node.offsetTop - box.clientHeight / 2 + node.clientHeight / 2;
      box.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
    }
  }
}
