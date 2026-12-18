import { DurableObject } from 'cloudflare:workers';
import { judgeAnswers, type JudgedBy, type Verdict } from './judge';
import {
  createSubtopicDecks,
  fetchCurrentEventsHeadlines,
  generateRoundQuestions,
  type GameConfig,
  type GeneratedQuestion,
  type SubtopicDecks,
} from './generate';

export const MAX_PLAYERS = 10; // players or teams per game
const MAX_NAME = 30; // player/team name length
const GRACE_MS = 1500; // accept answers that arrive just after the deadline (network latency)
/** If judging hasn't finished by then (e.g. the object restarted mid-judging), the alarm resumes it. */
const JUDGING_RETRY_MS = 45_000;
const LEADERBOARD_SIZE = 10;
const BASE_POINTS = 100;
const SPEED_BONUS = 50; // max extra points for answering instantly, scaled by time remaining

type Phase = 'lobby' | 'question' | 'judging' | 'reveal' | 'round_summary' | 'final';
type GenStatus = 'generating' | 'ready' | 'error';

interface Player {
  id: string;
  name: string;
  seat: number;
  isHost: boolean;
  joinedAt: number;
}

interface Answer {
  text: string;
  at: number;
  verdict?: Verdict;
  by?: JudgedBy;
  points: number;
}

interface State {
  code: string; // room id (also the D1 game code)
  hostToken: string;
  hostPlayerId: string;
  createdAt: number;
  closed: boolean; // the host ended the game; nobody can join or reconnect
  phase: Phase;
  config: GameConfig;
  questions: GeneratedQuestion[];
  readyRounds: number;
  genStatus: GenStatus;
  genError: string | null;
  currentRound: number; // 1-based active or just-finished round
  qIndex: number;
  startedAt: number;
  deadline: number;
  players: Record<string, Player>;
  kicked: string[];
  answers: Record<number, Record<string, Answer>>;
}

type Attachment = { role?: 'display' | 'client'; playerId?: string; isHost?: boolean };

/** Rooms are wiped this long after their last phase change (abandoned lobbies, finished games). */
const EXPIRE_MS = 24 * 60 * 60 * 1000;

/** WebSocket close codes the clients understand (4000+ means "stop reconnecting"). */
export const CLOSE = {
  otherTab: 4000,
  kicked: 4001,
  ended: 4002,
  notHost: 4003,
  notFound: 4004,
} as const;

/**
 * One GameRoom per game. The host configures rounds/categories/difficulty on the Setup page, enters the
 * lobby immediately while Workers AI generates rounds in the background, and either plays (Slot 1) or
 * moderates (all 10 slots open for players/teams).
 */
export class GameRoom extends DurableObject<Env> {
  private s: State | null = null;
  private generatingPromise: Promise<void> | null = null;
  private cachedHeadlines: string[] | null = null;
  private subtopicDecks: SubtopicDecks | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      const loaded = (await ctx.storage.get<State>('state')) ?? null;
      if (loaded) {
        // Backfill fields for rooms persisted before Game Setup / rounds existed.
        if (!loaded.config) {
          const total = Array.isArray(loaded.questions) ? loaded.questions.length : 0;
          loaded.config = {
            rounds: 1,
            questionsPerRound: Math.max(5, Math.min(10, total || 5)),
            categories: ['History', 'Geography', 'Science', 'Current Events', 'Music & Film'],
            difficulties: ['Normal'],
            hostPlays: true,
          };
        }
        if (typeof loaded.readyRounds !== 'number') loaded.readyRounds = loaded.config.rounds;
        if (!loaded.genStatus) loaded.genStatus = 'ready';
        if (loaded.genError === undefined) loaded.genError = null;
        if (typeof loaded.currentRound !== 'number') loaded.currentRound = 1;
        if (Array.isArray(loaded.questions)) {
          for (const q of loaded.questions) {
            if (typeof q.round !== 'number') q.round = 1;
            if (!q.difficulty) q.difficulty = 'Normal';
          }
        }
      }
      this.s = loaded;
    });
  }

  private get durationMs() {
    return (Number(this.env.QUESTION_SECONDS) || 90) * 1000;
  }

  private async save() {
    await this.ctx.storage.put('state', this.s);
  }

  /** Outside a running question the alarm is used to expire the room. */
  private async scheduleExpiry() {
    await this.ctx.storage.setAlarm(Date.now() + EXPIRE_MS);
  }

  // ---------- RPC from the Worker ----------

  /** Set up a brand-new room and kick off background AI trivia generation. */
  async init(
    roomId: string,
    hostToken: string,
    hostPlayerId: string,
    hostName: string,
    config: GameConfig,
  ): Promise<void> {
    if (this.s) throw new Error('Room already exists');
    const cleanName = String(hostName ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
    if (config.hostPlays && !cleanName) throw new Error('Please enter a player or team name.');

    const now = Date.now();
    const players: Record<string, Player> = {};
    if (config.hostPlays) {
      players[hostPlayerId] = {
        id: hostPlayerId,
        name: cleanName,
        seat: 1,
        isHost: true,
        joinedAt: now,
      };
    }

    this.s = {
      code: roomId,
      hostToken,
      hostPlayerId,
      createdAt: now,
      closed: false,
      phase: 'lobby',
      config,
      questions: [],
      readyRounds: 0,
      genStatus: 'generating',
      genError: null,
      currentRound: 1,
      qIndex: -1,
      startedAt: 0,
      deadline: 0,
      players,
      kicked: [],
      answers: {},
    };
    await this.save();
    await this.scheduleExpiry();
    await this.env.DB.prepare('INSERT INTO games (code, created_at) VALUES (?, ?)').bind(roomId, now).run().catch(logErr);

    // Kick off round-by-round AI question generation in the background while players join the lobby.
    this.ctx.waitUntil(this.ensureGeneration());
  }

  /** End the room for everyone (host "End game" button). */
  async close(): Promise<void> {
    const s = this.s;
    if (!s || s.closed) return;
    s.closed = true;
    await this.save();
    await this.scheduleExpiry();
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.close(CLOSE.ended, 'The host ended this game');
      } catch {}
    }
  }

  async info() {
    const s = this.s;
    return {
      exists: !!s,
      closed: s?.closed ?? false,
      phase: s?.phase ?? null,
      playerCount: s ? Object.keys(s.players).length : 0,
      maxPlayers: MAX_PLAYERS,
      hostPlays: s?.config?.hostPlays ?? true,
      readyRounds: s?.readyRounds ?? 0,
      totalRounds: s?.config?.rounds ?? 0,
      genStatus: s?.genStatus ?? null,
    };
  }

  // ---------- Background AI Generation ----------

  private ensureGeneration(): Promise<void> {
    if (this.generatingPromise) return this.generatingPromise;
    const s = this.s;
    if (!s || s.closed || s.readyRounds >= s.config.rounds) return Promise.resolve();

    this.generatingPromise = this.runGeneration().finally(() => {
      this.generatingPromise = null;
    });
    return this.generatingPromise;
  }

  private async loadRecentAvoidList(): Promise<string[]> {
    try {
      const { results } = await this.env.DB.prepare(
        'SELECT category, prompt, answer FROM recent_questions ORDER BY created_at DESC, id DESC LIMIT 50',
      ).all<{ category: string; prompt: string; answer: string }>();
      return results.map((r) => `[${r.category}] ${r.prompt.slice(0, 75)} -> ${r.answer}`);
    } catch {
      return [];
    }
  }

  private async recordRecentQuestions(questions: GeneratedQuestion[]): Promise<void> {
    if (!questions.length) return;
    const now = Date.now();
    try {
      await this.env.DB.batch([
        ...questions.map((q) =>
          this.env.DB.prepare('INSERT INTO recent_questions (category, prompt, answer, created_at) VALUES (?, ?, ?, ?)').bind(
            q.category,
            q.prompt,
            q.answer,
            now,
          ),
        ),
        this.env.DB.prepare(
          'DELETE FROM recent_questions WHERE id NOT IN (SELECT id FROM recent_questions ORDER BY created_at DESC, id DESC LIMIT 200)',
        ),
      ]);
    } catch (err) {
      logErr(err);
    }
  }

  private async runGeneration(): Promise<void> {
    const s = this.s;
    if (!s || s.closed) return;

    try {
      if (s.config.categories.includes('Current Events') && this.cachedHeadlines === null) {
        this.cachedHeadlines = await fetchCurrentEventsHeadlines();
      }
      const headlines = this.cachedHeadlines ?? [];
      this.subtopicDecks ??= createSubtopicDecks();
      const recentFromDb = await this.loadRecentAvoidList();

      for (let roundNum = s.readyRounds + 1; roundNum <= s.config.rounds; roundNum++) {
        if (!this.s || this.s.closed) return;

        s.genStatus = 'generating';
        s.genError = null;
        await this.save();
        this.broadcast();

        const currentGameQs = s.questions.map((q) => `[${q.category}] ${q.prompt.slice(0, 75)} -> ${q.answer}`);
        const avoidList = [...recentFromDb, ...currentGameQs];
        const generated = await generateRoundQuestions(
          this.env,
          s.config,
          roundNum,
          s.questions.length + 1,
          avoidList,
          headlines,
          this.subtopicDecks,
        );

        if (!this.s || this.s.closed) return;

        s.questions.push(...generated);
        s.readyRounds = roundNum;
        s.genStatus = roundNum >= s.config.rounds ? 'ready' : 'generating';
        s.genError = null;
        await this.save();
        this.broadcast();
        await this.recordRecentQuestions(generated);
      }
    } catch (err) {
      if (!this.s || this.s.closed) return;
      s.genStatus = 'error';
      s.genError = err instanceof Error ? err.message : 'Failed to generate trivia questions.';
      await this.save();
      this.broadcast();
    }
  }

  // ---------- WebSockets ----------

  async fetch(req: Request): Promise<Response> {
    if (req.headers.get('Upgrade') !== 'websocket') return new Response('Expected WebSocket', { status: 426 });
    const url = new URL(req.url);
    const isDisplay = url.searchParams.get('role') === 'display';

    // Always accept, then close with a meaningful code, so the browser can show why instead of retrying forever.
    const { 0: client, 1: server } = new WebSocketPair();
    const s = this.s;
    if (!s || s.closed) {
      server.accept();
      server.close(!s ? CLOSE.notFound : CLOSE.ended, 'Unavailable');
      return new Response(null, { status: 101, webSocket: client });
    }

    // Resume background generation if the object ever hibernated mid-generation.
    if (s.genStatus === 'generating' && s.readyRounds < s.config.rounds && !this.generatingPromise) {
      this.ctx.waitUntil(this.ensureGeneration());
    }

    if (isDisplay) {
      this.ctx.acceptWebSocket(server, ['display']);
      server.serializeAttachment({ role: 'display' } satisfies Attachment);
      this.send(server, this.displayView(this.leaderboard(), this.connectedPlayerIds()));
      return new Response(null, { status: 101, webSocket: client });
    }

    this.ctx.acceptWebSocket(server, ['client']);
    server.serializeAttachment({ role: 'client' } satisfies Attachment);
    this.send(server, { type: 'hello', phase: s.phase });
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    if (typeof raw !== 'string' || raw.length > 2000) return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (msg.type === 'ping') return this.send(ws, { type: 'pong' });
    if (!this.s || this.s.closed) return;
    const att = (ws.deserializeAttachment() as Attachment | null) ?? {};
    if (att.role === 'display') return; // big-screen display is read-only

    switch (msg.type) {
      case 'join':
      case 'leave':
      case 'answer':
      case 'overrule':
        await this.onPlayer(ws, att, msg);
        return;
      case 'start':
      case 'next':
      case 'next_round':
      case 'end':
      case 'override':
      case 'finish':
      case 'close':
      case 'kick':
      case 'retry_generation':
        if (att.isHost) await this.onHost(msg);
        return;
    }
  }

  async webSocketClose(ws: WebSocket, code: number) {
    try {
      ws.close(code === 1005 ? 1000 : code);
    } catch {}
    this.broadcast();
  }

  async webSocketError(ws: WebSocket) {
    await this.webSocketClose(ws, 1011);
  }

  // ---------- Player actions (playing host & players alike; moderator host only joins) ----------

  private nextAvailableSeat(): number | null {
    const s = this.s!;
    const taken = new Set(Object.values(s.players).map((p) => p.seat));
    for (let seat = 1; seat <= MAX_PLAYERS; seat++) {
      if (!taken.has(seat)) return seat;
    }
    return null;
  }

  private async onPlayer(ws: WebSocket, att: Attachment, msg: Record<string, unknown>) {
    const s = this.s!;
    if (msg.type === 'join') {
      const id = String(msg.playerId ?? '').slice(0, 64);
      if (id.length < 16) return this.error(ws, 'Bad player id');
      if (s.kicked.includes(id)) return ws.close(CLOSE.kicked, 'Removed by host');

      const isHost = id === s.hostPlayerId;
      if (isHost) {
        if (String(msg.hostToken ?? '') !== s.hostToken) {
          return ws.close(CLOSE.notHost, 'Invalid host credentials');
        }
        // Close any older host tab.
        for (const other of this.ctx.getWebSockets('client')) {
          const oa = (other.deserializeAttachment() as Attachment | null) ?? {};
          if (other !== ws && oa.playerId === id) other.close(CLOSE.otherTab, 'Opened in another tab');
        }
        ws.serializeAttachment({ playerId: id, isHost: true } satisfies Attachment);
        const p = s.players[id];
        this.send(ws, {
          type: 'joined',
          playerId: id,
          name: p?.name ?? '',
          seat: p?.seat ?? null,
          isHost: true,
          hostPlays: s.config.hostPlays,
        });
        this.broadcast();
        return;
      }

      let p = s.players[id];
      if (!p) {
        const name = String(msg.name ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
        if (!name) return this.error(ws, 'Please enter a player or team name.');
        if (s.phase === 'final') return this.error(ws, 'This game is already over.');
        const seat = this.nextAvailableSeat();
        if (seat === null) return this.error(ws, `Sorry, the game is full (${MAX_PLAYERS} players/teams).`);
        if (Object.values(s.players).some((o) => o.name.toLowerCase() === name.toLowerCase())) {
          return this.error(ws, 'That name is taken. Try another!');
        }
        p = { id, name, seat, isHost: false, joinedAt: Date.now() };
        s.players[id] = p;
        await this.save();
      }

      // One live connection per player: close any older tab/phone session.
      for (const other of this.ctx.getWebSockets('client')) {
        const oa = (other.deserializeAttachment() as Attachment | null) ?? {};
        if (other !== ws && oa.playerId === id) other.close(CLOSE.otherTab, 'Opened in another tab');
      }

      ws.serializeAttachment({ playerId: id, isHost: false } satisfies Attachment);
      this.send(ws, { type: 'joined', playerId: id, name: p.name, seat: p.seat, isHost: false, hostPlays: s.config.hostPlays });
      this.broadcast();
      return;
    }

    if (msg.type === 'leave') {
      // Leaving the lobby frees the seat and name (for non-host players); mid-game the player keeps their score.
      const pid = att.playerId;
      if (pid && pid !== s.hostPlayerId && s.players[pid] && s.phase === 'lobby') {
        delete s.players[pid];
        await this.save();
      }
      ws.serializeAttachment({} satisfies Attachment);
      this.broadcast();
      return;
    }

    if (msg.type === 'overrule') {
      const pid = att.playerId;
      const a = pid && s.players[pid] && s.phase === 'reveal' ? s.answers[s.qIndex]?.[pid] : undefined;
      if (!a || !this.canOverrule(a)) return;
      a.verdict = 'correct';
      a.by = 'team';
      a.points = this.pointsFor(a);
      await this.save();
      this.broadcast();
      await this.logAnswers(s.qIndex, [pid!]);
      return;
    }

    if (msg.type === 'answer') {
      const pid = att.playerId;
      if (!pid || !s.players[pid]) return;
      if (s.phase !== 'question' || Date.now() > s.deadline + GRACE_MS) return this.error(ws, "Time's up!");
      const qa = (s.answers[s.qIndex] ??= {});
      if (qa[pid]) return; // answers lock on submit
      const text = String(msg.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
      if (!text) return this.error(ws, 'Type an answer first.');
      qa[pid] = { text, at: Math.min(Date.now(), s.deadline), points: 0 };
      await this.save();
      this.broadcast();
    }
  }

  // ---------- Host actions ----------

  private async onHost(msg: Record<string, unknown>) {
    const s = this.s!;
    switch (msg.type) {
      case 'retry_generation':
        if (s.genStatus === 'error' && s.readyRounds < s.config.rounds) {
          s.genStatus = 'generating';
          s.genError = null;
          await this.save();
          this.broadcast();
          this.ctx.waitUntil(this.ensureGeneration());
        }
        break;

      case 'start':
        if (s.phase === 'lobby' && s.readyRounds >= 1 && Object.keys(s.players).length >= 1 && s.questions.length > 0) {
          await this.env.DB.prepare('UPDATE games SET started_at = ? WHERE code = ?').bind(Date.now(), s.code).run().catch(logErr);
          await this.startQuestion(0);
        }
        break;

      case 'next':
        if (s.phase === 'reveal') {
          const curQ = s.questions[s.qIndex];
          const nextQ = s.questions[s.qIndex + 1];
          if (nextQ && curQ && nextQ.round === curQ.round) {
            await this.startQuestion(s.qIndex + 1);
          } else if (curQ && curQ.round < s.config.rounds) {
            s.phase = 'round_summary';
            s.currentRound = curQ.round;
            await this.save();
            await this.scheduleExpiry();
            this.broadcast();
            if (s.genStatus === 'generating' && s.readyRounds < s.config.rounds && !this.generatingPromise) {
              this.ctx.waitUntil(this.ensureGeneration());
            }
          } else {
            await this.finish();
          }
        }
        break;

      case 'next_round':
        if (s.phase === 'round_summary') {
          const targetRound = s.currentRound + 1;
          if (s.readyRounds < targetRound) break;
          const idx = s.questions.findIndex((q) => q.round === targetRound);
          if (idx >= 0) await this.startQuestion(idx);
          else await this.finish();
        }
        break;

      case 'end':
        if (s.phase === 'question') await this.endQuestion();
        break;

      case 'override': {
        if (s.phase !== 'reveal') break;
        const a = s.answers[s.qIndex]?.[String(msg.playerId)];
        const v = msg.verdict;
        if (!a || (v !== 'correct' && v !== 'incorrect')) break;
        a.verdict = v;
        a.by = 'host';
        a.points = this.pointsFor(a);
        await this.save();
        this.broadcast();
        await this.logAnswers(s.qIndex, [String(msg.playerId)]);
        break;
      }

      case 'finish':
        if (s.phase === 'question' || s.phase === 'judging' || s.phase === 'reveal' || s.phase === 'round_summary') {
          await this.finish();
        }
        break;

      case 'close':
        await this.close();
        break;

      case 'kick': {
        const pid = String(msg.playerId);
        if (!s.players[pid] || pid === s.hostPlayerId) break;
        delete s.players[pid];
        s.kicked.push(pid);
        for (const qa of Object.values(s.answers)) delete qa[pid];
        await this.save();
        for (const ws of this.ctx.getWebSockets('client')) {
          const a = (ws.deserializeAttachment() as Attachment | null) ?? {};
          if (a.playerId === pid) ws.close(CLOSE.kicked, 'Removed by host');
        }
        this.broadcast();
        break;
      }
    }
  }

  // ---------- Game flow ----------

  private async startQuestion(i: number) {
    const s = this.s!;
    const q = s.questions[i];
    if (!q) return;
    const now = Date.now();
    s.phase = 'question';
    s.currentRound = q.round;
    s.qIndex = i;
    s.startedAt = now;
    s.deadline = now + this.durationMs;
    s.answers[i] = {};
    await this.save();
    await this.ctx.storage.setAlarm(s.deadline + GRACE_MS);
    this.broadcast();
  }

  async alarm() {
    const s = this.s;
    if (!s) return;
    if (s.phase === 'question' && !s.closed) {
      if (Date.now() >= s.deadline) await this.endQuestion();
      return;
    }
    if (s.phase === 'judging' && !s.closed) return this.judge();
    // Room expired: wipe it.
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.close(CLOSE.ended, 'This game has expired');
      } catch {}
    }
    await this.ctx.storage.deleteAll();
    this.s = null;
  }

  private async endQuestion() {
    const s = this.s!;
    if (s.phase !== 'question') return;
    s.phase = 'judging';
    await this.ctx.storage.setAlarm(Date.now() + JUDGING_RETRY_MS);
    await this.save();
    this.broadcast();
    await this.judge();
  }

  /** Judge the current question's answers and move to the reveal. Safe to re-run if it was interrupted. */
  private async judge() {
    const s = this.s!;
    if (s.phase !== 'judging') return;
    const i = s.qIndex;
    const qa = s.answers[i] ?? {};
    const results = await judgeAnswers(
      this.env,
      s.questions[i],
      Object.entries(qa).map(([key, a]) => ({ key, text: a.text })),
    );
    if (s.phase !== 'judging' || s.qIndex !== i) return;
    for (const [pid, j] of results) {
      const a = qa[pid];
      if (!a) continue;
      a.verdict = j.verdict;
      a.by = j.by;
      a.points = this.pointsFor(a);
    }
    s.phase = 'reveal';
    await this.save();
    await this.scheduleExpiry();
    this.broadcast();
    await this.logAnswers(i, Object.keys(qa));
  }

  private async finish() {
    const s = this.s!;
    s.phase = 'final';
    await this.save();
    await this.scheduleExpiry();
    this.broadcast();
    const board = this.leaderboard();
    await this.env.DB.batch([
      this.env.DB.prepare('UPDATE games SET finished_at = ? WHERE code = ?').bind(Date.now(), s.code),
      ...board.map((r) =>
        this.env.DB.prepare(
          'INSERT OR REPLACE INTO results (game_code, player_id, player_name, score, rank) VALUES (?, ?, ?, ?, ?)',
        ).bind(s.code, r.id, r.name, r.score, r.rank),
      ),
    ]).catch(logErr);
  }

  private canOverrule(a: Answer): boolean {
    return a.verdict === 'incorrect' && a.by !== 'host' && a.by !== 'team';
  }

  private pointsFor(a: Answer): number {
    if (a.verdict !== 'correct') return 0;
    const s = this.s!;
    const frac = Math.max(0, Math.min(1, (s.deadline - a.at) / this.durationMs));
    return BASE_POINTS + Math.round(SPEED_BONUS * frac);
  }

  private connectedPlayerIds(): Set<string> {
    const ids = new Set<string>();
    for (const ws of this.ctx.getWebSockets('client')) {
      const a = (ws.deserializeAttachment() as Attachment | null) ?? {};
      if (ws.readyState === WebSocket.OPEN && a.playerId && this.s!.players[a.playerId]) ids.add(a.playerId);
    }
    return ids;
  }

  private scores(): Map<string, number> {
    const s = this.s!;
    const m = new Map<string, number>(Object.keys(s.players).map((id) => [id, 0]));
    for (const qa of Object.values(s.answers)) {
      for (const [pid, a] of Object.entries(qa)) if (m.has(pid)) m.set(pid, m.get(pid)! + a.points);
    }
    return m;
  }

  private leaderboard() {
    const s = this.s!;
    const scores = this.scores();
    const rows = Object.values(s.players)
      .map((p) => ({ id: p.id, name: p.name, seat: p.seat, isHost: p.isHost, score: scores.get(p.id) ?? 0, rank: 0 }))
      .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
    rows.forEach((r, i) => (r.rank = i > 0 && rows[i - 1].score === r.score ? rows[i - 1].rank : i + 1));
    return rows;
  }

  private async logAnswers(qIndex: number, playerIds: string[]) {
    const s = this.s!;
    const q = s.questions[qIndex];
    if (!q) return;
    const qa = s.answers[qIndex] ?? {};
    const stmts = playerIds
      .filter((pid) => qa[pid] && s.players[pid])
      .map((pid) => {
        const a = qa[pid];
        return this.env.DB.prepare(
          `INSERT OR REPLACE INTO answers (game_code, question_id, player_id, player_name, answer, verdict, judged_by, points, submitted_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(s.code, q.id, pid, s.players[pid].name, a.text, a.verdict ?? 'pending', a.by ?? 'none', a.points, a.at);
      });
    if (stmts.length) await this.env.DB.batch(stmts).catch(logErr);
  }

  // ---------- Views ----------

  private questionView() {
    const s = this.s!;
    if (s.phase === 'lobby' || s.phase === 'round_summary' || s.phase === 'final') return null;
    const q = s.questions[s.qIndex];
    if (!q) return null;
    return { category: q.category, difficulty: q.difficulty, prompt: q.prompt, round: q.round, deadline: s.deadline };
  }

  private roundMeta() {
    const s = this.s!;
    const curQ = s.qIndex >= 0 ? s.questions[s.qIndex] : undefined;
    const round = curQ?.round ?? s.currentRound;
    const inRound = s.questions.filter((q) => q.round === round);
    const roundQIndex = curQ ? inRound.findIndex((q) => q.id === curQ.id) : 0;
    const nextQ = s.qIndex >= 0 ? s.questions[s.qIndex + 1] : undefined;
    const isLastInRound = !nextQ || nextQ.round !== round;
    return {
      round,
      totalRounds: s.config.rounds,
      roundQIndex: Math.max(0, roundQIndex),
      roundTotal: inRound.length || s.config.questionsPerRound,
      isLastInRound,
      isFinalRound: round >= s.config.rounds,
    };
  }

  private participantView(
    pid: string,
    isHost: boolean,
    board: ReturnType<GameRoom['leaderboard']>,
    connected: Set<string>,
  ) {
    const s = this.s!;
    const p = s.players[pid];
    const me = p ? board.find((r) => r.id === pid) : undefined;
    const qa = s.answers[s.qIndex] ?? {};
    const a = p ? qa[pid] : undefined;
    const reveal = s.phase === 'reveal';
    const rm = this.roundMeta();

    return {
      type: 'state',
      serverNow: Date.now(),
      phase: s.phase,
      qIndex: s.qIndex,
      total: s.questions.length || s.config.rounds * s.config.questionsPerRound,
      durationMs: this.durationMs,
      maxPlayers: MAX_PLAYERS,
      isHost,
      hostPlays: s.config.hostPlays,
      config: s.config,
      generation: {
        status: s.genStatus,
        readyRounds: s.readyRounds,
        totalRounds: s.config.rounds,
        generatedQuestions: s.questions.length,
        error: s.genError,
      },
      round: rm.round,
      totalRounds: rm.totalRounds,
      roundQIndex: rm.roundQIndex,
      roundTotal: rm.roundTotal,
      isLastInRound: rm.isLastInRound,
      isFinalRound: rm.isFinalRound,
      me: me && p ? { id: p.id, name: p.name, seat: p.seat, isHost, score: me.score, rank: me.rank, of: board.length } : null,
      players: Object.values(s.players)
        .sort((x, y) => x.seat - y.seat)
        .map((pl) => ({
          id: pl.id,
          name: pl.name,
          seat: pl.seat,
          isHost: pl.isHost,
          connected: connected.has(pl.id),
        })),
      answeredCount: Object.keys(qa).filter((id) => s.players[id]).length,
      question: this.questionView(),
      myAnswer:
        a && s.phase !== 'lobby' && s.phase !== 'round_summary'
          ? {
              text: a.text,
              verdict: reveal || s.phase === 'final' ? a.verdict : undefined,
              by: reveal ? a.by : undefined,
              points: reveal ? a.points : undefined,
              overrulePoints: reveal && this.canOverrule(a) ? this.pointsFor({ ...a, verdict: 'correct' }) : undefined,
            }
          : null,
      correctAnswer: reveal && s.questions[s.qIndex] ? s.questions[s.qIndex].answer : null,
      answers: reveal
        ? Object.entries(qa)
            .filter(([id]) => s.players[id])
            .map(([id, ans]) => ({
              playerId: id,
              name: s.players[id].name,
              text: ans.text,
              verdict: ans.verdict,
              by: ans.by,
              points: ans.points,
            }))
            .sort((x, y) => order(x.verdict) - order(y.verdict) || y.points - x.points)
        : [],
      leaderboard: reveal || s.phase === 'round_summary' || s.phase === 'final' ? board.slice(0, LEADERBOARD_SIZE) : [],
    };
  }

  private displayView(board: ReturnType<GameRoom['leaderboard']>, connected: Set<string>) {
    const s = this.s!;
    const qa = s.answers[s.qIndex] ?? {};
    const reveal = s.phase === 'reveal';
    const rm = this.roundMeta();

    return {
      type: 'state',
      serverNow: Date.now(),
      phase: s.phase,
      qIndex: s.qIndex,
      total: s.questions.length || s.config.rounds * s.config.questionsPerRound,
      durationMs: this.durationMs,
      maxPlayers: MAX_PLAYERS,
      hostPlays: s.config.hostPlays,
      config: s.config,
      generation: {
        status: s.genStatus,
        readyRounds: s.readyRounds,
        totalRounds: s.config.rounds,
        generatedQuestions: s.questions.length,
        error: s.genError,
      },
      round: rm.round,
      totalRounds: rm.totalRounds,
      roundQIndex: rm.roundQIndex,
      roundTotal: rm.roundTotal,
      isLastInRound: rm.isLastInRound,
      isFinalRound: rm.isFinalRound,
      players: Object.values(s.players)
        .sort((x, y) => x.seat - y.seat)
        .map((pl) => ({
          id: pl.id,
          name: pl.name,
          seat: pl.seat,
          isHost: pl.isHost,
          connected: connected.has(pl.id),
        })),
      answeredCount: Object.keys(qa).filter((id) => s.players[id]).length,
      question: this.questionView(),
      correctAnswer: reveal && s.questions[s.qIndex] ? s.questions[s.qIndex].answer : null,
      answers: reveal
        ? Object.entries(qa)
            .filter(([id]) => s.players[id])
            .map(([id, ans]) => ({
              playerId: id,
              name: s.players[id].name,
              text: ans.text,
              verdict: ans.verdict,
              by: ans.by,
              points: ans.points,
            }))
            .sort((x, y) => order(x.verdict) - order(y.verdict) || y.points - x.points)
        : [],
      leaderboard: reveal || s.phase === 'round_summary' || s.phase === 'final' ? board.slice(0, LEADERBOARD_SIZE) : [],
    };
  }

  private broadcast() {
    if (!this.s || this.s.closed) return;
    const board = this.leaderboard();
    const connected = this.connectedPlayerIds();
    for (const ws of this.ctx.getWebSockets('client')) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      const a = (ws.deserializeAttachment() as Attachment | null) ?? {};
      if (a.playerId && (this.s.players[a.playerId] || a.isHost)) {
        this.send(ws, this.participantView(a.playerId, !!a.isHost, board, connected));
      }
    }
    const displays = this.ctx.getWebSockets('display');
    if (displays.length) {
      const payload = JSON.stringify(this.displayView(board, connected));
      for (const ws of displays) {
        if (ws.readyState !== WebSocket.OPEN) continue;
        try {
          ws.send(payload);
        } catch {}
      }
    }
  }

  private send(ws: WebSocket, data: unknown) {
    try {
      ws.send(JSON.stringify(data));
    } catch {}
  }

  private error(ws: WebSocket, message: string) {
    this.send(ws, { type: 'error', message });
  }
}

function order(v?: Verdict) {
  return v === 'pending' ? 0 : v === 'correct' ? 1 : 2;
}

function logErr(e: unknown) {
  console.error(e);
}
