import { DurableObject } from 'cloudflare:workers';
import { judgeAnswers, type JudgedBy, type Question, type Verdict } from './judge';

export const MAX_PLAYERS = 10; // teams per game
const MAX_NAME = 30; // team name length
const GRACE_MS = 1500; // accept answers that arrive just after the deadline (network latency)
/** If judging hasn't finished by then (e.g. the object restarted mid-judging), the alarm resumes it. */
const JUDGING_RETRY_MS = 45_000;
const LEADERBOARD_SIZE = 10;

/** 'preview' shows the question to everyone before the host starts the timer; answers open in 'question'. */
type Phase = 'lobby' | 'preview' | 'question' | 'judging' | 'reveal' | 'final';

interface Player {
  id: string;
  name: string;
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
  createdAt: number;
  closed: boolean; // the host ended the game; nobody can join or reconnect
  phase: Phase;
  questions: Question[];
  qIndex: number;
  startedAt: number;
  deadline: number;
  /** Teams in the game when the host pressed Start. The fastest correct answer on a question scores this many points. */
  teamCount?: number;
  players: Record<string, Player>;
  kicked: string[];
  answers: Record<number, Record<string, Answer>>;
}

type Attachment = { role: 'host' } | { role: 'player'; playerId?: string };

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
 * One GameRoom per game. The host creates a room, gets an invite link / QR code for it, and players
 * join from that link. The host can end the room at any time, which sends everyone back to the landing page.
 */
export class GameRoom extends DurableObject<Env> {
  private s: State | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.s = (await ctx.storage.get<State>('state')) ?? null;
    });
  }

  private get durationMs() {
    return (Number(this.env.QUESTION_SECONDS) || 60) * 1000;
  }

  private async save() {
    await this.ctx.storage.put('state', this.s);
  }

  /** Outside a running question the alarm is used to expire the room. */
  private async scheduleExpiry() {
    await this.ctx.storage.setAlarm(Date.now() + EXPIRE_MS);
  }

  // ---------- RPC from the Worker ----------

  /** Set up a brand-new room. Fails if the id is already in use. */
  async init(roomId: string, hostToken: string): Promise<void> {
    if (this.s) throw new Error('Room already exists');
    const { results } = await this.env.DB.prepare(
      'SELECT id, category, prompt, answer, accepted, notes FROM questions WHERE active = 1 ORDER BY sort_order, id',
    ).all<{ id: number; category: string; prompt: string; answer: string; accepted: string; notes: string }>();
    if (!results.length) throw new Error('No questions in the database');

    const now = Date.now();
    this.s = {
      code: roomId,
      hostToken,
      createdAt: now,
      closed: false,
      phase: 'lobby',
      questions: shuffle(results.map((r) => ({ ...r, accepted: safeJsonArray(r.accepted) }))), // random order per game
      qIndex: -1,
      startedAt: 0,
      deadline: 0,
      players: {},
      kicked: [],
      answers: {},
    };
    await this.save();
    await this.scheduleExpiry();
    await this.env.DB.prepare('INSERT INTO games (code, created_at) VALUES (?, ?)').bind(roomId, now).run().catch(logErr);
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
    return { exists: !!s, closed: s?.closed ?? false, phase: s?.phase ?? null };
  }

  // ---------- WebSockets ----------

  async fetch(req: Request): Promise<Response> {
    if (req.headers.get('Upgrade') !== 'websocket') return new Response('Expected WebSocket', { status: 426 });
    const url = new URL(req.url);
    const role = url.searchParams.get('role') === 'host' ? 'host' : 'player';

    // Always accept, then close with a meaningful code, so the browser can show why instead of retrying forever.
    const { 0: client, 1: server } = new WebSocketPair();
    const s = this.s;
    if (!s || s.closed || (role === 'host' && url.searchParams.get('token') !== s.hostToken)) {
      server.accept();
      const code = !s ? CLOSE.notFound : s.closed ? CLOSE.ended : CLOSE.notHost;
      server.close(code, 'Unavailable');
      return new Response(null, { status: 101, webSocket: client });
    }

    this.ctx.acceptWebSocket(server, [role]);
    server.serializeAttachment({ role } satisfies Attachment);
    if (role === 'host') this.send(server, this.hostView());
    else this.send(server, { type: 'hello', phase: s.phase });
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
    const att = ws.deserializeAttachment() as Attachment;
    if (att.role === 'host') await this.onHost(msg);
    else await this.onPlayer(ws, att, msg);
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

  // ---------- Player actions ----------

  private async onPlayer(ws: WebSocket, att: Extract<Attachment, { role: 'player' }>, msg: Record<string, unknown>) {
    const s = this.s!;
    if (msg.type === 'join') {
      const id = String(msg.playerId ?? '').slice(0, 64);
      if (id.length < 16) return this.error(ws, 'Bad player id');
      if (s.kicked.includes(id)) return ws.close(CLOSE.kicked, 'Removed by host');
      let p = s.players[id];
      if (!p) {
        const name = String(msg.name ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
        if (!name) return this.error(ws, 'Please enter a team name.');
        if (s.phase === 'final') return this.error(ws, 'This game is already over.');
        if (Object.keys(s.players).length >= MAX_PLAYERS) return this.error(ws, `Sorry, the game is full (${MAX_PLAYERS} teams).`);
        if (Object.values(s.players).some((o) => o.name.toLowerCase() === name.toLowerCase())) {
          return this.error(ws, 'That name is taken. Try another!');
        }
        p = { id, name, joinedAt: Date.now() };
        s.players[id] = p;
        await this.save();
      }
      // One live connection per player: close any older tab/phone session.
      for (const other of this.ctx.getWebSockets('player')) {
        const oa = other.deserializeAttachment() as Attachment;
        if (other !== ws && oa.role === 'player' && oa.playerId === id) other.close(CLOSE.otherTab, 'Opened in another tab');
      }
      ws.serializeAttachment({ role: 'player', playerId: id } satisfies Attachment);
      this.send(ws, { type: 'joined', playerId: id, name: p.name });
      this.broadcast();
      return;
    }

    if (msg.type === 'leave') {
      // Leaving the lobby frees the name; mid-game the player keeps their score on the board.
      const pid = att.playerId;
      if (pid && s.players[pid] && s.phase === 'lobby') {
        delete s.players[pid];
        await this.save();
      }
      ws.serializeAttachment({ role: 'player' } satisfies Attachment);
      this.broadcast();
      return;
    }

    if (msg.type === 'overrule') {
      // A team overrules an "incorrect" ruling on its own answer during the reveal and takes the place its
      // submit time earns among the correct answers. Once per answer, and never against a ruling the host made.
      const pid = att.playerId;
      const a = pid && s.players[pid] && s.phase === 'reveal' ? s.answers[s.qIndex]?.[pid] : undefined;
      if (!a || !this.canOverrule(a)) return;
      a.verdict = 'correct';
      a.by = 'team';
      this.applyPoints(s.qIndex);
      await this.save();
      this.broadcast();
      await this.logAnswers(s.qIndex);
      return;
    }

    if (msg.type === 'answer') {
      const pid = att.playerId;
      if (!pid || !s.players[pid]) return;
      if (s.phase === 'preview') return this.error(ws, "The timer hasn't started yet.");
      if (s.phase !== 'question' || Date.now() > s.deadline + GRACE_MS) return this.error(ws, "Time's up!");
      const qa = (s.answers[s.qIndex] ??= {});
      if (qa[pid]) return; // answers lock on submit
      const text = String(msg.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
      if (!text) return this.error(ws, 'Type an answer first.');
      qa[pid] = { text, at: Math.min(Date.now(), s.deadline), points: 0 };
      await this.save();
      this.broadcast(); // the question always runs until the timer (or the host) ends it
    }
  }

  // ---------- Host actions ----------

  private async onHost(msg: Record<string, unknown>) {
    const s = this.s!;
    switch (msg.type) {
      case 'start':
        if (s.phase === 'lobby') {
          s.teamCount = Object.keys(s.players).length;
          await this.env.DB.prepare('UPDATE games SET started_at = ? WHERE code = ?').bind(Date.now(), s.code).run().catch(logErr);
          await this.startQuestion(0);
        }
        break;
      case 'next':
        if (s.phase === 'reveal') {
          if (s.qIndex + 1 < s.questions.length) await this.startQuestion(s.qIndex + 1);
          else await this.finish();
        }
        break;
      case 'timer':
        if (s.phase === 'preview') await this.startTimer();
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
        this.applyPoints(s.qIndex);
        await this.save();
        this.broadcast();
        await this.logAnswers(s.qIndex);
        break;
      }
      case 'finish':
        // "End game" mid-game: skip to the final results. Answers to a question that hasn't been judged yet
        // don't count (they have no points). Any pending question/judging alarm is replaced by the expiry alarm.
        if (s.phase === 'preview' || s.phase === 'question' || s.phase === 'judging' || s.phase === 'reveal') await this.finish();
        break;
      case 'close':
        await this.close();
        break;
      case 'kick': {
        const pid = String(msg.playerId);
        if (!s.players[pid]) break;
        delete s.players[pid];
        s.kicked.push(pid);
        for (const qa of Object.values(s.answers)) delete qa[pid];
        if (s.phase === 'reveal') this.applyPoints(s.qIndex); // places shift up behind the removed team
        await this.save();
        for (const ws of this.ctx.getWebSockets('player')) {
          const a = ws.deserializeAttachment() as Attachment;
          if (a.role === 'player' && a.playerId === pid) ws.close(CLOSE.kicked, 'Removed by host');
        }
        this.broadcast();
        if (s.phase === 'reveal') await this.logAnswers(s.qIndex);
        break;
      }
    }
  }

  // ---------- Game flow ----------

  /** Show question i to everyone. The timer (and answering) waits for the host's "Start timer". */
  private async startQuestion(i: number) {
    const s = this.s!;
    s.phase = 'preview';
    s.qIndex = i;
    s.startedAt = 0;
    s.deadline = 0;
    s.answers[i] = {};
    await this.save();
    await this.scheduleExpiry();
    this.broadcast();
  }

  private async startTimer() {
    const s = this.s!;
    const now = Date.now();
    s.phase = 'question';
    s.startedAt = now;
    s.deadline = now + this.durationMs;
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
    if (s.phase === 'judging' && !s.closed) return this.judge(); // judging was interrupted; finish it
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
    if (s.phase !== 'judging' || s.qIndex !== i) return; // finished elsewhere (e.g. by the retry alarm)
    for (const [pid, j] of results) {
      const a = qa[pid];
      if (!a) continue; // player was removed while judging
      a.verdict = j.verdict;
      a.by = j.by;
    }
    this.applyPoints(i);
    s.phase = 'reveal';
    await this.save();
    await this.scheduleExpiry();
    this.broadcast();
    await this.logAnswers(i);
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

  /**
   * Place and points for the correct answers to a question: the earliest submission gets one point per team in
   * the game (locked at Start), the next one fewer, and so on, never below 1. Wrong and missing answers score 0.
   * `alsoCorrect` ranks that team's answer as if it were correct (what an overrule would earn).
   */
  private ranking(qIndex: number, alsoCorrect?: string): Map<string, { place: number; points: number }> {
    const s = this.s!;
    const teams = s.teamCount || Object.keys(s.players).length;
    const correct = Object.entries(s.answers[qIndex] ?? {})
      .filter(([pid, a]) => s.players[pid] && (a.verdict === 'correct' || pid === alsoCorrect))
      .sort((x, y) => x[1].at - y[1].at); // stable: answers that arrived in the same instant keep arrival order
    return new Map(correct.map(([pid], i) => [pid, { place: i + 1, points: Math.max(1, teams - i) }]));
  }

  /** Recompute every answer's points for a question from the current rulings. */
  private applyPoints(qIndex: number) {
    const places = this.ranking(qIndex);
    for (const [pid, a] of Object.entries(this.s!.answers[qIndex] ?? {})) a.points = places.get(pid)?.points ?? 0;
  }

  private connectedPlayerIds(): Set<string> {
    const ids = new Set<string>();
    for (const ws of this.ctx.getWebSockets('player')) {
      const a = ws.deserializeAttachment() as Attachment;
      if (ws.readyState === WebSocket.OPEN && a.role === 'player' && a.playerId && this.s!.players[a.playerId]) ids.add(a.playerId);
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
      .map((p) => ({ id: p.id, name: p.name, score: scores.get(p.id) ?? 0, rank: 0 }))
      .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
    rows.forEach((r, i) => (r.rank = i > 0 && rows[i - 1].score === r.score ? rows[i - 1].rank : i + 1));
    return rows;
  }

  private async logAnswers(qIndex: number) {
    const s = this.s!;
    const playerIds = Object.keys(s.answers[qIndex] ?? {});
    const q = s.questions[qIndex];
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
    if (s.phase === 'lobby' || s.phase === 'final') return null;
    const q = s.questions[s.qIndex];
    return { category: q.category, prompt: q.prompt, deadline: s.deadline };
  }

  private hostView() {
    const s = this.s!;
    const board = this.leaderboard();
    const connected = this.connectedPlayerIds();
    const qa = s.answers[s.qIndex] ?? {};
    const showAnswers = s.phase === 'reveal';
    const places = this.ranking(s.qIndex);
    return {
      type: 'state',
      serverNow: Date.now(),
      phase: s.phase,
      qIndex: s.qIndex,
      total: s.questions.length,
      durationMs: this.durationMs,
      maxPlayers: MAX_PLAYERS,
      players: Object.values(s.players)
        .sort((a, b) => a.joinedAt - b.joinedAt)
        .map((p) => ({ id: p.id, name: p.name, connected: connected.has(p.id) })),
      answeredCount: Object.keys(qa).filter((pid) => s.players[pid]).length,
      question: this.questionView(),
      correctAnswer: showAnswers ? s.questions[s.qIndex].answer : null,
      answers: showAnswers
        ? Object.entries(qa)
            .filter(([pid]) => s.players[pid])
            .map(([pid, a]) => ({ playerId: pid, name: s.players[pid].name, text: a.text, verdict: a.verdict, by: a.by, points: a.points, place: places.get(pid)?.place }))
            .sort((a, b) => order(a.verdict) - order(b.verdict) || b.points - a.points)
        : [],
      leaderboard: s.phase === 'reveal' || s.phase === 'final' ? board : [],
    };
  }

  private playerView(pid: string, board: ReturnType<GameRoom['leaderboard']>) {
    const s = this.s!;
    const me = board.find((r) => r.id === pid);
    const a = s.answers[s.qIndex]?.[pid];
    const reveal = s.phase === 'reveal';
    const mine = reveal ? this.ranking(s.qIndex).get(pid) : undefined;
    return {
      type: 'state',
      serverNow: Date.now(),
      phase: s.phase,
      qIndex: s.qIndex,
      total: s.questions.length,
      durationMs: this.durationMs,
      me: me ? { name: me.name, score: me.score, rank: me.rank, of: board.length } : null,
      question: this.questionView(),
      myAnswer:
        a && s.phase !== 'lobby'
          ? {
              text: a.text,
              verdict: reveal || s.phase === 'final' ? a.verdict : undefined,
              by: reveal ? a.by : undefined,
              points: reveal ? a.points : undefined,
              place: mine?.place,
              // Points an overrule would award (the place this answer's submit time would take).
              overrulePoints: reveal && this.canOverrule(a) ? this.ranking(s.qIndex, pid).get(pid)?.points : undefined,
            }
          : null,
      correctAnswer: reveal ? s.questions[s.qIndex].answer : null,
      leaderboard: s.phase === 'final' ? board.slice(0, LEADERBOARD_SIZE) : [],
      lobby: s.phase === 'lobby' ? Object.values(s.players).sort((a, b) => a.joinedAt - b.joinedAt).map((p) => p.name) : [],
      maxPlayers: MAX_PLAYERS,
    };
  }

  private broadcast() {
    if (!this.s || this.s.closed) return;
    const board = this.leaderboard();
    let host: string | null = null;
    for (const ws of this.ctx.getWebSockets()) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      const a = ws.deserializeAttachment() as Attachment;
      if (a.role === 'host') this.sendRaw(ws, (host ??= JSON.stringify(this.hostView())));
      else if (a.playerId && this.s.players[a.playerId]) this.send(ws, this.playerView(a.playerId, board));
    }
  }

  private send(ws: WebSocket, data: unknown) {
    this.sendRaw(ws, JSON.stringify(data));
  }

  private sendRaw(ws: WebSocket, data: string) {
    try {
      ws.send(data);
    } catch {}
  }

  private error(ws: WebSocket, message: string) {
    this.send(ws, { type: 'error', message });
  }
}

function order(v?: Verdict) {
  return v === 'pending' ? 0 : v === 'correct' ? 1 : 2;
}

/** Fisher–Yates shuffle (returns a new array). */
function shuffle<T>(items: T[]): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function safeJsonArray(s: string): string[] {
  try {
    const v = JSON.parse(s);
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

function logErr(e: unknown) {
  console.error(e);
}
