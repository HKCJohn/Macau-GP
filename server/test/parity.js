'use strict';
// Cross-check: the server sandbox must produce the same numbers as the
// client-side physics lab. If these drift apart, the two sides will
// disagree about where the car is and the whole thing falls apart.

const { buildSim } = require('../lib/sim');

const GAME = process.argv[2] || 'D:/桌面/Macau-GP-main';
const STEP = 1 / 240;

const clamp = (n, a, b) => Math.min(b, Math.max(a, n));

// Same shape as the client-side lab: steer straight into integrate with the
// speed-sensitive steering assist applied by hand.
function runRaw(sim, { speed, steer, gas, secs }) {
  const st = sim.ctx.__state;
  const p = sim.ctx.newCar();
  p.u = speed;
  for (const w of p.wheels) w.omega = speed / 0.342;
  st.phys = p;
  st.d = 0; st.x = 0; st.heading = sim.ctx.angle(0); st.v = speed;
  st.state = 'race'; st.assist = true; st.solo = false;
  st.slipstream = 1; st.recovery = 0; st.wall = 0; st.t = 0;
  const n = Math.round(secs / STEP);
  for (let i = 0; i < n; i++) {
    const spd = Math.hypot(p.u, p.w);
    const speedFade = clamp((spd - 18) / 42, 0, 1);
    const s2 = steer * (1 - st.driverAid.steerAssist * speedFade * 0.35);
    sim.ctx.integrate(p, STEP, s2, gas, 0, false, true, 0, 0, 1, 0);
    st.d += p.u * STEP;
  }
  return {
    latG: +(p.fy / 1305 / 9.81).toFixed(4),
    betaDeg: +(Math.atan2(p.w, p.u) * 180 / Math.PI).toFixed(3),
    speed: +p.u.toFixed(3),
    steerDeg: +(p.steer * 180 / Math.PI).toFixed(3),
  };
}

function run(sim, { speed, steer, gas, secs }) {
  const st = sim.ctx.__state;
  const p = sim.ctx.newCar();
  p.u = speed;
  for (const w of p.wheels) w.omega = speed / 0.342;
  st.phys = p;
  st.d = 0; st.x = 0; st.heading = sim.ctx.angle(0); st.v = speed;
  st.inputSteer = steer; st.inGas = gas; st.inBrake = 0; st.inBack = false;
  st.inHandbrake = false; st.inErs = false;
  st.state = 'race'; st.assist = true; st.solo = false;
  st.slipstream = 1; st.recovery = 0; st.wall = 0; st.t = 0;

  const n = Math.round(secs / STEP);
  for (let i = 0; i < n; i++) {
    st.inputSteer = steer;
    st.inGas = gas;
    sim.ctx.moveCar(STEP);
  }
  return {
    latG: +(p.fy / 1305 / 9.81).toFixed(4),
    betaDeg: +(Math.atan2(p.w, p.u) * 180 / Math.PI).toFixed(3),
    speed: +p.u.toFixed(3),
    d: +st.d.toFixed(3),
    steerDeg: +(p.steer * 180 / Math.PI).toFixed(3),
  };
}

const sim = buildSim(GAME);
console.log('bundle:', sim.bundle);
console.log('RAW 60 m/s corner (.3):', JSON.stringify(runRaw(sim, { speed: 60, steer: .3, gas: .3, secs: 8 })));
console.log('MOVE 60 m/s corner (.3):', JSON.stringify(run(sim, { speed: 60, steer: .3, gas: .3, secs: 8 })));
console.log('60 m/s steady corner (steer .5):', JSON.stringify(run(sim, { speed: 60, steer: .5, gas: 1, secs: 8 })));
console.log('60 m/s straight (steer 0):', JSON.stringify(run(sim, { speed: 60, steer: 0, gas: 1, secs: 3 })));
console.log('120 m/s steady corner (steer .3):', JSON.stringify(run(sim, { speed: 120, steer: .3, gas: 1, secs: 8 })));
console.log('40 m/brake to stop:', JSON.stringify(run(sim, { speed: 40, steer: 0, gas: 0, secs: 3 })));
