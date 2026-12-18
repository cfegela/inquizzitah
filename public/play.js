import {
  $,
  esc,
  connect,
  Countdown,
  categoryClass,
  ordinal,
  roomFromUrl,
  hostStore,
  CLOSE,
  confirmModal,
  unlockAudio,
  beep,
} from './common.js';

const NAME_STORAGE_KEY = 'inquizzitah.name';

// DOM Elements
const appEl = $('#app');
const connBanner = $('#conn');
const alertBox = $('#alert-box');
const alertMsg = $('#alert-msg');
const alertClose = $('#alert-close');

// Top-level Views
const landingView = $('#landing-view');
const setupView = $('#setup-view');
const lobbyView = $('#lobby-view');
const gameView = $('#game-view');
const fatalView = $('#fatal-view');

// Landing cards
const hostCard = $('#host-card');
const joinCard = $('#join-card');
const btnResume = $('#btn-resume');
const btnOpenSetup = $('#btn-open-setup');
const joinPlayerName = $('#join-player-name');
const btnJoinGame = $('#btn-join-game');

// Setup form
const setupForm = $('#setup-form');
const setupTotalSummary = $('#setup-total-summary');
const setupHostNameGroup = $('#setup-host-name-group');
const setupHostName = $('#setup-host-name');
const catLocal = $('#cat-local');
const localLocationBox = $('#local-location-box');
const localDetecting = $('#local-detecting');
const localResolved = $('#local-resolved');
const localLabelEl = $('#local-label');
const btnChangeZip = $('#btn-change-zip');
const localZipPrompt = $('#local-zip-prompt');
const localZipHint = $('#local-zip-hint');
const setupZip = $('#setup-zip');
const btnZipLookup = $('#btn-zip-lookup');
const localZipError = $('#local-zip-error');
const btnSetupBack = $('#btn-setup-back');
const btnSetupSubmit = $('#btn-setup-submit');

// QR modal
const qrModal = $('#qr-modal');
const qrImg = $('#qr-img');
const btnCloseQr = $('#btn-close-qr');

// End game modal
const endGameModal = $('#end-game-modal');
const endGameMsg = $('#end-game-msg');
const btnCancelEndGame = $('#btn-cancel-end-game');
const btnConfirmEndGame = $('#btn-confirm-end-game');

// Lobby elements
const playerCountEl = $('#player-count');
const lobbyHeaderSub = $('#lobby-header-sub');
const lobbyGenStatus = $('#lobby-gen-status');
const lobbyGenSpinner = $('#lobby-gen-spinner');
const lobbyGenText = $('#lobby-gen-text');
const btnRetryGen = $('#btn-retry-gen');
const seatsList = $('#seats-list');
const hostInviteControls = $('#host-invite-controls');
const btnCopyLink = $('#btn-copy-link');
const btnShowQr = $('#btn-show-qr');
const btnHostDisplay = $('#btn-host-display');
const btnStartGame = $('#btn-start-game');
const lobbyHostHint = $('#lobby-host-hint');
const lobbyWaitMsg = $('#lobby-wait-msg');
const btnLobbyEnd = $('#btn-lobby-end');
const btnLobbyLeave = $('#btn-lobby-leave');

// Game elements
const questionView = $('#question-view');
const judgingView = $('#judging-view');
const revealView = $('#reveal-view');
const roundSummaryView = $('#round-summary-view');
const finalView = $('#final-view');
const moderatorQuestionBox = $('#moderator-question-box');
const hostQuestionBar = $('#host-question-bar');
const btnEndQuestion = $('#btn-end-question');
const hostRevealBar = $('#host-reveal-bar');
const btnNextQuestion = $('#btn-next-question');
const rsHostControls = $('#rs-host-controls');
const btnNextRound = $('#btn-next-round');
const btnRsRetry = $('#btn-rs-retry');
const rsWaitMsg = $('#rs-wait-msg');
const btnCloseFinal = $('#btn-close-final');
const btnFinalHome = $('#btn-final-home');
const btnGameEnd = $('#btn-game-end');
const btnGameLeave = $('#btn-game-leave');

const countdown = new Countdown($('#q-timer'), {
  onFinalSecond: () => {
    if (lastState?.isHost) beep();
  },
});

// Unlock audio on first user gesture
['click', 'touchstart', 'pointerdown', 'keydown'].forEach((ev) => {
  window.addEventListener(ev, unlockAudio, { passive: true });
});

// Session state
let currentRoomId = roomFromUrl();
let conn = null;
let me = null; // { id, name }
let hostCreds = null; // { hostToken, playerId, name, hostPlays } if this browser created the room
let joined = false;
let lastState = null;
let seenIds = new Set();
let timerKey = '';
let questionKey = '';
let overrulePoints;

function playerStoreKey(rid) {
  return `inquizzitah.player.${rid}`;
}

function loadSavedPlayer(rid) {
  try {
    return JSON.parse(localStorage.getItem(playerStoreKey(rid)) || 'null');
  } catch {
    return null;
  }
}

function savePlayer(rid, data) {
  localStorage.setItem(playerStoreKey(rid), JSON.stringify(data));
}

function forgetPlayer(rid) {
  if (rid) localStorage.removeItem(playerStoreKey(rid));
  me = null;
}

function getSavedName() {
  return localStorage.getItem(NAME_STORAGE_KEY) || '';
}

function saveName(name) {
  if (name) localStorage.setItem(NAME_STORAGE_KEY, name);
}

// ---------- Alerts ----------

function showAlert(msg, type = 'error') {
  alertMsg.textContent = msg;
  alertBox.className = `alert alert-${type}`;
  alertBox.classList.remove('hidden');
}

function hideAlert() {
  alertBox.classList.add('hidden');
}

alertClose.addEventListener('click', hideAlert);

// ---------- View switching ----------

function showTopView(viewName) {
  landingView.classList.toggle('hidden', viewName !== 'landing');
  setupView.classList.toggle('hidden', viewName !== 'setup');
  lobbyView.classList.toggle('hidden', viewName !== 'lobby');
  gameView.classList.toggle('hidden', viewName !== 'game');
  fatalView.classList.toggle('hidden', viewName !== 'fatal');

  appEl.classList.toggle('in-setup', viewName === 'setup');
  appEl.classList.toggle('in-lobby', viewName === 'lobby');
  appEl.classList.toggle('in-game', viewName === 'game');

  if (viewName !== 'game') {
    $('#me').classList.add('hidden');
  }
}

function showGameSection(sectionEl) {
  for (const el of [questionView, judgingView, revealView, roundSummaryView, finalView]) {
    el.classList.toggle('hidden', el !== sectionEl);
  }
}

function fatal(title, msg) {
  conn?.stop();
  countdown.stop();
  connBanner.classList.add('hidden');
  hideAlert();
  lastState = null;
  showTopView('fatal');
  $('#fatal-title').textContent = title;
  $('#fatal-msg').textContent = msg;
}

const goHome = () => location.assign('/');
$('#btn-home').addEventListener('click', goHome);
btnFinalHome.addEventListener('click', goHome);

// ---------- Landing ----------

async function showLanding() {
  hideAlert();
  showTopView('landing');
  hostCard.classList.remove('hidden');
  joinCard.classList.add('hidden');

  const last = hostStore.last();
  if (last) {
    const info = await fetch(`/api/rooms/${last.roomId}`, { cache: 'no-store' })
      .then((r) => r.json())
      .catch(() => null);
    if (info?.exists && !info.closed) {
      btnResume.classList.remove('hidden');
      btnResume.onclick = () => location.assign(`/?room=${last.roomId}`);
    } else {
      hostStore.forget(last.roomId);
      btnResume.classList.add('hidden');
    }
  } else {
    btnResume.classList.add('hidden');
  }
}

// ---------- Game Setup Page (Between Home and Lobby) ----------

const ZIP_STORAGE_KEY = 'inquizzitah.zip';
let resolvedLocalLocation = null; // { label, city, region, country, zip }
let localGeoState = 'idle'; // 'idle' | 'detecting' | 'resolved' | 'zip'

function renderLocalLocationUI() {
  const checked = !!catLocal?.checked;
  localLocationBox.classList.toggle('hidden', !checked);
  if (!checked) return;

  localDetecting.classList.toggle('hidden', localGeoState !== 'detecting');
  localResolved.classList.toggle('hidden', localGeoState !== 'resolved');
  localZipPrompt.classList.toggle('hidden', localGeoState !== 'zip');

  if (localGeoState === 'resolved' && resolvedLocalLocation) {
    const zipSuffix = resolvedLocalLocation.zip ? ` (${resolvedLocalLocation.zip})` : '';
    localLabelEl.textContent = `${resolvedLocalLocation.label}${zipSuffix}`;
  }
}

function showZipPrompt(message = "Couldn't get your location. Enter a 5-digit ZIP code for Local trivia:") {
  localGeoState = 'zip';
  localZipHint.textContent = message;
  localZipError.textContent = '';
  if (!setupZip.value) {
    setupZip.value = localStorage.getItem(ZIP_STORAGE_KEY) || '';
  }
  renderLocalLocationUI();
  setTimeout(() => setupZip.focus(), 40);
}

async function resolveZipCode(rawZip) {
  const zip = String(rawZip || '').replace(/\D/g, '').slice(0, 5);
  setupZip.value = zip;
  localZipError.textContent = '';
  if (zip.length !== 5) {
    localZipError.textContent = 'Enter a valid 5-digit ZIP code.';
    return null;
  }

  btnZipLookup.disabled = true;
  btnZipLookup.textContent = '…';
  try {
    const res = await fetch(`/api/location?zip=${encodeURIComponent(zip)}`, { cache: 'no-store' });
    const data = await res.json();
    if (!res.ok) {
      localZipError.textContent = data.error || 'Could not find that ZIP code.';
      return null;
    }
    localStorage.setItem(ZIP_STORAGE_KEY, zip);
    resolvedLocalLocation = data;
    localGeoState = 'resolved';
    renderLocalLocationUI();
    return data;
  } catch {
    localZipError.textContent = 'Could not look up that ZIP code. Try again.';
    return null;
  } finally {
    btnZipLookup.disabled = false;
    btnZipLookup.textContent = 'Set';
  }
}

function detectBrowserLocation() {
  if (resolvedLocalLocation && localGeoState === 'resolved') {
    renderLocalLocationUI();
    return;
  }
  if (!navigator.geolocation) {
    showZipPrompt('Location is not available in this browser. Enter a 5-digit ZIP code for Local trivia:');
    return;
  }

  localGeoState = 'detecting';
  localZipError.textContent = '';
  renderLocalLocationUI();

  navigator.geolocation.getCurrentPosition(
    async (pos) => {
      try {
        const { latitude, longitude } = pos.coords;
        const res = await fetch(
          `/api/location?lat=${encodeURIComponent(latitude)}&lon=${encodeURIComponent(longitude)}`,
          { cache: 'no-store' },
        );
        const data = await res.json();
        if (!res.ok || !data?.label) {
          showZipPrompt("Couldn't match your coordinates to a city. Enter a 5-digit ZIP code instead:");
          return;
        }
        resolvedLocalLocation = data;
        localGeoState = 'resolved';
        renderLocalLocationUI();
      } catch {
        showZipPrompt("Couldn't look up your location. Enter a 5-digit ZIP code for Local trivia:");
      }
    },
    () => {
      showZipPrompt("Couldn't get your location. Enter a 5-digit ZIP code for Local trivia:");
    },
    { enableHighAccuracy: false, timeout: 6000, maximumAge: 300000 },
  );
}

catLocal.addEventListener('change', () => {
  if (catLocal.checked) {
    if (localGeoState === 'idle') detectBrowserLocation();
    else renderLocalLocationUI();
  } else {
    renderLocalLocationUI();
  }
});

btnChangeZip.addEventListener('click', () => {
  resolvedLocalLocation = null;
  showZipPrompt('Enter a 5-digit ZIP code for Local trivia:');
});

btnZipLookup.addEventListener('click', () => {
  resolveZipCode(setupZip.value);
});

setupZip.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    resolveZipCode(setupZip.value);
  }
});

function getSetupValues() {
  const rounds = Number(setupForm.querySelector('input[name="rounds"]:checked')?.value || 3);
  const questionsPerRound = Number(setupForm.querySelector('input[name="questionsPerRound"]:checked')?.value || 5);
  const categories = [...setupForm.querySelectorAll('input[name="categories"]:checked')].map((el) => el.value);
  const difficulties = [...setupForm.querySelectorAll('input[name="difficulties"]:checked')].map((el) => el.value);
  const hostPlays = setupForm.querySelector('input[name="hostMode"]:checked')?.value !== 'moderate';
  const name = setupHostName.value.trim();
  return { rounds, questionsPerRound, categories, difficulties, hostPlays, name };
}

function syncSetupFormUI() {
  const { rounds, questionsPerRound, hostPlays } = getSetupValues();
  const total = rounds * questionsPerRound;
  setupTotalSummary.textContent = `${rounds} ${rounds === 1 ? 'round' : 'rounds'} · ${total} questions`;
  setupHostNameGroup.classList.toggle('hidden', !hostPlays);
  renderLocalLocationUI();
}

function openSetupView() {
  hideAlert();
  setupHostName.value = setupHostName.value || getSavedName();
  syncSetupFormUI();
  showTopView('setup');
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

setupForm.addEventListener('change', syncSetupFormUI);
btnOpenSetup.addEventListener('click', openSetupView);
btnSetupBack.addEventListener('click', showLanding);

const createRoomReq = (payload) =>
  fetch('/api/rooms', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

function enterHostedRoom(data) {
  const hostPlays = data.hostPlays !== false;
  hostStore.save(data.roomId, data.hostToken, data.playerId, data.name || '', hostPlays);
  savePlayer(data.roomId, { id: data.playerId, name: data.name || '' });
  location.assign(`/?room=${data.roomId}`);
}

setupForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const vals = getSetupValues();

  if (!vals.categories.length) {
    showAlert('Select at least one trivia category.');
    return;
  }
  if (!vals.difficulties.length) {
    showAlert('Select at least one difficulty level.');
    return;
  }
  if (vals.hostPlays && !vals.name) {
    showAlert('Please enter your player or team name.');
    setupHostName.focus();
    return;
  }

  let localLocation = null;
  if (vals.categories.includes('Local')) {
    if (localGeoState === 'detecting') {
      showAlert('Still detecting your location — wait a moment or enter a ZIP code.');
      return;
    }
    if (resolvedLocalLocation && localGeoState === 'resolved') {
      localLocation = resolvedLocalLocation;
    } else if (setupZip.value.trim()) {
      localLocation = await resolveZipCode(setupZip.value);
      if (!localLocation) return;
    } else {
      showZipPrompt('Enter a 5-digit ZIP code to generate Local trivia:');
      showAlert('Enter a 5-digit ZIP code for the Local category.');
      return;
    }
  }

  if (vals.hostPlays) saveName(vals.name);
  hideAlert();
  btnSetupSubmit.disabled = true;
  btnSetupSubmit.textContent = 'Generating Game…';

  try {
    const playerId = crypto.randomUUID();
    const basePayload = {
      rounds: vals.rounds,
      questionsPerRound: vals.questionsPerRound,
      categories: vals.categories,
      difficulties: vals.difficulties,
      hostPlays: vals.hostPlays,
      name: vals.hostPlays ? vals.name : '',
      playerId,
      ...(localLocation ? { localLocation } : {}),
    };

    let res = await createRoomReq({ ...basePayload, replace: false });
    let data = await res.json();

    if (res.status === 409) {
      const choice = await confirmModal({
        title: "You're already hosting a game",
        message: 'You can host one game at a time. Return to your current game, or end it for everyone and start a new one.',
        confirmText: 'End & Start New',
        cancelText: 'Return to Game',
        danger: true,
      });
      if (choice === null) return;
      if (choice === false) return enterHostedRoom(data);
      res = await createRoomReq({ ...basePayload, replace: true });
      data = await res.json();
    }

    if (!res.ok) throw new Error(data.error || 'Could not create a game.');
    enterHostedRoom(data);
  } catch (err) {
    showAlert(err.message || 'Could not create a game.');
  } finally {
    btnSetupSubmit.disabled = false;
    btnSetupSubmit.textContent = 'Generate Game';
  }
});

// ---------- Join Room Flow ----------

function showJoin(error = '') {
  joined = false;
  showTopView('landing');
  hostCard.classList.add('hidden');
  joinCard.classList.remove('hidden');
  joinPlayerName.value = joinPlayerName.value || me?.name || getSavedName();
  if (error) showAlert(error);
  else hideAlert();
  setTimeout(() => joinPlayerName.focus(), 50);
}

async function enterRoom() {
  const info = await fetch(`/api/rooms/${currentRoomId}`, { cache: 'no-store' })
    .then((r) => r.json())
    .catch(() => null);
  if (!info) return fatal('Connection problem', 'Could not reach the game. Check your connection and try again.');
  if (!info.exists) return fatal('Game not found', 'This invite link is no longer valid. Ask the host for a new one.');
  if (info.closed) {
    hostStore.forget(currentRoomId);
    forgetPlayer(currentRoomId);
    return fatal('Game over', 'The host ended this game.');
  }

  hostCreds = hostStore.get(currentRoomId);
  me = loadSavedPlayer(currentRoomId);
  if (!me && hostCreds) {
    me = { id: hostCreds.playerId, name: hostCreds.name || '' };
    savePlayer(currentRoomId, me);
  }

  conn = connect(`/ws/${currentRoomId}`, {
    onMessage,
    onStatus: (ok) => connBanner.classList.toggle('hidden', ok),
    onFatal: (code) => {
      if (code === CLOSE.kicked) {
        fatal('Removed from game', 'The host removed you from this game.');
      } else if (code === CLOSE.ended) {
        const wasHost = !!hostCreds;
        hostStore.forget(currentRoomId);
        forgetPlayer(currentRoomId);
        if (wasHost) location.assign('/');
        else fatal('Game over', 'The host ended this game.');
      } else if (code === CLOSE.notFound) {
        hostStore.forget(currentRoomId);
        forgetPlayer(currentRoomId);
        fatal('Game not found', 'This game has expired or no longer exists.');
      } else if (code === CLOSE.notHost) {
        hostStore.forget(currentRoomId);
        forgetPlayer(currentRoomId);
        fatal('Host session invalid', 'Could not verify host credentials for this room.');
      } else {
        fatal('Opened somewhere else', 'This game is open in another tab or on another device.');
      }
    },
  });
}

function sendJoin() {
  if (!me || !conn) return;
  const payload = { type: 'join', playerId: me.id, name: me.name || '' };
  if (hostCreds && hostCreds.playerId === me.id) {
    payload.hostToken = hostCreds.hostToken;
  }
  conn.send(payload);
}

function onMessage(msg) {
  switch (msg.type) {
    case 'hello':
      if (me) return sendJoin();
      if (msg.phase === 'final') return fatal('Game over', 'This game has already finished.');
      return showJoin();

    case 'joined':
      joined = true;
      hideAlert();
      btnJoinGame.disabled = false;
      me = { id: msg.playerId, name: msg.name || '' };
      savePlayer(currentRoomId, me);
      return;

    case 'error':
      btnJoinGame.disabled = false;
      if (!joined) {
        forgetPlayer(currentRoomId);
        showJoin(msg.message);
      } else {
        $('#answer-error').textContent = msg.message;
      }
      return;

    case 'state':
      return render(msg);
  }
}

joinCard.addEventListener('submit', (e) => {
  e.preventDefault();
  const name = joinPlayerName.value.trim();
  if (!name) {
    showAlert('Please enter a player or team name.');
    joinPlayerName.focus();
    return;
  }
  saveName(name);
  hideAlert();
  btnJoinGame.disabled = true;
  me = { id: crypto.randomUUID(), name };
  sendJoin();
});

// ---------- Lobby Controls (Matches houseflippah) ----------

btnCopyLink.addEventListener('click', async () => {
  if (!currentRoomId) return;
  const inviteUrl = `${location.origin}/?room=${currentRoomId}`;
  try {
    await navigator.clipboard.writeText(inviteUrl);
    const original = btnCopyLink.textContent;
    btnCopyLink.textContent = 'Copied!';
    setTimeout(() => {
      btnCopyLink.textContent = original;
    }, 2000);
  } catch {
    showAlert(`Invite link: ${inviteUrl}`, 'info');
  }
});

function openQrModal() {
  if (!currentRoomId) return;
  qrImg.src = `/api/rooms/${currentRoomId}/qr.svg`;
  qrModal.classList.remove('hidden');
}

function closeQrModal() {
  qrModal.classList.add('hidden');
}

btnShowQr.addEventListener('click', openQrModal);
btnCloseQr.addEventListener('click', closeQrModal);
qrModal.addEventListener('click', (e) => {
  if (e.target === qrModal) closeQrModal();
});

btnStartGame.addEventListener('click', () => {
  unlockAudio();
  btnStartGame.disabled = true;
  conn?.send({ type: 'start' });
});

btnRetryGen.addEventListener('click', () => conn?.send({ type: 'retry_generation' }));
btnRsRetry.addEventListener('click', () => conn?.send({ type: 'retry_generation' }));

// Kick a non-host player from the lobby (host only)
seatsList.addEventListener('click', async (e) => {
  const kickBtn = e.target.closest('[data-kick-id]');
  if (!kickBtn || !lastState?.isHost) return;
  const ok = await confirmModal({
    title: 'Remove player?',
    message: `Remove "${kickBtn.dataset.kickName}" from the lobby? They won't be able to rejoin this room.`,
    confirmText: 'Remove',
    danger: true,
  });
  if (ok) conn?.send({ type: 'kick', playerId: kickBtn.dataset.kickId });
});

// End game modal (host)
function openEndGameModal() {
  const inLobby = lastState?.phase === 'lobby';
  endGameMsg.textContent = inLobby
    ? 'Are you sure you want to end the game? This will close the room and return all players to the home screen.'
    : 'This will end the game for everyone and jump straight to the final results. Unjudged answers will not count.';
  endGameModal.classList.remove('hidden');
}

function closeEndGameModal() {
  endGameModal.classList.add('hidden');
}

btnLobbyEnd.addEventListener('click', openEndGameModal);
btnGameEnd.addEventListener('click', openEndGameModal);
btnCancelEndGame.addEventListener('click', closeEndGameModal);
endGameModal.addEventListener('click', (e) => {
  if (e.target === endGameModal) closeEndGameModal();
});
btnConfirmEndGame.addEventListener('click', () => {
  closeEndGameModal();
  const inLobby = lastState?.phase === 'lobby';
  conn?.send({ type: inLobby ? 'close' : 'finish' });
});

// Leave game (non-host)
async function handleLeaveGame() {
  const ok = await confirmModal({
    title: 'Leave game?',
    message: 'You can rejoin later from the invite link or by scanning the QR code again.',
    confirmText: 'Leave Game',
    danger: true,
  });
  if (!ok) return;
  conn?.send({ type: 'leave' });
  setTimeout(goHome, 150);
}

btnLobbyLeave.addEventListener('click', handleLeaveGame);
btnGameLeave.addEventListener('click', handleLeaveGame);

// ---------- Gameplay Controls ----------

$('#answer-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('#answer').value.trim();
  if (!text) return ($('#answer-error').textContent = 'Type an answer first.');
  $('#answer-error').textContent = '';
  conn?.send({ type: 'answer', text });
});

$('#answer').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    $('#answer-form').requestSubmit();
  }
});

$('#btn-overrule').addEventListener('click', async () => {
  const ok = await confirmModal({
    title: 'Overrule the judge?',
    message: `Count your answer as correct and earn ${overrulePoints} points. The host can still change it back.`,
    confirmText: 'Overrule',
  });
  if (!ok) return;
  $('#btn-overrule').disabled = true;
  conn?.send({ type: 'overrule' });
});

btnEndQuestion.addEventListener('click', () => conn?.send({ type: 'end' }));
btnNextQuestion.addEventListener('click', () => conn?.send({ type: 'next' }));
btnNextRound.addEventListener('click', () => {
  btnNextRound.disabled = true;
  conn?.send({ type: 'next_round' });
});
btnCloseFinal.addEventListener('click', () => conn?.send({ type: 'close' }));

// Host flips ruling on reveal
$('#r-answers').addEventListener('click', (e) => {
  if (!lastState?.isHost) return;
  const card = e.target.closest('button.ans[data-id]');
  if (!card) return;
  const verdict = card.dataset.verdict === 'correct' ? 'incorrect' : 'correct';
  conn?.send({ type: 'override', playerId: card.dataset.id, verdict });
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!qrModal.classList.contains('hidden')) closeQrModal();
    if (!endGameModal.classList.contains('hidden')) closeEndGameModal();
  }
});

// ---------- Render ----------

function renderGenBanner(st) {
  const gen = st.generation;
  if (!gen) {
    lobbyGenStatus.classList.add('hidden');
    return;
  }

  lobbyGenStatus.classList.remove('hidden', 'gen-ready', 'gen-error');
  btnRetryGen.classList.add('hidden');

  if (gen.status === 'error') {
    lobbyGenStatus.classList.add('gen-error');
    lobbyGenSpinner.classList.add('hidden');
    lobbyGenText.textContent = gen.error || 'Could not generate trivia questions.';
    if (st.isHost) btnRetryGen.classList.remove('hidden');
    return;
  }

  if (gen.readyRounds >= gen.totalRounds) {
    lobbyGenStatus.classList.add('gen-ready');
    lobbyGenSpinner.classList.add('hidden');
    const rLabel = gen.totalRounds === 1 ? '1 round' : `${gen.totalRounds} rounds`;
    lobbyGenText.textContent = `✓ Trivia ready — ${rLabel}, ${gen.generatedQuestions} questions`;
    return;
  }

  lobbyGenSpinner.classList.remove('hidden');
  if (gen.readyRounds === 0) {
    lobbyGenText.textContent = `Generating Round 1 of ${gen.totalRounds} with AI…`;
  } else {
    lobbyGenText.textContent = `Round 1 ready! Generating Round ${gen.readyRounds + 1} of ${gen.totalRounds} in background…`;
  }
}

function renderLobby(st) {
  showTopView('lobby');
  playerCountEl.textContent = st.players.length;
  lobbyHeaderSub.textContent = st.isHost && !st.hostPlays ? 'Moderator Mode · 10 Open Slots' : 'Players / Teams';

  renderGenBanner(st);

  const bySeat = new Map(st.players.map((p) => [p.seat, p]));
  const rows = [];

  for (let seatNum = 1; seatNum <= st.maxPlayers; seatNum++) {
    const p = bySeat.get(seatNum);
    if (p) {
      const isYou = p.id === st.me?.id;
      const isNew = !seenIds.has(p.id);
      const statusHtml = p.connected
        ? '<span class="status-indicator status-ready">● Connected</span>'
        : '<span class="status-indicator status-offline">○ Offline</span>';
      const kickHtml =
        st.isHost && !p.isHost
          ? `<button type="button" class="btn-kick" data-kick-id="${esc(p.id)}" data-kick-name="${esc(p.name)}" title="Remove player/team" aria-label="Remove ${esc(p.name)}">✕</button>`
          : '';

      rows.push(`
        <div class="seat-row occupied ${isYou ? 'is-you' : ''} ${isNew ? 'new' : ''}">
          <div class="seat-left">
            <span class="seat-num">Slot ${seatNum}</span>
            <span class="seat-name">${esc(p.name)}</span>
            <span class="seat-badges">
              ${p.isHost ? '<span class="badge badge-host">Host</span>' : ''}
              ${isYou ? '<span class="badge badge-you">You</span>' : ''}
            </span>
          </div>
          <div class="seat-right">
            ${statusHtml}
            ${kickHtml}
          </div>
        </div>
      `);
    } else {
      rows.push(`
        <div class="seat-row">
          <div class="seat-left">
            <span class="seat-num">Slot ${seatNum}</span>
            <span class="seat-empty-text">Empty Slot</span>
          </div>
          <div class="seat-right">
            <span class="seat-available">Available</span>
          </div>
        </div>
      `);
    }
  }

  seatsList.innerHTML = rows.join('');
  seenIds = new Set(st.players.map((p) => p.id));

  // Host vs non-host controls (matches houseflippah, with 4th Host Display button)
  if (st.isHost) {
    hostInviteControls.classList.remove('hidden');
    lobbyWaitMsg.classList.add('hidden');
    if (btnHostDisplay && currentRoomId) {
      btnHostDisplay.href = `/display?room=${encodeURIComponent(currentRoomId)}`;
    }

    const round1Ready = (st.generation?.readyRounds ?? 0) >= 1;
    const hasPlayers = st.players.length >= 1;
    btnStartGame.disabled = !round1Ready || !hasPlayers;
    btnStartGame.textContent = round1Ready ? 'Start Game' : 'Generating…';

    if (!round1Ready) {
      lobbyHostHint.textContent = 'You can share the invite link or QR code while AI crafts Round 1.';
      lobbyHostHint.classList.remove('hidden');
    } else if (!hasPlayers) {
      lobbyHostHint.textContent = 'Waiting for at least 1 player or team to join before starting.';
      lobbyHostHint.classList.remove('hidden');
    } else {
      lobbyHostHint.classList.add('hidden');
    }

    btnLobbyEnd.classList.remove('hidden');
    btnLobbyLeave.classList.add('hidden');
  } else {
    hostInviteControls.classList.add('hidden');
    lobbyHostHint.classList.add('hidden');
    lobbyWaitMsg.classList.remove('hidden');
    btnLobbyEnd.classList.add('hidden');
    btnLobbyLeave.classList.remove('hidden');
  }
}

function answerCard(a, isHost) {
  const label = a.verdict === 'correct' ? `✓ +${a.points}` : a.verdict === 'pending' ? '? needs ruling' : '✗';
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
  const inner = `
    <span class="who"><span>${esc(a.name)}</span><span class="tag">${label}${by ? ` · ${by}` : ''}</span></span>
    <span class="what">${esc(a.text)}</span>`;
  if (isHost) {
    return `<button type="button" class="ans ${esc(a.verdict || '')}" data-id="${esc(a.playerId)}" data-verdict="${esc(a.verdict || '')}">${inner}</button>`;
  }
  return `<div class="ans ${esc(a.verdict || '')}">${inner}</div>`;
}

function boardRows(rows, myId) {
  return rows
    .map(
      (r) =>
        `<li class="${r.id === myId ? 'me' : ''}"><span class="rank">${r.rank}</span><span>${esc(r.name)}</span><span class="score">${r.score}</span></li>`,
    )
    .join('');
}

function render(st) {
  lastState = st;
  const offset = st.serverNow - Date.now();
  const isModerator = st.isHost && !st.hostPlays;

  if (st.phase === 'lobby') {
    countdown.stop();
    renderLobby(st);
    return;
  }

  // Active game views
  showTopView('game');
  if (st.me) {
    $('#me').classList.remove('hidden');
    $('#me-name').textContent = st.me.name;
    $('#me-score-wrap').classList.remove('hidden');
    $('#me-score').textContent = st.me.score;
    $('#me-rank').textContent = `${ordinal(st.me.rank)} of ${st.me.of}`;
  } else if (isModerator) {
    $('#me').classList.remove('hidden');
    $('#me-name').textContent = 'Host';
    $('#me-score-wrap').classList.add('hidden');
    $('#me-rank').textContent = 'Moderator';
  }

  const isFinal = st.phase === 'final';
  btnGameEnd.classList.toggle('hidden', !st.isHost || isFinal);
  btnGameLeave.classList.toggle('hidden', st.isHost || isFinal);

  const q = st.question;

  if (st.phase === 'question') {
    showGameSection(questionView);
    const qk = String(st.qIndex);
    if (qk !== questionKey) {
      questionKey = qk;
      $('#answer').value = '';
      $('#answer-error').textContent = '';
      $('#q-cat').textContent = q.category;
      $('#q-cat').className = `pill ${categoryClass(q.category)}`;
      $('#q-diff').textContent = q.difficulty || 'Normal';
      $('#q-num').textContent = `Round ${st.round}/${st.totalRounds} · Q ${st.roundQIndex + 1}/${st.roundTotal}`;
      $('#q-prompt').textContent = q.prompt;
    }
    const tk = `${st.qIndex}:${q.deadline}`;
    if (tk !== timerKey) {
      timerKey = tk;
      countdown.start(q.deadline, st.durationMs, offset);
    }

    if (isModerator) {
      $('#answer-form').classList.add('hidden');
      $('#answered').classList.add('hidden');
      moderatorQuestionBox.classList.remove('hidden');
    } else {
      moderatorQuestionBox.classList.add('hidden');
      const answered = !!st.myAnswer;
      $('#answer-form').classList.toggle('hidden', answered);
      $('#answered').classList.toggle('hidden', !answered);
      if (answered) {
        $('#locked-text').textContent = st.myAnswer.text;
        $('#answer').blur();
      } else if (document.activeElement !== $('#answer')) {
        $('#answer').focus({ preventScroll: true });
      }
    }

    hostQuestionBar.classList.toggle('hidden', !st.isHost);
    if (st.isHost) {
      $('#q-answered').textContent = `${st.answeredCount} of ${st.players.length} answered`;
    }
    return;
  }

  countdown.stop();

  if (st.phase === 'judging') {
    showGameSection(judgingView);
    return;
  }

  if (st.phase === 'reveal') {
    showGameSection(revealView);
    const playerResultEl = $('#r-player-result');

    if (isModerator) {
      playerResultEl.classList.add('hidden');
    } else {
      playerResultEl.classList.remove('hidden');
      const a = st.myAnswer;
      const v = a?.verdict;
      $('#r-mark').textContent = !a ? '⏱️' : v === 'correct' ? '✅' : v === 'pending' ? '🤔' : '❌';
      $('#r-title').textContent = !a
        ? 'No answer'
        : v === 'correct'
          ? a.by === 'team'
            ? 'Judge overruled!'
            : 'Correct!'
          : v === 'pending'
            ? 'Host is reviewing…'
            : 'Not quite';

      overrulePoints = a?.overrulePoints;
      const btnOverrule = $('#btn-overrule');
      btnOverrule.classList.toggle('hidden', overrulePoints === undefined);
      btnOverrule.disabled = false;
      btnOverrule.textContent = `Overrule Judge (+${overrulePoints ?? 0})`;

      $('#r-pts').textContent = v === 'correct' ? `+${a.points}` : '';
      $('#r-yours').innerHTML = a ? `You said: <b>${esc(a.text)}</b>` : "You didn't answer in time.";
    }

    $('#r-answer').textContent = st.correctAnswer;

    const pending = st.answers.filter((ans) => ans.verdict === 'pending').length;
    $('#r-answers-hint').textContent = st.isHost
      ? pending
        ? `${pending} need your ruling — click to flip`
        : 'Click any answer to flip its ruling'
      : '';
    $('#r-answers').innerHTML = st.answers.length
      ? st.answers.map((ans) => answerCard(ans, st.isHost)).join('')
      : '<p class="muted">Nobody answered this one!</p>';

    $('#r-board').innerHTML = boardRows(st.leaderboard, st.me?.id);

    hostRevealBar.classList.toggle('hidden', !st.isHost);
    if (st.isHost) {
      btnNextQuestion.textContent = !st.isLastInRound
        ? 'Next Question'
        : st.isFinalRound
          ? 'Final Results'
          : `Round ${st.round} Standings`;
    }
    return;
  }

  if (st.phase === 'round_summary') {
    showGameSection(roundSummaryView);
    const nextRoundNum = st.round + 1;
    $('#rs-pill').textContent = `Round ${st.round} of ${st.totalRounds} Complete`;
    $('#rs-title').textContent = `End of Round ${st.round}`;
    $('#rs-board').innerHTML = boardRows(st.leaderboard, st.me?.id);

    const nextReady = (st.generation?.readyRounds ?? 0) >= nextRoundNum;
    const genErrored = st.generation?.status === 'error' && !nextReady;

    if (st.isHost) {
      rsHostControls.classList.remove('hidden');
      rsWaitMsg.classList.add('hidden');
      btnNextRound.disabled = !nextReady;
      btnNextRound.textContent = nextReady
        ? `Start Round ${nextRoundNum}`
        : genErrored
          ? `Round ${nextRoundNum} failed to generate`
          : `Generating Round ${nextRoundNum}…`;
      btnRsRetry.classList.toggle('hidden', !genErrored);
    } else {
      rsHostControls.classList.add('hidden');
      rsWaitMsg.classList.remove('hidden');
      rsWaitMsg.textContent = nextReady
        ? `Waiting for host to start Round ${nextRoundNum}…`
        : `Generating Round ${nextRoundNum} questions…`;
    }
    return;
  }

  if (st.phase === 'final') {
    showGameSection(finalView);
    if (isModerator) {
      const winner = st.leaderboard[0];
      $('#f-mark').textContent = '🏆';
      $('#f-title').textContent = winner ? `${winner.name} wins!` : 'Final Results';
      $('#f-pts').textContent = winner ? `${winner.score} pts` : '';
    } else {
      const r = st.me?.rank;
      $('#f-mark').textContent = r === 1 ? '🏆' : r <= 3 ? '🎉' : '✨';
      $('#f-title').textContent = r ? `You finished ${ordinal(r)}!` : 'Game Over';
      $('#f-pts').textContent = st.me ? `${st.me.score} pts` : '';
    }
    $('#f-board').innerHTML = boardRows(st.leaderboard, st.me?.id);
    btnCloseFinal.classList.toggle('hidden', !st.isHost);
    btnFinalHome.classList.toggle('hidden', st.isHost);
  }
}

// ---------- Boot ----------

if (currentRoomId) enterRoom();
else showLanding();
