import qrcode from 'qrcode-generator';
import { GameRoom } from './room';

export { GameRoom };

// No look-alike letters (I/O/L/0/1), so codes are easy to read off a projector.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ';
const CODE_RE = /^[A-Z]{4}$/;

export default {
  async fetch(req, env): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    let m: RegExpMatchArray | null;

    if (path === '/api/games' && req.method === 'POST') return createGame(req, env);

    if ((m = path.match(/^\/api\/games\/([A-Za-z]{4})$/))) {
      const code = m[1].toUpperCase();
      return json(await room(env, code).info());
    }

    if ((m = path.match(/^\/api\/games\/([A-Za-z]{4})\/qr\.svg$/))) {
      const code = m[1].toUpperCase();
      return qrSvg(`${url.origin}/play?g=${code}`);
    }

    if ((m = path.match(/^\/ws\/([A-Za-z]{4})$/))) {
      const code = m[1].toUpperCase();
      if (!CODE_RE.test(code)) return new Response('Not found', { status: 404 });
      return room(env, code).fetch(req);
    }

    if (path.startsWith('/api/') || path.startsWith('/ws/')) return json({ error: 'Not found' }, 404);
    return env.ASSETS.fetch(req);
  },
} satisfies ExportedHandler<Env>;

function room(env: Env, code: string) {
  return env.ROOMS.get(env.ROOMS.idFromName(code));
}

async function createGame(req: Request, env: Env): Promise<Response> {
  const body = (await req.json().catch(() => ({}))) as { pin?: unknown };
  if (!env.HOST_PIN) return json({ error: 'HOST_PIN is not configured on the server.' }, 500);
  if (!timingSafeEqual(String(body.pin ?? ''), env.HOST_PIN)) {
    await new Promise((r) => setTimeout(r, 750)); // slow down guessing
    return json({ error: 'Wrong PIN' }, 403);
  }

  for (let attempt = 0; attempt < 10; attempt++) {
    const code = randomCode();
    const inserted = await env.DB.prepare('INSERT OR IGNORE INTO games (code, created_at) VALUES (?, ?)')
      .bind(code, Date.now())
      .run();
    if (!inserted.meta.changes) continue; // code already used
    const hostToken = crypto.randomUUID();
    try {
      await room(env, code).init(code, hostToken);
    } catch (e) {
      return json({ error: e instanceof Error ? e.message : 'Could not create game' }, 500);
    }
    return json({ code, hostToken });
  }
  return json({ error: 'Could not allocate a game code' }, 500);
}

function randomCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(4));
  return [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}

function qrSvg(data: string): Response {
  const qr = qrcode(0, 'M');
  qr.addData(data);
  qr.make();
  const svg = qr.createSvgTag({ cellSize: 8, margin: 2, scalable: true });
  return new Response(svg, {
    headers: { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'public, max-age=3600' },
  });
}

function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

function json(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
}
