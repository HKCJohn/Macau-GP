'use strict';
// How much CPU does one room cost? This decides whether a small free
// instance can host a race or not.
const { buildSim } = require('../lib/sim');
const { Room } = require('../lib/room');

const sim = buildSim(process.env.GAME_ROOT || 'D:/桌面/Macau-GP-main');
const room = new Room(sim, 'bench', { lapTotal: 3 });

// a couple of human players so the full 18 car grid is running
const fake = { sendJSON() {}, send() {}, closed: false, on() {}, readyState: 1 };
room.addPlayer(fake, 'A', 31);
room.addPlayer(fake, 'B', 911);

const SECONDS = Number(process.env.SECS || 20);
const H = 1 / 120;
const steps = Math.round(SECONDS / H);

const t0 = process.hrtime.bigint();
for (let i = 0; i < steps; i++) room.update();
const t1 = process.hrtime.bigint();

const simSeconds = steps * H;
const wall = Number(t1 - t0) / 1e9;
const perStep = wall / steps;

console.log('room with ' + (room.players.size + room.bots.length) + ' cars');
console.log('  simulated  : ' + simSeconds.toFixed(1) + ' s of race');
console.log('  wall time  : ' + wall.toFixed(3) + ' s');
console.log('  per step   : ' + (perStep * 1e6).toFixed(1) + ' us');
console.log('  per room   : ' + (perStep * 120 * 100).toFixed(1) + ' % of one core (at 120 Hz)');
console.log('  real-time factor: ' + (simSeconds / wall).toFixed(1) + 'x');
