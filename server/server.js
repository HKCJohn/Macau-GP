'use strict';
// Macau GP - multiplayer server.
//
// Serves the game over HTTP and runs authoritative races over WebSocket.
// Zero npm dependencies: only Node's own modules are used.
//
//   node server.js
//
// Then open http://localhost:8080 in two browser windows, put the same room
// code in both, and the cars see each other.

const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

globalThis.__DBG=(...a)=>console.log('DBG',...a);
const { buildSim } = require('./lib/sim');
const { accept } = require('./lib/ws');
const { Room, PHYS_STEP, BROADCAST_EVERY } = require('./lib/room');

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '0.0.0.0';
const GAME_ROOT = path.resolve(process.env.GAME_ROOT || path.join(__dirname, '..'));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
  '.webp': 'image/webp',
};

console.log('loading game bundle from', GAME_ROOT);
const sim = buildSim(GAME_ROOT);
console.log('  bundle:', sim.bundle, '| track points:', sim.tables.path.length);

// --- rooms ------------------------------------------------------------------
const rooms = new Map();

function getRoom(code) {
  const key = String(code || 'main').trim().toLowerCase().slice(0, 16) || 'main';
  let room = rooms.get(key);
  if (!room) {
    room = new Room(sim, key, { lapTotal: Number(process.env.LAPS || 3) });
    rooms.set(key, room);
    console.log('room opened:', key);
  }
  return room;
}

function dropEmptyRooms() {
  for (const [code, room] of rooms) {
    if (room.playerCount === 0) {
      rooms.delete(code);
      console.log('room closed:', code);
    }
  }
}

// --- the authoritative loop --------------------------------------------------
// Physics runs at a fixed 120 Hz; snapshots go out at 20 Hz.
let accumulator = 0;
let last = process.hrtime.bigint();

setInterval(() => {
  const now = process.hrtime.bigint();
  let dt = Number(now - last) / 1e9;
  last = now;
  if (dt > 0.25) dt = 0.25;      // do not try to catch up after a stall
  accumulator += dt;
  let steps = 0;
  while (accumulator >= PHYS_STEP && steps < 12) {
    for (const room of rooms.values()) room.update();
    accumulator -= PHYS_STEP;
    steps++;
  }
  if (steps >= 12) accumulator = 0;

  for (const room of rooms.values()) {
    if (room.tick % BROADCAST_EVERY !== 0) continue;
    const frame = JSON.stringify(room.snapshot());
    for (const p of room.players.values()) {
      if (p.ws && !p.ws.closed) p.ws.send(frame);
    }
  }
}, 1000 / 120);

// --- http -------------------------------------------------------------------
function serveFile(res, filePath) {
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === '/') pathname = '/index.html';
  // the multiplayer front page
  if (pathname === '/multiplayer.html') {
    serveFile(res, path.join(__dirname, 'public', 'multiplayer.html'));
    return;
  }
  const target = path.join(GAME_ROOT, pathname.replace(/^\/+/, ''));
  if (!target.startsWith(GAME_ROOT)) {
    res.writeHead(403); res.end('forbidden'); return;
  }
  serveFile(res, target);
});

server.on('upgrade', (req, socket) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname !== '/ws') { socket.destroy(); return; }
  const ws = accept(req, socket);
  if (!ws) return;

  const roomCode = url.searchParams.get('room') || 'main';
  const name = url.searchParams.get('name') || '';
  const car = url.searchParams.get('car') || '';
  const room = getRoom(roomCode);
  const player = room.addPlayer(ws, name, car);

  ws.sendJSON({
    t: 'w', id: player.id, room: room.code, lapTotal: room.lapTotal,
    bundle: sim.bundle, players: room.playerCount,
  });
  console.log(`+ ${player.name} joined ${room.code} (${room.playerCount} online)`);

  ws.on('message', (text) => {
    let msg;
    try { msg = JSON.parse(text); } catch (e) { return; }
    if (!msg || typeof msg !== 'object') return;
    if (msg.t === 'i') room.applyInput(player.id, msg);
    else if (msg.t === 'r') room.respawn(player);
    else if (msg.t === 'p') { try { ws.send(JSON.stringify({ t: 'pong', ts: Date.now() })); } catch (e) { /* closed */ } }
  });

  ws.on('close', () => {
    room.removePlayer(player.id);
    console.log(`- ${player.name} left ${room.code}`);
    dropEmptyRooms();
  });
});

server.listen(PORT, HOST, () => {
  console.log('');
  console.log('  Macau GP multiplayer server');
  console.log('  game    : http://localhost:' + PORT + '/');
  console.log('  lobby   : http://localhost:' + PORT + '/multiplayer.html');
  console.log('  ws      : ws://localhost:' + PORT + '/ws');
  console.log('');
});

process.on('SIGINT', () => { console.log('\nbye'); process.exit(0); });
