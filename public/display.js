import { $, esc, connect, Countdown, categoryClass, roomFromUrl, CLOSE, unlockAudio, beep } from './common.js';

const sections = ['d-gone', 'd-lobby', 'd-question', 'd-reveal', 'd-round-summary', 'd-final'];
const roomId = roomFromUrl();
const btnSound = $('#btn-sound');

let soundEnabled = false;
let conn = null;
let timerKey = '';
let seenIds = new Set();

const countdown = new Countdown($('#d-q-timer'), {
  onFinalSecond: () => {
    if (soundEnabled) beep();
  },
});

function updateSoundBtn() {
  btnSound.textContent = soundEnabled ? '🔊 Sound On' : '🔇 Sound Off';
}

btnSound.addEventListener('click', () => {
  soundEnabled = !soundEnabled;
  if (soundEnabled) {
    unlockAudio();
    beep(660, 80);
  }
  updateSoundBtn();
});

function show(id) {
  for (const s of sections) {
    $(`#${s}`).classList.toggle('hidden', s !== id);
  }
}

function gone(title, msg) {
  conn?.stop();
  countdown.stop();
  $('#conn').classList.add('hidden');
  $('#d-meta').classList.add('hidden');
  show('d-gone');
  $('#d-gone-title').textContent = title;
  $('#d-gone-msg').textContent = msg;
}

$('#d-btn-home').addEventListener('click', () => location.assign('/'));

function renderGenBanner(st) {
  const banner = $('#d-gen-banner');
  const spinner = $('#d-gen-spinner');
  const text = $('#d-gen-text');
  const gen = st.generation;
  if (!gen) {
    banner.classList.add('hidden');
    return;
  }
  banner.classList.remove('hidden', 'gen-ready', 'gen-error');
  if (gen.status === 'error') {
    banner.classList.add('gen-error');
    spinner.classList.add('hidden');
    text.textContent = 'AI generation error — check host controls';
  } else if (gen.readyRounds >= gen.totalRounds) {
    banner.classList.add('gen-ready');
    spinner.classList.add('hidden');
    const rLabel = gen.totalRounds === 1 ? '1 round' : `${gen.totalRounds} rounds`;
    text.textContent = `✓ Trivia ready — ${rLabel}, ${gen.generatedQuestions} questions`;
  } else {
    spinner.classList.remove('hidden');
    text.textContent =
      gen.readyRounds === 0
        ? `Generating Round 1 of ${gen.totalRounds}…`
        : `Round 1 ready · Generating Round ${gen.readyRounds + 1} of ${gen.totalRounds}…`;
  }
}

function answerCard(a) {
  const label = a.verdict === 'correct' ? `✓ +${a.points}` : a.verdict === 'pending' ? '? pending' : '✗';
  const by =
    a.by === 'host'
      ? 'host'
      : a.by === 'team'
        ? 'overruled'
        : a.by === 'ai'
          ? 'AI'
          : a.by === 'match'
            ? 'exact'
            : '';
  return `<div class="ans ${esc(a.verdict || '')}">
    <span class="who"><span>${esc(a.name)}</span><span class="tag">${label}${by ? ` · ${by}` : ''}</span></span>
    <span class="what">${esc(a.text)}</span>
  </div>`;
}

function boardRows(rows) {
  return rows
    .map(
      (r) =>
        `<li><span class="rank">${r.rank}</span><span>${esc(r.name)}</span><span class="score">${r.score}</span></li>`,
    )
    .join('');
}

function render(st) {
  const offset = st.serverNow - Date.now();
  const q = st.question;
  const meta = $('#d-meta');
  meta.classList.remove('hidden');

  if (st.phase === 'lobby') {
    meta.textContent = `${st.totalRounds} ${st.totalRounds === 1 ? 'Round' : 'Rounds'} · ${st.config?.questionsPerRound ?? 5} Qs/Round`;
  } else if (st.phase === 'round_summary') {
    meta.textContent = `End of Round ${st.round} of ${st.totalRounds}`;
  } else if (st.phase === 'final') {
    meta.textContent = 'Final Results';
  } else {
    meta.textContent = `Round ${st.round}/${st.totalRounds} · Question ${st.roundQIndex + 1} of ${st.roundTotal}`;
  }

  if (st.phase === 'lobby') {
    countdown.stop();
    show('d-lobby');
    $('#d-player-count').textContent = st.players.length;
    $('#d-lobby-sub').textContent = st.hostPlays === false ? 'Moderator Mode · 10 Open Slots' : 'Players / Teams';
    renderGenBanner(st);

    const bySeat = new Map(st.players.map((p) => [p.seat, p]));
    const rows = [];
    for (let seatNum = 1; seatNum <= st.maxPlayers; seatNum++) {
      const p = bySeat.get(seatNum);
      if (p) {
        const isNew = !seenIds.has(p.id);
        const statusHtml = p.connected
          ? '<span class="status-indicator status-ready">● Connected</span>'
          : '<span class="status-indicator status-offline">○ Offline</span>';
        rows.push(`
          <div class="seat-row occupied ${isNew ? 'new' : ''}">
            <div class="seat-left">
              <span class="seat-num">Slot ${seatNum}</span>
              <span class="seat-name">${esc(p.name)}</span>
              ${p.isHost ? '<span class="badge badge-host">Host</span>' : ''}
            </div>
            <div class="seat-right">${statusHtml}</div>
          </div>
        `);
      } else {
        rows.push(`
          <div class="seat-row">
            <div class="seat-left">
              <span class="seat-num">Slot ${seatNum}</span>
              <span class="seat-empty-text">Empty Slot</span>
            </div>
            <div class="seat-right"><span class="seat-available">Available</span></div>
          </div>
        `);
      }
    }
    $('#d-seats-grid').innerHTML = rows.join('');
    seenIds = new Set(st.players.map((p) => p.id));
    return;
  }

  if (st.phase === 'question' || st.phase === 'judging') {
    show('d-question');
    $('#d-q-cat').textContent = q.category;
    $('#d-q-cat').className = `pill ${categoryClass(q.category)}`;
    $('#d-q-diff').textContent = q.difficulty || 'Normal';
    $('#d-q-num').textContent = `Round ${st.round} of ${st.totalRounds} · Question ${st.roundQIndex + 1} of ${st.roundTotal}`;
    $('#d-q-prompt').textContent = q.prompt;

    const judging = st.phase === 'judging';
    $('#d-judging').classList.toggle('hidden', !judging);
    $('#d-q-timer').classList.toggle('hidden', judging);
    $('#d-q-status').classList.toggle('hidden', judging);

    const key = `${st.qIndex}:${q.deadline}`;
    if (!judging && key !== timerKey) {
      timerKey = key;
      countdown.start(q.deadline, st.durationMs, offset);
    }
    if (judging) countdown.freeze();
    $('#d-q-answered').textContent = `${st.answeredCount} of ${st.players.length} answered`;
    return;
  }

  countdown.stop();

  if (st.phase === 'reveal') {
    show('d-reveal');
    $('#d-r-q').textContent = `R${st.round} · Q${st.roundQIndex + 1}. ${q.prompt}`;
    $('#d-r-answer').textContent = st.correctAnswer;
    $('#d-r-answers').innerHTML = st.answers.length
      ? st.answers.map(answerCard).join('')
      : '<p class="muted">Nobody answered this one!</p>';
    $('#d-r-board').innerHTML = boardRows(st.leaderboard);
    return;
  }

  if (st.phase === 'round_summary') {
    show('d-round-summary');
    $('#d-rs-pill').textContent = `Round ${st.round} of ${st.totalRounds} Complete`;
    $('#d-rs-title').textContent = `End of Round ${st.round}`;
    $('#d-rs-sub').textContent = `Standings so far — waiting for host to start Round ${st.round + 1}…`;
    $('#d-rs-board').innerHTML = boardRows(st.leaderboard);
    return;
  }

  if (st.phase === 'final') {
    show('d-final');
    const top = st.leaderboard;
    const step = (r, cls) =>
      r
        ? `<div class="step ${cls}"><div class="who">${esc(r.name)}</div><div class="pts">${r.score} pts</div><div class="block">${r.rank}</div></div>`
        : `<div class="step ${cls}"></div>`;
    $('#d-podium').innerHTML = step(top[1], 'p2') + step(top[0], 'p1') + step(top[2], 'p3');
    $('#d-f-board').innerHTML = boardRows(top);
  }
}

async function boot() {
  if (!roomId) {
    return gone('No Room Selected', 'Open Host Display from an active game lobby.');
  }

  const info = await fetch(`/api/rooms/${roomId}`, { cache: 'no-store' })
    .then((r) => r.json())
    .catch(() => null);
  if (!info) return gone('Connection Problem', 'Could not reach the game. Check your connection and try again.');
  if (!info.exists) return gone('Game Not Found', 'This room has expired or no longer exists.');
  if (info.closed) return gone('Game Over', 'The host ended this game.');

  $('#d-qr').src = `/api/rooms/${roomId}/qr.svg`;
  $('#d-join-link').textContent = `${location.host}/?room=${roomId.slice(0, 8)}…`;

  conn = connect(`/ws/${roomId}?role=display`, {
    onMessage: (msg) => msg.type === 'state' && render(msg),
    onStatus: (ok) => $('#conn').classList.toggle('hidden', ok),
    onFatal: (code) => {
      if (code === CLOSE.ended) gone('Game Over', 'The host ended this game.');
      else gone('Game Not Found', 'This game has expired or no longer exists.');
    },
  });
}

boot();
