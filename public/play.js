import { $, esc, connect, Countdown, categoryClass, ordinal, roomFromUrl, hostStore, CLOSE, confirmModal } from './common.js';

// Landing page (no ?room=): host a new game. Invite link (?room=<id>): join that game and play.
const sections = ['landing', 'join', 'lobby', 'question', 'judging', 'reveal', 'final', 'fatal'];
const countdown = new Countdown($('#q-timer'));
const roomId = roomFromUrl();
const ROOM_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const LAST_PLAYER = 'alt.lastPlayer'; // { roomId, name }: the game this phone last joined, offered on the landing page
const STORE = `alt.player.${roomId}`; // { id, name } for this room, so a refresh rejoins automatically
let conn = null;
let me = JSON.parse(localStorage.getItem(STORE) || 'null');
let joined = false;
let timerKey = '';
let questionKey = '';

const IN_GAME = ['lobby', 'question', 'judging', 'reveal', 'final'];
let seen = new Set(); // lobby names already shown (only new ones animate in)

function show(id) {
  for (const s of sections) $(`#${s}`).hidden = s !== id;
  // Like houseflippah: big hero logo on the landing/join screens, compact header once you're in the game.
  const inGame = IN_GAME.includes(id);
  $('#app').classList.toggle('in-game', inGame);
  $('#btn-leave').hidden = !inGame;
  if (!inGame) {
    $('#me').hidden = true;
    fitTitle();
  }
}

const TITLE_SCALE = 0.85; // title text width as a fraction of the logo's width

/** Scale the "ALT Trivia Game" title relative to the width of the logo above it. */
function fitTitle() {
  const title = $('#hero-title');
  const target = $('.hero-logo').getBoundingClientRect().width * TITLE_SCALE;
  if (!target || title.offsetParent === null) return; // hidden (in-game header) or not laid out yet
  // Some fonts (e.g. Apple's system font) change their spacing with size, so measure and correct a few times.
  let size = 100;
  for (let i = 0; i < 3; i++) {
    title.style.fontSize = `${size}px`;
    const textWidth = title.firstElementChild.getBoundingClientRect().width;
    size = Math.floor(((size * target) / textWidth) * 10) / 10;
  }
  title.style.fontSize = `${size}px`;
}
addEventListener('resize', fitTitle);
document.fonts?.ready.then(fitTitle);
$('.hero-logo').addEventListener('load', fitTitle);

function fatal(title, msg) {
  conn?.stop();
  countdown.stop();
  $('#conn').hidden = true; // the socket closing for good isn't a reconnect
  show('fatal');
  $('#fatal-title').textContent = title;
  $('#fatal-msg').textContent = msg;
}

function forget() {
  localStorage.removeItem(STORE);
  if (JSON.parse(localStorage.getItem(LAST_PLAYER) || 'null')?.roomId === roomId) localStorage.removeItem(LAST_PLAYER);
  me = null;
}

const goHome = () => location.assign('/');
$('#btn-home').onclick = goHome;

// ---------- Landing ----------

async function showLanding() {
  show('landing');
  offerRejoin();
  // Offer a way back if this browser is hosting a game that is still running.
  const last = hostStore.last();
  if (last) {
    const info = await fetch(`/api/rooms/${last.roomId}`, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    // Only drop the saved game when the server says it is gone. A failed request (bad wifi) must not lose the host's way back.
    if (info && (!info.exists || info.closed)) hostStore.forget(last.roomId);
    else return offerResume(last.roomId);
  }
  // Nothing usable in this browser's storage (cleared, private window, ...): the server still knows which game
  // this browser hosts, by its host cookie.
  const cur = await fetch('/api/hosting', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (cur?.roomId && cur.hostToken) {
    hostStore.save(cur.roomId, cur.hostToken);
    offerResume(cur.roomId);
  }
}

// A team that closed the browser (or backed out) by accident can get back into the game it was playing.
async function offerRejoin() {
  const v = JSON.parse(localStorage.getItem(LAST_PLAYER) || 'null');
  if (!v || !ROOM_ID.test(String(v.roomId))) return;
  const info = await fetch(`/api/rooms/${v.roomId}`, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  // Only forget the game when the server says it is gone; a failed request must not lose the way back.
  if (info && (!info.exists || info.closed)) return localStorage.removeItem(LAST_PLAYER);
  $('#btn-rejoin').textContent = v.name ? `Return to your game (${v.name})` : 'Return to your game';
  $('#btn-rejoin').hidden = false;
  $('#btn-rejoin').onclick = () => location.assign(`/?room=${v.roomId}`);
}

function offerResume(roomId) {
  $('#btn-resume').hidden = false;
  $('#btn-resume').onclick = () => location.assign(`/host?room=${roomId}`);
}

const openHost = (roomId, hostToken) => {
  hostStore.save(roomId, hostToken);
  location.assign(`/host?room=${roomId}`);
};

const createRoom = (replace) =>
  fetch('/api/rooms', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ replace }) });

$('#btn-host').onclick = async () => {
  const btn = $('#btn-host');
  btn.disabled = true;
  $('#landing-error').textContent = '';
  try {
    let res = await createRoom(false);
    let data = await res.json();
    if (res.status === 409) {
      // One game per person at a time: return to it, or end it and start fresh.
      const choice = await confirmModal({
        title: "You're already hosting a game",
        message: 'You can host one game at a time. Return to it, or end it for everyone and start a new one.',
        confirmText: 'End it and start new',
        cancelText: 'Return to your game',
        danger: true,
      });
      if (choice === null) return (btn.disabled = false);
      if (choice === false) return openHost(data.roomId, data.hostToken);
      res = await createRoom(true);
      data = await res.json();
    }
    if (!res.ok) throw new Error(data.error || 'Could not create a game');
    openHost(data.roomId, data.hostToken);
  } catch (err) {
    $('#landing-error').textContent = err.message;
    btn.disabled = false;
  }
};

// ---------- Join ----------

function showJoin(error = '') {
  joined = false;
  show('join');
  $('#name').value = $('#name').value || me?.name || localStorage.getItem('alt.name') || '';
  $('#join-error').textContent = error;
}

async function enterRoom() {
  const info = await fetch(`/api/rooms/${roomId}`, { cache: 'no-store' }).then((r) => r.json()).catch(() => null);
  if (!info) return fatal('Connection problem', 'Could not reach the game. Check your connection and try again.');
  if (!info.exists) return fatal('Game not found', 'This invite link is not valid any more. Ask the host for a new one.');
  if (info.closed) return fatal('Game over', 'The host ended this game.');

  conn = connect(`/ws/${roomId}?role=player`, {
    onMessage,
    onStatus: (ok) => ($('#conn').hidden = ok),
    onFatal: (code) => {
      if (code === CLOSE.kicked) {
        // Keep the saved id: the server refuses it, so scanning the QR code again can't sneak back in.
        if (JSON.parse(localStorage.getItem(LAST_PLAYER) || 'null')?.roomId === roomId) localStorage.removeItem(LAST_PLAYER);
        fatal('Removed from game', 'The host removed you from this game.');
      } else if (code === CLOSE.ended) {
        forget();
        fatal('Game over', 'The host ended this game.');
      } else if (code === CLOSE.notFound) {
        forget();
        fatal('Game not found', 'This game no longer exists.');
      } else fatal('Opened somewhere else', 'This game is open in another tab or on another device.');
    },
  });
}

function onMessage(msg) {
  switch (msg.type) {
    case 'hello':
      // Sent on every (re)connect. Rejoin automatically if this browser already joined this room.
      if (me) return conn.send({ type: 'join', playerId: me.id, name: me.name });
      if (msg.phase === 'final') return fatal('Game over', 'This game has already finished.');
      return showJoin();

    case 'joined':
      joined = true;
      me = { id: msg.playerId, name: msg.name };
      localStorage.setItem(STORE, JSON.stringify(me));
      localStorage.setItem(LAST_PLAYER, JSON.stringify({ roomId, name: me.name })); // lets the landing page offer a way back
      return;

    case 'error':
      // Errors before joining (name taken, game full) send the player back to the form.
      if (!joined) {
        forget();
        showJoin(msg.message);
      } else $('#answer-error').textContent = msg.message;
      return;

    case 'state':
      return render(msg);
  }
}

$('#join').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = $('#name').value.trim();
  if (!name) return ($('#join-error').textContent = 'Enter your team name.');
  localStorage.setItem('alt.name', name);
  me = { id: crypto.randomUUID(), name };
  $('#join-error').textContent = '';
  conn.send({ type: 'join', playerId: me.id, name });
});

$('#btn-leave').onclick = async () => {
  const ok = await confirmModal({
    title: 'Leave game?',
    message: 'You can rejoin later from the invite link or by scanning the QR code again.',
    confirmText: 'Leave game',
    danger: true,
  });
  if (!ok) return;
  // Keep the saved player id: rejoining from the invite link resumes this player (and their score mid-game).
  conn?.send({ type: 'leave' });
  setTimeout(goHome, 150); // let the leave message go out first
};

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

// ---------- Overrule ----------

let overrulePoints; // set while this team's answer was ruled incorrect and can still be overruled

$('#btn-overrule').onclick = async () => {
  const ok = await confirmModal({
    title: 'Overrule the judge?',
    message: `Count your answer as correct and get the ${overrulePoints} points it would have earned. The host can still change it back.`,
    confirmText: 'Overrule',
  });
  if (!ok) return;
  $('#btn-overrule').disabled = true;
  conn.send({ type: 'overrule' });
};

// ---------- Render ----------

function render(st) {
  const offset = st.serverNow - Date.now();
  if (st.me) {
    $('#me').hidden = false;
    $('#me-name').textContent = st.me.name;
    $('#me-score').textContent = st.me.score;
    $('#me-rank').textContent = st.phase === 'lobby' ? '' : `${ordinal(st.me.rank)} of ${st.me.of}`;
  }
  const q = st.question;

  if (st.phase === 'lobby') {
    show('lobby');
    $('#roster-count').textContent = `${st.lobby.length} / ${st.maxPlayers} teams`;
    $('#roster').innerHTML = st.lobby
      .map((n) => `<div class="tile ${n === st.me?.name ? 'me' : ''} ${seen.has(n) ? '' : 'new'}">${esc(n)}</div>`)
      .join('');
    seen = new Set(st.lobby);
    return;
  }

  if (st.phase === 'preview' || st.phase === 'question') {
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
    const preview = st.phase === 'preview';
    $('#q-wait').hidden = !preview;
    if (preview) {
      timerKey = '';
      countdown.reset(st.durationMs);
      $('#answer-form').hidden = true;
      $('#answered').hidden = true;
      return;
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
    $('#r-title').textContent =
      !a ? 'No answer' : v === 'correct' ? (a.by === 'team' ? 'Judge overruled!' : 'Correct!') : v === 'pending' ? 'The host is reviewing…' : 'Not quite';
    overrulePoints = a?.overrulePoints;
    $('#btn-overrule').hidden = overrulePoints === undefined;
    $('#btn-overrule').disabled = false;
    $('#btn-overrule').textContent = `Overrule judge (+${overrulePoints ?? 0})`;
    $('#r-pts').textContent = v === 'correct' ? `${ordinal(a.place)} place · +${a.points}` : '';
    $('#r-yours').innerHTML = a ? `You said: <b>${esc(a.text)}</b>` : 'You didn\'t answer in time.';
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

// ---------- Boot ----------

if (roomId) enterRoom();
else showLanding();
