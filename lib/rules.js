// Oh Hell rules engine, shared by the online game (server and phones) and, later, the table scorer.
// Pure functions and plain JSON state: no DOM, no network, no dependencies.
//
// House rules (confirmed by Chris, Dec 2026):
// - The deck has both jokers (54 cards). 7 players max: 7 x 7 cards + 1 turned up = 50.
// - Bidding starts left of the dealer and ends with the dealer. Hook rule: the dealer can't make
//   the bids total the number of cards dealt.
// - Trump hands: one card is turned up for trump. If it's a joker, the hand is played No Trump.
//   Jokers are the two highest trumps and follow trump rules: if trump is led you must play trump
//   if you can, joker included. If another suit is led and you can't follow, you may play anything.
// - No Trump hands: jokers are the highest cards and may be played at any time. A joker played
//   to a trick is the highest card of the suit led. Whoever leads a joker calls a suit, and the
//   others must follow that suit if they can.
// - Two jokers in one trick: the second one played wins.
// - Scoring: made bid = bonus + perTrick x bid (default 4 + bid). Missed = -penalty (default -4).

export const SUITS = ['S', 'H', 'D', 'C'];
export const SUIT_NAMES = {S: 'Spades', H: 'Hearts', D: 'Diamonds', C: 'Clubs'};
const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A'];

export const DEFAULT_SCHEDULE = [
  [1, 'trump'], [2, 'trump'], [3, 'trump'], [4, 'trump'], [5, 'trump'], [6, 'trump'], [7, 'trump'],
  [7, 'nt'], [7, 'trump'], [6, 'trump'], [5, 'trump'], [4, 'trump'], [3, 'trump'], [2, 'trump'], [1, 'trump'],
  [7, 'nt'], [1, 'blind'],
].map(([cards, type]) => ({cards, type}));
export const DEFAULT_RULES = {bonus: 4, perTrick: 1, penalty: 4, hook: true, jokers: true};

/* ---------- cards ---------- */
// Card ids: rank + suit ("TS" = ten of spades, "AH" = ace of hearts). Jokers are "X1" and "X2".
export function makeDeck(jokers = true) {
  const deck = [];
  for (const s of SUITS) for (const r of RANKS) deck.push(r + s);
  if (jokers) deck.push('X1', 'X2');
  return deck;
}
export const isJoker = id => id[0] === 'X';
export const suitOf = id => isJoker(id) ? null : id[1];
export const rankOf = id => isJoker(id) ? 15 : RANKS.indexOf(id[0]) + 2;

export function maxPlayers(maxCards = 7, jokers = true) {
  return Math.floor((makeDeck(jokers).length - 1) / maxCards);
}

/* ---------- randomness (seeded, so a server can replay and test can reproduce) ---------- */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function shuffle(deck, random) {
  const d = deck.slice();
  for (let i = d.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [d[i], d[j]] = [d[j], d[i]];
  }
  return d;
}

/* ---------- seats ---------- */
export const dealerFor = (firstDealer, handIndex, n) => (firstDealer + handIndex) % n;
// Seats in bidding order: left of the dealer first, dealer last.
export const bidOrder = (dealer, n) => Array.from({length: n}, (_, i) => (dealer + 1 + i) % n);

/* ---------- dealing ---------- */
export function dealHand({players, cards, type, dealer, random, jokers = true}) {
  const deck = shuffle(makeDeck(jokers), random);
  const needed = players * cards + (type === 'nt' ? 0 : 1);
  if (needed > deck.length) throw new Error(`Not enough cards: ${players} players x ${cards} cards needs ${needed}, the deck has ${deck.length}.`);
  const hands = Array.from({length: players}, () => []);
  const order = bidOrder(dealer, players);
  let k = 0;
  for (let c = 0; c < cards; c++) for (const seat of order) hands[seat].push(deck[k++]);
  let turnUp = null, trump = null, jokerTurned = false;
  if (type !== 'nt') {
    turnUp = deck[k++];
    if (isJoker(turnUp)) jokerTurned = true; else trump = suitOf(turnUp);
  }
  return {hands, turnUp, trump, jokerTurned};
}

/* ---------- tricks ---------- */
// plays: [{seat, card, called}] in the order played. `called` is the suit named by whoever led a joker
// in a No Trump hand.
export function ledSuit(plays, trump) {
  if (!plays.length) return null;
  const first = plays[0];
  if (!isJoker(first.card)) return suitOf(first.card);
  return trump ? trump : first.called;
}
// The suit a card counts as when following: a joker is trump in a trump hand.
const followsAs = (card, trump) => isJoker(card) ? (trump || null) : suitOf(card);

export function legalPlays(hand, plays, trump) {
  if (!plays.length) return hand.slice();
  const led = ledSuit(plays, trump);
  if (trump) {
    const follow = hand.filter(c => followsAs(c, trump) === led);
    return follow.length ? follow : hand.slice();
  }
  // No Trump: jokers can be played at any time.
  const follow = hand.filter(c => !isJoker(c) && suitOf(c) === led);
  return follow.length ? [...follow, ...hand.filter(isJoker)] : hand.slice();
}

export function trickWinner(plays, trump) {
  const led = ledSuit(plays, trump);
  let best = -1, winner = null;
  plays.forEach((p, i) => {
    let score = 0;
    if (isJoker(p.card)) score = 1000 + i;                       // later joker beats earlier
    else if (trump && suitOf(p.card) === trump) score = 500 + rankOf(p.card);
    else if (suitOf(p.card) === led) score = 100 + rankOf(p.card);
    if (score > best) { best = score; winner = p.seat; }
  });
  return winner;
}

/* ---------- bidding and scoring ---------- */
export function forbiddenBid({bids, seat, dealer, cards, hook}) {
  if (!hook || seat !== dealer) return null;
  if (bids.some((b, i) => i !== seat && b == null)) return null;
  const others = bids.reduce((s, b, i) => i === seat ? s : s + b, 0);
  const f = cards - others;
  return f >= 0 && f <= cards ? f : null;
}
export function legalBids(args) {
  const f = forbiddenBid(args);
  return Array.from({length: args.cards + 1}, (_, i) => i).filter(b => b !== f);
}
export const handPoints = (bid, took, rules = DEFAULT_RULES) =>
  bid === took ? rules.bonus + rules.perTrick * bid : -rules.penalty;

/* ---------- a whole game ---------- */
// State is plain JSON. The server keeps the full state (including everyone's cards and the seed)
// and sends each player only viewFor(state, seat).
export function createGame({players, firstDealer = 0, schedule = DEFAULT_SCHEDULE, rules = DEFAULT_RULES, seed}) {
  const n = players.length;
  if (n < 2) throw new Error('Oh Hell needs at least 2 players.');
  const maxCards = Math.max(...schedule.map(s => s.cards));
  if (n > maxPlayers(maxCards, rules.jokers)) throw new Error(`At most ${maxPlayers(maxCards, rules.jokers)} players can be dealt ${maxCards} cards.`);
  const state = {
    v: 1, players: players.map(name => ({name})), firstDealer, schedule, rules: {...DEFAULT_RULES, ...rules},
    seed: seed >>> 0, hand: -1, phase: 'deal', hands: schedule.map(() => null), deal: null,
    bids: [], tricks: [], trick: null, lastTrick: null, turn: null,
  };
  return startHand(state, 0);
}

function startHand(state, h) {
  const n = state.players.length, s = state.schedule[h];
  const dealer = dealerFor(state.firstDealer, h, n);
  state.hand = h;
  state.deal = dealHand({players: n, cards: s.cards, type: s.type, dealer, random: rng(state.seed * 31 + h * 7919), jokers: state.rules.jokers});
  state.bids = Array(n).fill(null);
  state.tricks = Array(n).fill(0);
  state.trick = {leader: (dealer + 1) % n, plays: []};
  state.lastTrick = null;
  state.phase = 'bid';
  state.turn = (dealer + 1) % n;
  return state;
}

const fail = (state, error) => ({state, error});

export function apply(prev, action) {
  const state = structuredClone(prev);
  const n = state.players.length, h = state.hand, s = state.schedule[h];
  const dealer = dealerFor(state.firstDealer, h, n);

  if (action.type === 'bid') {
    if (state.phase !== 'bid') return fail(prev, 'It isn’t time to bid.');
    if (action.seat !== state.turn) return fail(prev, 'It isn’t your turn to bid.');
    const ok = legalBids({bids: state.bids, seat: action.seat, dealer, cards: s.cards, hook: state.rules.hook});
    if (!ok.includes(action.bid)) {
      const f = forbiddenBid({bids: state.bids, seat: action.seat, dealer, cards: s.cards, hook: state.rules.hook});
      return fail(prev, f === action.bid ? `You can’t bid ${f}. The bids would total ${s.cards}.` : 'That bid isn’t allowed.');
    }
    state.bids[action.seat] = action.bid;
    if (action.seat === dealer) { state.phase = 'play'; state.turn = state.trick.leader; }
    else state.turn = (action.seat + 1) % n;
    return {state};
  }

  if (action.type === 'play') {
    if (state.phase !== 'play') return fail(prev, 'It isn’t time to play.');
    if (action.seat !== state.turn) return fail(prev, 'It isn’t your turn.');
    const hand = state.deal.hands[action.seat];
    // In the Blind hand you can't see your own cards, so you play one by its position.
    if (s.type === 'blind' && Number.isInteger(action.index)) action = {...action, card: hand[action.index]};
    if (!hand.includes(action.card)) return fail(prev, 'That card isn’t in your hand.');
    const plays = state.trick.plays;
    if (!legalPlays(hand, plays, state.deal.trump).includes(action.card)) {
      return fail(prev, `You have to follow ${SUIT_NAMES[ledSuit(plays, state.deal.trump)]} if you can.`);
    }
    const play = {seat: action.seat, card: action.card};
    if (!plays.length && isJoker(action.card) && !state.deal.trump) {
      if (!SUITS.includes(action.called)) return fail(prev, 'Leading a joker in No Trump: call a suit.');
      play.called = action.called;
    }
    hand.splice(hand.indexOf(action.card), 1);
    plays.push(play);
    if (plays.length < n) { state.turn = (action.seat + 1) % n; return {state}; }
    const winner = trickWinner(plays, state.deal.trump);
    state.tricks[winner]++;
    state.lastTrick = {plays, winner};
    state.trick = {leader: winner, plays: []};
    state.turn = winner;
    if (state.deal.hands[winner].length === 0) {
      state.phase = 'handDone';
      state.turn = null;
      state.hands[h] = {bids: state.bids.slice(), tricks: state.tricks.slice(), done: true, jokerNT: state.deal.jokerTurned, fanfare: true};
    }
    return {state};
  }

  if (action.type === 'nextHand') {
    if (state.phase !== 'handDone') return fail(prev, 'The hand isn’t finished.');
    if (h === state.schedule.length - 1) { state.phase = 'gameOver'; return {state}; }
    return {state: startHand(state, h + 1)};
  }

  return fail(prev, 'Unknown action.');
}

/* ---------- what one player may see ---------- */
// Everyone sees the table: bids, the trick, trick counts, the turned-up card and how many cards each
// player holds. A player sees their own cards, except in the Blind hand, where they see everyone
// else's card and not their own. The seed and the undealt deck never leave the server.
export function viewFor(state, seat) {
  const blind = state.schedule[state.hand].type === 'blind';
  const deal = state.deal;
  return {
    v: state.v, seat, players: state.players, firstDealer: state.firstDealer, schedule: state.schedule,
    rules: state.rules, hand: state.hand, phase: state.phase, turn: state.turn,
    dealer: dealerFor(state.firstDealer, state.hand, state.players.length),
    turnUp: deal.turnUp, trump: deal.trump, jokerTurned: deal.jokerTurned,
    bids: state.bids, tricks: state.tricks, trick: state.trick, lastTrick: state.lastTrick, hands: state.hands,
    cardCounts: deal.hands.map(c => c.length),
    myCards: blind ? null : deal.hands[seat].slice(),
    othersCards: blind ? deal.hands.map((c, i) => i === seat ? null : c.slice()) : null,
    // Withheld in the Blind hand: the list would give away your own cards.
    legal: !blind && state.phase === 'play' && state.turn === seat ? legalPlays(deal.hands[seat], state.trick.plays, deal.trump) : null,
  };
}

/* ---------- hand-off to the scorer ---------- */
// A finished online game in the same shape the table scorer stores, so it can use the scorecard,
// end screen, share picture and history.
export function toScorerGame(state, {id, startedAt, finishedAt} = {}) {
  return {
    id, startedAt, finishedAt, online: true,
    players: state.players, firstDealer: state.firstDealer, schedule: state.schedule,
    rules: state.rules, hands: state.hands, cur: state.schedule.length - 1, phase: 'result',
  };
}
