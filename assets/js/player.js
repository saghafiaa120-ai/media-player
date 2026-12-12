/**
 * Audio engine: queue, transport, Web Audio equalizer, analyser and the
 * Media Session integration (hardware keys / OS overlay).
 */

import { api } from "./api.js";
import { saveSettings, store, track } from "./store.js";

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

export const REPEAT_ORDER = ["off", "all", "one"];

export class Player {
  constructor(audio, canvas) {
    this.audio = audio;
    this.canvas = canvas;
    this.queue = [];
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
    this._data = null;

    this.audio.preload = "auto";
    this.audio.addEventListener("ended", () => this._onEnded());
    this.audio.addEventListener("error", () => this.emit("error", this.current));
    this.audio.addEventListener("timeupdate", () => this.emit("time", this.audio.currentTime));
    this.audio.addEventListener("progress", () => this.emit("progress"));
    this.audio.addEventListener("play", () => this.emit("playing", true));
    this.audio.addEventListener("pause", () => this.emit("playing", false));
    this.audio.addEventListener("loadedmetadata", () => this.emit("meta"));

    this._startVisualizer();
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
  get current() {
    return track(this.queue[this.index]) || null;
  }

  setQueue(ids, startIndex = 0, autoplay = true) {
    const clean = ids.filter((id) => track(id));
    if (!clean.length) return;
    this.baseOrder = [...clean];
    this.queue = this.shuffle ? this._shuffledFrom(clean, startIndex) : clean;
    this.index = this.shuffle ? 0 : Math.min(startIndex, clean.length - 1);
    this.playAt(this.index, autoplay);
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
    if (i < 0 || i >= this.queue.length) return;
    this.index = i;
    const t = this.current;
    if (!t) return;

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
      try {
        await this.ctx.resume();
      } catch {}
    }
    try {
      await this.audio.play();
    } catch {
      this.emit("playing", false);
    }
  }

  toggle() {
    if (!this.queue.length) return;
    if (this.audio.paused) this._play();
    else this.audio.pause();
  }

  play() {
    if (this.queue.length) this._play();
  }
  pause() {
    this.audio.pause();
  }

  next(auto = false) {
    if (!this.queue.length) return;
    let i = this.index + 1;
    if (i >= this.queue.length) {
      if (this.repeat === "all") i = 0;
      else {
        if (auto) {
          this.audio.pause();
          this.audio.currentTime = 0;
          this.emit("playing", false);
        }
        return;
      }
    }
    this.playAt(i);
  }

  prev() {
    if (!this.queue.length) return;
    if (this.audio.currentTime > 3) {
      this.audio.currentTime = 0;
      return;
    }
    let i = this.index - 1;
    if (i < 0) i = this.repeat === "all" ? this.queue.length - 1 : 0;
    this.playAt(i);
  }

  _onEnded() {
    if (this.repeat === "one") {
      this.audio.currentTime = 0;
      this._play();
      return;
    }
    this.next(true);
  }

  seekTo(seconds) {
    if (!Number.isFinite(this.audio.duration)) return;
    this.audio.currentTime = Math.max(0, Math.min(seconds, this.audio.duration));
    this.emit("time", this.audio.currentTime);
  }

  /* ── queue editing ────────────────────────────────────────────────────── */
  addToQueue(id, next = false) {
    if (!track(id)) return;
    if (!this.queue.length) {
      this.setQueue([id], 0, false);
      return;
    }
    const at = next ? this.index + 1 : this.queue.length;
    this.queue.splice(at, 0, id);
    if (next) this.baseOrder.splice(this.index + 1, 0, id);
    this.emit("queue");
  }

  removeFromQueue(pos) {
    if (pos < 0 || pos >= this.queue.length) return;
    if (pos === this.index) {
      this.queue.splice(pos, 1);
      if (!this.queue.length) {
        this.audio.pause();
        this.audio.removeAttribute("src");
        this.index = -1;
        this.emit("track", null);
        this.emit("queue");
        return;
      }
      this.playAt(Math.min(pos, this.queue.length - 1));
      return;
    }
    this.queue.splice(pos, 1);
    if (pos < this.index) this.index--;
    this.emit("queue");
  }

  clearQueue(keepCurrent = true) {
    if (keepCurrent && this.current) {
      const cur = this.queue[this.index];
      this.queue = [cur];
      this.index = 0;
    } else {
      this.queue = [];
      this.index = -1;
      this.audio.pause();
      this.audio.removeAttribute("src");
      this.emit("track", null);
    }
    this.baseOrder = [...this.queue];
    this.emit("queue");
  }

  moveInQueue(from, to) {
    if (from === to || from < 0 || to < 0) return;
    if (from >= this.queue.length || to >= this.queue.length) return;
    const [item] = this.queue.splice(from, 1);
    this.queue.splice(to, 0, item);
    if (from === this.index) this.index = to;
    else if (from < this.index && to >= this.index) this.index--;
    else if (from > this.index && to <= this.index) this.index++;
    this.emit("queue");
  }

  /* ── modes ────────────────────────────────────────────────────────────── */
  setShuffle(on) {
    this.shuffle = on;
    const cur = this.queue[this.index];
    if (on) {
      const startIdx = this.queue.indexOf(cur);
      this.queue = this._shuffledFrom(this.queue, Math.max(0, startIdx));
      this.index = 0;
    } else if (this.baseOrder.length) {
      this.queue = [...this.baseOrder];
      this.index = Math.max(0, this.queue.indexOf(cur));
    }
    saveSettings({ shuffle: on });
    this.emit("queue");
    this.emit("modes");
  }

  cycleRepeat() {
    const next = REPEAT_ORDER[(REPEAT_ORDER.indexOf(this.repeat) + 1) % REPEAT_ORDER.length];
    this.repeat = next;
    saveSettings({ repeat: next });
    this.emit("modes");
    return next;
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
      this.analyser.fftSize = 128;
      this.analyser.smoothingTimeConstant = 0.82;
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
  _startVisualizer() {
    const draw = () => {
      this._raf = requestAnimationFrame(draw);
      const canvas = this.canvas;
      if (!canvas || !canvas.offsetParent) return;
      const dpr = window.devicePixelRatio || 1;
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (!w || !h) return;
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      const ctx = canvas.getContext("2d");
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const accent = getComputedStyle(document.documentElement)
        .getPropertyValue("--accent")
        .trim() || "#a9744f";

      // Idle: a soft sine line. Playing: real spectrum bars.
      if (!this.analyser || this.audio.paused) {
        ctx.beginPath();
        for (let x = 0; x <= w; x += 4) {
          const y = h * 0.55 + Math.sin(x / 44 + performance.now() / 750) * h * 0.09;
          if (x === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = accent;
        ctx.globalAlpha = 0.3;
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.globalAlpha = 1;
        return;
      }

      this.analyser.getByteFrequencyData(this._data);
      const bins = this._data.length;
      const count = 40;
      const gap = 2;
      const barW = Math.max(1.5, (w - gap * (count - 1)) / count);

      ctx.fillStyle = accent;
      for (let i = 0; i < count; i++) {
        const from = Math.floor((i / count) * bins * 0.75);
        const to = Math.max(from + 1, Math.floor(((i + 1) / count) * bins * 0.75));
        let sum = 0;
        for (let j = from; j < to; j++) sum += this._data[j] || 0;
        const level = sum / (to - from) / 255;
        const barH = Math.max(2, level * h * 0.95);
        const x = i * (barW + gap);
        const y = h - barH;
        ctx.globalAlpha = 0.35 + level * 0.6;
        const r = Math.min(barW / 2, 3);
        ctx.beginPath();
        ctx.roundRect?.(x, y, barW, barH, r);
        if (!ctx.roundRect) ctx.rect(x, y, barW, barH);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    };
    draw();
  }

  destroy() {
    cancelAnimationFrame(this._raf);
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
          ? [{ src: new URL(api.artUrl(t.id), location.href).href, sizes: "512x512", type: "image/jpeg" }]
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
