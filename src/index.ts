import qrcode from 'qrcode-generator';
import { GameRoom } from './room';
import { HostRegistry } from './hosts';

export { GameRoom, HostRegistry };

const ROOM_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HOST_COOKIE = 'alt_host'; // anonymous per-browser id: each browser may host one active game at a time

export default {
  async fetch(req, env): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    let m: RegExpMatchArray | null;

    // Create a room; the caller becomes its host. One active game per browser: if this browser is already
    // hosting one, answer 409 with that game (so the host can return to it) unless {replace: true} is sent.
    if (path === '/api/rooms' && req.method === 'POST') {
      const body = (await req.json().catch(() => ({}))) as { replace?: unknown };
      const existing = readCookie(req, HOST_COOKIE);
      const hostId = existing && ROOM_RE.test(existing) ? existing : crypto.randomUUID();
      let res: Response;
      try {
        const r = await env.HOSTS.get(env.HOSTS.idFromName(hostId)).create(body.replace === true);
        res = r.ok
          ? json({ roomId: r.roomId, hostToken: r.hostToken })
          : json({ error: "You're already hosting a game.", roomId: r.roomId, hostToken: r.hostToken }, 409);
      } catch (e) {
        res = json({ error: e instanceof Error ? e.message : 'Could not create a game' }, 500);
      }
      if (hostId !== existing) {
        const secure = url.protocol === 'https:' ? '; Secure' : '';
        res.headers.append('Set-Cookie', `${HOST_COOKIE}=${hostId}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax${secure}`);
      }
      return res;
    }

    // The game this browser (by its host cookie) is hosting, so "Return to your game" survives cleared site storage.
    if (path === '/api/hosting' && req.method === 'GET') {
      const id = readCookie(req, HOST_COOKIE);
      const cur = id && ROOM_RE.test(id) ? await env.HOSTS.get(env.HOSTS.idFromName(id)).current() : null;
      return json(cur ?? { roomId: null });
    }

    if ((m = path.match(/^\/api\/rooms\/([^/]+)(\/qr\.svg)?$/)) && req.method === 'GET') {
      const roomId = m[1].toLowerCase();
      if (!ROOM_RE.test(roomId)) return json({ exists: false }, 404);
      if (m[2]) return qrSvg(`${url.origin}/?room=${roomId}`);
      return json(await room(env, roomId).info());
    }

    if ((m = path.match(/^\/ws\/([^/]+)$/))) {
      const roomId = m[1].toLowerCase();
      if (!ROOM_RE.test(roomId)) return new Response('Not found', { status: 404 });
      return room(env, roomId).fetch(req);
    }

    if (path.startsWith('/api/') || path.startsWith('/ws')) return json({ error: 'Not found' }, 404);
    return env.ASSETS.fetch(req);
  },
} satisfies ExportedHandler<Env>;

function readCookie(req: Request, name: string): string | null {
  for (const part of (req.headers.get('Cookie') ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return null;
}

function room(env: Env, roomId: string) {
  return env.ROOMS.get(env.ROOMS.idFromName(roomId));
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

function json(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
}
