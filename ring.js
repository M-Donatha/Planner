/* --------------------------------------------------------------------------
   Alarm sound: built-in tones, your own audio file, volume, how long it rings.
   Loaded before main.js. Settings live in localStorage; the custom sound and a
   copy of the tasks live in IndexedDB so the service worker can read them.
   -------------------------------------------------------------------------- */

const SETTINGS_KEY = 'studyplanner-settings';
const DEFAULT_SETTINGS = { tone: 'classic', volume: 0.7, ringSeconds: 15, vibrate: true };

const loadSettings = () => {
  try {
    return { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY)) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
};
let settings = loadSettings();

/* ---- IndexedDB helpers (same database the service worker reads) ---- */
const openDb = () => new Promise((resolve, reject) => {
  const req = indexedDB.open('studyplanner', 1);
  req.onupgradeneeded = () => req.result.createObjectStore('kv');
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});
const idbGet = async (key) => {
  try {
    const db = await openDb();
    return await new Promise((res) => {
      const q = db.transaction('kv').objectStore('kv').get(key);
      q.onsuccess = () => res(q.result);
      q.onerror = () => res(undefined);
    });
  } catch { return undefined; }
};
const idbSet = async (key, value) => {
  try {
    const db = await openDb();
    await new Promise((res) => {
      const tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').put(value, key);
      tx.oncomplete = res;
      tx.onerror = res;
    });
  } catch { /* storage blocked: the app still works */ }
};

const saveSettings = () => {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch { /* ignore */ }
  idbSet('settings', settings);
};

/* ---- Built-in tones: [frequency, start, duration] ---- */
const TONES = {
  classic: { name: 'Classic beep', type: 'sine', notes: [[740, 0, 0.2], [740, 0.25, 0.2], [740, 0.5, 0.2]] },
  chime: { name: 'Soft chime', type: 'sine', notes: [[523, 0, 0.5], [659, 0.3, 0.5], [784, 0.6, 0.8]] },
  bell: { name: 'Bell', type: 'triangle', notes: [[880, 0, 1.2], [1320, 0, 0.8], [1760, 0, 0.4]] },
  digital: { name: 'Digital alarm', type: 'square', notes: [[1000, 0, 0.1], [1000, 0.18, 0.1], [1000, 0.36, 0.1], [1000, 0.54, 0.1]] },
  gentle: { name: 'Gentle wake-up', type: 'sine', notes: [[392, 0, 0.7], [494, 0.5, 0.7], [587, 1, 1]] },
};
Object.values(TONES).forEach((tone) => {
  tone.period = Math.max(...tone.notes.map(([, start, dur]) => start + dur)) + 0.6;
});

/* ---- Audio engine ---- */
let audioCtx = null;
const getCtx = () => {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  audioCtx = audioCtx || new AC();
  return audioCtx;
};

// Browsers only allow sound after the user has touched the page once.
['pointerdown', 'keydown'].forEach((name) => {
  document.addEventListener(name, () => {
    const ctx = getCtx();
    if (ctx && ctx.state === 'suspended') ctx.resume();
  }, { passive: true });
});

let customBuffer = null;
let customName = '';
const loadCustomBuffer = async () => {
  if (customBuffer) return customBuffer;
  const url = await idbGet('customRing');
  const ctx = getCtx();
  if (!url || !ctx) return null;
  try {
    const data = await (await fetch(url)).arrayBuffer();
    customBuffer = await ctx.decodeAudioData(data);
  } catch {
    customBuffer = null;
  }
  return customBuffer;
};

const playPattern = (ctx, destination, tone, at) => {
  tone.notes.forEach(([freq, start, dur]) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const t = at + start;
    osc.type = tone.type;
    osc.frequency.value = freq;
    osc.connect(gain);
    gain.connect(destination);
    gain.gain.setValueAtTime(0.001, t);
    gain.gain.exponentialRampToValueAtTime(0.5, t + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
    osc.start(t);
    osc.stop(t + dur + 0.05);
  });
};

const banner = document.querySelector('#ring-banner');
const bannerText = document.querySelector('#ring-text');
const showBanner = (label) => {
  if (!banner) return;
  bannerText.textContent = label;
  banner.hidden = false;
};
const hideBanner = () => { if (banner) banner.hidden = true; };

let ring = null;

function stopRing() {
  if (!ring) return;
  const current = ring;
  ring = null;
  current.timers.forEach((t) => { clearInterval(t); clearTimeout(t); });
  current.sources.forEach((s) => { try { s.stop(); } catch { /* already stopped */ } });
  try { current.master.disconnect(); } catch { /* ignore */ }
  hideBanner();
  if (navigator.vibrate) navigator.vibrate(0);
}

async function startRing(label = 'Task reminder', { preview = false } = {}) {
  stopRing();
  const ctx = getCtx();
  if (!ctx) return;
  try { if (ctx.state === 'suspended') await ctx.resume(); } catch { /* needs a tap first */ }

  const master = ctx.createGain();
  master.gain.value = settings.volume;
  master.connect(ctx.destination);

  const seconds = preview ? 4 : settings.ringSeconds; // 0 = ring once
  const current = { master, timers: [], sources: [] };
  ring = current;

  const buffer = settings.tone === 'custom' ? await loadCustomBuffer() : null;
  if (ring !== current) return;

  if (buffer) {
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = seconds > 0;
    source.connect(master);
    source.start();
    source.onended = () => { if (ring === current) stopRing(); };
    current.sources.push(source);
  } else {
    const tone = TONES[settings.tone] || TONES.classic;
    const cycle = () => playPattern(ctx, master, tone, ctx.currentTime + 0.02);
    cycle();
    if (seconds > 0) current.timers.push(setInterval(cycle, tone.period * 1000));
    else current.timers.push(setTimeout(stopRing, tone.period * 1000));
  }

  if (seconds > 0) current.timers.push(setTimeout(stopRing, seconds * 1000));
  if (settings.vibrate && navigator.vibrate && !preview) navigator.vibrate([300, 120, 300, 120, 600]);
  if (!preview) showBanner(label);
}

/* ---- Helpers used by main.js ---- */
function notificationOptions(body, tag) {
  return {
    body,
    tag,
    icon: 'icons/icon-192.png',
    badge: 'icons/badge-96.png',
    requireInteraction: true,
    vibrate: settings.vibrate ? [300, 120, 300, 120, 600] : [],
    data: { url: './' },
  };
}

async function scheduleTriggers(tasks) {
  // Notification Triggers (only some Chromium builds): the system shows the
  // reminder at the exact time even if the app is closed.
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  if (!('showTrigger' in Notification.prototype) || typeof TimestampTrigger === 'undefined') return;
  try {
    const reg = await navigator.serviceWorker.ready;
    const existing = await reg.getNotifications({ includeTriggered: true });
    const wanted = new Map();
    tasks.filter((t) => !t.done).forEach((t) => {
      const at = new Date(`${t.date}T${t.time}`).getTime();
      if (at > Date.now()) wanted.set(`${t.id}-${t.date}-${t.time}`, { t, at });
    });
    existing.forEach((n) => { if (n.showTrigger && !wanted.has(n.tag)) n.close(); });
    for (const [tag, { t, at }] of wanted) {
      if (existing.some((n) => n.tag === tag)) continue;
      await reg.showNotification('Task reminder', {
        ...notificationOptions(`Time to start: ${t.title}`, tag),
        showTrigger: new TimestampTrigger(at),
      });
    }
  } catch { /* not supported here */ }
}

function mirrorToWorker(tasks, alarmed) {
  idbSet('tasks', tasks);
  idbSet('alarmed', alarmed);
  idbSet('settings', settings);
  scheduleTriggers(tasks);
}

/* ---- Settings screen ---- */
const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const renderTones = () => {
  const list = document.querySelector('#tone-list');
  if (!list) return;
  const options = Object.entries(TONES).map(([id, t]) => [id, t.name]);
  if (customName) options.push(['custom', `My sound: ${customName}`]);
  list.innerHTML = options.map(([id, name]) => `
    <label class="tone-option">
      <input type="radio" name="tone" value="${id}" ${settings.tone === id ? 'checked' : ''} />
      <span>${esc(name)}</span>
    </label>`).join('');
};

const initSettingsUi = () => {
  const volume = document.querySelector('#ring-volume');
  const seconds = document.querySelector('#ring-seconds');
  const vibrate = document.querySelector('#ring-vibrate');
  if (!volume) return;

  volume.value = settings.volume;
  seconds.value = String(settings.ringSeconds);
  vibrate.checked = settings.vibrate;
  renderTones();
  idbGet('customRingName').then((name) => { customName = name || ''; renderTones(); });

  document.querySelector('#tone-list').addEventListener('change', (e) => {
    if (e.target.name !== 'tone') return;
    settings.tone = e.target.value;
    saveSettings();
    startRing('Preview', { preview: true });
  });
  volume.addEventListener('input', () => { settings.volume = Number(volume.value); saveSettings(); });
  seconds.addEventListener('change', () => { settings.ringSeconds = Number(seconds.value); saveSettings(); });
  vibrate.addEventListener('change', () => { settings.vibrate = vibrate.checked; saveSettings(); });
  document.querySelector('#ring-preview').addEventListener('click', () => startRing('Preview', { preview: true }));
  document.querySelector('#ring-stop').addEventListener('click', stopRing);
  document.querySelector('#ring-preview-stop').addEventListener('click', stopRing);

  document.querySelector('#ring-file').addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const status = document.querySelector('#ring-file-status');
    if (!file.type.startsWith('audio/')) { status.textContent = 'Please choose an audio file (mp3, wav, m4a, ogg).'; return; }
    if (file.size > 3 * 1024 * 1024) { status.textContent = 'That file is over 3 MB. Please choose a shorter sound.'; return; }
    const reader = new FileReader();
    reader.onload = async () => {
      await idbSet('customRing', reader.result);
      await idbSet('customRingName', file.name);
      customBuffer = null;
      customName = file.name;
      settings.tone = 'custom';
      saveSettings();
      renderTones();
      status.textContent = `Saved: ${file.name}`;
      startRing('Preview', { preview: true });
    };
    reader.readAsDataURL(file);
  });
};

initSettingsUi();
