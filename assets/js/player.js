/**
 * Audio engine: queue, transport, Web Audio equalizer, analyser and the
 * Media Session integration (hardware keys / OS overlay).
 */

import { api } from "./api.js";
import { saveSettings, track } from "./store.js";

export const EQ_FREQS = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];

export const EQ_PRESETS = {
  flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  warm: [3, 2.5, 1.5, 0.5, 0, -0.5, -1, -1.5, -1.5, -1],
  bass: [7, 6, 4.5, 2.5, 0.5, -1, -1.5, -1, 0, 0.5],
  vocal: [-2, -1.5, 0, 1.5, 3, 4, 3.5, 2, 0.5, -0.5],
  rock: [5, 4, 2, -1, -2, -0.5, 2, 3.5, 4.5, 4],
  pop: [-1, 0, 2, 3.5, 3, 0.5, -1, -1, 1, 2],
  jazz: [3, 2, 1, 2, -1.5, -1.5, 0, 1.5, 2.5, 3],
  electronic: [6, 5, 2, 0, -2, 2, 1, 1.5, 4, 5],
  classical: [4, 3, 2, 1, -1, -1, 0, 2, 3, 4],
  night: [-3, -2, 0, 2, 3, 3, 2, 0, -2, -3],
};

export class Player {
  constructor(audio, canvas) {
    this.audio = audio;
    this.canvas = canvas;
    this.entries = [];
    this.index = -1;
    this.baseOrder = [];
    this.shuffle = false;
    this.repeat = "off";
    this.rate = 1;
    this.ctx = null;
    this.filters = [];
    this.analyser = null;
    this.gains = new Array(10).fill(0);
    this.eqEnabled = false;
    this._listeners = new Map();
    this._raf = 0;
    this._lastDraw = -Infinity;
    this._data = null;
    this._levels = new Float32Array(40);

    this.audio.preload = "auto";
    this.audio.addEventListener("ended", () => this._onEnded());
    this.audio.addEventListener("error", () => this.emit("error", this.current));
    this.audio.addEventListener("timeupdate", () => this.emit("time", this.audio.currentTime));
    this.audio.addEventListener("progress", () => this.emit("progress"));
    this.audio.addEventListener("play", () => this.emit("playing", true));
    this.audio.addEventListener("pause", () => this.emit("playing", false));
    this.audio.addEventListener("loadedmetadata", () => this.emit("meta"));

    if (canvas) {
      this._motion = window.matchMedia("(prefers-reduced-motion: reduce)");
      this._onMotionChange = () => this.drawVisualizer();
      this._motion.addEventListener("change", this._onMotionChange);
      this._resize = new ResizeObserver(() => this.drawVisualizer());
      this._resize.observe(canvas);
      this.on("playing", () => this.drawVisualizer());
      this.on("track", () => {
        this._levels.fill(0);
        this.drawVisualizer();
      });
    }
  }

  /* ── events ───────────────────────────────────────────────────────────── */
  on(evt, fn) {
    if (!this._listeners.has(evt)) this._listeners.set(evt, new Set());
    this._listeners.get(evt).add(fn);
    return () => this._listeners.get(evt)?.delete(fn);
  }
  emit(evt, payload) {
    this._listeners.get(evt)?.forEach((fn) => fn(payload));
  }

  /* ── queue ────────────────────────────────────────────────────────────── */
  get queue() {
    return this.entries.map((entry) => entry.id);
  }

  get current() {
    return track(this.entries[this.index]?.id) || null;
  }

  get playing() {
    return !this.audio.paused && !this.audio.ended;
  }

  setQueue(ids, startIndex = 0, autoplay = true) {
    const start = ids.slice(0, Math.max(0, startIndex)).filter((id) => track(id)).length;
    const clean = ids.filter((id) => track(id)).map((id) => ({ id }));
    if (!clean.length) return;
    this.baseOrder = [...clean];
    const index = Math.min(start, clean.length - 1);
    this.entries = this.shuffle ? this._shuffledFrom(clean, index) : clean;
    this.playAt(this.shuffle ? 0 : index, autoplay);
  }

  _shuffledFrom(ids, startIndex) {
    const first = ids[startIndex];
    const rest = ids.filter((_, i) => i !== startIndex);
    for (let i = rest.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [rest[i], rest[j]] = [rest[j], rest[i]];
    }
    return [first, ...rest];
  }

  playAt(i, autoplay = true) {
    const t = track(this.entries[i]?.id);
    if (!t) return;
    this.index = i;

    this.audio.src = api.streamUrl(t.id);
    this.audio.load();
    if (autoplay) this._play();
    this._applyRate();
    this.emit("track", t);
    this._mediaSession(t);
    saveSettings({ last_track: t.id, last_position: 0 });
  }

  async _play() {
    this._ensureGraph();
    if (this.ctx?.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
    try {
      await this.audio.play();
    } catch (error) {
      if (error.name === "NotAllowedError" && this.audio.paused) {
        this.emit("playing", false);
      }
    }
  }

  toggle() {
    if (!this.current) return;
    if (!this.playing) this._play();
    else this.audio.pause();
  }

  play() {
    if (this.current) this._play();
  }
  pause() {
    this.audio.pause();
  }

  next(auto = false) {
    if (!this.entries.length) return;
    let i = this.index + 1;
    while (i < this.entries.length && !track(this.entries[i].id)) i++;
    if (i < this.entries.length) this.playAt(i);
    else if (auto) {
      this.audio.currentTime = 0;
      this.emit("playing", false);
    }
  }

  prev() {
    if (!this.entries.length) return;
    if (this.audio.currentTime > 3) {
      this.audio.currentTime = 0;
      return;
    }
    this.playAt(Math.max(0, this.index - 1));
  }

  _onEnded() {
    if (!this.audio.loop) this.next(true);
  }

  seekTo(seconds) {
    if (!Number.isFinite(seconds) || !Number.isFinite(this.audio.duration)) return;
    this.audio.currentTime = Math.max(0, Math.min(seconds, this.audio.duration));
    this.emit("time", this.audio.currentTime);
  }

  /* ── queue editing ────────────────────────────────────────────────────── */
  addToQueue(id, next = false) {
    if (!track(id)) return;
    if (!this.entries.length) {
      this.setQueue([id], 0, false);
      return;
    }
    const entry = { id };
    const at = next ? this.index + 1 : this.entries.length;
    const baseAt = next ? this.baseOrder.indexOf(this.entries[this.index]) + 1 : this.baseOrder.length;
    this.entries.splice(at, 0, entry);
    this.baseOrder.splice(baseAt, 0, entry);
    this.emit("queue");
  }

  removeFromQueue(pos) {
    const entry = this.entries[pos];
    if (!entry) return;
    this.entries.splice(pos, 1);
    this.baseOrder.splice(this.baseOrder.indexOf(entry), 1);
    if (pos === this.index) {
      if (this.entries.length) this.playAt(Math.min(pos, this.entries.length - 1), this.playing);
      else this.clearQueue(false);
      return;
    }
    if (pos < this.index) this.index--;
    this.emit("queue");
  }

  clearQueue(keepCurrent = true) {
    if (keepCurrent && this.current) {
      this.entries = [this.entries[this.index]];
      this.index = 0;
    } else {
      this.entries = [];
      this.index = -1;
      this.audio.pause();
      this.audio.removeAttribute("src");
      this.audio.load();
      if (navigator.mediaSession) navigator.mediaSession.metadata = null;
      saveSettings({ last_track: null, last_position: 0 });
      this.emit("track", null);
    }
    this.baseOrder = [...this.entries];
    this.emit("queue");
  }

  moveInQueue(from, to) {
    if (from === to || from < 0 || to < 0) return;
    if (from >= this.entries.length || to >= this.entries.length) return;
    const [item] = this.entries.splice(from, 1);
    this.entries.splice(to, 0, item);
    if (!this.shuffle) this.baseOrder = [...this.entries];
    if (from === this.index) this.index = to;
    else if (from < this.index && to >= this.index) this.index--;
    else if (from > this.index && to <= this.index) this.index++;
    this.emit("queue");
  }

  /* ── modes ────────────────────────────────────────────────────────────── */
  setShuffle(on) {
    if (on !== this.shuffle && this.entries.length) {
      const current = this.entries[this.index];
      this.entries = on ? this._shuffledFrom(this.entries, this.index) : [...this.baseOrder];
      this.index = this.entries.indexOf(current);
    }
    this.shuffle = on;
    saveSettings({ shuffle: on });
    this.emit("queue");
    this.emit("modes");
  }

  setRepeat(enabled, { persist = true } = {}) {
    this.repeat = enabled ? "one" : "off";
    this.audio.loop = enabled;
    if (persist) saveSettings({ repeat: this.repeat });
    this.emit("modes");
  }

  cycleRepeat() {
    this.setRepeat(this.repeat !== "one");
  }

  setRate(rate) {
    this.rate = Math.min(2, Math.max(0.5, rate));
    this._applyRate();
    saveSettings({ rate: this.rate });
    return this.rate;
  }
  _applyRate() {
    this.audio.playbackRate = this.rate;
    this.audio.preservesPitch = true;
    this.audio.mozPreservesPitch = true;
  }

  setVolume(v, { persist = true } = {}) {
    const vol = Math.min(1, Math.max(0, v));
    this.audio.volume = vol;
    if (vol > 0 && this.audio.muted) this.audio.muted = false;
    if (persist) saveSettings({ volume: vol });
    this.emit("volume", vol);
    return vol;
  }

  toggleMute() {
    this.audio.muted = !this.audio.muted;
    saveSettings({ muted: this.audio.muted });
    this.emit("volume", this.audio.muted ? 0 : this.audio.volume);
    return this.audio.muted;
  }

  /* ── equalizer ────────────────────────────────────────────────────────── */
  _ensureGraph() {
    if (this.ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    try {
      this.ctx = new AC();
      const src = this.ctx.createMediaElementSource(this.audio);
      const preamp = this.ctx.createGain();
      preamp.gain.value = 0.92;

      let node = src;
      node.connect(preamp);
      node = preamp;

      this.filters = EQ_FREQS.map((freq, i) => {
        const f = this.ctx.createBiquadFilter();
        f.type = i === 0 ? "lowshelf" : i === EQ_FREQS.length - 1 ? "highshelf" : "peaking";
        f.frequency.value = freq;
        f.Q.value = 1.1;
        f.gain.value = this.eqEnabled ? this.gains[i] : 0;
        node.connect(f);
        node = f;
        return f;
      });

      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 512;
      this.analyser.smoothingTimeConstant = 0.68;
      node.connect(this.analyser);
      this.analyser.connect(this.ctx.destination);
      this._data = new Uint8Array(this.analyser.frequencyBinCount);
    } catch {
      this.ctx = null;
    }
  }

  applyEQ() {
    this._ensureGraph();
    this.filters.forEach((f, i) => {
      const target = this.eqEnabled ? this.gains[i] : 0;
      if (this.ctx) f.gain.setTargetAtTime(target, this.ctx.currentTime, 0.02);
      else f.gain.value = target;
    });
  }

  setEqGain(index, value) {
    this.gains[index] = Math.max(-12, Math.min(12, value));
    this.applyEQ();
    saveSettings({ eq_gains: [...this.gains] });
  }

  setEqPreset(name) {
    const preset = EQ_PRESETS[name];
    if (!preset) return;
    this.gains = [...preset];
    this.applyEQ();
    saveSettings({ eq_preset: name, eq_gains: [...this.gains] });
  }

  setEqEnabled(on) {
    this.eqEnabled = on;
    this.applyEQ();
    saveSettings({ eq_enabled: on });
  }

  /* ── visualizer ───────────────────────────────────────────────────────── */
  drawVisualizer() {
    if (!this.canvas || this._raf) return;
    this._raf = requestAnimationFrame((now) => {
      this._raf = 0;
      const canvas = this.canvas;
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (!w || !h) {
        if (canvas.width || canvas.height) {
          canvas.width = canvas.height = 0;
        }
        return;
      }
      if (now - this._lastDraw < 32) {
        this.drawVisualizer();
        return;
      }
      this._lastDraw = now;

      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const dpr = window.devicePixelRatio || 1;
      const width = Math.round(w * dpr);
      const height = Math.round(h * dpr);
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = getComputedStyle(canvas).color;

      const live = this.playing && this.analyser && !this._motion.matches;
      if (live) this.analyser.getByteFrequencyData(this._data);
      const count = this._levels.length;
      const stride = w / count;
      const barW = stride * 0.72;
      let settling = false;
      for (let i = 0; i < count; i++) {
        let target = 0;
        if (live) {
          const from = Math.floor(i * this._data.length * 0.7 / count);
          const to = Math.floor((i + 1) * this._data.length * 0.7 / count);
          for (let j = from; j < to; j++) target = Math.max(target, this._data[j] / 255);
        }

        const level = this._levels[i];
        const easing = target > level ? 0.35 : 0.13;
        const next = this._motion.matches || Math.abs(target - level) < 0.005
          ? target
          : level + (target - level) * easing;
        this._levels[i] = next;
        settling ||= next > 0;

        const barH = 2 + next * (h - 2);
        const x = i * stride + (stride - barW) / 2;
        ctx.globalAlpha = 0.3 + next * 0.6;
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(x, h - barH, barW, barH, barW / 2);
        else ctx.rect(x, h - barH, barW, barH);
        ctx.fill();
      }
      if (live || settling) this.drawVisualizer();
    });
  }

  destroy() {
    cancelAnimationFrame(this._raf);
    this._resize?.disconnect();
    this._motion?.removeEventListener("change", this._onMotionChange);
  }

  /* ── media session ────────────────────────────────────────────────────── */
  _mediaSession(t) {
    if (!("mediaSession" in navigator)) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: t.title || t.file_name,
        artist: t.artist || "Unknown artist",
        album: t.album || "",
        artwork: t.has_art
          ? [{ src: new URL(api.artUrl(t.id, "thumb"), location.href).href, type: "image/jpeg" }]
          : [],
      });
      const set = (action, fn) => {
        try {
          navigator.mediaSession.setActionHandler(action, fn);
        } catch {}
      };
      set("play", () => this.play());
      set("pause", () => this.pause());
      set("nexttrack", () => this.next());
      set("previoustrack", () => this.prev());
      set("seekto", (e) => this.seekTo(e.seekTime));
    } catch {}
  }
}
