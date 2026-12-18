import { DurableObject } from 'cloudflare:workers';
import type { GameConfig } from './generate';

export type CreateResult =
  | { ok: true; roomId: string; hostToken: string; hostPlayerId: string; hostName: string; hostPlays: boolean }
  | { ok: false; roomId: string; hostToken: string; hostPlayerId: string; hostName: string; hostPlays: boolean };

interface Current {
  roomId: string;
  hostToken: string;
  hostPlayerId: string;
  hostName: string;
  hostPlays: boolean;
}

/**
 * One HostRegistry per browser (keyed by the anonymous host cookie). It remembers the game that browser is
 * hosting, so each person can host only one active game at a time.
 */
export class HostRegistry extends DurableObject<Env> {
  /**
   * Create a new room for this host. If the host's previous game is still running, it is only replaced when
   * `replace` is set (that game is ended for everyone); otherwise its details come back so the host can return to it.
   * Finished or ended games are cleaned up automatically.
   */
  async create(replace: boolean, hostPlayerId: string, hostName: string, config: GameConfig): Promise<CreateResult> {
    // Hold other requests for this host until we're done, so a double click can't start two games.
    return this.ctx.blockConcurrencyWhile(async () => {
      const cur = await this.ctx.storage.get<Current>('current');
      if (cur) {
        const old = this.env.ROOMS.get(this.env.ROOMS.idFromName(cur.roomId));
        const info = await old.info();
        const active = info.exists && !info.closed && info.phase !== 'final';
        if (active && !replace) {
          return { ok: false, ...cur, hostPlays: cur.hostPlays !== false };
        }
        if (info.exists && !info.closed) await old.close();
      }

      const roomId = crypto.randomUUID();
      const hostToken = crypto.randomUUID();
      await this.env.ROOMS.get(this.env.ROOMS.idFromName(roomId)).init(roomId, hostToken, hostPlayerId, hostName, config);
      const next: Current = { roomId, hostToken, hostPlayerId, hostName, hostPlays: config.hostPlays };
      await this.ctx.storage.put<Current>('current', next);
      return { ok: true, ...next };
    });
  }
}
