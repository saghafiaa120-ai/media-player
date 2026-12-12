/**
 * Entry point: load the library, wire the audio engine to the UI, restore the
 * last session and keep the scan progress bar in sync.
 */

import { api } from "./api.js";
import { Player } from "./player.js";
import { hydrate, saveSettings, store } from "./store.js";
import { bindPlayer, initUI, startScanWatch } from "./ui.js";

async function boot() {
  let raw;
  try {
    raw = await api.state();
  } catch (err) {
    document.body.innerHTML = `<div style="display:grid;place-items:center;height:100vh;font-family:system-ui;color:#8d7663">
      <div style="text-align:center">
        <h2 style="color:#3b2b1f">Latte Music is not reachable</h2>
        <p style="margin-top:8px">Start the Rust server, then reload this page.</p>
        <p style="margin-top:8px;font-size:12px;opacity:.7">${String(err.message || err)}</p>
      </div></div>`;
    return;
  }

  hydrate(raw);

  const audio = document.getElementById("audio");
  const player = new Player(audio, document.getElementById("viz"));

  // restore persisted playback settings
  player.eqEnabled = !!store.settings.eq_enabled;
  player.gains = Array.isArray(store.settings.eq_gains) && store.settings.eq_gains.length === 10
    ? [...store.settings.eq_gains]
    : new Array(10).fill(0);
  player.setRepeat(["one", "all"].includes(store.settings.repeat), { persist: false });
  player.shuffle = !!store.settings.shuffle;
  player.rate = store.settings.rate || 1;

  audio.volume = typeof store.settings.volume === "number" ? store.settings.volume : 0.8;
  audio.muted = !!store.settings.muted;
  audio.playbackRate = player.rate;
  audio.preservesPitch = true;

  initUI(player);
  bindPlayer();

  // Resume the last track (paused) with the whole library as the queue.
  const lastId = store.settings.last_track;
  const resumeAt = Number(store.settings.last_position) || 0;
  if (lastId && store.byId.has(lastId)) {
    const ids = store.tracks.map((t) => t.id);
    const index = Math.max(0, ids.indexOf(lastId));
    player.setQueue(ids, index, false);
    const restore = () => {
      if (player.current?.id !== lastId) return;
      if (resumeAt > 0 && resumeAt < (audio.duration || Infinity) - 2) {
        audio.currentTime = resumeAt;
      }
      store.settings.last_position = audio.currentTime;
    };
    if (audio.readyState >= 1) restore();
    else audio.addEventListener("loadedmetadata", restore, { once: true });
  }

  startScanWatch();

  // remember the position, but don't hammer the API
  setInterval(() => {
    if (!audio.paused && player.current) {
      saveSettings({ last_track: player.current.id, last_position: audio.currentTime });
    }
  }, 10000);
  audio.addEventListener("pause", () => {
    if (player.current) saveSettings({ last_position: audio.currentTime });
  });

  // clicking anywhere unlocks the AudioContext for the equalizer
  const unlock = () => {
    if (player.ctx?.state === "suspended") player.ctx.resume().catch(() => {});
  };
  document.addEventListener("pointerdown", unlock, { passive: true });

  console.info("%cLatte Music", "color:#a9744f;font-weight:700", `v${store.version} · ${store.tracks.length} tracks`);
}

boot();
