// Captures the online table screens for the "How to host" video.
// The real page (play/index.html) runs with a stand-in for the game server: each shot gets one snapshot,
// built with the shared rules engine from a scripted game, so every screen is what players really see.
// Needs the repo served on http://localhost:8123 (python3 -m http.server 8123 from the repo root).
const {chromium} = require('playwright');
const fs = require('fs');
const path = require('path');
const BASE = 'http://localhost:8123';
const OUT = path.join(__dirname, 'shots-host');
fs.mkdirSync(OUT, {recursive: true});

const NAMES = ['Sam', 'Priya', 'Marcus', 'Jo'];
const CODE = 'KRPK';
const FIRST_DEALER = 1;

(async () => {
  const R = await import('../../lib/rules.js');
  const n = NAMES.length;

  // Play scripted games until one has every moment the video needs.
  function* run(seed) {
    let st = R.createGame({players: NAMES, firstDealer: FIRST_DEALER, seed});
    const rnd = R.rng(seed + 99);
    yield st;
    while (st.phase !== 'gameOver') {
      let act;
      // Sensible players, so the scores look like a real game: bid your strong cards, then play
      // high while you still need tricks and low once you have enough.
      const strength = c => R.isJoker(c) ? 100 : (st.deal.trump && R.suitOf(c) === st.deal.trump ? 50 : 0) + R.rankOf(c);
      if (st.phase === 'bid') {
        const s = st.schedule[st.hand], dealer = R.dealerFor(st.firstDealer, st.hand, n);
        const ok = R.legalBids({bids: st.bids, seat: st.turn, dealer, cards: s.cards, hook: true});
        const guess = st.deal.hands[st.turn].filter(c => strength(c) >= (st.deal.trump ? 55 : 13)).length;
        const bid = ok.reduce((a, b) => Math.abs(b - guess) < Math.abs(a - guess) || (Math.abs(b - guess) === Math.abs(a - guess) && rnd() < .5) ? b : a);
        act = {type: 'bid', seat: st.turn, bid};
      } else if (st.phase === 'play') {
        const legal = R.legalPlays(st.deal.hands[st.turn], st.trick.plays, st.deal.trump).sort((a, b) => strength(a) - strength(b));
        const need = st.bids[st.turn] > st.tricks[st.turn];
        const card = need ? legal[legal.length - 1] : legal[0];
        act = {type: 'play', seat: st.turn, card};
        if (!st.trick.plays.length && R.isJoker(card) && !st.deal.trump) act.called = 'H';
      } else act = {type: 'nextHand'};
      const r = R.apply(st, act);
      if (r.error) throw new Error(r.error);
      st = r.state;
      yield st;
    }
  }
  const want = {
    first: st => st.hand === 0 && st.phase === 'bid' && st.bids.every(b => b == null),
    bid: st => st.hand === 4 && st.deal.trump && st.phase === 'bid' && st.turn === 0 && st.bids.filter(b => b != null).length >= 2,
    follow: st => st.phase === 'play' && st.turn === 0 && st.deal.trump && st.trick.plays.length >= 2 && st.deal.hands[0].length >= 5 &&
      (() => { const l = R.legalPlays(st.deal.hands[0], st.trick.plays, st.deal.trump); return l.length >= 2 && l.length <= st.deal.hands[0].length - 2; })(),
    joker: st => st.phase === 'play' && !st.deal.trump && !st.trick.plays.length && st.deal.hands[st.turn].length >= 5 && st.deal.hands[st.turn].some(R.isJoker),
    results: st => st.phase === 'handDone' && st.hand === 5,
    over: st => st.phase === 'gameOver' && (() => { const t = st.players.map((_, p) => st.hands.reduce((x, H) => x + R.handPoints(H.bids[p], H.tricks[p], st.rules), 0)); return Math.max(...t) >= 40 && Math.min(...t) > 0; })(),
  };
  let found = null;
  for (let seed = 1; seed < 5000 && !found; seed++) {
    const got = {};
    for (const st of run(seed)) for (const [k, f] of Object.entries(want)) if (!got[k] && f(st)) got[k] = structuredClone(st);
    if (Object.keys(want).every(k => got[k])) found = got, console.log('seed', seed);
  }
  if (!found) throw new Error('No scripted game had every moment.');

  const now = Date.now(), startedAt = now - 50 * 60e3;
  const players = (online = NAMES.map(() => true)) => NAMES.map((name, i) => ({name, online: online[i]}));
  function snap(st, seat, extra = {}) {
    const over = st.phase === 'gameOver';
    return {
      t: 'state',
      room: {code: CODE, phase: over ? 'over' : 'playing', you: seat, isHost: seat === 0, firstDealer: FIRST_DEALER,
        nextHandAt: st.phase === 'handDone' ? now + 9000 : null, startedAt, now, players: players(), ...extra},
      view: R.viewFor(st, seat),
      record: over ? R.toScorerGame(st, {id: `online-${CODE}-${startedAt}`, startedAt, finishedAt: now}) : null,
    };
  }
  const lobby = (names, firstDealer = 0) => ({t: 'state', view: null, record: null,
    room: {code: CODE, phase: 'lobby', you: 0, isHost: true, firstDealer, nextHandAt: null, startedAt: null, now,
      players: names.map(name => ({name, online: true}))}});

  const browser = await chromium.launch();
  const boxes = {};
  // mode: 'start' (no game), 'join' (a guest opening the link), or a snapshot to show.
  async function shot(name, {state, seatName = 'Sam', join, drop, before, box = {}, wait = 250}) {
    const ctx = await browser.newContext({viewport: {width: 390, height: 844}, deviceScaleFactor: 2});
    await ctx.addInitScript(({state, seatName, join, drop, code}) => {
      localStorage.setItem('ohhell-online:v1', JSON.stringify(state ? {name: seatName, seats: {[code]: {token: 'video-token-0123456789', name: seatName, at: Date.now()}}} : {name: ''}));
      let made = 0;
      window.WebSocket = class {
        constructor() {
          this.readyState = 0; const first = made++ === 0;
          if (!first) return;   // after a drop, the page keeps trying: stay "reconnecting"
          setTimeout(() => { this.readyState = 1; this.onopen && this.onopen();
            setTimeout(() => { this.onmessage && this.onmessage({data: JSON.stringify(state)});
              if (drop) setTimeout(() => { this.readyState = 3; this.onclose && this.onclose(); }, 60); }, 20); }, 20);
        }
        send() {} close() {}
      };
      if (join) window.fetch = async () => new Response(JSON.stringify(join), {status: 200, headers: {'Content-Type': 'application/json'}});
    }, {state, seatName, join, drop, code: CODE});
    const p = await ctx.newPage();
    await p.goto(state || join ? `${BASE}/play/?g=${CODE}` : `${BASE}/play/`);
    await p.evaluate(() => document.fonts.ready);
    await p.waitForTimeout(200);
    if (before) await before(p);
    await p.waitForTimeout(wait);
    await p.screenshot({path: path.join(OUT, name + '.png')});
    boxes[name] = {};
    for (const [k, sel] of Object.entries(box)) { const b = await p.locator(sel).first().boundingBox(); if (b) boxes[name][k] = b; }
    await ctx.close();
  }

  await shot('start', {before: async p => { await p.fill('#name', 'Sam'); await p.evaluate(() => document.activeElement.blur()); },
    box: {create: '[data-a=create]', online: '#name'}});
  await shot('lobby1', {state: lobby(['Sam']), box: {code: '.bigcode', share: '[data-a=share]'}});
  await shot('join', {join: {exists: true, code: CODE, phase: 'lobby', players: ['Sam', 'Marcus'], full: false},
    before: async p => { await p.fill('#name', 'Priya'); await p.evaluate(() => document.activeElement.blur()); },
    box: {sit: 'button[type=submit]'}});
  await shot('lobbyA', {state: lobby(['Sam', 'Marcus', 'Priya', 'Jo']), box: {down: '[data-a=move][data-v="1"][data-d="1"]'}});
  await shot('lobbyB', {state: lobby(['Sam', 'Priya', 'Marcus', 'Jo']), box: {dealer: '[data-a=dealer][data-v="1"]'}});
  await shot('lobbyC', {state: lobby(['Sam', 'Priya', 'Marcus', 'Jo'], 1), box: {deal: '[data-a=start]', seats: '.panel:nth-of-type(2)'}});
  await shot('first', {state: snap(found.first, 0), box: {hand: '.hand', dock: '#dock'}});
  await shot('bid', {state: snap(found.bid, 0), box: {bid: '.bids button:not(:disabled)', dock: '#dock'}});
  await shot('follow', {state: snap(found.follow, 0), box: {hand: '.hand', card: '.hand button.pc:not(.dim)', trick: '.trick'}});
  await shot('follow-sel', {state: snap(found.follow, 0), before: async p => { await p.click('.hand button.pc:not(.dim)'); },
    box: {play: '[data-a=play]'}});
  const js = found.joker.turn;
  await shot('joker', {state: snap(found.joker, js), seatName: NAMES[js], before: async p => { await p.click('.hand button.jk'); },
    box: {suits: '.suits4', joker: '.hand button.jk'}});
  await shot('drop', {state: snap(found.follow, 0), drop: true, wait: 600, box: {conn: '.conn'}});
  await shot('results', {state: snap(found.results, 0), box: {res: '.results', next: '[data-a=next]'}});
  await shot('over', {state: snap(found.over, 0), box: {card: 'a.btn-ghost', again: '[data-a=again]'}});

  fs.writeFileSync(path.join(__dirname, 'boxes-host.json'), JSON.stringify(boxes, null, 1));
  console.log('joker seat', NAMES[js], JSON.stringify(Object.fromEntries(Object.entries(boxes).map(([k, v]) => [k, Object.keys(v)]))));
  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
