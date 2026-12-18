'use strict';
// Macau GP - multiplayer server.
//
// Serves the game over HTTP and runs authoritative races over WebSocket.
// Zero npm dependencies: only Node's own modules are used.
//
//   node server.js
//
// Then open http://localhost:8080/multiplayer.html, put the same room code
// in two browser windows, and the cars see each other.
//
// Environment:
//   PORT       listen port              (default 8080)
//   HOST       listen address           (default 0.0.0.0)
//   GAME_ROOT  the game files           (default the parent directory)
//   LAPS       laps per race            (default 3)
//   PUBLIC_URL the public address, shown in the log

const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const { buildSim } = require('./lib/sim');
const { accept } = require('./lib/ws');
const { Room, PHYS_STEP, BROADCAST_EVERY } = require('./lib/room');

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '0.0.0.0';
const GAME_ROOT = path.resolve(process.env.GAME_ROOT || path.join(__dirname, '..'));
const LAPS = Number(process.env.LAPS || 3);
const PUBLIC_URL = process.env.PUBLIC_URL || '';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.bin': 'application/octet-stream',
};

// The assets are content addressed, so they can be cached for good. The
// page itself must not be, or a released build would never be picked up.
const IMMUTABLE = /-[0-9a-f]{12}\.(js|json|png|jpg|webp|woff2)$/;

console.log('loading game bundle from', GAME_ROOT);
let sim;
try {
  sim = buildSim(GAME_ROOT);
} catch (err) {
  console.error('could not load the game from', GAME_ROOT);
  console.error('  ' + err.message);
  console.error('  set GAME_ROOT to the directory that holds index.html');
  process.exit(1);
}
console.log('  bundle:', sim.bundle, '| track points:', sim.tables.path.length);

// --- rooms ------------------------------------------------------------------
const rooms = new Map();

function getRoom(code) {
  const key = String(code || 'main').trim().toLowerCase().slice(0, 16) || 'main';
  let room = rooms.get(key);
  if (!room) {
    room = new Room(sim, key, { lapTotal: LAPS });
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

function roomSummary() {
  const out = [];
  for (const [code, room] of rooms) {
    out.push({
      room: code,
      players: room.playerCount,
      cars: room.players.size + room.bots.length,
      laps: room.lapTotal,
    });
  }
  return out;
}

// --- the authoritative loop --------------------------------------------------
// Physics runs at a fixed 120 Hz; snapshots go out at 20 Hz.
let accumulator = 0;
let last = process.hrtime.bigint();
let idleTicks = 0;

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

  // an idle server should cost almost nothing
  if (rooms.size === 0) {
    idleTicks++;
    if (idleTicks % 1200 === 0) {
      console.log('idle: no rooms open, waiting for players');
    }
  } else {
    idleTicks = 0;
  }
}, 1000 / 120);

// --- http -------------------------------------------------------------------
function sendJson(res, code, body) {
  const data = JSON.stringify(body);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data),
    'Cache-Control': 'no-store',
  });
  res.end(data);
}

function serveFile(res, filePath) {
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': data.length,
      'Cache-Control': IMMUTABLE.test(path.basename(filePath))
        ? 'public, max-age=31536000, immutable'
        : 'no-cache',
    });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  let pathname = decodeURIComponent(url.pathname);

  if (pathname === '/health' || pathname === '/api/health') {
    sendJson(res, 200, { ok: true, rooms: rooms.size, uptime: Math.round(process.uptime()) });
    return;
  }
  if (pathname === '/api/rooms') {
    sendJson(res, 200, { rooms: roomSummary() });
    return;
  }
  // The landing page is the multiplayer lobby: the link you share with
  // friends. The game itself lives at /index.html.
  if (pathname === '/') {
    serveFile(res, path.join(__dirname, 'public', 'multiplayer.html'));
    return;
  }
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
  const shown = PUBLIC_URL || (HOST === '0.0.0.0' ? 'localhost' : HOST);
  console.log('');
  console.log('  Macau GP multiplayer server');
  console.log('  lobby   : http://' + shown + ':' + PORT + '/multiplayer.html');
  console.log('  game    : http://' + shown + ':' + PORT + '/');
  console.log('  ws      : ws://' + shown + ':' + PORT + '/ws');
  console.log('  rooms   : http://' + shown + ':' + PORT + '/api/rooms');
  console.log('');
});

function shutdown(signal) {
  console.log('\n' + signal + ' received, closing');
  for (const room of rooms.values()) {
    for (const p of room.players.values()) {
      if (p.ws && !p.ws.closed) p.ws.sendJSON({ t: 'x', reason: 'server closing' });
    }
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('uncaughtException', (err) => {
  console.error('uncaught:', err && err.stack ? err.stack : err);
});
