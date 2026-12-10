// Shared helpers for the host screen and player phones.

export const $ = (sel, root = document) => root.querySelector(sel);

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

export function categoryClass(cat) {
  const c = String(cat || '').toLowerCase();
  if (c.startsWith('geo')) return 'cat-geology';
  if (c.startsWith('flora') || c.includes('fauna')) return 'cat-flora';
  return 'cat-history';
}

/** WebSocket close codes sent by the server (mirror of CLOSE in src/room.ts). */
export const CLOSE = { otherTab: 4000, kicked: 4001, ended: 4002, notHost: 4003, notFound: 4004 };

const ROOM_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The room id from `?room=`, or null when there is none (or it is malformed). */
export function roomFromUrl() {
  const id = (new URLSearchParams(location.search).get('room') || '').trim().toLowerCase();
  return ROOM_RE.test(id) ? id : null;
}

/** Host tokens are kept per room, plus a pointer to the most recent room this browser created. */
export const hostStore = {
  token: (roomId) => localStorage.getItem(`alt.host.${roomId}`),
  save(roomId, token) {
    localStorage.setItem(`alt.host.${roomId}`, token);
    localStorage.setItem('alt.lastHost', JSON.stringify({ roomId, at: Date.now() }));
  },
  last() {
    const v = JSON.parse(localStorage.getItem('alt.lastHost') || 'null');
    return v && ROOM_RE.test(v.roomId) && hostStore.token(v.roomId) ? v : null;
  },
  forget(roomId) {
    localStorage.removeItem(`alt.host.${roomId}`);
    if (JSON.parse(localStorage.getItem('alt.lastHost') || 'null')?.roomId === roomId) localStorage.removeItem('alt.lastHost');
  },
};

export function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

/**
 * WebSocket with automatic reconnect. The server greets every (re)connect, so callers re-identify from onMessage.
 * Close codes 4000+ are final (other tab, removed, ended, not found) and stop reconnecting.
 */
export function connect(path, { onMessage, onStatus, onFatal }) {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  let ws;
  let delay = 500;
  let stopped = false;
  let retryTimer;
  let pingTimer;

  const send = (obj) => {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
  };

  function open() {
    clearTimeout(retryTimer);
    if (stopped) return;
    ws = new WebSocket(`${proto}//${location.host}${path}`);
    ws.onopen = () => {
      delay = 500;
      onStatus?.(true);
      clearInterval(pingTimer);
      pingTimer = setInterval(() => send({ type: 'ping' }), 25000);
    };
    ws.onmessage = (e) => {
      try {
        onMessage(JSON.parse(e.data));
      } catch (err) {
        console.error(err);
      }
    };
    ws.onclose = (e) => {
      clearInterval(pingTimer);
      onStatus?.(false);
      if (e.code >= 4000) {
        stopped = true;
        onFatal?.(e.code, e.reason);
        return;
      }
      retryTimer = setTimeout(open, delay);
      delay = Math.min(delay * 2, 5000);
    };
  }

  // Phones drop sockets when the screen locks; reconnect right away when they come back.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !stopped && (!ws || ws.readyState > WebSocket.OPEN)) {
      delay = 500;
      open();
    }
  });

  open();
  return {
    send,
    stop() {
      stopped = true;
      clearTimeout(retryTimer);
      clearInterval(pingTimer);
      ws?.close();
    },
  };
}

/**
 * Countdown number + shrinking bar that fades green → yellow → red. Server time is authoritative.
 * `onFinalSecond(secs)` is called once for each of the last 10 seconds (10, 9, … 1).
 */
export class Countdown {
  constructor(root, { onFinalSecond } = {}) {
    this.num = root.querySelector('.timer-num');
    this.fill = root.querySelector('.timer-fill');
    this.onFinalSecond = onFinalSecond;
    this.raf = 0;
  }

  start(deadline, durationMs, clockOffset) {
    this.stop();
    let lastSecs = null;
    const tick = () => {
      const remaining = Math.max(0, deadline - (Date.now() + clockOffset));
      const frac = Math.min(1, remaining / durationMs);
      const secs = Math.ceil(remaining / 1000);
      if (secs !== lastSecs) {
        // Skip the second we start on, so reloading the page mid-countdown doesn't beep immediately.
        if (lastSecs !== null && secs >= 1 && secs <= 10) this.onFinalSecond?.(secs);
        lastSecs = secs;
      }
      this.num.textContent = secs;
      this.num.classList.toggle('urgent', secs <= 10 && secs > 0);
      this.fill.style.width = `${frac * 100}%`;
      this.fill.style.background = `hsl(${Math.round(120 * frac)} 78% 44%)`;
      if (remaining > 0) this.raf = requestAnimationFrame(tick);
    };
    tick();
  }

  /** Show a full, stopped timer (the question is up but the host hasn't started the clock). */
  reset(durationMs) {
    this.stop();
    this.num.textContent = Math.ceil(durationMs / 1000);
    this.num.classList.remove('urgent');
    this.fill.style.width = '100%';
    this.fill.style.background = 'hsl(120 78% 44%)';
  }

  freeze() {
    cancelAnimationFrame(this.raf);
    this.num.classList.remove('urgent');
  }

  stop() {
    cancelAnimationFrame(this.raf);
  }
}

// ---------- Sound ----------

let audio = null;

/** Browsers only allow sound after a click or key press; call this from one (e.g. a pointerdown listener). */
export function unlockAudio() {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return;
  audio ??= new Ctx();
  if (audio.state === 'suspended') audio.resume();
}

/** A short beep. Silent until unlockAudio() has run from a user gesture. */
export function beep(freq = 880, ms = 140) {
  if (!audio || audio.state !== 'running') return;
  const t = audio.currentTime;
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  osc.type = 'sine';
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(0.35, t + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + ms / 1000);
  osc.connect(gain).connect(audio.destination);
  osc.start(t);
  osc.stop(t + ms / 1000 + 0.02);
}

/**
 * Styled confirm dialog (replaces window.confirm). Resolves true for the confirm button, false for the cancel
 * button, and null when dismissed with Escape or a click on the backdrop.
 */
export function confirmModal({ title, message, confirmText = 'Confirm', cancelText = 'Cancel', danger = false }) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
      <div class="modal-card" role="dialog" aria-modal="true">
        <h3 class="${danger ? 'danger' : ''}">${esc(title)}</h3>
        <p class="muted">${esc(message)}</p>
        <div class="modal-actions">
          <button type="button" class="btn btn-secondary" data-act="no">${esc(cancelText)}</button>
          <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-act="yes">${esc(confirmText)}</button>
        </div>
      </div>`;
    const done = (ok) => {
      document.removeEventListener('keydown', onKey, true);
      overlay.remove();
      resolve(ok);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') done(null);
      e.stopPropagation(); // keep host keyboard shortcuts from firing behind the dialog
    };
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) done(null);
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act) done(act === 'yes');
    });
    document.addEventListener('keydown', onKey, true);
    document.body.append(overlay);
    overlay.querySelector('[data-act="yes"]').focus();
  });
}
