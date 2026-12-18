'use strict';
// One race room. The server owns every car and simulates them with the same
// physics the client uses; clients only send their inputs and receive the
// authoritative state.

const { EventEmitter } = require('events');

const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
const PHYS_STEP = 1 / 120;     // simulation step
const BROADCAST_EVERY = 6;      // steps between snapshots -> 20 Hz
const GRID = 18;                // cars on the grid

class Room extends EventEmitter {
  constructor(sim, code, opts = {}) {
    super();
    this.sim = sim;
    this.code = code;
    this.lapTotal = opts.lapTotal || 3;
    this.players = new Map();   // id -> player
    this.nextId = 1;
    this.running = false;
    this.time = 0;              // race clock, seconds
    this.started = false;
    this.startDelay = 0;
    this.tick = 0;
    this.bots = [];
    this._buildBots();
  }

  get playerCount() { return this.players.size; }

  // --- grid ---------------------------------------------------------------
  _buildBots() {
    const roster = this.sim.tables.roster;
    const taken = new Set([...this.players.values()].map(p => p.number));
    const free = roster.filter(r => !taken.has(r.number));
    const need = Math.max(0, GRID - this.players.size);
    this.bots = [];
    for (let i = 0; i < need; i++) {
      const entry = free[i % free.length];
      this.bots.push({
        id: 'b' + i,
        spec: entry.spec,
        number: entry.number,
        z: -6 - i * 7,               // behind the line, staggered
        v: 0,
        x: ((i % 2) ? 0.5 : -0.5) * 0.55,
        s: 0,
      });
    }
  }

  addPlayer(ws, name, carNumber) {
    const id = this.nextId++;
    const roster = this.sim.tables.roster;
    const entry = roster.find(r => String(r.number) === String(carNumber)) || roster[0];
    const player = {
      id, ws, name: name || ('Driver ' + id),
      spec: entry.spec,
      number: entry.number,
      spec_: entry.spec,
      phys: null, d: 0, x: 0, heading: 0, v: 0, rack: 0,
      wheelAngle: 0, boosting: false, energy: 100,
      input: { steer: 0, gas: 0, brake: 0, handbrake: false, ers: false, back: false },
      lastInputAt: Date.now(),
      lap: 1, finished: false, finishTime: 0,
    };
    this.players.set(id, player);
    this._buildBots();
    this._spawn(player);
    this.emit('join', player);
    return player;
  }

  removePlayer(id) {
    const p = this.players.get(id);
    if (!p) return;
    this.players.delete(id);
    this._buildBots();
    this.emit('leave', p);
  }

  _spawn(player) {
    const st = this.sim.ctx.__state;
    const p = this.sim.ctx.newCar();
    player.phys = p;
    const idx = (player.id - 1) % GRID;
    player.d = 4 + Math.floor(idx / 2) * 7.5;
    player.x = (idx % 2) ? 0.34 : -0.34;
    player.heading = this.sim.ctx.angle(0);
    player.v = 0;
    player.lap = 1;
    player.finished = false;
    player.energy = p.energy;
  }

  respawn(player) {
    this._spawn(player);
  }

  applyInput(id, input) {
    const p = this.players.get(id);
    if (!p) return;
    const i = p.input;
    i.steer = clamp(Number(input.s) || 0, -1, 1);
    i.gas = clamp(Number(input.g) || 0, 0, 1);
    i.brake = clamp(Number(input.b) || 0, 0, 1);
    i.handbrake = !!input.hb;
    i.ers = !!input.ers;
    i.back = !!input.back;
    i.rv = !!input.rv;
    p.lastInputAt = Date.now();
  }

  // --- simulation ---------------------------------------------------------
  update() {
    const sim = this.sim;
    const st = sim.ctx.__state;
    const h = PHYS_STEP;
    this.time += h;
    this.tick++;

    // 1) human players, each with the full physics
    for (const player of this.players.values()) {
      if (!player.phys) continue;
      this._loadPlayer(player);
      const i = player.input;
      st.inputSteer = i.steer;
      st.inGas = i.gas;
      st.inBrake = i.brake;
      st.inBack = i.rv;
      st.inHandbrake = i.handbrake;
      st.inErs = i.ers;
      st.inUpshift = false;
      st.inDownshift = false;
      st.state = 'race';
      st.assist = true;
      st.solo = false;
      st.slipstream = this._slipstreamFor(player);
      st.recovery = 0;
      st.wall = 0;
      sim.ctx.moveCar(h);
      this._savePlayer(player);
      // lap counting
      const lap = Math.floor(player.d / sim.L) + 1;
      if (lap > player.lap) {
        player.lap = lap;
        if (player.lap > this.lapTotal && !player.finished) {
          player.finished = true;
          player.finishTime = this.time;
          this.emit('finish', player);
        } else {
          this.emit('lap', player);
        }
      }
    }

    // 2) the AI, driven down the racing line like the client does
    this._updateBots(h);

    // 3) player against player
    this._playerVsPlayer();

    // 4) drop players whose inputs stopped arriving
    const now = Date.now();
    for (const p of [...this.players.values()]) {
      if (now - p.lastInputAt > 8000) {
        // The client went quiet: let the car coast rather than brake, so a
        // silent car can never end up in reverse.
        p.input.steer = 0; p.input.gas = 0; p.input.brake = 0; p.input.rv = false;
      }
    }
  }

  _loadPlayer(player) {
    const st = this.sim.ctx.__state;
    st.phys = player.phys;
    st.d = player.d;
    st.x = player.x;
    st.heading = player.heading;
    st.v = player.v;
    st.rack = player.rack;
    st.wheelAngle = player.wheelAngle;
    st.boosting = player.boosting;
    st.e = player.energy;
    st.t = this.time;
    st.prevUpshift = false;
  }

  _savePlayer(player) {
    const st = this.sim.ctx.__state;
    player.phys = st.phys;
    player.d = st.d;
    player.x = st.x;
    player.heading = st.heading;
    player.v = st.v;
    player.rack = st.rack;
    player.wheelAngle = st.wheelAngle;
    player.boosting = st.boosting;
    player.energy = st.e;
  }

  // Wake behind another car cuts the drag.
  _slipstreamFor(player) {
    const sim = this.sim;
    let best = 0;
    for (const bot of this.bots) {
      const gap = sim.nearGap(bot.z - player.d);
      if (gap < 4 || gap > 54) continue;
      const lateral = Math.abs(bot.x - player.x) * sim.lane(player.d);
      if (lateral > 2.4) continue;
      const near = clamp(1 - (gap - 4) / 50, 0, 1);
      const align = clamp(1 - lateral / 2.4, 0, 1);
      const match = clamp(1 - Math.abs(bot.v - Math.abs(player.v)) / 16, 0, 1);
      const val = near * align * match;
      if (val > best) best = val;
    }
    for (const other of this.players.values()) {
      if (other === player) continue;
      const gap = sim.nearGap(other.d - player.d);
      if (gap < 4 || gap > 54) continue;
      const lateral = Math.abs(other.x - player.x) * sim.lane(player.d);
      if (lateral > 2.4) continue;
      const near = clamp(1 - (gap - 4) / 50, 0, 1);
      const align = clamp(1 - lateral / 2.4, 0, 1);
      const match = clamp(1 - Math.abs(other.v - Math.abs(player.v)) / 16, 0, 1);
      const val = near * align * match;
      if (val > best) best = val;
    }
    return 1 - 0.45 * best;
  }

  _updateBots(h) {
    const sim = this.sim;
    const st = sim.ctx.__state;
    const advisory = sim.tables.advisory;
    const lengths = sim.tables.lengths;
    const lane = sim.lane;
    const nearGap = sim.nearGap;
    const idx = sim.idx;
    const wrap = sim.wrap;

    for (let j = this.bots.length - 1; j >= 0; j--) {
      const b = this.bots[j];
      const a = this.bots[j + 1];
      const speed = Math.min(b.s || advisory[idx(b.z)] * 0.9, advisory[idx(b.z)] * (0.83 + 0.011 * j));
      const single = wrap(b.z) > 4570 && wrap(b.z) < 4755;
      const clearance = 5.24 + 2 * clamp((44 - Math.abs(wrap(b.z) - 4692)) / 24, 0, 1);
      let bound = Infinity;
      if (a && (single || Math.abs(a.x - b.x) * lane(b.z) < 2.17)) bound = a.z - clearance;
      // avoid the human player as well
      for (const p of this.players.values()) {
        const away = nearGap(p.d - b.z);
        if (away > 0 && (single || Math.abs(p.x - b.x) * lane(b.z) < 2.15)) {
          bound = Math.min(bound, b.z + away - clearance - 0.24);
        }
      }
      b.v = Math.max(0, b.v + clamp(speed - b.v, -24 * h, (7.1 - b.v * 0.073) * h));
      if (b.z + b.v * h / lengths[idx(b.z)] > bound) {
        b.v = Math.max(0, (bound - b.z) * lengths[idx(b.z)] / h);
      }
      b.z += b.v * h / lengths[idx(b.z)];

      let target = single ? 0 : (j % 3 - 1) * 0.71 + 0.09 * Math.sin(this.time * 0.72 + j);
      // pick a side to dodge the player
      for (const p of this.players.values()) {
        const away = nearGap(p.d - b.z);
        if (!single && away > 0 && away < 40 && b.v > p.v - 2 && lane(p.d) > 3.1) {
          target = p.x > 0 ? -0.81 : 0.81;
        }
      }
      const proposed = b.x + clamp(target - b.x, -0.7 * h, 0.7 * h);
      const pd = this.players.values().next().value;
      if (pd) {
        const away = nearGap(pd.d - b.z);
        if (Math.abs(away) > clearance || Math.abs(proposed - pd.x) * lane(pd.d) > 2.16 ||
            Math.abs(proposed - pd.x) > Math.abs(b.x - pd.x)) b.x = proposed;
      } else {
        b.x = proposed;
      }
    }
  }

  // Player against player, reusing the contact model the game ships with.
  _playerVsPlayer() {
    const sim = this.sim;
    const st = sim.ctx.__state;
    const list = [...this.players.values()];
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i], b = list[j];
        const gap = sim.nearGap(b.d - a.d);
        const sep = (a.x - b.x) * sim.lane(a.d);
        const clearance = 5.24;
        if (gap < -0.9 * clearance || gap > clearance) continue;
        if (Math.abs(sep) >= 2.12) continue;
        // treat b as the "bot" and a as the player the model knows about
        const fake = { z: b.d, v: b.v, x: b.x };
        this._loadPlayer(a);
        sim.ctx.contactBot(fake, sep, gap, clearance);
        this._savePlayer(a);
        b.d = fake.z; b.v = fake.v; b.x = fake.x;
      }
    }
  }

  // --- snapshot -----------------------------------------------------------
  snapshot() {
    const cars = [];
    for (const p of this.players.values()) {
      cars.push([
        p.id, round2(p.d), round3(p.x), round3(p.heading),
        round2(p.v), round3(p.phys ? p.phys.r : 0), round3(p.wheelAngle),
        p.lap, p.number,
      ]);
    }
    for (const b of this.bots) {
      cars.push([
        b.id, round2(b.z), round3(b.x), round3(this.sim.ctx.angle(b.z)),
        round2(b.v), 0, 0, 1, b.number,
      ]);
    }
    return { t: 's', ts: Date.now(), tk: this.tick, cars };
  }
}

const round2 = v => Math.round(v * 100) / 100;
const round3 = v => Math.round(v * 1000) / 1000;

module.exports = { Room, PHYS_STEP, BROADCAST_EVERY };
