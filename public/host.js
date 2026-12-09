import { $, esc, connect, Countdown, categoryClass } from './common.js';

const STORE = 'alt.host';
const sections = ['pin-screen', 'lobby', 'question', 'reveal', 'final'];
const countdown = new Countdown($('#q-timer'));
let conn = null;
let last = null; // last state from server
let seenPlayers = new Set();
let timerKey = '';

function show(id) {
  for (const s of sections) $(`#${s}`).hidden = s !== id;
}

// ---------- Boot ----------

async function boot() {
  const saved = JSON.parse(localStorage.getItem(STORE) || 'null');
  if (saved?.code && saved?.hostToken) {
    const info = await fetch(`/api/games/${saved.code}`).then((r) => r.json()).catch(() => null);
    if (info?.exists) return start(saved);
    localStorage.removeItem(STORE);
  }
  show('pin-screen');
  $('#pin').focus();
}

$('#pin-screen').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#pin-error').textContent = '';
  const btn = e.submitter;
  btn.disabled = true;
  try {
    const res = await fetch('/api/games', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: $('#pin').value }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Could not create game');
    localStorage.setItem(STORE, JSON.stringify(data));
    start(data);
  } catch (err) {
    $('#pin-error').textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});

function start({ code, hostToken }) {
  const link = `${location.origin}/play?g=${code}`;
  $('#qr').src = `/api/games/${code}/qr.svg`;
  $('#join-link').textContent = link.replace(/^https?:\/\//, '');
  $('#join-code').textContent = code;
  conn = connect(`/ws/${code}?role=host&token=${encodeURIComponent(hostToken)}`, {
    onMessage: (msg) => msg.type === 'state' && render(msg),
    onStatus: (ok) => ($('#conn').hidden = ok),
    onFatal: () => {
      localStorage.removeItem(STORE);
      location.reload();
    },
  });
}

// ---------- Controls ----------

$('#btn-start').onclick = () => conn.send({ type: 'start' });
$('#btn-next').onclick = () => conn.send({ type: 'next' });
$('#btn-end').onclick = () => conn.send({ type: 'end' });
$('#btn-new').onclick = () => {
  if (last && last.phase !== 'final' && !confirm('Leave this game and start a new one?')) return;
  localStorage.removeItem(STORE);
  location.reload();
};

document.addEventListener('keydown', (e) => {
  if (e.target.matches('input, textarea') || !last) return;
  if (e.key === ' ' || e.key === 'Enter' || e.key === 'ArrowRight') {
    e.preventDefault();
    if (last.phase === 'lobby' && last.players.length) conn.send({ type: 'start' });
    else if (last.phase === 'reveal') conn.send({ type: 'next' });
  }
});

$('#lobby-players').addEventListener('click', (e) => {
  const chip = e.target.closest('[data-id]');
  if (chip && confirm(`Remove "${chip.dataset.name}" from the game?`)) conn.send({ type: 'kick', playerId: chip.dataset.id });
});

$('#r-answers').addEventListener('click', (e) => {
  const card = e.target.closest('[data-id]');
  if (!card) return;
  const verdict = card.dataset.verdict === 'correct' ? 'incorrect' : 'correct';
  conn.send({ type: 'override', playerId: card.dataset.id, verdict });
});

// ---------- Render ----------

function render(st) {
  last = st;
  const offset = st.serverNow - Date.now();
  const q = st.question;

  $('#meta').textContent =
    st.phase === 'lobby' ? `${st.total} questions` : st.phase === 'final' ? 'Game over' : `Question ${st.qIndex + 1} / ${st.total}`;

  $('#controls').hidden = false;
  $('#btn-start').hidden = st.phase !== 'lobby';
  $('#btn-start').disabled = st.players.length === 0;
  $('#btn-end').hidden = st.phase !== 'question';
  $('#btn-next').hidden = st.phase !== 'reveal';
  $('#btn-next').textContent = st.qIndex + 1 >= st.total ? 'Final results' : 'Next question';
  $('#hint').textContent =
    st.phase === 'lobby' ? 'Click a name to remove a player · Space to start'
    : st.phase === 'reveal' ? 'Click an answer to flip its ruling · Space for next'
    : '';

  if (st.phase === 'lobby') {
    show('lobby');
    $('#player-count').textContent = `${st.players.length} / ${st.maxPlayers} players`;
    $('#lobby-players').innerHTML = st.players.length
      ? st.players
          .map((p) => `<button type="button" class="chip ${p.connected ? '' : 'off'} ${seenPlayers.has(p.id) ? '' : 'chip-pop'}"
              data-id="${esc(p.id)}" data-name="${esc(p.name)}" title="Click to remove">${esc(p.name)}</button>`)
          .join('')
      : '<span class="muted">Waiting for players…</span>';
    seenPlayers = new Set(st.players.map((p) => p.id));
    return;
  }

  if (st.phase === 'question' || st.phase === 'judging') {
    show('question');
    $('#q-cat').textContent = q.category;
    $('#q-cat').className = `pill ${categoryClass(q.category)}`;
    $('#q-num').textContent = `Question ${st.qIndex + 1} of ${st.total}`;
    $('#q-prompt').textContent = q.prompt;
    const judging = st.phase === 'judging';
    $('#judging').hidden = !judging;
    $('#q-timer').hidden = judging;
    $('#q-status').hidden = judging;
    const key = `${st.qIndex}:${q.deadline}`;
    if (!judging && key !== timerKey) {
      timerKey = key;
      countdown.start(q.deadline, st.durationMs, offset);
    }
    if (judging) countdown.freeze();
    $('#q-answered').textContent = `${st.answeredCount} of ${st.connectedCount} answered`;
    return;
  }

  countdown.stop();

  if (st.phase === 'reveal') {
    show('reveal');
    $('#r-q').textContent = `Q${st.qIndex + 1}. ${q.prompt}`;
    $('#r-answer').textContent = st.correctAnswer;
    const pending = st.answers.filter((a) => a.verdict === 'pending').length;
    $('#r-answers').innerHTML = st.answers.length
      ? st.answers.map(answerCard).join('')
      : '<p class="muted">Nobody answered this one!</p>';
    if (pending) $('#hint').textContent = `${pending} answer(s) need your ruling (AI unavailable): click to mark correct`;
    $('#r-board').innerHTML = boardRows(st.leaderboard.slice(0, 10));
    return;
  }

  if (st.phase === 'final') {
    show('final');
    $('#btn-new').hidden = false;
    const top = st.leaderboard;
    const step = (r, cls, n) =>
      r ? `<div class="step ${cls}"><div class="who">${esc(r.name)}</div><div class="pts">${r.score} pts</div><div class="block">${n}</div></div>`
        : `<div class="step ${cls}"></div>`;
    $('#podium').innerHTML = step(top[1], 'p2', 2) + step(top[0], 'p1', 1) + step(top[2], 'p3', 3);
    $('#f-board').innerHTML = boardRows(top);
  }
}

function answerCard(a) {
  const label = a.verdict === 'correct' ? `✓ +${a.points}` : a.verdict === 'pending' ? '? needs ruling' : '✗';
  const by = a.by === 'host' ? 'host' : a.by === 'ai' ? 'AI' : a.by === 'match' ? 'exact' : '';
  return `<button type="button" class="ans ${a.verdict}" data-id="${esc(a.playerId)}" data-verdict="${esc(a.verdict)}">
    <span class="who"><span>${esc(a.name)}</span><span class="tag">${label}${by ? ` · ${by}` : ''}</span></span>
    <span class="what">${esc(a.text)}</span>
  </button>`;
}

function boardRows(rows) {
  return rows
    .map((r) => `<li><span class="rank">${r.rank}</span><span>${esc(r.name)}</span><span class="score">${r.score}</span></li>`)
    .join('');
}

boot();
