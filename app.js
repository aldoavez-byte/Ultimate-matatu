/**
 * MATATU v3 — CLIENT
 * Pick-and-play, turn timer, floating log toasts,
 * fan discard pile, draw animation, landscape layout
 */

const socket = io();

let myId         = null;
let roomCode     = null;
let currentState = null;
let selectedMode = 'classic';
let lastTopCardId       = null;
let lastHandCount       = 0;
let timerInterval       = null;

// ─────────────────────────────────────────────
// AUDIO (Web Audio API — no files needed)
// ─────────────────────────────────────────────
let audioCtx = null;
function getAudio() {
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  return audioCtx;
}
function tone(freq, type, dur, vol = 0.15, delay = 0) {
  try {
    const ctx = getAudio();
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.connect(g); g.connect(ctx.destination);
    o.type = type; o.frequency.value = freq;
    g.gain.setValueAtTime(vol, ctx.currentTime + delay);
    g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + delay + dur);
    o.start(ctx.currentTime + delay);
    o.stop(ctx.currentTime + delay + dur);
  } catch(e) {}
}
const sfx = {
  card:    () => { tone(440,'triangle',.08,.12); tone(550,'triangle',.06,.08,.06); },
  draw:    () => { tone(320,'sine',.1,.1); tone(280,'sine',.08,.08,.08); },
  penalty: () => { tone(200,'sawtooth',.15,.18); tone(160,'sawtooth',.1,.12,.13); },
  block:   () => { tone(900,'square',.07,.12); tone(700,'square',.06,.1,.07); },
  cut:     () => { tone(880,'sawtooth',.1,.15); tone(660,'triangle',.2,.18,.1); },
  win:     () => [523,659,784,1047].forEach((f,i) => tone(f,'triangle',.35,.22,i*.13)),
  error:   () => { tone(160,'sawtooth',.18,.18); },
  tick:    () => { tone(880,'sine',.04,.06); },
  pass:    () => { tone(300,'triangle',.1,.1); },
};

// ─────────────────────────────────────────────
// SCREEN
// ─────────────────────────────────────────────
function showScreen(id) {
  document.querySelectorAll('.screen').forEach(s => {
    s.classList.remove('active');
  });
  document.getElementById(id).classList.add('active');
}

// ─────────────────────────────────────────────
// LOBBY
// ─────────────────────────────────────────────
document.querySelectorAll('.mode-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.mode-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    selectedMode = btn.dataset.mode;
  });
});

document.getElementById('btn-create').addEventListener('click', () => {
  const name = document.getElementById('player-name').value.trim();
  if (!name) return showLobbyErr('Enter your name!');
  socket.emit('create_room', { name, mode: selectedMode });
});

document.getElementById('btn-join').addEventListener('click', () => {
  const name = document.getElementById('player-name').value.trim();
  const code = document.getElementById('room-code-input').value.trim().toUpperCase();
  if (!name) return showLobbyErr('Enter your name!');
  if (!code) return showLobbyErr('Enter a room code!');
  socket.emit('join_room', { code, name });
});

['player-name','room-code-input'].forEach(id => {
  document.getElementById(id).addEventListener('keydown', e => {
    if (e.key === 'Enter') (id === 'player-name'
      ? document.getElementById('btn-create')
      : document.getElementById('btn-join')).click();
  });
});

function showLobbyErr(msg) {
  const el = document.getElementById('lobby-error');
  el.textContent = msg; el.classList.remove('hidden');
  setTimeout(() => el.classList.add('hidden'), 3000);
}

// ─────────────────────────────────────────────
// HOME
// ─────────────────────────────────────────────
function goHome() {
  socket.emit('go_home');
  myId = null; roomCode = null; currentState = null;
  clearTimerUI();
  showScreen('screen-lobby');
}
document.getElementById('btn-home-waiting').addEventListener('click', goHome);
document.getElementById('btn-home-game').addEventListener('click', () => {
  if (confirm('Leave the game?')) goHome();
});
document.getElementById('btn-home-gameover').addEventListener('click', goHome);
socket.on('went_home', () => showScreen('screen-lobby'));

// ─────────────────────────────────────────────
// WAITING ROOM
// ─────────────────────────────────────────────
document.getElementById('btn-copy-code').addEventListener('click', () => {
  navigator.clipboard?.writeText(roomCode);
  const b = document.getElementById('btn-copy-code');
  b.textContent = '✅'; setTimeout(() => b.textContent = '📋', 1500);
});
document.getElementById('btn-start').addEventListener('click', () => socket.emit('start_game'));

function renderWaiting(state) {
  document.getElementById('display-room-code').textContent = roomCode;
  document.getElementById('waiting-mode-badge').textContent =
    state.mode === 'elimination' ? '💀 Elimination' : '🎮 Classic';

  const list = document.getElementById('players-list');
  list.innerHTML = '';
  state.players.forEach(p => {
    const d = document.createElement('div');
    d.className = 'player-waiting-item' + (p.isYou ? ' is-you' : '');
    d.innerHTML = `
      <div class="pw-avatar">${escHtml(p.name[0].toUpperCase())}</div>
      <span class="pw-name">${escHtml(p.name)}</span>
      <span class="pw-tag">${p.isHost && p.isYou ? '👑 Host (You)' : p.isHost ? '👑 Host' : p.isYou ? '(You)' : ''}</span>
      <span class="pw-conn ${p.connected ? 'online' : 'offline'}"></span>`;
    list.appendChild(d);
  });

  const me = state.players.find(p => p.isYou);
  // Show start button for host when 2-6 players present
  const startBtn = document.getElementById('btn-start');
  startBtn.style.display = (me?.isHost && state.players.length >= 2 && state.players.length <= 6) ? '' : 'none';
}

// ─────────────────────────────────────────────
// CARD HELPERS
// ─────────────────────────────────────────────
const SYM = { hearts:'♥', spades:'♠', clubs:'♣', diamonds:'♦', joker_red:'🃏', joker_black:'🃏' };

function sym(suit) { return SYM[suit] || ''; }

function isRed(suit) { return suit==='hearts'||suit==='diamonds'||suit==='joker_red'; }

function cardBg(suit) {
  return {
    hearts:      'linear-gradient(150deg,#6b0000,#c0392b,#e74c3c)',
    diamonds:    'linear-gradient(150deg,#8b3a00,#d35400,#e67e22)',
    spades:      'linear-gradient(150deg,#05051a,#0d0d40,#1a237e)',
    clubs:       'linear-gradient(150deg,#052205,#0a3d0a,#1b5e20)',
    joker_red:   'linear-gradient(150deg,#4a0050,#880e4f,#c62828)',
    joker_black: 'linear-gradient(150deg,#111,#222,#333)',
  }[suit] || '#1a1a2e';
}

// Build a card element for the discard fan
function buildDiscardCard(entry, index, total) {
  const { card, rotation, offsetX, offsetY } = entry;
  const el = document.createElement('div');
  el.className = 'discard-card' + (index === 0 ? ' top-card' : '');
  el.style.cssText = `
    transform: rotate(${rotation}deg) translate(${offsetX}px,${offsetY}px);
    z-index: ${total - index};
    background: ${cardBg(card.suit)};
  `;

  const r = card.rank === 'Joker' ? '🃏' : card.rank;
  const s = card.rank === 'Joker' ? '' : sym(card.suit);
  const col = isRed(card.suit) ? '#fff' : '#fff';

  el.innerHTML = `
    <div class="dc-corner tl" style="color:${col}">${r}<br><span>${s}</span></div>
    <div class="dc-center" style="color:${col}">${card.rank==='Joker'?'🃏':s}</div>
    <div class="dc-corner br" style="color:${col}">${r}<br><span>${s}</span></div>`;

  if (index === 0) el.classList.add('card-land');
  return el;
}

// Build hand card
function buildHandCard(card, isMyTurn) {
  const el = document.createElement('div');
  el.className = 'hand-card' + (isRed(card.suit) ? ' card-red' : ' card-black');
  el.dataset.cardId = card.id;
  el.style.background = cardBg(card.suit);
  if (!isMyTurn) el.classList.add('not-my-turn');

  const r = card.rank === 'Joker' ? '🃏' : card.rank;
  const s = card.rank === 'Joker' ? ''   : sym(card.suit);

  el.innerHTML = `
    <div class="card-corner tl">${r}<br><span>${s}</span></div>
    <div class="card-center">${card.rank==='Joker'?'🃏':s}</div>
    <div class="card-corner br">${r}<br><span>${s}</span></div>`;

  if (isMyTurn) el.addEventListener('click', () => onCardClick(card));
  return el;
}

// ─────────────────────────────────────────────
// FLOATING LOG TOAST
// ─────────────────────────────────────────────
let toastQueue = [];
let toastTimer = null;

function floatLog(msg) {
  toastQueue.push(msg);
  if (!toastTimer) drainToast();
}

function drainToast() {
  if (!toastQueue.length) { toastTimer = null; return; }
  const msg = toastQueue.shift();
  const container = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = 'game-toast';
  el.textContent = msg;
  container.appendChild(el);
  // Animate in
  requestAnimationFrame(() => el.classList.add('show'));
  toastTimer = setTimeout(() => {
    el.classList.remove('show');
    el.classList.add('hide');
    setTimeout(() => { el.remove(); drainToast(); }, 400);
  }, 2200);
}

// ─────────────────────────────────────────────
// TURN TIMER UI
// ─────────────────────────────────────────────
function startTimerUI(timeLeft, total) {
  clearTimerUI();
  const bar  = document.getElementById('timer-bar');
  const text = document.getElementById('timer-text');
  if (!bar) return;

  function update(remaining) {
    const pct = Math.max(0, remaining / total * 100);
    bar.style.width = pct + '%';
    bar.className = 'timer-fill' + (remaining <= 5 ? ' danger' : remaining <= 10 ? ' warn' : '');
    text.textContent = remaining + 's';
    if (remaining <= 5 && remaining > 0) sfx.tick();
  }

  update(timeLeft);
  timerInterval = setInterval(() => {
    timeLeft--;
    update(Math.max(0, timeLeft));
    if (timeLeft <= 0) clearTimerUI();
  }, 1000);
}

function clearTimerUI() {
  clearInterval(timerInterval);
  timerInterval = null;
  const bar = document.getElementById('timer-bar');
  if (bar) { bar.style.width = '100%'; bar.className = 'timer-fill'; }
  const text = document.getElementById('timer-text');
  if (text) text.textContent = '';
}

// ─────────────────────────────────────────────
// CARD DRAW ANIMATION (deck → hand)
// ─────────────────────────────────────────────
function animateDrawCard(count = 1) {
  const deck    = document.getElementById('draw-pile');
  const handEl  = document.getElementById('my-hand');
  if (!deck || !handEl) return;

  const deckRect = deck.getBoundingClientRect();
  const handRect = handEl.getBoundingClientRect();

  for (let i = 0; i < Math.min(count, 5); i++) {
    setTimeout(() => {
      const ghost = document.createElement('div');
      ghost.className = 'card-fly';
      ghost.style.left = deckRect.left + deckRect.width/2 - 30 + 'px';
      ghost.style.top  = deckRect.top  + deckRect.height/2 - 42 + 'px';
      document.body.appendChild(ghost);

      const tx = handRect.left + handRect.width/2 - 30 - deckRect.left - deckRect.width/2 + 30;
      const ty = handRect.top  + handRect.height/2 - 42 - deckRect.top  - deckRect.height/2 + 42;

      requestAnimationFrame(() => {
        ghost.style.transform = `translate(${tx}px,${ty}px) scale(0.7)`;
        ghost.style.opacity = '0';
      });
      setTimeout(() => ghost.remove(), 550);
    }, i * 90);
  }
}

// ─────────────────────────────────────────────
// MAIN GAME RENDER
// ─────────────────────────────────────────────
let prevLog = [];

function renderGame(state) {
  currentState = state;
  const me = state.players.find(p => p.isYou);
  if (!me) return;

  const isMyTurn = state.players[state.currentTurn]?.id === myId;
  const active   = state.players[state.currentTurn];

  // ── Topbar ──
  document.getElementById('tb-room').textContent = roomCode;
  document.getElementById('tb-mode').textContent =
    state.mode === 'elimination' ? '💀 Elim' : '🎮 Classic';

  const tbMsg = document.getElementById('tb-message');
  if (state.awaitingSuitChoice && isMyTurn) {
    tbMsg.textContent = 'Choose a suit!'; tbMsg.className = 'topbar-center my-turn';
  } else if (state.pickAndPlay && isMyTurn) {
    tbMsg.textContent = 'Play drawn card or pass'; tbMsg.className = 'topbar-center my-turn';
  } else if (isMyTurn) {
    tbMsg.textContent = state.pendingPickup > 0 ? `Counter or pick ${state.pendingPickup}!` : 'Your turn!';
    tbMsg.className = 'topbar-center my-turn';
  } else {
    tbMsg.textContent = `${active?.name || '?'}'s turn`;
    tbMsg.className = 'topbar-center';
  }

  // ── Timer ──
  if (isMyTurn && state.phase === 'playing') {
    startTimerUI(state.timeLeft, state.turnTimeLimit);
  } else {
    clearTimerUI();
  }

  // ── Direction ──
  document.getElementById('direction-indicator').textContent = state.direction === 1 ? '↻' : '↺';

  // ── Pickup badge ──
  const pb = document.getElementById('pickup-badge');
  if (state.pendingPickup > 0) {
    pb.classList.remove('hidden');
    document.getElementById('pickup-count').textContent = `+${state.pendingPickup}`;
    document.getElementById('pickup-label').textContent =
      { '2':'Pick 2','3':'Pick 3','Joker':'Joker!' }[state.pendingPickupType] || 'Pick up';
  } else {
    pb.classList.add('hidden');
  }

  // ── Deck ──
  document.getElementById('deck-count').textContent = state.deckCount;
  const drawPile = document.getElementById('draw-pile');
  const canDraw  = isMyTurn && !state.awaitingSuitChoice && !state.pickAndPlay;
  drawPile.classList.toggle('clickable',   canDraw);
  drawPile.classList.toggle('must-draw',   canDraw && state.pendingPickup > 0);

  // ── Cut card indicator ──
  const cutEl  = document.getElementById('cut-sym');
  const cutBox = document.getElementById('cut-indicator');
  if (state.cutCardDisplay) {
    const cc = state.cutCardDisplay;
    const csym = sym(cc.suit);
    cutEl.textContent  = `7${csym}`;
    cutEl.style.color  = isRed(cc.suit) ? '#e74c3c' : '#aaa';
    cutBox.style.display = '';
  } else {
    cutBox.style.display = 'none';
  }

  // ── Discard fan ──
  const discardEl = document.getElementById('discard-pile');
  const newTopId  = state.topCard?.id || null;
  if (newTopId !== lastTopCardId) {
    discardEl.innerHTML = '';
    if (state.discardDisplay && state.discardDisplay.length > 0) {
      state.discardDisplay.forEach((entry, i) => {
        discardEl.appendChild(buildDiscardCard(entry, i, state.discardDisplay.length));
      });
    } else if (!state.topCard) {
      discardEl.innerHTML = '<div class="empty-pile-msg">Play first!</div>';
    }
    // Declared suit overlay on top card
    if (state.declaredSuit && state.topCard) {
      const overlay = document.createElement('div');
      overlay.className = 'suit-declared-overlay';
      overlay.textContent = sym(state.declaredSuit);
      discardEl.appendChild(overlay);
    }
    lastTopCardId = newTopId;
    if (state.topCard) sfx.card();
  } else if (state.declaredSuit) {
    // Update declared suit overlay without re-rendering cards
    let ov = discardEl.querySelector('.suit-declared-overlay');
    if (!ov) { ov = document.createElement('div'); ov.className = 'suit-declared-overlay'; discardEl.appendChild(ov); }
    ov.textContent = sym(state.declaredSuit);
  } else {
    const ov = discardEl.querySelector('.suit-declared-overlay');
    if (ov) ov.remove();
  }

  // ── Opponents ──
  const oppsArea = document.getElementById('opponents-area');
  oppsArea.innerHTML = '';
  state.players.filter(p => !p.isYou).forEach(p => {
    const box = document.createElement('div');
    box.className = 'opponent-box'
      + (state.players[state.currentTurn]?.id === p.id ? ' active-turn' : '')
      + (p.eliminated ? ' eliminated' : '')
      + (!p.connected ? ' disconnected' : '');

    const fanned = Math.min(p.handCount, 12);
    let cardsHtml = '<div class="opp-cards">';
    for (let c = 0; c < fanned; c++) {
      cardsHtml += `<div class="opp-card-mini" style="left:${c*8}px;z-index:${c}"></div>`;
    }
    cardsHtml += '</div>';

    box.innerHTML = `
      ${p.eliminated ? '<div class="opp-badge">💀</div>' : ''}
      ${!p.connected ? '<div class="opp-badge">⚡</div>' : ''}
      <span class="opp-name">${escHtml(p.name)}</span>
      ${cardsHtml}
      <span class="opp-count">${p.handCount}🃏</span>
      ${state.mode==='elimination'?`<span class="opp-score">${p.score}pts</span>`:''}`;
    oppsArea.appendChild(box);
  });

  // ── My info ──
  document.getElementById('my-name').textContent = me.name;
  document.getElementById('turn-indicator').classList.toggle('hidden', !isMyTurn || state.awaitingSuitChoice);
  const scoreEl = document.getElementById('my-score');
  if (state.mode === 'elimination') { scoreEl.textContent = me.score+'pts'; scoreEl.classList.remove('hidden'); }
  else scoreEl.classList.add('hidden');

  // ── My hand (overlapping fan) ──
  const handEl   = document.getElementById('my-hand');
  const newCount = (me.hand || []).length;
  // Re-render if cards changed OR turn/pickAndPlay status changed (affects click listeners)
  const handChanged = newCount !== lastHandCount
    || handNeedsUpdate(me.hand, handEl)
    || handEl.dataset.wasMyTurn !== String(isMyTurn)
    || handEl.dataset.pickAndPlay !== String(!!state.pickAndPlay);
  handEl.dataset.wasMyTurn   = String(isMyTurn);
  handEl.dataset.pickAndPlay = String(!!state.pickAndPlay);
  if (handChanged) {
    handEl.innerHTML = '';
    const cards = me.hand || [];
    const total = cards.length;

    if (total === 0) { lastHandCount = 0; return; }

    // Spread cards to fill the hand container width
    // Card width is CSS var --card-w (72px default)
    const CARD_W = parseInt(getComputedStyle(document.documentElement)
      .getPropertyValue('--card-w')) || 72;
    const containerW = handEl.parentElement.clientWidth - 12; // subtract padding
    // gap = how far each card is offset from the previous
    // minimum gap = 22px so suit/rank corner is always visible
    const maxGap  = CARD_W - 4; // almost full card width
    const minGap  = 22;
    const gap = total <= 1 ? 0
      : Math.max(minGap, Math.min(maxGap, (containerW - CARD_W) / (total - 1)));

    // Center the whole fan
    const totalSpan = gap * (total - 1) + CARD_W;
    const startX    = Math.max(0, (containerW - totalSpan) / 2);

    handEl.style.width = containerW + 'px';

    cards.forEach((card, i) => {
      const el = buildHandCard(card, isMyTurn && !state.awaitingSuitChoice);
      el.style.left   = (startX + i * gap) + 'px';
      el.style.zIndex = i;
      // Only animate on actual card count change, not turn/pickAndPlay re-renders
      if (newCount !== lastHandCount) {
        el.style.animationDelay = (i * 0.04) + 's';
      } else {
        el.style.animation = 'none';
      }
      handEl.appendChild(el);
    });
    lastHandCount = newCount;
  }

  // ── Pick and play UI ──
  const passBtn = document.getElementById('btn-pass');
  if (state.pickAndPlay && isMyTurn) {
    passBtn.classList.remove('hidden');
    // Highlight the drawn card
    if (state.drawnCard) {
      const drawnEl = handEl.querySelector(`[data-card-id="${state.drawnCard.id}"]`);
      if (drawnEl) drawnEl.classList.add('just-drawn');
    }
  } else {
    passBtn.classList.add('hidden');
  }

  // ── Suit picker ──
  document.getElementById('suit-picker').classList.toggle('hidden',
    !(state.awaitingSuitChoice && isMyTurn));

  // ── Floating log toasts (only show new entries) ──
  if (state.log && state.log.length > 0) {
    const newest = state.log[0];
    if (!prevLog[0] || newest.ts !== prevLog[0].ts) {
      floatLog(newest.msg);
    }
  }
  prevLog = state.log || [];
}

function handNeedsUpdate(hand, el) {
  const cards = el.querySelectorAll('.hand-card');
  if (!hand || cards.length !== hand.length) return true;
  for (let i = 0; i < hand.length; i++) {
    if (cards[i].dataset.cardId !== hand[i].id) return true;
  }
  return false;
}

// ─────────────────────────────────────────────
// CARD CLICK
// ─────────────────────────────────────────────
function onCardClick(card) {
  if (!currentState) return;
  const isMyTurn = currentState.players[currentState.currentTurn]?.id === myId;
  if (!isMyTurn) return;
  sfx.card();
  socket.emit('play_card', { cardId: card.id });
}

// Suit picker
document.querySelectorAll('.suit-btn').forEach(btn => {
  btn.addEventListener('click', () => socket.emit('declare_suit', { suit: btn.dataset.suit }));
});

// Draw pile click
document.getElementById('draw-pile').addEventListener('click', () => {
  if (!currentState) return;
  const isMyTurn = currentState.players[currentState.currentTurn]?.id === myId;
  if (!isMyTurn || currentState.awaitingSuitChoice || currentState.pickAndPlay) return;
  const count = currentState.pendingPickup || 1;
  animateDrawCard(count);
  sfx.draw();
  socket.emit('draw_card');
});

// Pass button (pick and play)
document.getElementById('btn-pass').addEventListener('click', () => {
  sfx.pass();
  socket.emit('pass_turn');
});

// ─────────────────────────────────────────────
// ERROR TOAST
// ─────────────────────────────────────────────
function showErrorToast(msg) {
  sfx.error();
  const t = document.getElementById('error-toast');
  t.textContent = msg; t.classList.remove('hidden'); t.classList.add('show');
  clearTimeout(t._t);
  t._t = setTimeout(() => { t.classList.remove('show'); t.classList.add('hidden'); }, 3000);
  // Shake hand
  const h = document.getElementById('my-hand');
  h.classList.remove('shake'); void h.offsetWidth; h.classList.add('shake');
}

// ─────────────────────────────────────────────
// ROUND END / GAME OVER
// ─────────────────────────────────────────────
function renderRoundEnd(state) {
  const list = document.getElementById('round-scores');
  list.innerHTML = '';
  [...state.players].sort((a,b) => b.score - a.score).forEach((p,i) => {
    const r = document.createElement('div');
    r.className = 'score-row'+(p.eliminated?' elim-row':'')+(p.isYou?' you-row':'');
    r.innerHTML = `<span class="score-pos">${i+1}.</span>
      <span class="score-name">${escHtml(p.name)}${p.isYou?' <em>(You)</em>':''}</span>
      <span class="score-val ${p.score<=0?'negative':''}">${p.score}pts</span>
      ${p.eliminated?'<span>💀</span>':''}`;
    list.appendChild(r);
  });
  const me = state.players.find(p => p.isYou);
  document.getElementById('btn-next-round').style.display = me?.isHost ? '' : 'none';
  document.getElementById('next-round-wait').style.display = me?.isHost ? 'none' : '';
}

function renderGameOver(state) {
  const w = state.players.find(p => p.id === state.winner);
  document.getElementById('winner-title').textContent = w ? `${w.name} wins! 🎉` : 'Game Over!';
  sfx.win();
  const list = document.getElementById('final-scores');
  list.innerHTML = '';
  [...state.players].sort((a,b) => {
    if (a.id===state.winner) return -1;
    if (b.id===state.winner) return 1;
    return b.score - a.score;
  }).forEach((p,i) => {
    const isW = p.id === state.winner;
    const r = document.createElement('div');
    r.className = 'score-row'+(isW?' winner-row':'')+(p.eliminated&&!isW?' elim-row':'')+(p.isYou?' you-row':'');
    r.innerHTML = `<span class="score-pos">${i+1}.</span>
      <span class="score-name">${escHtml(p.name)}${p.isYou?' <em>(You)</em>':''}</span>
      ${state.mode==='elimination'?`<span class="score-val ${p.score<=0?'negative':''}">${p.score}pts</span>`:''}
      ${isW?'<span class="score-crown">👑</span>':''}`;
    list.appendChild(r);
  });
  const me = state.players.find(p => p.isYou);
  document.getElementById('btn-play-again').style.display = me?.isHost ? '' : 'none';
  document.getElementById('play-again-wait').classList.toggle('hidden', !!me?.isHost);
}

document.getElementById('btn-next-round').addEventListener('click', () => socket.emit('next_round'));
document.getElementById('btn-play-again').addEventListener('click', () => socket.emit('play_again'));

// ─────────────────────────────────────────────
// REACTIONS
// ─────────────────────────────────────────────
document.getElementById('btn-reactions-toggle').addEventListener('click', () => {
  document.getElementById('reactions-panel').classList.toggle('hidden');
});
document.querySelectorAll('.reaction-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    socket.emit('reaction', { emoji: btn.dataset.emoji });
    document.getElementById('reactions-panel').classList.add('hidden');
  });
});
socket.on('reaction', ({ name, emoji }) => {
  const c = document.getElementById('reactions-container');
  const el = document.createElement('div');
  el.className = 'floating-reaction';
  el.innerHTML = `<span>${emoji}</span><small>${escHtml(name)}</small>`;
  el.style.left   = (10 + Math.random()*70) + '%';
  el.style.bottom = (20 + Math.random()*40) + '%';
  c.appendChild(el);
  setTimeout(() => el.remove(), 2800);
});

// ─────────────────────────────────────────────
// SOCKET EVENTS
// ─────────────────────────────────────────────
socket.on('room_created', ({ code, playerId }) => {
  myId = playerId; roomCode = code; showScreen('screen-waiting');
});
socket.on('room_joined', ({ code, playerId }) => {
  myId = playerId; roomCode = code; showScreen('screen-waiting');
});

socket.on('state_update', (state) => {
  currentState = state;
  switch (state.phase) {
    case 'lobby':     showScreen('screen-waiting');  renderWaiting(state);   break;
    case 'playing':   showScreen('screen-game');     renderGame(state);      break;
    case 'round_end': showScreen('screen-round-end');renderRoundEnd(state);  break;
    case 'game_over': showScreen('screen-gameover'); renderGameOver(state);  break;
  }
});

socket.on('play_error', ({ reason }) => showErrorToast(reason));
socket.on('error', (msg) => showErrorToast(msg));

// ─────────────────────────────────────────────
// UTILITY
// ─────────────────────────────────────────────
function escHtml(s) {
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

showScreen('screen-lobby');
