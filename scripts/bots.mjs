// Load & flow test: creates a room with AI-generated rounds, joins bots, plays through rounds + round summaries.
// Usage: node scripts/bots.mjs [--url http://localhost:8787] [--players 4] [--rounds 2] [--qpr 5] [--moderator]
const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : def;
};
const BASE = arg('url', 'http://localhost:8787');
const MAX_TEAMS = 10;
const N = Math.max(1, Number(arg('players', 4)));
const ROUNDS = Number(arg('rounds', 2));
const QPR = Number(arg('qpr', 5));
const HOST_PLAYS = !process.argv.includes('--moderator');
const WS = BASE.replace(/^http/, 'ws');

const POOL = ['Paris', 'Albert Einstein', 'Mars', '1969', 'The Beatles', 'Oxygen', 'Amazon', 'Shakespeare', 'I dunno'];
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const hostPlayerId = crypto.randomUUID();
const res = await fetch(`${BASE}/api/rooms`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    rounds: ROUNDS,
    questionsPerRound: QPR,
    categories: ['History', 'Geography', 'Science', 'Current Events', 'Music & Film'],
    difficulties: ['Easy', 'Normal', 'Hard'],
    hostPlays: HOST_PLAYS,
    name: HOST_PLAYS ? 'Host Bot 1' : '',
    playerId: hostPlayerId,
  }),
});
const game = await res.json();
if (!res.ok) throw new Error(game.error || JSON.stringify(game));
console.log(`Room created (hostPlays=${HOST_PLAYS}, ${ROUNDS}x${QPR}); join at ${BASE}/?room=${game.roomId}`);

const host = new WebSocket(`${WS}/ws/${game.roomId}`);
let lastKey = '';
let hostAnsweredQ = -1;
let started = false;
let playersReady = false;
let latestHostState = null;
const t0 = Date.now();
let judgingStart = 0;

function tryStart() {
  if (!started && playersReady && latestHostState?.phase === 'lobby' && latestHostState.generation?.readyRounds >= 1) {
    started = true;
    console.log(`Round 1 ready (${latestHostState.generation.generatedQuestions} Qs generated in ${((Date.now() - t0) / 1000).toFixed(1)}s) — starting game!`);
    host.send(JSON.stringify({ type: 'start' }));
  }
}

const hostReady = new Promise((resolve, reject) => {
  host.onmessage = async (e) => {
    const st = JSON.parse(e.data);
    if (st.type === 'hello') {
      host.send(JSON.stringify({ type: 'join', playerId: game.playerId, name: game.name || '', hostToken: game.hostToken }));
      return;
    }
    if (st.type === 'joined') {
      resolve();
      return;
    }
    if (st.type === 'error') {
      console.log('Host error:', st.message);
      return;
    }
    if (st.type !== 'state') return;
    latestHostState = st;

    if (st.phase === 'lobby') {
      if (st.generation?.status === 'error') {
        console.error('Generation error:', st.generation.error);
        process.exit(1);
      }
      tryStart();
      return;
    }

    if (st.phase === 'question') {
      if (HOST_PLAYS && st.qIndex !== hostAnsweredQ) {
        hostAnsweredQ = st.qIndex;
        setTimeout(() => host.send(JSON.stringify({ type: 'answer', text: pick(POOL) })), 150 + Math.random() * 500);
      }
      if (st.players.length && st.answeredCount >= st.players.length && host.ended !== st.qIndex) {
        host.ended = st.qIndex;
        host.send(JSON.stringify({ type: 'end' }));
      }
    }

    const key = `${st.phase}:${st.round}:${st.qIndex}:${st.generation?.readyRounds}`;
    if (key === lastKey) return;
    lastKey = key;

    if (st.phase === 'judging') judgingStart = Date.now();
    if (st.phase === 'reveal') {
      console.log(
        `R${st.round} Q${st.roundQIndex + 1}/${st.roundTotal} [${st.question.category} · ${st.question.difficulty}]: "${st.question.prompt}" -> "${st.correctAnswer}" (${Date.now() - judgingStart}ms)`,
      );
      await sleep(300);
      host.send(JSON.stringify({ type: 'next' }));
    }
    if (st.phase === 'round_summary') {
      const nextRound = st.round + 1;
      if (st.generation?.readyRounds >= nextRound) {
        console.log(`--- End of Round ${st.round} Summary -> Starting Round ${nextRound} ---`);
        await sleep(300);
        host.send(JSON.stringify({ type: 'next_round' }));
      } else {
        console.log(`--- End of Round ${st.round} Summary -> Waiting for Round ${nextRound} AI generation… ---`);
      }
    }
    if (st.phase === 'final') {
      host.send(JSON.stringify({ type: 'close' }));
      console.log(`\nDone in ${((Date.now() - t0) / 1000).toFixed(1)}s. Final leaderboard:`);
      for (const r of (st.leaderboard || []).slice(0, 5)) console.log(`  ${r.rank}. ${r.name} ${r.score}`);
      setTimeout(() => process.exit(0), 250);
    }
  };
  host.onerror = reject;
});

await hostReady;

const extraCount = HOST_PLAYS ? Math.max(0, N - 1) : N;
const bots = await Promise.all(
  Array.from({ length: extraCount }, (_, i) =>
    new Promise((resolve) => {
      const ws = new WebSocket(`${WS}/ws/${game.roomId}`);
      let q = -1;
      ws.onmessage = (e) => {
        const m = JSON.parse(e.data);
        if (m.type === 'hello') ws.send(JSON.stringify({ type: 'join', playerId: crypto.randomUUID(), name: `Bot ${i + (HOST_PLAYS ? 2 : 1)}` }));
        if (m.type === 'joined') resolve(ws);
        if (m.type === 'error') console.log(`Bot error: ${m.message}`);
        if (m.type === 'state' && m.phase === 'question' && m.qIndex !== q) {
          q = m.qIndex;
          setTimeout(() => ws.send(JSON.stringify({ type: 'answer', text: pick(POOL) })), 150 + Math.random() * 600);
        }
      };
    }),
  ),
);
console.log(`${bots.length + (HOST_PLAYS ? 1 : 0)} players/teams joined.`);
playersReady = true;
tryStart();
