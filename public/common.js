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

export function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

/**
 * WebSocket with automatic reconnect. `onOpen(send)` runs after every (re)connect so callers can re-identify.
 * Close codes 4000+ are final (replaced by another tab, removed by host) and stop reconnecting.
 */
export function connect(path, { onOpen, onMessage, onStatus, onFatal }) {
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
      onOpen?.(send);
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
  return { send };
}

/** Countdown number + shrinking bar that fades green → yellow → red. Server time is authoritative. */
export class Countdown {
  constructor(root) {
    this.num = root.querySelector('.timer-num');
    this.fill = root.querySelector('.timer-fill');
    this.raf = 0;
  }

  start(deadline, durationMs, clockOffset) {
    this.stop();
    const tick = () => {
      const remaining = Math.max(0, deadline - (Date.now() + clockOffset));
      const frac = Math.min(1, remaining / durationMs);
      const secs = Math.ceil(remaining / 1000);
      this.num.textContent = secs;
      this.num.classList.toggle('urgent', secs <= 10 && secs > 0);
      this.fill.style.width = `${frac * 100}%`;
      this.fill.style.background = `hsl(${Math.round(120 * frac)} 78% 44%)`;
      if (remaining > 0) this.raf = requestAnimationFrame(tick);
    };
    tick();
  }

  freeze() {
    cancelAnimationFrame(this.raf);
    this.num.classList.remove('urgent');
  }

  stop() {
    cancelAnimationFrame(this.raf);
  }
}
