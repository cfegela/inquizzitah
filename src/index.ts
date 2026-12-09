import qrcode from 'qrcode-generator';
import { GameRoom } from './room';

export { GameRoom };

const ROOM_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export default {
  async fetch(req, env): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    let m: RegExpMatchArray | null;

    // Create a room; the caller becomes its host.
    if (path === '/api/rooms' && req.method === 'POST') {
      const roomId = crypto.randomUUID();
      const hostToken = crypto.randomUUID();
      try {
        await room(env, roomId).init(roomId, hostToken);
      } catch (e) {
        return json({ error: e instanceof Error ? e.message : 'Could not create a game' }, 500);
      }
      return json({ roomId, hostToken });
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

    // Maintenance: end a room for everyone. Requires the ADMIN_TOKEN secret (not used by the game UI).
    if ((m = path.match(/^\/api\/admin\/rooms\/([^/]+)\/close$/)) && req.method === 'POST') {
      const auth = req.headers.get('Authorization') ?? '';
      if (!env.ADMIN_TOKEN || auth !== `Bearer ${env.ADMIN_TOKEN}`) return json({ error: 'Forbidden' }, 403);
      const roomId = m[1].toLowerCase();
      if (!ROOM_RE.test(roomId)) return json({ error: 'Bad room id' }, 400);
      await room(env, roomId).close();
      return json({ ok: true });
    }

    if (path.startsWith('/api/') || path.startsWith('/ws')) return json({ error: 'Not found' }, 404);
    return env.ASSETS.fetch(req);
  },
} satisfies ExportedHandler<Env>;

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
