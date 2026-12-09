import { $, esc, connect, Countdown, categoryClass, ordinal } from './common.js';

const sections = ['join', 'lobby', 'question', 'judging', 'reveal', 'final', 'fatal'];
const countdown = new Countdown($('#q-timer'));
const params = new URLSearchParams(location.search);
let code = (params.get('g') || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
let conn = null;
let me = null; // { id, name }
let joined = false;
let timerKey = '';
let questionKey = '';

function show(id) {
  for (const s of sections) $(`#${s}`).hidden = s !== id;
}
const storeKey = () => `alt.player.${code}`;

function fatal(title, msg) {
  show('fatal');
  $('#fatal-title').textContent = title;
  $('#fatal-msg').textContent = msg;
}

// ---------- Join ----------

async function boot() {
  if (code) {
    const saved = JSON.parse(localStorage.getItem(storeKey()) || 'null');
    if (saved?.id) {
      me = saved;
      return connectToGame();
    }
    $('#code-field').hidden = true;
  }
  $('#code').value = code;
  $('#name').value = localStorage.getItem('alt.name') || '';
  show('join');
  (code ? $('#name') : $('#code')).focus();
}

$('#join').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#join-error').textContent = '';
  code = $('#code').value.toUpperCase().replace(/[^A-Z]/g, '');
  const name = $('#name').value.trim();
  if (code.length !== 4) return ($('#join-error').textContent = 'Enter the 4-letter game code from the big screen.');
  if (!name) return ($('#join-error').textContent = 'Enter your name.');
  const info = await fetch(`/api/games/${code}`).then((r) => r.json()).catch(() => null);
  if (!info?.exists) return ($('#join-error').textContent = "Couldn't find that game. Check the code?");
  if (info.phase === 'final') return ($('#join-error').textContent = 'That game is already over.');
  if (info.players >= info.max) return ($('#join-error').textContent = 'Sorry, that game is full.');
  localStorage.setItem('alt.name', name);
  history.replaceState(null, '', `/play?g=${code}`);
  me = { id: crypto.randomUUID(), name };
  connectToGame();
});

function connectToGame() {
  if (conn) return conn.send({ type: 'join', playerId: me.id, name: me.name }); // retry after e.g. "name taken"
  conn = connect(`/ws/${code}?role=player`, {
    onOpen: (send) => send({ type: 'join', playerId: me.id, name: me.name }),
    onMessage,
    onStatus: (ok) => ($('#conn').hidden = ok),
    onFatal: (c) => {
      if (c === 4001) {
        localStorage.removeItem(storeKey());
        fatal('Removed from game', 'The host removed you from this game.');
      } else fatal('Opened somewhere else', 'This game is open in another tab or on another device.');
    },
  });
}

function onMessage(msg) {
  if (msg.type === 'joined') {
    joined = true;
    me = { id: msg.playerId, name: msg.name };
    localStorage.setItem(storeKey(), JSON.stringify(me));
    return;
  }
  if (msg.type === 'error') {
    // Errors before joining (name taken, game full) send the player back to the form.
    if (!joined) {
      localStorage.removeItem(storeKey());
      show('join');
      $('#code-field').hidden = true;
      $('#name').value = me?.name || '';
      $('#join-error').textContent = msg.message;
    } else {
      $('#answer-error').textContent = msg.message;
    }
    return;
  }
  if (msg.type === 'state') render(msg);
}

// ---------- Answer ----------

$('#answer-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('#answer').value.trim();
  if (!text) return ($('#answer-error').textContent = 'Type an answer first.');
  $('#answer-error').textContent = '';
  conn.send({ type: 'answer', text });
});
$('#answer').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    $('#answer-form').requestSubmit();
  }
});

// ---------- Render ----------

function render(st) {
  const offset = st.serverNow - Date.now();
  if (st.me) {
    $('#me').hidden = false;
    $('#me-name').textContent = st.me.name;
    $('#me-score').textContent = st.me.score;
    $('#me-rank').textContent = `${ordinal(st.me.rank)} of ${st.me.of}`;
  }
  const q = st.question;

  if (st.phase === 'lobby') return show('lobby');

  if (st.phase === 'question') {
    show('question');
    const qk = String(st.qIndex);
    if (qk !== questionKey) {
      questionKey = qk;
      $('#answer').value = '';
      $('#answer-error').textContent = '';
      $('#q-cat').textContent = q.category;
      $('#q-cat').className = `pill ${categoryClass(q.category)}`;
      $('#q-num').textContent = `${st.qIndex + 1} / ${st.total}`;
      $('#q-prompt').textContent = q.prompt;
    }
    const tk = `${st.qIndex}:${q.deadline}`;
    if (tk !== timerKey) {
      timerKey = tk;
      countdown.start(q.deadline, st.durationMs, offset);
    }
    const answered = !!st.myAnswer;
    $('#answer-form').hidden = answered;
    $('#answered').hidden = !answered;
    if (answered) {
      $('#locked-text').textContent = st.myAnswer.text;
      $('#answer').blur();
    } else if (document.activeElement !== $('#answer')) {
      $('#answer').focus({ preventScroll: true });
    }
    return;
  }

  countdown.stop();

  if (st.phase === 'judging') return show('judging');

  if (st.phase === 'reveal') {
    show('reveal');
    const a = st.myAnswer;
    const v = a?.verdict;
    $('#r-mark').textContent = !a ? '⏱️' : v === 'correct' ? '✅' : v === 'pending' ? '🤔' : '❌';
    $('#r-mark').className = `result-mark ${v === 'correct' ? 'result-good' : v === 'pending' ? 'result-wait' : 'result-bad'}`;
    $('#r-title').textContent = !a ? 'No answer' : v === 'correct' ? 'Correct!' : v === 'pending' ? 'The host is reviewing…' : 'Not quite';
    $('#r-pts').textContent = v === 'correct' ? `+${a.points}` : '';
    $('#r-yours').innerHTML = a ? `You said: <b>${esc(a.text)}</b>` : '';
    $('#r-answer').textContent = st.correctAnswer;
    return;
  }

  if (st.phase === 'final') {
    show('final');
    const r = st.me?.rank;
    $('#f-mark').textContent = r === 1 ? '🏆' : r <= 3 ? '🎉' : '🎄';
    $('#f-title').textContent = r ? `You finished ${ordinal(r)}!` : 'Game over';
    $('#f-pts').textContent = st.me ? `${st.me.score} pts` : '';
    $('#f-board').innerHTML = st.leaderboard
      .map((row) => `<li class="${row.id === me?.id ? 'me' : ''}"><span class="rank">${row.rank}</span><span>${esc(row.name)}</span><span class="score">${row.score}</span></li>`)
      .join('');
  }
}

boot();
