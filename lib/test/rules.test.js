import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  makeDeck, maxPlayers, rng, dealHand, bidOrder, legalPlays, trickWinner, ledSuit, forbiddenBid, legalBids,
  handPoints, createGame, apply, viewFor, toScorerGame, DEFAULT_SCHEDULE, isJoker,
} from '../rules.js';

const P = (seat, card, called) => called ? {seat, card, called} : {seat, card};
const sameSet = (a, b) => assert.deepEqual([...a].sort(), [...b].sort());

test('deck and table size', () => {
  assert.equal(makeDeck(true).length, 54);
  assert.equal(makeDeck(false).length, 52);
  assert.equal(new Set(makeDeck()).size, 54);
  assert.equal(maxPlayers(7, true), 7);   // 7 x 7 + 1 turned up = 50 of 54
  assert.equal(maxPlayers(7, false), 7);  // 50 of 52
});

test('dealing: one at a time from left of the dealer, then the turn-up', () => {
  const d = dealHand({players: 4, cards: 7, type: 'trump', dealer: 2, random: rng(1)});
  assert.equal(d.hands.every(h => h.length === 7), true);
  const all = [...d.hands.flat(), d.turnUp];
  assert.equal(new Set(all).size, 29);
  assert.equal(bidOrder(2, 4).join(), '3,0,1,2');
  const nt = dealHand({players: 4, cards: 7, type: 'nt', dealer: 0, random: rng(1)});
  assert.equal(nt.turnUp, null); assert.equal(nt.trump, null);
  // same seed, same deal
  assert.deepEqual(dealHand({players: 3, cards: 5, type: 'trump', dealer: 0, random: rng(9)}),
                   dealHand({players: 3, cards: 5, type: 'trump', dealer: 0, random: rng(9)}));
  assert.throws(() => dealHand({players: 8, cards: 7, type: 'trump', dealer: 0, random: rng(1)}), /Not enough cards/);
});

test('a joker turned up for trump makes the hand No Trump', () => {
  let found = 0;
  for (let seed = 1; seed < 4000 && found < 3; seed++) {
    const d = dealHand({players: 2, cards: 1, type: 'trump', dealer: 0, random: rng(seed)});
    if (isJoker(d.turnUp)) { found++; assert.equal(d.trump, null); assert.equal(d.jokerTurned, true); }
    else assert.equal(d.trump, d.turnUp[1]);
  }
  assert.ok(found > 0, 'no joker turn-up found in the seeds tried');
});

/* ----- following suit: Chris's rulings ----- */
test('trump hand: trump led and your only trump is a joker, so you must play it', () => {
  sameSet(legalPlays(['X1', 'AS', 'KD'], [P(0, '5H')], 'H'), ['X1']);
});
test('trump hand: side suit led, you hold that suit, so no joker allowed', () => {
  sameSet(legalPlays(['X1', '3S', 'KD'], [P(0, 'AS')], 'H'), ['3S']);
});
test('trump hand: side suit led and you are void, so you may play the joker or anything', () => {
  sameSet(legalPlays(['X1', '9H', 'KD'], [P(0, 'AS')], 'H'), ['X1', '9H', 'KD']);
});
test('trump hand: a led joker counts as a trump lead, so follow with trump if you can', () => {
  sameSet(legalPlays(['2H', 'AS', 'X2'], [P(0, 'X1')], 'H'), ['2H', 'X2']);
  sameSet(legalPlays(['AS', 'KD'], [P(0, 'X1')], 'H'), ['AS', 'KD']);
});
test('No Trump: jokers can be played at any time', () => {
  sameSet(legalPlays(['X1', '3S', 'KD'], [P(0, 'AS')], null), ['3S', 'X1']);
  sameSet(legalPlays(['X1', '9H', 'KD'], [P(0, 'AS')], null), ['X1', '9H', 'KD']);
});
test('No Trump: a led joker with a called suit must be followed in that suit if you can', () => {
  assert.equal(ledSuit([P(0, 'X1', 'D')], null), 'D');
  sameSet(legalPlays(['2D', 'AS', 'X2'], [P(0, 'X1', 'D')], null), ['2D', 'X2']);
  sameSet(legalPlays(['AS', 'KC'], [P(0, 'X1', 'D')], null), ['AS', 'KC']);
});
test('leading: anything goes', () => {
  sameSet(legalPlays(['X1', '2S', 'AH'], [], 'H'), ['X1', '2S', 'AH']);
});

/* ----- who wins the trick ----- */
test('trump hand: highest of the suit led, unless trumped', () => {
  assert.equal(trickWinner([P(0, '9S'), P(1, 'AS'), P(2, 'KS')], 'H'), 1);
  assert.equal(trickWinner([P(0, '9S'), P(1, 'AS'), P(2, '2H')], 'H'), 2);
  assert.equal(trickWinner([P(0, '9S'), P(1, '3H'), P(2, 'QH')], 'H'), 2);
  assert.equal(trickWinner([P(0, '9S'), P(1, 'AD'), P(2, '2S')], 'H'), 0);  // off-suit ace doesn't win
});
test('trump hand: a joker beats the ace of trump, and a second joker beats the first', () => {
  assert.equal(trickWinner([P(0, 'AH'), P(1, 'X1'), P(2, 'KH')], 'H'), 1);
  assert.equal(trickWinner([P(0, 'X2'), P(1, 'X1'), P(2, 'AH')], 'H'), 1);
  assert.equal(trickWinner([P(0, '4S'), P(1, 'X2'), P(2, 'X1')], 'H'), 2);
});
test('No Trump: a following joker is the highest card of the suit led', () => {
  assert.equal(trickWinner([P(0, 'AS'), P(1, 'X1'), P(2, 'KS')], null), 1);
  assert.equal(trickWinner([P(0, 'X1', 'D'), P(1, 'AD'), P(2, 'KD')], null), 0);
  assert.equal(trickWinner([P(0, 'X1', 'D'), P(1, 'AD'), P(2, 'X2')], null), 2);
  assert.equal(trickWinner([P(0, '2C'), P(1, 'AD'), P(2, '3C')], null), 2);
});

/* ----- bidding and scoring ----- */
test('hook rule: the dealer can’t make the bids total the cards dealt', () => {
  assert.equal(forbiddenBid({bids: [1, 0, 2, null], seat: 3, dealer: 3, cards: 5, hook: true}), 2);
  assert.deepEqual(legalBids({bids: [1, 0, 2, null], seat: 3, dealer: 3, cards: 5, hook: true}), [0, 1, 3, 4, 5]);
  assert.equal(forbiddenBid({bids: [3, 3, null], seat: 2, dealer: 2, cards: 5, hook: true}), null); // already over
  assert.equal(forbiddenBid({bids: [1, null, null], seat: 1, dealer: 2, cards: 5, hook: true}), null); // not the dealer
  assert.equal(forbiddenBid({bids: [1, 0, null], seat: 2, dealer: 2, cards: 5, hook: false}), null);
});
test('scoring: exact bid pays 4 + bid, zero made pays 4, any miss costs 4', () => {
  assert.equal(handPoints(2, 2), 6);
  assert.equal(handPoints(0, 0), 4);
  assert.equal(handPoints(3, 2), -4);
  assert.equal(handPoints(1, 3), -4);
});

/* ----- the game state machine ----- */
test('turn order, refusals, and the hook rule in a game', () => {
  let g = createGame({players: ['Chris', 'Mark', 'Brody', 'Anil'], seed: 42});
  assert.equal(g.phase, 'bid'); assert.equal(g.turn, 1);         // dealer is seat 0, Mark bids first
  assert.match(apply(g, {type: 'bid', seat: 2, bid: 0}).error, /your turn/);
  assert.match(apply(g, {type: 'play', seat: 1, card: g.deal.hands[1][0]}).error, /time to play/);
  for (const [seat, bid] of [[1, 0], [2, 0], [3, 0]]) g = apply(g, {type: 'bid', seat, bid}).state;
  assert.match(apply(g, {type: 'bid', seat: 0, bid: 1}).error, /can’t bid 1/);  // 1 card dealt
  g = apply(g, {type: 'bid', seat: 0, bid: 0}).state;
  assert.equal(g.phase, 'play'); assert.equal(g.turn, 1);
  assert.match(apply(g, {type: 'play', seat: 1, card: 'nope'}).error, /isn’t in your hand/);
});

test('a joker led in No Trump needs a called suit', () => {
  // build a No Trump hand where seat 1 (first to lead) holds a joker
  const schedule = [{cards: 7, type: 'nt'}];
  let g = null;
  for (let seed = 1; seed < 500; seed++) {
    const t = createGame({players: ['A', 'B'], schedule, seed});
    if (t.deal.hands[1].some(isJoker)) { g = t; break; }
  }
  assert.ok(g, 'no deal with a joker found');
  g = apply(g, {type: 'bid', seat: 1, bid: 0}).state;
  g = apply(g, {type: 'bid', seat: 0, bid: 0}).state;
  const joker = g.deal.hands[1].find(isJoker);
  assert.match(apply(g, {type: 'play', seat: 1, card: joker}).error, /call a suit/);
  const r = apply(g, {type: 'play', seat: 1, card: joker, called: 'D'});
  assert.equal(r.error, undefined);
  assert.equal(r.state.trick.plays[0].called, 'D');
});

test('what each player can see, including the Blind hand', () => {
  const g = createGame({players: ['A', 'B', 'C'], seed: 7});
  const v = viewFor(g, 1);
  assert.deepEqual(v.myCards, g.deal.hands[1]);
  assert.equal(v.othersCards, null);
  assert.equal('seed' in v, false);
  assert.equal(JSON.stringify(v).includes(g.deal.hands[0][0]), false);   // another player's card isn't leaked
  const b = createGame({players: ['A', 'B', 'C'], schedule: [{cards: 1, type: 'blind'}], seed: 7});
  const vb = viewFor(b, 1);
  assert.equal(vb.myCards, null);
  assert.equal(vb.othersCards[1], null);
  assert.deepEqual(vb.othersCards[0], b.deal.hands[0]);
  assert.equal(JSON.stringify(vb).includes(b.deal.hands[1][0]), false);  // your own Blind card isn't leaked
});

test('the Blind hand is played by position', () => {
  let g = createGame({players: ['A', 'B'], schedule: [{cards: 1, type: 'blind'}], seed: 3});
  g = apply(g, {type: 'bid', seat: 1, bid: 0}).state;
  const ok = [0, 1].find(b => !apply(g, {type: 'bid', seat: 0, bid: b}).error);
  g = apply(g, {type: 'bid', seat: 0, bid: ok}).state;
  assert.equal(viewFor(g, 1).legal, null);
  const r = apply(g, {type: 'play', seat: 1, index: 0});
  assert.equal(r.error, undefined);
  assert.equal(r.state.deal.hands[1].length, 0);
});

test('full random games for 2 to 7 players follow every rule to the end', () => {
  for (let n = 2; n <= 7; n++) {
    for (let game = 0; game < 25; game++) {
      const seed = n * 1000 + game, pick = rng(seed + 99);
      let g = createGame({players: Array.from({length: n}, (_, i) => 'P' + i), seed});
      let jokerTurned = 0, steps = 0;
      while (g.phase !== 'gameOver') {
        assert.ok(steps++ < 5000, 'game did not finish');
        const s = g.schedule[g.hand], dealer = (g.firstDealer + g.hand) % n;
        if (g.phase === 'bid') {
          const ok = legalBids({bids: g.bids, seat: g.turn, dealer, cards: s.cards, hook: true});
          const r = apply(g, {type: 'bid', seat: g.turn, bid: ok[Math.floor(pick() * ok.length)]});
          assert.equal(r.error, undefined, r.error); g = r.state;
        } else if (g.phase === 'play') {
          const hand = g.deal.hands[g.turn];
          const legal = legalPlays(hand, g.trick.plays, g.deal.trump);
          for (const c of hand) if (!legal.includes(c)) assert.ok(apply(g, {type: 'play', seat: g.turn, card: c}).error, 'illegal play accepted');
          const card = legal[Math.floor(pick() * legal.length)];
          const r = apply(g, {type: 'play', seat: g.turn, card, called: 'S'});
          assert.equal(r.error, undefined, r.error); g = r.state;
        } else {
          const H = g.hands[g.hand];
          assert.equal(H.tricks.reduce((a, b) => a + b, 0), s.cards, 'tricks must add up to the cards dealt');
          assert.notEqual(H.bids.reduce((a, b) => a + b, 0), s.cards, 'hook rule broken');
          if (H.jokerNT) jokerTurned++;
          g = apply(g, {type: 'nextHand'}).state;
        }
      }
      assert.equal(g.hands.filter(Boolean).length, DEFAULT_SCHEDULE.length);
      const rec = toScorerGame(g, {id: 'x'});
      assert.equal(rec.hands.every(H => H.done && H.bids.length === n), true);
    }
  }
});
