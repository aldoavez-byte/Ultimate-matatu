/**
 * MATATU CARD GAME - SERVER v3
 * Rules: pick-and-play, random cut card (one 7 chosen per round),
 * partial counters (2♥ partly counters 3♥), joker color matching,
 * penalty balance (draw only what you can't counter), turn timer
 */

const express = require('express');
const http    = require('http');
const { Server } = require('socket.io');
const path    = require('path');

const app    = express();
const server = http.createServer(app);
const io     = new Server(server, { cors: { origin: '*' } });

app.use(express.static(path.join(__dirname, '.')));
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));

const rooms = {};

// ─────────────────────────────────────────────
// CARD UTILITIES
// ─────────────────────────────────────────────
const SUITS = ['hearts', 'spades', 'clubs', 'diamonds'];
const RANKS = ['A','2','3','4','5','6','7','8','9','10','J','Q','K'];

function buildDeck() {
  const deck = [];
  for (const suit of SUITS)
    for (const rank of RANKS)
      deck.push({ suit, rank, id: `${rank}_${suit}` });
  deck.push({ suit:'joker_red',   rank:'Joker', id:'Joker_red'   });
  deck.push({ suit:'joker_black', rank:'Joker', id:'Joker_black' });
  return deck;
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// Red suits: hearts, diamonds, joker_red
// Black suits: spades, clubs, joker_black
function cardColor(suit) {
  return (suit === 'hearts' || suit === 'diamonds' || suit === 'joker_red') ? 'red' : 'black';
}

function cardValue(card) {
  if (card.rank === 'Joker') return 50;
  if (card.rank === 'A' && card.suit === 'spades') return -60;
  if (card.rank === 'A') return 10;
  if (card.rank === '2') return 20;
  if (card.rank === '3') return 30;
  if (['J','Q','K'].includes(card.rank)) return 10;
  return parseInt(card.rank) || 0;
}

function handValue(hand) {
  return hand.reduce((s, c) => s + cardValue(c), 0);
}

function suitSymbol(suit) {
  return { hearts:'♥', spades:'♠', clubs:'♣', diamonds:'♦', joker_red:'🃏', joker_black:'🃏' }[suit] || '';
}

function genRoomCode() {
  return Math.random().toString(36).substring(2,6).toUpperCase();
}

// ─────────────────────────────────────────────
// PENALTY COUNTER LOGIC
// Rules:
//  - 2 counters 2 of same color (partial allowed)
//  - 3 counters 3 of same color (partial allowed)
//  - Joker countered by 2 or 3 of same color (partial)
//  - A♠ blocks ALL pending regardless of type
//  - Partial counter: play card, reduce pendingPickup by card's penalty value,
//    the remainder must be drawn BEFORE the player's next action
// ─────────────────────────────────────────────
function penaltyValue(card) {
  if (card.rank === '2') return 2;
  if (card.rank === '3') return 3;
  if (card.rank === 'Joker') return 5;
  return 0;
}

/**
 * Can `card` be used as a counter against the current pending pickup?
 * Returns { canCounter, isPartial, reduction } or { canCounter: false }
 */
function getCounterResult(card, state) {
  const { pendingPickup, pendingPickupType, discardPile } = state;
  if (pendingPickup <= 0) return { canCounter: false };

  const topCard = discardPile[0];

  // A♠ blocks everything
  if (card.rank === 'A' && card.suit === 'spades') {
    return { canCounter: true, isBlock: true, reduction: pendingPickup };
  }

  // Must be a penalty card to counter
  const pv = penaltyValue(card);
  if (pv === 0) return { canCounter: false };

  const type    = pendingPickupType;
  // originalSuit = suit of the first penalty card played this chain
  const origSuit = state.pendingPickupSuit || topCard.suit;

  // ── JOKER penalty ──
  // Joker can counter:
  //   - a Joker penalty (any color, full shift)
  //   - a 2 penalty (Joker color must match 2's color: black Joker for ♠/♣, red Joker for ♥/♦, full shift)
  if (card.rank === 'Joker') {
    if (type === 'Joker') {
      // Joker-for-Joker: any color counters any color, full shift to next player
      return { canCounter: true, isPartial: false, isFullShift: true, reduction: 5, remaining: 0 };
    }
    if (type === '2') {
      // Joker counters a 2 — Joker color must match the 2's color
      const jokerColor = cardColor(card.suit);   // color of the Joker being played
      const twoColor   = cardColor(origSuit);    // color of the original 2 penalty card
      if (jokerColor !== twoColor) {
        const need = twoColor === 'red' ? 'Red Joker (♥/♦)' : 'Black Joker (♠/♣)';
        return { canCounter: false, reason: `Need ${need} to counter this 2!` };
      }
      // Full shift — penalty passes to next player
      return { canCounter: true, isPartial: false, isFullShift: true, reduction: 2, remaining: 0 };
    }
    return { canCounter: false };
  }

  // ── 2 or 3 penalty ──
  // Counter card must match SAME SUIT as the ORIGINAL penalty card
  const sameSuit = card.suit === origSuit;

  if (card.rank === '2') {
    if (type === '2') {
      if (!sameSuit) return { canCounter: false, reason: `Must match suit ${origSuit} to counter!` };
      return { canCounter: true, isPartial: false, isFullShift: true, reduction: 2, remaining: 0 };
    }
    if (type === '3') {
      if (!sameSuit) return { canCounter: false, reason: `Must match suit ${origSuit} to counter!` };
      // 2 partly counters 3: draw 1 yourself
      return { canCounter: true, isPartial: true, isFullShift: false, reduction: 2, remaining: 1 };
    }
    if (type === 'Joker') {
      if (!sameSuit) return { canCounter: false, reason: `Must match suit ${origSuit} to counter!` };
      // 2 partly counters Joker(5): draw 3 yourself
      return { canCounter: true, isPartial: true, isFullShift: false, reduction: 2, remaining: 3 };
    }
    return { canCounter: false };
  }

  if (card.rank === '3') {
    if (type === '3') {
      if (!sameSuit) return { canCounter: false, reason: `Must match suit ${origSuit} to counter!` };
      return { canCounter: true, isPartial: false, isFullShift: true, reduction: 3, remaining: 0 };
    }
    if (type === '2') {
      // 3 cannot counter a 2
      return { canCounter: false };
    }
    if (type === 'Joker') {
      if (!sameSuit) return { canCounter: false, reason: `Must match suit ${origSuit} to counter!` };
      // 3 partly counters Joker(5): draw 2 yourself
      return { canCounter: true, isPartial: true, isFullShift: false, reduction: 3, remaining: 2 };
    }
    return { canCounter: false };
  }

  return { canCounter: false };
}

/**
 * Full play validation. Returns { valid, reason?, isCut?, counterResult? }
 */
function isValidPlay(card, state, playerHand) {
  const { pendingPickup, discardPile, declaredSuit, cutCardId } = state;
  const topCard = discardPile[0] || null;

  // ── Pending penalty phase ──
  if (pendingPickup > 0) {
    const cr = getCounterResult(card, state);
    if (cr.canCounter) return { valid: true, counterResult: cr };
    return { valid: false, reason: 'You must counter the penalty or draw!' };
  }

  // ── No top card yet (first play of round) ──
  if (!topCard) return { valid: true };

  // After A♠ with no declared suit, next player can play ANY card freely
  if (topCard.rank === 'A' && topCard.suit === 'spades' && !declaredSuit) {
    // A♠ played — no suit restriction. Only joker color rule and cut rule apply normally.
    // Re-run from top with a null activeSuit context:
    if (card.rank === 'Joker') {
      // Joker after A♠: any color joker is fine since A♠ has no color restriction
      return { valid: true };
    }
    if (card.rank === '7' && card.id === cutCardId) {
      const rem = (playerHand || []).filter(c => c.id !== card.id);
      if (handValue(rem) > 25) return { valid: false, reason: `Cannot CUT — hand value ${handValue(rem)} > 25!` };
      return { valid: true, isCut: true };
    }
    return { valid: true }; // any card playable after A♠
  }

  // Active suit comes from declaredSuit or top card's suit
  const activeSuit = declaredSuit || topCard.suit;

  // ── JOKER play rule: must match COLOR of topCard ──
  // Red joker (joker_red) can only be played on hearts or diamonds (or another red joker).
  // Black joker (joker_black) can only be played on clubs or spades (or another black joker).
  if (card.rank === 'Joker') {
    const jokerColor  = cardColor(card.suit);   // color of the joker being played
    const topColor    = cardColor(topCard.suit); // color of the current top card
    if (jokerColor !== topColor) {
      const need = jokerColor === 'red' ? 'Hearts/Diamonds' : 'Clubs/Spades';
      return { valid: false, reason: `Red Joker → red card. Black Joker → black card. Need ${need} on top!` };
    }
    return { valid: true };
  }

  // Ace always valid (wild)
  if (card.rank === 'A') return { valid: true };

  // ── After a Joker was played, next card must match joker's color ──
  if (topCard.rank === 'Joker' && !declaredSuit) {
    const jokerColor = cardColor(topCard.suit);
    if (cardColor(card.suit) !== jokerColor) {
      const colorName = jokerColor === 'red' ? 'red (Hearts/Diamonds)' : 'black (Clubs/Spades)';
      return { valid: false, reason: `After Joker, play a ${colorName} card!` };
    }
    // Color matches — check if it's the cut card (7)
    if (card.rank === '7' && card.id === cutCardId) {
      const remaining = (playerHand || []).filter(c => c.id !== card.id);
      const val = handValue(remaining);
      if (val > 25) return { valid: false, reason: `Cannot CUT — hand value ${val} > 25!` };
      return { valid: true, isCut: true };
    }
    return { valid: true };
  }

  // 7 handling: only the designated cutCardId can CUT; other 7s play normally
  if (card.rank === '7') {
    const isCutCard = card.id === cutCardId;
    const suitMatch = card.suit === activeSuit;
    const rankMatch = topCard && card.rank === topCard.rank;

    if (isCutCard) {
      // Cut card: can cut if it matches active suit (or matches rank as a normal play)
      if (suitMatch) {
        const remaining = (playerHand || []).filter(c => c.id !== card.id);
        const val = handValue(remaining);
        if (val > 25) {
          return { valid: false, reason: `Cannot CUT — your remaining hand value is ${val} (need ≤ 25)!` };
        }
        return { valid: true, isCut: true };
      }
      // Cut card doesn't match suit — plays as a normal card if rank matches
      if (rankMatch) return { valid: true, isCut: false };
      return { valid: false, reason: `Must match suit (${activeSuit}) or rank to play!` };
    }
    // Non-cut 7s play normally (match suit or rank)
    if (suitMatch || rankMatch) return { valid: true, isCut: false };
    return { valid: false, reason: `Must match suit (${activeSuit}) or rank!` };
  }

  if (card.suit === activeSuit) return { valid: true };
  if (card.rank === topCard.rank) return { valid: true };

  return { valid: false, reason: `Must match suit (${activeSuit}) or rank (${topCard.rank})!` };
}

// Helper: check if a card can be played after pick-and-play draw
// Returns true if the drawn card is valid to play right now
function canPlayAfterDraw(card, state) {
  if (!state.topCard && state.discardPile.length === 0) return true;
  const check = isValidPlay(card, state, [card]);
  return check.valid;
}

// ─────────────────────────────────────────────
// GAME STATE
// ─────────────────────────────────────────────
function createGameState(mode) {
  return {
    mode,
    phase: 'lobby',
    players: [],
    deck: [],
    discardPile: [],      // most recent on top [0]
    discardHistory: [],   // for display: array of {card, rotation, offsetX, offsetY}
    currentTurn: 0,
    direction: 1,
    declaredSuit: null,
    pendingPickup: 0,
    pendingPickupType: null,
    pendingPickupSuit: null,   // suit of the ORIGINAL penalty card
    roundNumber: 0,
    log: [],
    awaitingSuitChoice: false,
    cutCardId: null,      // id of the ONE 7 chosen as cut card this round
    cutCardDisplay: null, // { rank, suit } for display
    winner: null,
    replayTurn: false,
    // pick-and-play: after drawing, player may play the drawn card
    pickAndPlay: false,   // true when player just drew and can optionally play
    drawnCard: null,      // the card just drawn
    // turn timer
    turnStartedAt: null,
    turnTimeLimit: 30,    // seconds per turn
    timerHandle: null,
  };
}

function dealRound(state) {
  const activePlayers = state.players.filter(p => !p.eliminated);
  const handSize = activePlayers.length <= 4 ? 7 : 5;
  const deck = shuffle(buildDeck());

  activePlayers.forEach(p => { p.hand = deck.splice(0, handSize); });

  // Choose ONE random 7 from remaining deck as the cut card
  const sevens = deck.filter(c => c.rank === '7');
  // Also check player hands for 7s that could be the cut card
  const allSevens = [...sevens];
  activePlayers.forEach(p => p.hand.forEach(c => { if (c.rank === '7') allSevens.push(c); }));

  const cutCard = allSevens[Math.floor(Math.random() * allSevens.length)] || null;

  state.deck             = deck;
  state.discardPile      = [];
  state.discardHistory   = [];
  state.declaredSuit     = null;
  state.pendingPickup    = 0;
  state.pendingPickupType = null;
  state.pendingPickupSuit = null;
  state.awaitingSuitChoice = false;
  state.cutCardId        = cutCard ? cutCard.id : null;
  state.cutCardDisplay   = cutCard ? { rank: cutCard.rank, suit: cutCard.suit } : null;
  state.direction        = 1;
  state.replayTurn       = false;
  state.pickAndPlay      = false;
  state.drawnCard        = null;
  state.roundNumber++;
  state.currentTurn = state.players.indexOf(activePlayers[0]);

  startTimer(state);
  addLog(state, `🃏 Round ${state.roundNumber}! ${handSize} cards each.`);
}

function addLog(state, msg) {
  state.log.unshift({ msg, ts: Date.now() });
  if (state.log.length > 50) state.log.pop();
}

function nextActiveTurn(state) {
  const n = state.players.length;
  let idx = state.currentTurn, tries = 0;
  do {
    idx = (idx + state.direction + n) % n;
    tries++;
  } while (state.players[idx].eliminated && tries < n);
  state.currentTurn = idx;
  state.pickAndPlay = false;
  state.drawnCard   = null;
  startTimer(state);
}

function skipNextTurn(state) {
  nextActiveTurn(state); // move to next
  nextActiveTurn(state); // skip them, land on one after
}

function drawCards(state, playerId, count) {
  const player = state.players.find(p => p.id === playerId);
  if (!player) return [];
  const drawn = [];
  for (let i = 0; i < count; i++) {
    if (state.deck.length === 0) {
      if (state.discardPile.length > 1) {
        const top = state.discardPile.shift();
        state.deck = shuffle(state.discardPile);
        state.discardPile = [top];
      } else break;
    }
    const card = state.deck.shift();
    player.hand.push(card);
    drawn.push(card);
  }
  return drawn;
}

function checkRoundEnd(state, winnerIndex) {
  clearTimer(state);
  const winner = state.players[winnerIndex];
  addLog(state, `🏆 ${winner.name} wins the round!`);

  if (state.mode === 'classic') {
    state.phase = 'game_over';
    state.winner = winner.id;
    return;
  }

  state.players.forEach((p, i) => {
    if (p.eliminated) return;
    if (i === winnerIndex) {
      addLog(state, `✨ ${p.name}: no penalty`);
    } else {
      const s = handValue(p.hand);
      p.score -= s;
      addLog(state, `📉 ${p.name}: -${s} → ${p.score}`);
    }
  });

  state.players.forEach(p => {
    if (!p.eliminated && p.score <= 0) {
      p.eliminated = true;
      addLog(state, `💀 ${p.name} ELIMINATED!`);
    }
  });

  const alive = state.players.filter(p => !p.eliminated);
  if (alive.length === 1) {
    state.phase = 'game_over';
    state.winner = alive[0].id;
    addLog(state, `👑 ${alive[0].name} is CHAMPION!`);
  } else if (alive.length === 0) {
    const last = [...state.players].sort((a,b) => b.score - a.score)[0];
    last.eliminated = false;
    state.phase = 'game_over';
    state.winner = last.id;
  } else {
    state.phase = 'round_end';
  }
}

// ─────────────────────────────────────────────
// TURN TIMER
// ─────────────────────────────────────────────
function startTimer(state) {
  clearTimer(state);
  state.turnStartedAt = Date.now();
  state.timerHandle = setTimeout(() => {
    // Time expired — auto-draw for that player
    if (state.phase !== 'playing') return;
    const player = state.players[state.currentTurn];
    if (!player || player.eliminated) return;
    const code = Object.keys(rooms).find(k => rooms[k] === state);
    if (!code) return;

    if (state.pendingPickup > 0) {
      drawCards(state, player.id, state.pendingPickup);
      addLog(state, `⏰ ${player.name} timed out — picks ${state.pendingPickup}!`);
      state.pendingPickup = 0;
      state.pendingPickupType = null;
      state.pendingPickupSuit = null;
    } else {
      drawCards(state, player.id, 1);
      addLog(state, `⏰ ${player.name} timed out — draws 1!`);
    }
    nextActiveTurn(state);
    broadcastState(code);
  }, state.turnTimeLimit * 1000);
}

function clearTimer(state) {
  if (state.timerHandle) { clearTimeout(state.timerHandle); state.timerHandle = null; }
}

// ─────────────────────────────────────────────
// BROADCAST STATE
// ─────────────────────────────────────────────
function buildDiscardDisplay(state) {
  // Send last 8 cards with position/rotation for fan display
  return state.discardHistory.slice(0, 8);
}

function broadcastState(roomCode) {
  const state = rooms[roomCode];
  if (!state) return;

  const now = Date.now();
  const timeLeft = state.turnStartedAt
    ? Math.max(0, state.turnTimeLimit - Math.floor((now - state.turnStartedAt) / 1000))
    : state.turnTimeLimit;

  state.players.forEach(player => {
    const sanitized = {
      phase:            state.phase,
      mode:             state.mode,
      players:          state.players.map(p => ({
        id:        p.id,
        name:      p.name,
        handCount: p.hand.length,
        hand:      p.id === player.id ? p.hand : undefined,
        score:     p.score,
        eliminated: p.eliminated,
        connected: p.connected,
        isYou:     p.id === player.id,
        isHost:    p.isHost,
      })),
      topCard:          state.discardPile[0] || null,
      discardDisplay:   buildDiscardDisplay(state),
      deckCount:        state.deck.length,
      currentTurn:      state.currentTurn,
      direction:        state.direction,
      declaredSuit:     state.declaredSuit,
      pendingPickup:    state.pendingPickup,
      pendingPickupType:state.pendingPickupType,
      awaitingSuitChoice: state.awaitingSuitChoice,
      roundNumber:      state.roundNumber,
      log:              state.log.slice(0, 20),
      winner:           state.winner,
      cutCardId:        state.cutCardId,
      cutCardDisplay:   state.cutCardDisplay,
      replayTurn:       state.replayTurn,
      pickAndPlay:      state.pickAndPlay,
      drawnCard:        state.pickAndPlay && player.id === state.players[state.currentTurn]?.id
                          ? state.drawnCard : null,
      playerCount:      state.players.filter(p => !p.eliminated).length,
      timeLeft,
      turnTimeLimit:    state.turnTimeLimit,
    };
    io.to(player.id).emit('state_update', sanitized);
  });
}

// ─────────────────────────────────────────────
// PLAY CARD HANDLER (shared logic)
// ─────────────────────────────────────────────
function handlePlayCard(socket, cardId, declaredSuit) {
  const code = socket.roomCode;
  const state = rooms[code];
  if (!state || state.phase !== 'playing') return;

  const playerIdx = state.players.findIndex(p => p.id === socket.id);
  if (playerIdx !== state.currentTurn) return socket.emit('error', 'Not your turn.');
  if (state.awaitingSuitChoice && !declaredSuit) return socket.emit('error', 'Choose a suit first.');

  const player = state.players[playerIdx];

  // In pick-and-play mode, player may only play the drawn card or pass
  // (they can also play any valid card from hand — pick-and-play just means
  //  drawing gives an opportunity to play before passing turn)

  const cardIdx = player.hand.findIndex(c => c.id === cardId);
  if (cardIdx === -1) return socket.emit('play_error', { reason: 'Card not in hand.' });

  const card = player.hand[cardIdx];
  const topCard = state.discardPile[0] || null;
  const activePlayers = state.players.filter(p => !p.eliminated);
  const playerCount = activePlayers.length;

  let playResult = { valid: true };
  if (topCard || state.pendingPickup > 0) {
    playResult = isValidPlay(card, state, player.hand);
  }

  if (!playResult.valid) {
    return socket.emit('play_error', { reason: playResult.reason || 'Invalid play.' });
  }

  // ── Apply card ──
  player.hand.splice(cardIdx, 1);

  // Add to discard history with natural-looking offset/rotation
  const rot = (Math.random() - 0.5) * 28; // -14 to +14 degrees
  const ox  = (Math.random() - 0.5) * 18;
  const oy  = (Math.random() - 0.5) * 12;
  state.discardHistory.unshift({ card, rotation: rot, offsetX: ox, offsetY: oy });
  if (state.discardHistory.length > 12) state.discardHistory.pop();
  state.discardPile.unshift(card);

  state.declaredSuit    = null;
  state.awaitingSuitChoice = false;
  state.replayTurn      = false;
  state.pickAndPlay     = false;
  state.drawnCard       = null;

  addLog(state, `🎴 ${player.name} played ${card.rank}${suitSymbol(card.suit)}`);

  // ── Handle counter (partial penalty) ──
  if (state.pendingPickup > 0 && playResult.counterResult) {
    const cr = playResult.counterResult;
    if (cr.isBlock) {
      addLog(state, `🛡️ A♠ BLOCKS all penalties!`);
      state.pendingPickup    = 0;
      state.pendingPickupType = null;
      state.pendingPickupSuit = null;
      state.declaredSuit = null;
      nextActiveTurn(state);
      if (player.hand.length === 0) checkRoundEnd(state, playerIdx);
      broadcastState(code);
      return;
    }
    if (cr.isFullShift) {
      // Same-type full counter — fine SHIFTS to next player (they must counter or draw)
      // pendingPickup stays the same, pendingPickupType stays the same
      addLog(state, `🔄 ${player.name} counters! Fine shifts to next player!`);
      nextActiveTurn(state);
      if (player.hand.length === 0) checkRoundEnd(state, playerIdx);
    } else if (cr.isPartial) {
      // Partial counter — player draws the remainder immediately, turn passes
      const leftover = state.pendingPickup - cr.reduction;
      state.pendingPickup    = 0;
      state.pendingPickupType = null;
      addLog(state, `⚠️ Partial counter — ${player.name} draws ${leftover} remaining!`);
      drawCards(state, player.id, leftover);
      nextActiveTurn(state);
      if (player.hand.length === 0) checkRoundEnd(state, playerIdx);
    } else {
      // Full counter, different type (e.g. Joker on pick-3) — penalty cleared
      state.pendingPickup    = 0;
      state.pendingPickupType = null;
      state.pendingPickupSuit = null;
      addLog(state, `🛡️ Fully countered! Penalty cleared.`);
      nextActiveTurn(state);
      if (player.hand.length === 0) checkRoundEnd(state, playerIdx);
    }
    broadcastState(code);
    return;
  }

  // ── A♠ (no pending) ──
  // A♠ played freely: next player can play any card (no suit restriction)
  if (card.rank === 'A' && card.suit === 'spades') {
    state.declaredSuit = null;
    nextActiveTurn(state);
  }
  // ── Ace (non-spades) ──
  else if (card.rank === 'A') {
    if (declaredSuit) {
      state.declaredSuit = declaredSuit;
      addLog(state, `♠️ ${player.name} declares ${declaredSuit.toUpperCase()}`);
      nextActiveTurn(state);
    } else {
      state.awaitingSuitChoice = true;
      // Don't advance turn yet
    }
  }
  // ── 2 ──
  else if (card.rank === '2') {
    state.pendingPickup    += 2;
    state.pendingPickupType = '2';
    if (!state.pendingPickupSuit) state.pendingPickupSuit = card.suit;
    addLog(state, `⚠️ Pick ${state.pendingPickup}!`);
    nextActiveTurn(state);
  }
  // ── 3 ──
  else if (card.rank === '3') {
    state.pendingPickup    += 3;
    state.pendingPickupType = '3';
    if (!state.pendingPickupSuit) state.pendingPickupSuit = card.suit;
    addLog(state, `⚠️ Pick ${state.pendingPickup}!`);
    nextActiveTurn(state);
  }
  // ── Joker ──
  else if (card.rank === 'Joker') {
    state.pendingPickup    += 5;
    state.pendingPickupType = 'Joker';
    if (!state.pendingPickupSuit) state.pendingPickupSuit = card.suit;
    addLog(state, `🃏 JOKER! Pick ${state.pendingPickup}!`);
    nextActiveTurn(state);
  }
  // ── 8 ──
  else if (card.rank === '8') {
    if (playerCount === 2) {
      addLog(state, `🔄 ${player.name} plays again!`);
      state.replayTurn = true;
      startTimer(state);
    } else {
      addLog(state, `⏭️ Next player skipped!`);
      skipNextTurn(state);
    }
  }
  // ── J ──
  else if (card.rank === 'J') {
    if (playerCount === 2) {
      addLog(state, `🔄 ${player.name} plays again!`);
      state.replayTurn = true;
      startTimer(state);
    } else {
      state.direction *= -1;
      addLog(state, `↩️ Direction reversed!`);
      nextActiveTurn(state);
    }
  }
  // ── 7 CUT ──
  else if (card.rank === '7' && playResult.isCut) {
    addLog(state, `✂️ CUT! ${player.name} ends the round!`);
    let minVal = Infinity, winnerIdx = playerIdx;
    activePlayers.forEach(p => {
      const v = handValue(p.hand);
      if (v < minVal) { minVal = v; winnerIdx = state.players.indexOf(p); }
    });
    broadcastState(code);
    checkRoundEnd(state, winnerIdx);
    broadcastState(code);
    return;
  }
  // ── Normal card (including non-cut 7) ──
  else {
    nextActiveTurn(state);
  }

  if (player.hand.length === 0 && !state.awaitingSuitChoice) {
    addLog(state, `🎉 ${player.name} is out!`);
    checkRoundEnd(state, playerIdx);
  }

  broadcastState(code);
}

// ─────────────────────────────────────────────
// SOCKET HANDLERS
// ─────────────────────────────────────────────
io.on('connection', (socket) => {
  console.log(`[+] ${socket.id}`);

  socket.on('create_room', ({ name, mode }) => {
    if (socket.roomCode) return socket.emit('error', 'Already in a room.');
    const code = genRoomCode();
    const state = createGameState(mode);
    const player = {
      id: socket.id, name: name.trim().substring(0,16),
      hand: [], score: mode === 'elimination' ? 500 : 0,
      eliminated: false, connected: true, isHost: true,
    };
    state.players.push(player);
    rooms[code] = state;
    socket.join(code);
    socket.roomCode = code;
    socket.emit('room_created', { code, playerId: socket.id });
    broadcastState(code);
  });

  socket.on('join_room', ({ code, name }) => {
    if (socket.roomCode) return socket.emit('error', 'Already in a room.');
    const state = rooms[code];
    if (!state)                    return socket.emit('error', 'Room not found.');
    if (state.phase !== 'lobby')   return socket.emit('error', 'Game already started.');
    if (state.players.length >= 6) return socket.emit('error', 'Room full (max 6).');

    const trimmed = name.trim().substring(0,16);
    if (state.players.find(p => p.name.toLowerCase() === trimmed.toLowerCase()))
      return socket.emit('error', 'Name already taken!');

    const player = {
      id: socket.id, name: trimmed,
      hand: [], score: state.mode === 'elimination' ? 500 : 0,
      eliminated: false, connected: true, isHost: false,
    };
    state.players.push(player);
    socket.join(code);
    socket.roomCode = code;
    socket.emit('room_joined', { code, playerId: socket.id });
    addLog(state, `👋 ${player.name} joined`);
    broadcastState(code);
  });

  socket.on('start_game', () => {
    const code  = socket.roomCode;
    const state = rooms[code];
    if (!state) return;
    if (state.players.length < 2) return socket.emit('error', 'Need 2+ players.');
    const player = state.players.find(p => p.id === socket.id);
    if (!player?.isHost) return socket.emit('error', 'Only host can start.');
    state.phase = 'playing';
    dealRound(state);
    broadcastState(code);
  });

  socket.on('play_card', ({ cardId, declaredSuit }) => {
    handlePlayCard(socket, cardId, declaredSuit);
  });

  socket.on('declare_suit', ({ suit }) => {
    const code  = socket.roomCode;
    const state = rooms[code];
    if (!state || !state.awaitingSuitChoice) return;
    if (state.players[state.currentTurn].id !== socket.id) return;
    state.declaredSuit     = suit;
    state.awaitingSuitChoice = false;
    const player = state.players[state.currentTurn];
    addLog(state, `♠️ ${player.name} declares ${suit.toUpperCase()}`);
    if (player.hand.length === 0) { checkRoundEnd(state, state.currentTurn); }
    else { nextActiveTurn(state); }
    broadcastState(code);
  });

  socket.on('draw_card', () => {
    const code  = socket.roomCode;
    const state = rooms[code];
    if (!state || state.phase !== 'playing') return;
    const playerIdx = state.players.findIndex(p => p.id === socket.id);
    if (playerIdx !== state.currentTurn) return socket.emit('error', 'Not your turn.');
    if (state.awaitingSuitChoice) return;

    const player = state.players[playerIdx];

    if (state.pendingPickup > 0) {
      // Must draw full penalty — no pick-and-play after penalty
      const count = state.pendingPickup;
      drawCards(state, socket.id, count);
      addLog(state, `😬 ${player.name} picks ${count}!`);
      state.pendingPickup     = 0;
      state.pendingPickupType = null;
      state.pendingPickupSuit = null;
      state.pickAndPlay       = false;
      state.drawnCard         = null;
      nextActiveTurn(state);
    } else {
      // Pick and play: draw 1, then check if drawn card is playable
      const drawn = drawCards(state, socket.id, 1);
      if (drawn.length > 0) {
        const drawnCard = drawn[0];
        addLog(state, `🎴 ${player.name} draws`);
        // Check if any card in hand (including newly drawn) is playable right now
        const anyPlayable = player.hand.some(c => {
          const result = isValidPlay(c, state, player.hand);
          return result.valid;
        });
        if (anyPlayable) {
          // Give player pick-and-play opportunity
          state.pickAndPlay = true;
          state.drawnCard   = drawnCard;
          startTimer(state); // reset timer for pick-and-play decision
        } else {
          // No playable card — auto-pass to next player
          addLog(state, `⏩ ${player.name} has no playable card — passing`);
          state.pickAndPlay = false;
          state.drawnCard   = null;
          nextActiveTurn(state);
        }
      }
    }
    broadcastState(code);
  });

  // Player chose to pass after drawing (pick-and-play)
  socket.on('pass_turn', () => {
    const code  = socket.roomCode;
    const state = rooms[code];
    if (!state || state.phase !== 'playing') return;
    const playerIdx = state.players.findIndex(p => p.id === socket.id);
    if (playerIdx !== state.currentTurn) return;
    if (!state.pickAndPlay) return;

    state.pickAndPlay = false;
    state.drawnCard   = null;
    addLog(state, `⏩ ${state.players[playerIdx].name} passes`);
    nextActiveTurn(state);
    broadcastState(code);
  });

  socket.on('next_round', () => {
    const code  = socket.roomCode;
    const state = rooms[code];
    if (!state || state.phase !== 'round_end') return;
    const player = state.players.find(p => p.id === socket.id);
    if (!player?.isHost) return;
    state.phase = 'playing';
    dealRound(state);
    broadcastState(code);
  });

  socket.on('reaction', ({ emoji }) => {
    const code = socket.roomCode;
    if (!code || !rooms[code]) return;
    const player = rooms[code].players.find(p => p.id === socket.id);
    if (player) io.to(code).emit('reaction', { name: player.name, emoji });
  });

  socket.on('play_again', () => {
    const code  = socket.roomCode;
    const state = rooms[code];
    if (!state) return;
    const player = state.players.find(p => p.id === socket.id);
    if (!player?.isHost) return;
    clearTimer(state);
    state.phase = 'lobby';
    state.players.forEach(p => {
      p.hand = []; p.score = state.mode === 'elimination' ? 500 : 0; p.eliminated = false;
    });
    state.deck = []; state.discardPile = []; state.discardHistory = [];
    state.roundNumber = 0; state.log = []; state.winner = null;
    broadcastState(code);
  });

  socket.on('go_home', () => { leaveRoom(socket); socket.emit('went_home'); });

  socket.on('disconnect', () => { leaveRoom(socket); });
});

function leaveRoom(socket) {
  const code = socket.roomCode;
  if (!code || !rooms[code]) return;
  const state = rooms[code];
  const player = state.players.find(p => p.id === socket.id);
  if (player) {
    player.connected = false;
    player.eliminated = true; // remove from turn rotation
    addLog(state, `🔌 ${player.name} left the game`);

    // If game is in progress and it was this player's turn, advance to next
    if (state.phase === 'playing') {
      const playerIdx = state.players.indexOf(player);
      if (state.currentTurn === playerIdx) {
        // Clear any pending pickup so game doesn't get stuck
        state.pendingPickup    = 0;
        state.pendingPickupType = null;
        state.pendingPickupSuit = null;
        state.pickAndPlay      = false;
        state.drawnCard        = null;
        nextActiveTurn(state);
      }
      // Check if only one non-eliminated player remains
      const alive = state.players.filter(p => !p.eliminated);
      if (alive.length === 1) {
        checkRoundEnd(state, state.players.indexOf(alive[0]));
      } else if (alive.length === 0) {
        state.phase = 'game_over';
      }
    }
    broadcastState(code);
  }
  // Only delete room if ALL players are disconnected
  if (state.players.every(p => !p.connected)) {
    clearTimer(state);
    delete rooms[code];
  }
  socket.roomCode = null;
}

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`\n🃏 Matatu → http://localhost:${PORT}\n`));
