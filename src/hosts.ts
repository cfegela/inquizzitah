import { DurableObject } from 'cloudflare:workers';

export type CreateResult =
  | { ok: true; roomId: string; hostToken: string }
  | { ok: false; roomId: string; hostToken: string }; // already hosting an active game

interface Current {
  roomId: string;
  hostToken: string;
}

/**
 * One HostRegistry per browser (keyed by the anonymous host cookie). It remembers the game that browser is
 * hosting, so each person can host only one active game at a time.
 */
export class HostRegistry extends DurableObject<Env> {
  /** The game this browser is hosting, if it is still open (not ended). Lets the landing page offer a way back. */
  async current(): Promise<Current | null> {
    const cur = await this.ctx.storage.get<Current>('current');
    if (!cur) return null;
    const info = await this.env.ROOMS.get(this.env.ROOMS.idFromName(cur.roomId)).info();
    return info.exists && !info.closed ? cur : null;
  }

  /**
   * Create a new room for this host. If the host's previous game is still running, it is only replaced when
   * `replace` is set (that game is ended for everyone); otherwise its id and token come back so the host can return to it.
   * Finished or ended games are cleaned up automatically.
   */
  async create(replace: boolean): Promise<CreateResult> {
    // Hold other requests for this host until we're done, so a double click can't start two games.
    return this.ctx.blockConcurrencyWhile(async () => {
      const cur = await this.ctx.storage.get<Current>('current');
      if (cur) {
        const old = this.env.ROOMS.get(this.env.ROOMS.idFromName(cur.roomId));
        const info = await old.info();
        const active = info.exists && !info.closed && info.phase !== 'final';
        if (active && !replace) return { ok: false, ...cur };
        if (info.exists && !info.closed) await old.close();
      }

      const roomId = crypto.randomUUID();
      const hostToken = crypto.randomUUID();
      await this.env.ROOMS.get(this.env.ROOMS.idFromName(roomId)).init(roomId, hostToken);
      await this.ctx.storage.put<Current>('current', { roomId, hostToken });
      return { ok: true, roomId, hostToken };
    });
  }
}
