// Plays real games against a running game server with robot players.
// Local:  npx wrangler dev --port 8787   then   node test/play.test.js
// Live:   BASE=https://oh-hell-online.<you>.workers.dev node test/play.test.js
import assert from 'node:assert/strict';
import {legalBids, rng, dealerFor} from '../../lib/rules.js';

const BASE = process.env.BASE || 'http://localhost:8787';
const WS = BASE.replace(/^http/, 'ws');
const token = () => [...crypto.getRandomValues(new Uint8Array(18))].map(b => b.toString(16).padStart(2, '0')).join('');
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function newGame() {
  const r = await fetch(`${BASE}/api/games`, {method: 'POST'});
  assert.equal(r.status, 200);
  return (await r.json()).code;
}

const refusedNext = new Set();   // games where a non-dealer's Deal now was refused
class Bot {
  constructor(code, name, opts = {}) {
    Object.assign(this, {code, name, token: opts.token || token(), state: null, errors: [], removed: false, acted: new Set(), auto: opts.auto !== false, pick: rng(opts.seed || 1)});
    this.seenOwnBlindCard = false;
  }
  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(`${WS}/api/games/${this.code}/ws?token=${this.token}`);
      this.ws.onopen = () => { this.send({t: 'join', name: this.name}); resolve(); };
      this.ws.onerror = e => reject(new Error('socket error'));
      this.ws.onmessage = ev => this.onMessage(JSON.parse(ev.data));
    });
  }
  send(m) { this.ws.send(JSON.stringify(m)); }
  close() { this.ws.close(); }
  onMessage(m) {
    if (m.t === 'error') { if (/next dealer deals/.test(m.msg)) refusedNext.add(this.code); else this.errors.push(m.msg); return; }
    if (m.t === 'removed') { this.removed = true; return; }
    if (m.t !== 'state') return;
    this.state = m;
    const v = m.view, seat = m.room.you;
    if (!v) return;
    assert.equal('seed' in v, false, 'seed leaked');
    if (v.schedule[v.hand].type === 'blind' && (v.phase === 'bid' || v.phase === 'play')) {
      assert.equal(v.myCards, null, 'own Blind card shown');
      assert.equal(v.othersCards[seat], null, 'own Blind card shown in others');
      assert.equal(v.legal, null, 'legal list shown in Blind hand');
    } else if (v.schedule[v.hand].type !== 'blind' && v.othersCards) assert.fail('others’ cards shown outside the Blind hand');
    if (!this.auto) return;
    const key = `${m.room.startedAt}:${v.hand}:${v.phase}:${v.trick.plays.length}:${v.bids.join(',')}:${v.tricks.join(',')}`;
    if (v.turn === seat && !this.acted.has(key)) {
      this.acted.add(key);
      const cards = v.schedule[v.hand].cards;
      if (v.phase === 'bid') {
        const ok = legalBids({bids: v.bids, seat, dealer: v.dealer, cards, hook: v.rules.hook});
        this.send({t: 'bid', bid: ok[Math.floor(this.pick() * ok.length)]});
      } else if (v.phase === 'play') {
        if (v.legal) {
          const card = v.legal[Math.floor(this.pick() * v.legal.length)];
          this.send({t: 'play', card, called: v.trick.plays.length === 0 && card[0] === 'X' && !v.trump ? 'H' : undefined});
        } else this.send({t: 'play', index: 0});
      }
    }
    if (v.phase === 'handDone' && !this.acted.has(key)) {
      // Only the next dealer may skip the countdown (anyone after the last hand). On the first hand,
      // this hand's dealer tries too and must be refused.
      const n = v.players.length, last = v.hand === v.schedule.length - 1, nd = dealerFor(v.firstDealer, v.hand + 1, n);
      if (last ? seat === 0 : seat === nd) { this.acted.add(key); setTimeout(() => this.send({t: 'next'}), v.hand === 0 ? 400 : 0); }
      else if (v.hand === 0 && seat === v.dealer) { this.acted.add(key); this.send({t: 'next'}); }
    }
  }
}

async function until(fn, label, ms = 60000) {
  const end = Date.now() + ms;
  while (!fn()) { if (Date.now() > end) throw new Error('Timed out waiting for: ' + label); await sleep(20); }
}

async function fullGame(names, label) {
  const code = await newGame();
  const bots = names.map((n, i) => new Bot(code, n, {seed: i + 7}));
  for (const b of bots) { await b.connect(); await sleep(40); }
  await until(() => bots.every(b => b.state && b.state.room.players.length === names.length), 'everyone joined');
  assert.equal(bots[0].state.room.isHost, true);
  bots[0].send({t: 'dealer', seat: 1});
  await until(() => bots.every(b => b.state.room.firstDealer === 1), 'dealer chosen');
  bots[0].send({t: 'start'});
  // drop one player mid-game and bring them back
  await until(() => bots[0].state.view && bots[0].state.view.hand >= 2, 'hand 3', 60000);
  const leaver = bots[bots.length - 1];
  leaver.close();
  await until(() => bots[0].state.room.players[bots.length - 1].online === false, 'player shown offline');
  const back = new Bot(code, leaver.name, {token: leaver.token, seed: 99});
  bots[bots.length - 1] = back;
  await back.connect();
  await until(() => back.state && back.state.room.you === bots.length - 1, 'rejoined same seat');
  await until(() => bots.every(b => b.state.room.phase === 'over'), 'game over', 240000);
  const rec = bots[0].state.record;
  assert.equal(rec.hands.length, 17);
  rec.hands.forEach((H, h) => {
    assert.equal(H.tricks.reduce((a, b) => a + b, 0), rec.schedule[h].cards, `hand ${h + 1} tricks add up`);
    assert.notEqual(H.bids.reduce((a, b) => a + b, 0), rec.schedule[h].cards, `hand ${h + 1} hook rule`);
  });
  for (const b of bots) assert.deepEqual(b.errors, [], `${b.name} got errors: ${b.errors}`);
  assert.ok(refusedNext.has(code), 'a player who isn’t the next dealer was refused Deal now');
  console.log(`ok  ${label}: ${names.length} players, 17 hands, ${rec.hands.filter(h => h.jokerNT).length} joker turn-ups, rejoin worked, code ${code}`);
  bots.forEach(b => b.close());
}

async function rulesAtTheDoor() {
  const code = await newGame();
  const host = new Bot(code, 'Chris', {auto: false});
  await host.connect();
  const others = [];
  for (const n of ['Mark', 'Brody', 'Anil', 'Hillary', 'Linda', 'Libby']) { const b = new Bot(code, n, {auto: false}); await b.connect(); others.push(b); }
  await until(() => host.state && host.state.room.players.length === 7, 'seven joined');
  const eighth = new Bot(code, 'Eighth', {auto: false}); await eighth.connect();
  await until(() => eighth.errors.length, '8th refused');
  assert.match(eighth.errors[0], /at most 7 players/);
  const codeName = new Bot(code, code.toLowerCase(), {auto: false}); await codeName.connect();
  await until(() => codeName.errors.length, 'game code as a name refused');
  assert.match(codeName.errors[0], /is the game code/);
  codeName.close();
  const dup = new Bot(code, 'mark', {auto: false}); await dup.connect();
  await until(() => dup.errors.length, 'duplicate name refused');
  assert.match(dup.errors[0], /already Mark\. Add a last initial/);
  others[0].send({t: 'start'});
  await until(() => others[0].errors.length, 'non-host start refused');
  assert.match(others[0].errors[0], /Only the host/);
  host.send({t: 'remove', seat: 6});
  await until(() => host.state.room.players.length === 6, 'removed');
  host.send({t: 'move', from: 1, to: 3});
  await until(() => host.state.room.players[3].name === 'Mark', 'moved');
  host.send({t: 'move', from: 0, to: 2});
  await until(() => host.errors.length, 'host seat move refused');
  assert.match(host.errors[0], /keeps the first seat/);
  host.errors.length = 0;
  // a seated player can't rename themselves to someone else's name
  const anil = others[2];
  anil.send({t: 'join', name: 'linda'});
  await until(() => anil.errors.length, 'rename onto a taken name refused');
  assert.match(anil.errors[0], /already Linda/);
  anil.errors.length = 0;
  // in the lobby, an offline seat is NOT handed to someone else with the same name
  const brody = others[1]; brody.close();
  await until(() => host.state.room.players.find(p => p.name === 'Brody').online === false, 'Brody offline');
  const otherBrody = new Bot(code, 'BRODY', {auto: false}); await otherBrody.connect();
  await until(() => otherBrody.errors.length, 'same name refused in the lobby');
  assert.match(otherBrody.errors[0], /already Brody\. Add a last initial/);
  assert.equal(host.state.room.players.length, 6);
  host.send({t: 'start'});
  await until(() => host.state.view, 'started');
  // once the game is on, a new phone takes back the offline seat by name
  const brodyNew = new Bot(code, 'Brody', {auto: false}); await brodyNew.connect();
  await until(() => brodyNew.state && brodyNew.state.room.you >= 0, 'Brody took the seat back');
  assert.equal(host.state.room.players.length, 6);
  // but not while that player is still connected
  const brodyThird = new Bot(code, 'Brody', {auto: false}); await brodyThird.connect();
  await until(() => brodyThird.errors.length, 'online seat not taken');
  assert.match(brodyThird.errors[0], /already playing on another phone/);
  const notYou = [host, ...others.slice(2, 5), brodyNew].find(b => b.state.room.you >= 0 && b.state.view && b.state.view.turn !== b.state.room.you);
  notYou.send({t: 'bid', bid: 0});
  await until(() => notYou.errors.length, 'out of turn refused');
  assert.match(notYou.errors.at(-1), /your turn/);
  const late = new Bot(code, 'Latecomer', {auto: false}); await late.connect();
  await until(() => late.errors.length, 'late join refused');
  assert.match(late.errors[0], /already started/);
  console.log('ok  lobby rules: 7-player limit, duplicate names (lobby and renames), host-only controls, remove, reorder, seat takeover only after the deal, turn order, late joiners');
  [host, ...others, eighth, dup, otherBrody, brodyNew, brodyThird, late].forEach(b => { try { b.close(); } catch (e) {} });
  const none = await fetch(`${BASE}/api/games/ZZZZ`);
  assert.equal(none.status, 404);
}

try {
  await rulesAtTheDoor();
  await fullGame(['Chris', 'Mark', 'Brody', 'Anil'], 'remote foursome');
  await fullGame(['A', 'B'], 'two players');
  await fullGame(['A', 'B', 'C', 'D', 'E', 'F', 'G'], 'full table');
  console.log('all passed');
  process.exit(0);
} catch (e) {
  console.error('FAILED:', e.message);
  process.exit(1);
}
