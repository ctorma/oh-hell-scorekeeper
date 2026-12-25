// Oh Hell game server.
//
// POST /api/games                 → {code}       start a new game room (4-letter code)
// GET  /api/games/:code           → room summary (does it exist, who's in it)
// GET  /api/games/:code/ws?token= → WebSocket for one player
//
// Each room is a Durable Object that holds the full game (all cards and the shuffle seed) and sends
// each player only viewFor(game, seat). Players have no accounts: a random token, kept on their
// phone, is their seat. The same token rejoins the same seat after a dropped connection.
import {DurableObject} from 'cloudflare:workers';
import {createGame, apply, viewFor, toScorerGame, dealerFor} from '../../lib/rules.js';

const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ';   // no I, L or O, so codes read clearly aloud
const MAX_PLAYERS = 7;                          // 7 x 7 cards + 1 turned up = 50 of 54
const NEXT_HAND_MS = 12000;                     // results stay up this long, then the next hand deals
const ROOM_TTL_MS = 3 * 24 * 3600 * 1000;       // a room is deleted after 3 days without activity

const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), {status, headers: {'Content-Type': 'application/json', ...headers}});

function randomCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(4));
  return [...bytes].map(b => CODE_CHARS[b % CODE_CHARS.length]).join('');
}
const cleanName = s => String(s || '').replace(/[\u0000-\u001F\u007F]/g, '').replace(/\s+/g, ' ').trim().slice(0, 16);

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const origin = req.headers.get('Origin') || '';
    const allowed = (env.ALLOWED_ORIGINS || '').split(',');
    const okOrigin = !origin || allowed.includes(origin);
    const cors = origin && okOrigin ? {'Access-Control-Allow-Origin': origin, 'Vary': 'Origin', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type'} : {};
    if (req.method === 'OPTIONS') return new Response(null, {status: 204, headers: cors});
    if (!okOrigin) return json({error: 'Games can only be played from the Oh Hell app.'}, 403);

    if (url.pathname === '/api/games' && req.method === 'POST') {
      for (let i = 0; i < 10; i++) {
        const code = randomCode();
        const room = env.ROOMS.get(env.ROOMS.idFromName(code));
        if ((await room.claim(code)).ok) return json({code}, 200, cors);
      }
      return json({error: 'Couldn’t start a game. Try again.'}, 503, cors);
    }
    const m = url.pathname.match(/^\/api\/games\/([A-Za-z]{4})(\/ws)?$/);
    if (m) {
      const room = env.ROOMS.get(env.ROOMS.idFromName(m[1].toUpperCase()));
      if (m[2]) {
        if (req.headers.get('Upgrade') !== 'websocket') return json({error: 'Expected a WebSocket.'}, 426, cors);
        return room.fetch(req);
      }
      const info = await room.info();
      return json(info, info.exists ? 200 : 404, cors);
    }
    if (url.pathname === '/') return new Response('Oh Hell game server. Play at https://ohhellscore.app', {headers: {'Content-Type': 'text/plain'}});
    return json({error: 'Not found'}, 404, cors);
  },
};

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.room = null;
    ctx.blockConcurrencyWhile(async () => { this.room = (await ctx.storage.get('room')) || null; });
  }

  /* ---------- storage and timers ---------- */
  async save() {
    this.room.touched = Date.now();
    await this.ctx.storage.put('room', this.room);
    const times = [this.room.touched + ROOM_TTL_MS];
    if (this.room.nextHandAt) times.push(this.room.nextHandAt);
    await this.ctx.storage.setAlarm(Math.min(...times));
  }
  async alarm() {
    if (!this.room) return;
    const now = Date.now();
    if (now >= this.room.touched + ROOM_TTL_MS) {
      for (const ws of this.ctx.getWebSockets()) try { ws.close(1000, 'This game has ended.'); } catch (e) {}
      await this.ctx.storage.deleteAll();
      this.room = null;
      return;
    }
    if (this.room.nextHandAt && now >= this.room.nextHandAt) {
      this.nextHand();
      await this.save();
      this.broadcast();
    } else {
      await this.save();
    }
  }

  /* ---------- RPC from the front door ---------- */
  async claim(code) {
    if (this.room) return {ok: false};
    this.room = {code, created: Date.now(), phase: 'lobby', players: [], firstDealer: 0, game: null, startedAt: null, finishedAt: null, nextHandAt: null};
    await this.save();
    return {ok: true};
  }
  async info() {
    if (!this.room) return {exists: false};
    return {exists: true, code: this.room.code, phase: this.room.phase, players: this.room.players.map(p => p.name), full: this.room.players.length >= MAX_PLAYERS};
  }

  /* ---------- connections ---------- */
  async fetch(req) {
    if (!this.room) return json({error: 'There’s no game with that code.'}, 404);
    const token = new URL(req.url).searchParams.get('token') || '';
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return json({error: 'Bad player token.'}, 400);
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1], [token]);
    this.send(pair[1], token);
    this.broadcast();   // others see this player come online
    return new Response(null, {status: 101, webSocket: pair[0]});
  }
  async webSocketMessage(ws, raw) {
    const [token] = this.ctx.getTags(ws);
    let msg;
    try { msg = JSON.parse(raw); } catch (e) { return; }
    const error = this.handle(token, msg || {});
    if (error) { ws.send(JSON.stringify({t: 'error', msg: error})); return; }
    await this.save();
    this.broadcast();
  }
  async webSocketClose(ws) { try { ws.close(); } catch (e) {} this.broadcast(); }
  async webSocketError(ws) { this.broadcast(); }

  isOnline(token) {
    return this.ctx.getWebSockets(token).some(ws => ws.readyState === WebSocket.OPEN);
  }
  seatOf(token) { return this.room.players.findIndex(p => p.token === token); }

  /* ---------- what a player receives ---------- */
  snapshot(token) {
    const r = this.room, seat = this.seatOf(token);
    const out = {
      t: 'state',
      room: {
        code: r.code, phase: r.phase, you: seat, isHost: seat === 0, firstDealer: r.firstDealer,
        nextHandAt: r.nextHandAt, startedAt: r.startedAt, now: Date.now(),
        players: r.players.map(p => ({name: p.name, online: this.isOnline(p.token)})),
      },
      view: r.game && seat >= 0 ? viewFor(r.game, seat) : null,
      record: null,
    };
    if (r.phase === 'over' && r.game) {
      out.record = toScorerGame(r.game, {id: `online-${r.code}-${r.startedAt}`, startedAt: r.startedAt, finishedAt: r.finishedAt});
    }
    return out;
  }
  send(ws, token) { try { ws.send(JSON.stringify(this.snapshot(token))); } catch (e) {} }
  broadcast() {
    for (const ws of this.ctx.getWebSockets()) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      this.send(ws, this.ctx.getTags(ws)[0]);
    }
  }

  /* ---------- game flow ---------- */
  nextHand() {
    const r = this.room;
    r.nextHandAt = null;
    if (!r.game || r.game.phase !== 'handDone') return;
    r.game = apply(r.game, {type: 'nextHand'}).state;
    if (r.game.phase === 'gameOver') { r.phase = 'over'; r.finishedAt = Date.now(); }
  }

  // Returns an error message for the player, or nothing on success.
  handle(token, msg) {
    const r = this.room, seat = this.seatOf(token), isHost = seat === 0;
    switch (msg.t) {
      case 'join': {
        const name = cleanName(msg.name);
        if (!name) return 'Pick a name.';
        if (name.toUpperCase() === r.code) return `${r.code} is the game code, and you’re already in that game. Type your own name.`;
        const same = r.players.findIndex(p => p.name.toLowerCase() === name.toLowerCase());
        const taken = `Someone here is already ${same >= 0 ? r.players[same].name : name}. Add a last initial or use a nickname.`;
        if (seat >= 0) {
          if (r.phase === 'lobby') {
            if (same >= 0 && same !== seat) return taken;
            r.players[seat].name = name;
          }
          return;
        }
        if (same >= 0) {
          // In the lobby a name is never shared: a locked phone shows as offline, and its seat must
          // not go to someone else who happens to have the same name.
          if (r.phase === 'lobby') return taken;
          // Once the game is on, a player on a new phone (or after clearing the browser) takes back
          // their seat by typing the same name, but only while that seat is offline.
          if (this.isOnline(r.players[same].token)) return `${r.players[same].name} is already playing on another phone.`;
          r.players[same].token = token;
          return;
        }
        if (r.phase !== 'lobby') return 'This game has already started. Ask the host to start a new one.';
        if (r.players.length >= MAX_PLAYERS) return 'This game is full. Oh Hell takes at most 7 players.';
        r.players.push({token, name});
        return;
      }
      case 'move': {   // host reorders seats in the lobby
        if (!isHost || r.phase !== 'lobby') return 'Only the host can change the seats.';
        const {from, to} = msg;
        if (![from, to].every(i => Number.isInteger(i) && i >= 0 && i < r.players.length)) return 'That seat doesn’t exist.';
        if (from === 0 || to === 0) return 'The host keeps the first seat.';   // seat order is a circle, so this costs nothing
        const [p] = r.players.splice(from, 1); r.players.splice(to, 0, p);
        if (r.firstDealer >= r.players.length) r.firstDealer = 0;
        return;
      }
      case 'dealer': {
        if (!isHost || r.phase !== 'lobby') return 'Only the host can choose the dealer.';
        if (!Number.isInteger(msg.seat) || msg.seat < 0 || msg.seat >= r.players.length) return 'That seat doesn’t exist.';
        r.firstDealer = msg.seat;
        return;
      }
      case 'remove': {
        if (!isHost || r.phase !== 'lobby') return 'Only the host can remove players.';
        if (!Number.isInteger(msg.seat) || msg.seat <= 0 || msg.seat >= r.players.length) return 'That player can’t be removed.';
        const [gone] = r.players.splice(msg.seat, 1);
        for (const ws of this.ctx.getWebSockets(gone.token)) try { ws.send(JSON.stringify({t: 'removed'})); ws.close(1000, 'Removed by the host'); } catch (e) {}
        if (r.firstDealer >= r.players.length) r.firstDealer = 0;
        return;
      }
      case 'start': {
        if (!isHost) return 'Only the host can start the game.';
        if (r.phase !== 'lobby') return 'The game has already started.';
        if (r.players.length < 2) return 'Oh Hell needs at least 2 players.';
        const seed = crypto.getRandomValues(new Uint32Array(1))[0];
        r.game = createGame({players: r.players.map(p => p.name), firstDealer: r.firstDealer, seed});
        r.phase = 'playing'; r.startedAt = Date.now(); r.finishedAt = null; r.nextHandAt = null;
        return;
      }
      case 'bid':
      case 'play': {
        if (r.phase !== 'playing' || !r.game) return 'The game isn’t on.';
        if (seat < 0) return 'You’re not at this table.';
        const action = msg.t === 'bid'
          ? {type: 'bid', seat, bid: msg.bid}
          : {type: 'play', seat, card: msg.card, called: msg.called, index: msg.index};
        const res = apply(r.game, action);
        if (res.error) return res.error;
        r.game = res.state;
        if (r.game.phase === 'handDone') r.nextHandAt = Date.now() + NEXT_HAND_MS;
        return;
      }
      case 'next': {   // the next dealer can skip the wait between hands (anyone, after the last hand)
        if (r.phase !== 'playing' || !r.game || r.game.phase !== 'handDone') return 'The hand isn’t finished.';
        const g = r.game, last = g.hand === g.schedule.length - 1;
        if (!last && seat !== dealerFor(g.firstDealer, g.hand + 1, g.players.length)) return 'The next dealer deals the next hand.';
        this.nextHand();
        return;
      }
      case 'again': {  // back to the lobby with the same players, next dealer up
        if (!isHost || r.phase !== 'over') return 'Only the host can start another game.';
        r.firstDealer = (r.firstDealer + 1) % r.players.length;
        r.phase = 'lobby'; r.game = null; r.startedAt = null; r.finishedAt = null; r.nextHandAt = null;
        return;
      }
      default:
        return 'Unknown message.';
    }
  }
}
