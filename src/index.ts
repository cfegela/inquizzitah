import qrcode from 'qrcode-generator';
import { GameRoom } from './room';
import { HostRegistry } from './hosts';
import { parseGameConfig } from './generate';
import { lookupCoords, lookupZip } from './location';

export { GameRoom, HostRegistry };

const ROOM_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HOST_COOKIE = 'inquizzitah_host'; // anonymous per-browser id: each browser may host one active game at a time

export default {
  async fetch(req, env): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    let m: RegExpMatchArray | null;

    // Resolve browser coordinates or a 5-digit ZIP code into a city/region label for the "Local" category.
    if (path === '/api/location' && req.method === 'GET') {
      const zip = url.searchParams.get('zip');
      const lat = url.searchParams.get('lat');
      const lon = url.searchParams.get('lon');
      if (zip !== null) {
        const loc = await lookupZip(zip);
        if (!loc) return json({ error: 'Could not find that ZIP code. Enter a valid 5-digit US ZIP code.' }, 404);
        return json(loc);
      }
      if (lat !== null && lon !== null) {
        const loc = await lookupCoords(Number(lat), Number(lon));
        if (!loc) return json({ error: 'Could not determine location from coordinates.' }, 404);
        return json(loc);
      }
      return json({ error: 'Provide either zip or lat/lon.' }, 400);
    }

    // Create a room from the Game Setup form.
    // One active game per browser: if this browser is already hosting one, answer 409 with that game
    // (so the host can return to it) unless { replace: true } is sent.
    if (path === '/api/rooms' && req.method === 'POST') {
      const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      // Allow callers to pass raw zip if localLocation wasn't pre-resolved.
      if (!body.localLocation && typeof body.zip === 'string' && body.zip.trim()) {
        const resolved = await lookupZip(body.zip);
        if (resolved) body.localLocation = resolved;
      }
      const parsed = parseGameConfig(body);
      if (!parsed.ok) return json({ error: parsed.error }, 400);
      const config = parsed.config;

      const name = String(body.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 30);
      if (config.hostPlays && !name) {
        return json({ error: 'Please enter a player or team name.' }, 400);
      }

      const rawPid = typeof body.playerId === 'string' ? body.playerId.trim().slice(0, 64) : '';
      const hostPlayerId = rawPid.length >= 16 ? rawPid : crypto.randomUUID();

      const existing = readCookie(req, HOST_COOKIE);
      const hostId = existing && ROOM_RE.test(existing) ? existing : crypto.randomUUID();
      let res: Response;
      try {
        const r = await env.HOSTS.get(env.HOSTS.idFromName(hostId)).create(
          body.replace === true,
          hostPlayerId,
          config.hostPlays ? name : '',
          config,
        );
        res = r.ok
          ? json({
              roomId: r.roomId,
              hostToken: r.hostToken,
              playerId: r.hostPlayerId,
              name: r.hostName,
              hostPlays: r.hostPlays,
            })
          : json(
              {
                error: "You're already hosting a game.",
                roomId: r.roomId,
                hostToken: r.hostToken,
                playerId: r.hostPlayerId,
                name: r.hostName,
                hostPlays: r.hostPlays,
              },
              409,
            );
      } catch (e) {
        res = json({ error: e instanceof Error ? e.message : 'Could not create a game' }, 500);
      }
      if (hostId !== existing) {
        const secure = url.protocol === 'https:' ? '; Secure' : '';
        res.headers.append('Set-Cookie', `${HOST_COOKIE}=${hostId}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax${secure}`);
      }
      return res;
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
