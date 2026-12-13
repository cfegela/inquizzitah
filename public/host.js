import { $, esc, connect, Countdown, categoryClass, ordinal, roomFromUrl, hostStore, CLOSE, confirmModal, unlockAudio, beep } from './common.js';

// Big-screen view for one room: /host?room=<id>. The host token comes from the landing page that created it.
const sections = ['gone', 'lobby', 'question', 'reveal', 'final'];
const countdown = new Countdown($('#q-timer'), { onFinalSecond: () => beep() }); // beep each of the last 10 seconds
// Sound needs a click or key press first; the host's "Start game" click is enough.
addEventListener('pointerdown', unlockAudio);
addEventListener('keydown', unlockAudio);
const roomId = roomFromUrl();
const token = roomId && hostStore.token(roomId);
const inviteUrl = `${location.origin}/?room=${roomId}`;
let conn = null;
let last = null; // last state from server
let seenPlayers = new Set();
let timerKey = '';

function show(id) {
  for (const s of sections) $(`#${s}`).hidden = s !== id;
}

function gone(title, msg) {
  conn?.stop();
  countdown.stop();
  $('#conn').hidden = true;
  last = null;
  $('#controls').hidden = true;
  $('#meta').hidden = true;
  show('gone');
  $('#gone-title').textContent = title;
  $('#gone-msg').textContent = msg;
}

$('#btn-home').onclick = () => location.assign('/');

// ---------- Boot ----------

function start() {
  if (!roomId) return location.replace('/');
  if (!token) return gone('Not your game', "This screen isn't hosting this game. Go back home to host a new one.");
  $('#qr').src = `/api/rooms/${roomId}/qr.svg`;
  $('#join-link').textContent = `${location.host}/?room=${roomId.slice(0, 8)}…`;
  conn = connect(`/ws/${roomId}?role=host&token=${encodeURIComponent(token)}`, {
    onMessage: (msg) => msg.type === 'state' && render(msg),
    onStatus: (ok) => ($('#conn').hidden = ok),
    onFatal: (code) => {
      hostStore.forget(roomId);
      if (code === CLOSE.ended) location.assign('/'); // we (or another host tab) ended it
      else if (code === CLOSE.notFound) gone('Game not found', 'This game has expired or no longer exists.');
      else gone('Not your game', "This screen isn't hosting this game.");
    },
  });
}

// ---------- Controls ----------

$('#btn-start').onclick = () => conn.send({ type: 'start' });
$('#btn-next').onclick = () => conn.send({ type: 'next' });
$('#btn-timer').onclick = () => conn.send({ type: 'timer' });
$('#btn-end').onclick = () => conn.send({ type: 'end' });
$('#btn-close').onclick = async () => {
  const phase = last?.phase;
  // On the results screen this button is "Close game": send everyone home.
  if (phase === 'final') return conn.send({ type: 'close' });
  const inLobby = phase === 'lobby';
  const ok = await confirmModal({
    title: 'End game?',
    message: inLobby
      ? 'The game hasn\'t started, so this closes the room and sends every team back to the home screen.'
      : 'This ends the game for everyone and shows the final results. Answers to a question that hasn\'t been judged yet won\'t count.',
    confirmText: 'End game',
    danger: true,
  });
  if (ok) conn.send({ type: inLobby ? 'close' : 'finish' });
};
$('#btn-copy').onclick = async () => {
  const btn = $('#btn-copy');
  try {
    await navigator.clipboard.writeText(inviteUrl);
    btn.textContent = 'Copied!';
  } catch {
    prompt('Invite link:', inviteUrl);
  }
  setTimeout(() => (btn.textContent = 'Copy link'), 2000);
};

document.addEventListener('keydown', (e) => {
  if (e.target.matches('input, textarea') || !last) return;
  if (e.key === ' ' || e.key === 'Enter' || e.key === 'ArrowRight') {
    e.preventDefault();
    if (last.phase === 'lobby' && last.players.length) conn.send({ type: 'start' });
    else if (last.phase === 'preview') conn.send({ type: 'timer' });
    else if (last.phase === 'reveal') conn.send({ type: 'next' });
  }
});

$('#lobby-players').addEventListener('click', async (e) => {
  const tile = e.target.closest('[data-id]');
  if (!tile) return;
  const ok = await confirmModal({
    title: 'Remove team?',
    message: `Remove "${tile.dataset.name}" from the game? They won't be able to rejoin.`,
    confirmText: 'Remove',
    danger: true,
  });
  if (ok) conn.send({ type: 'kick', playerId: tile.dataset.id });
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

  $('#meta').hidden = false;
  $('#meta').textContent =
    st.phase === 'lobby' ? `${st.total} questions` : st.phase === 'final' ? 'Game over' : `Question ${st.qIndex + 1} of ${st.total}`;

  $('#controls').hidden = false;
  $('#btn-start').hidden = st.phase !== 'lobby';
  $('#btn-start').disabled = st.players.length === 0;
  $('#btn-timer').hidden = st.phase !== 'preview';
  $('#btn-end').hidden = st.phase !== 'question';
  $('#btn-next').hidden = st.phase !== 'reveal';
  $('#btn-next').textContent = st.qIndex + 1 >= st.total ? 'Final results' : 'Next question';
  $('#hint').textContent =
    st.phase === 'lobby' ? 'Click a name to remove a team · Space to start'
    : st.phase === 'preview' ? 'Space to start the timer'
    : st.phase === 'reveal' ? 'Click an answer to flip its ruling · Space for next'
    : '';

  if (st.phase === 'lobby') {
    show('lobby');
    $('#player-count').textContent = `${st.players.length} / ${st.maxPlayers} teams`;
    $('#lobby-players').innerHTML = st.players.length
      ? st.players
          .map((p) => `<button type="button" class="tile ${p.connected ? '' : 'off'} ${seenPlayers.has(p.id) ? '' : 'new'}"
              data-id="${esc(p.id)}" data-name="${esc(p.name)}" title="Click to remove">${esc(p.name)}</button>`)
          .join('')
      : '<div class="tile empty">Waiting for teams to join…</div>';
    seenPlayers = new Set(st.players.map((p) => p.id));
    return;
  }

  if (st.phase === 'preview' || st.phase === 'question' || st.phase === 'judging') {
    show('question');
    $('#q-cat').textContent = q.category;
    $('#q-cat').className = `pill ${categoryClass(q.category)}`;
    $('#q-prompt').textContent = q.prompt;
    const judging = st.phase === 'judging';
    const preview = st.phase === 'preview';
    $('#judging').hidden = !judging;
    $('#q-timer').hidden = judging;
    $('#q-status').hidden = judging || preview;
    $('#q-ready').hidden = !preview;
    if (preview) {
      timerKey = '';
      countdown.reset(st.durationMs);
      return;
    }
    const key = `${st.qIndex}:${q.deadline}`;
    if (!judging && key !== timerKey) {
      timerKey = key;
      countdown.start(q.deadline, st.durationMs, offset);
    }
    if (judging) countdown.freeze();
    $('#q-answered').textContent = `${st.answeredCount} of ${st.players.length} answered`;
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
    $('#btn-close').textContent = 'Close game';
    $('#btn-close').className = 'btn btn-primary';
    const top = st.leaderboard;
    const step = (r, cls) =>
      r ? `<div class="step ${cls}"><div class="who">${esc(r.name)}</div><div class="pts">${r.score} pts</div><div class="block">${r.rank}</div></div>`
        : `<div class="step ${cls}"></div>`;
    $('#podium').innerHTML = step(top[1], 'p2') + step(top[0], 'p1') + step(top[2], 'p3');
    $('#f-board').innerHTML = boardRows(top);
  }
}

function answerCard(a) {
  const label = a.verdict === 'correct' ? `✓ ${ordinal(a.place)} · +${a.points}` : a.verdict === 'pending' ? '? needs ruling' : '✗';
  const by = a.by === 'host' ? 'host' : a.by === 'team' ? 'overruled by team' : a.by === 'ai' ? 'AI' : a.by === 'match' ? 'exact' : '';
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

start();
