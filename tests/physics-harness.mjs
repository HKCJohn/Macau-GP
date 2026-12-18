#!/usr/bin/env node
// Automated Node.js physics verification and fairness comparison suite.
//
//   node tests/physics-harness.mjs                 # Baseline vs V1 (full suite)
//   node tests/physics-harness.mjs --baseline-only # frozen baseline + module contract tests
//   node tests/physics-harness.mjs --v1-dir <dir>  # load V1 modules from another checkout
//
// The baseline is extracted verbatim from main's assets/guia-9aa265adc620.js.
// V1 is loaded from assets/driving/{physics-config,track-data,vehicle-physics}.js.

import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { createBaseline } from './baseline-physics.mjs'

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const argv = process.argv.slice(2)
const baselineOnly = argv.includes('--baseline-only')
function argValue(name) {
  const i = argv.indexOf(name)
  if (i >= 0 && argv[i + 1]) return argv[i + 1]
  const pref = name + '='
  const hit = argv.find(a => a.startsWith(pref))
  return hit ? hit.slice(pref.length) : null
}
const V1_DIR = path.resolve(argValue('--v1-dir') || process.env.GUIA_V1_DIR || path.join(ROOT, 'assets', 'driving'))
const STEP = 1 / 240
const clamp = (v, a, b) => Math.min(b, Math.max(a, v))
const finite = v => typeof v === 'number' && Number.isFinite(v)
const diff = a => Math.atan2(Math.sin(a), Math.cos(a))

// ---------------------------------------------------------------------------
// Tiny test/report harness
// ---------------------------------------------------------------------------
const groups = []
let current = null
let asyncChain = Promise.resolve()
function group(name) {
  current = { name, checks: [], tables: [] }
  groups.push(current)
  return current
}
function check(name, fn) {
  if (!current) group('General')
  try {
    const detail = fn()
    current.checks.push({ name, ok: true, detail: detail == null ? '' : String(detail) })
    return true
  } catch (err) {
    current.checks.push({ name, ok: false, detail: err && err.message ? err.message : String(err) })
    return false
  }
}
function checkAsync(name, fn) {
  asyncChain = asyncChain.then(async () => {
    try {
      const detail = await fn()
      current.checks.push({ name, ok: true, detail: detail == null ? '' : String(detail) })
    } catch (err) {
      current.checks.push({ name, ok: false, detail: err && err.message ? err.message : String(err) })
    }
  })
}
function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'assertion failed')
}
function assertClose(a, b, tol, msg) {
  if (!(Math.abs(a - b) <= tol)) throw new Error(`${msg || 'close'}: |${a} - ${b}| = ${Math.abs(a - b)} > ${tol}`)
}
function table(title, headers, rows) {
  if (!current) group('General')
  current.tables.push({ title, headers, rows })
}
function pad(v, n) {
  const s = v == null ? '' : String(v)
  return s.length >= n ? s : s + ' '.repeat(n - s.length)
}
function printTable(t) {
  const widths = t.headers.map((h, i) => Math.max(h.length, ...t.rows.map(r => String(r[i] ?? '').length), 1))
  console.log('  ' + t.headers.map((h, i) => pad(h, widths[i])).join('  '))
  console.log('  ' + widths.map(w => '-'.repeat(w)).join('  '))
  for (const row of t.rows) console.log('  ' + row.map((c, i) => pad(c, widths[i])).join('  '))
}
function printReport() {
  let total = 0, failed = 0
  for (const g of groups) {
    const fails = g.checks.filter(c => !c.ok).length
    total += g.checks.length
    failed += fails
    console.log(`\n=== ${g.name} ${fails ? `(${g.checks.length - fails}/${g.checks.length})` : `(${g.checks.length}/${g.checks.length})`} ===`)
    for (const c of g.checks) {
      console.log(`  [${c.ok ? 'PASS' : 'FAIL'}] ${c.name}${c.detail ? ' — ' + c.detail : ''}`)
    }
    for (const t of g.tables) {
      console.log(`\n  ${t.title}`)
      printTable(t)
    }
  }
  console.log(`\n================ SUMMARY: ${total - failed}/${total} checks passed, ${failed} failed ================`)
  return failed
}
const f0 = v => finite(v) ? Math.round(v).toString() : '—'
const f1 = v => finite(v) ? v.toFixed(1) : '—'
const f2 = v => finite(v) ? v.toFixed(2) : '—'
const f3 = v => finite(v) ? v.toFixed(3) : '—'
const f4 = v => finite(v) ? v.toFixed(4) : '—'

// ---------------------------------------------------------------------------
// Frozen baseline + V1 runners sharing one driving interface
// ---------------------------------------------------------------------------
const base = createBaseline()
const BT = base.track
const BM = base

function makeBaseRunner(number = 31) {
  base.selectCar(number)
  const runner = {
    kind: 'base',
    get phys() { return base.phys },
    get d() { return base.d },
    get x() { return base.x },
    get heading() { return base.heading },
    get speed() { return base.v },
    get yaw() { return base.phys.r },
    get stats() { return base.stats },
    get telemetry() { return base.telemetry() },
    reset(o = {}) { base.reset(o); return runner },
    step(h, input = {}) { base.step(h, input); return base.telemetry() }
  }
  return runner
}

let v1 = null
function loadV1() {
  const req = createRequire(path.join(V1_DIR, 'loader.cjs'))
  const config = req(path.join(V1_DIR, 'physics-config.js'))
  const trackData = req(path.join(V1_DIR, 'track-data.js'))
  const physics = req(path.join(V1_DIR, 'vehicle-physics.js'))
  if (!trackData || typeof trackData.createTrack !== 'function') throw new Error('GuiaTrackData.createTrack missing')
  if (!physics || typeof physics.stepVehicle !== 'function' || typeof physics.getTelemetry !== 'function')
    throw new Error('GuiaPhysics API incomplete')
  const track = trackData.createTrack()
  return { dir: V1_DIR, config, trackData, physics, track }
}

function makeV1Runner(number = 31, init = {}) {
  const entry = base.roster.find(r => r.number === number) || base.roster[0]
  const spec = entry.spec
  const row = base.calibration[spec.id]
  const cp = v1.physics.createCarParams(spec, row, v1.config)
  let phys = v1.physics.createState(cp, init.speed ?? 0)
  let pose = { d: init.d ?? 0, x: init.x ?? 0, heading: init.heading ?? v1.track.angle(init.d ?? 0) }
  const env = { wet: init.wet ?? 0, rain: init.rain ?? 0 }
  const flags = { absEnabled: init.absEnabled ?? true, tcEnabled: init.tcEnabled ?? true }
  const runner = {
    kind: 'v1', cp, entry, spec,
    get phys() { return phys },
    get pose() { return pose },
    get d() { return pose.d },
    get x() { return pose.x },
    get heading() { return pose.heading },
    get speed() { return Math.hypot(phys.u, phys.w) },
    get yaw() { return phys.r },
    get env() { return env },
    get telemetry() { return v1.physics.getTelemetry(phys) },
    reset(o = {}) {
      const d = o.d ?? 0
      phys = v1.physics.createState(cp, o.speed ?? 0)
      pose = { d, x: o.x ?? 0, heading: o.heading ?? v1.track.angle(d) }
      if (o.wet !== undefined) env.wet = o.wet
      if (o.rain !== undefined) env.rain = o.rain
      if (o.absEnabled !== undefined) flags.absEnabled = o.absEnabled
      if (o.tcEnabled !== undefined) flags.tcEnabled = o.tcEnabled
      return runner
    },
    step(h, input = {}) {
      v1.physics.stepVehicle(phys, cp, v1.track, pose, {
        steer: input.steer ?? 0,
        gas: input.gas ?? 0,
        brake: input.brake ?? 0,
        back: !!input.back,
        handbrake: input.handbrake ?? 0,
        absEnabled: input.absEnabled ?? flags.absEnabled,
        tcEnabled: input.tcEnabled ?? flags.tcEnabled
      }, env, h, v1.config)
      return v1.physics.getTelemetry(phys)
    }
  }
  return runner
}

// Shared driving controller (identical for baseline and V1).
function purePursuit(runner, track, targetX, look) {
  const d = runner.d
  const p0 = track.pointObj(d, runner.x * track.lane(d))
  const da = d + look
  const p1 = track.pointObj(da, targetX * track.lane(da))
  const desired = Math.atan2(p1.x - p0.x, -(p1.z - p0.z))
  return clamp(diff(desired - runner.heading) * 2.6 - runner.yaw * 0.16, -1, 1)
}
function minAdvisory(track, d, ahead) {
  let m = Infinity
  for (let i = 0; i <= ahead; i += 2) m = Math.min(m, track.advisory[track.idx(d + i)])
  return m
}
function wheelAxle(t, front) {
  let sum = 0
  for (const w of t.wheels) if (!!w.front === front) sum += w.load || 0
  return sum
}
function wheelAvg(t, front, key) {
  let sum = 0, n = 0
  for (const w of t.wheels) if (!!w.front === front) { sum += w[key] || 0; n++ }
  return n ? sum / n : 0
}
function finArray(obj) {
  if (!obj || typeof obj !== 'object') return false
  for (const k of ['shakeX', 'shakeY', 'shakeZ', 'shakeRoll', 'latOffset', 'fovDelta']) if (!finite(obj[k])) return false
  return true
}

// ---------------------------------------------------------------------------
// Module contract tests: debug-panel.js + driving-feedback.js with Node mocks
// ---------------------------------------------------------------------------
class MockElement {
  constructor(tag) {
    this.tagName = String(tag || 'div').toUpperCase()
    this.style = {}
    this.children = []
    this.parentNode = null
    this.attributes = {}
    this.listeners = {}
    this.textContent = ''
    this.id = ''
    this.className = ''
    this.type = ''
    this.title = ''
    this.hidden = false
    this.dataset = {}
  }
  append(...nodes) { for (const n of nodes) this.appendChild(n) }
  appendChild(n) { if (n) { n.parentNode = this; this.children.push(n) } return n }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes) }
  setAttribute(k, v) { this.attributes[k] = String(v) }
  getAttribute(k) { return this.attributes[k] ?? null }
  removeAttribute(k) { delete this.attributes[k] }
  addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn) }
  removeEventListener(t, fn) { this.listeners[t] = (this.listeners[t] || []).filter(f => f !== fn) }
  dispatch(t, ev) { for (const fn of this.listeners[t] || []) fn(ev) }
  allText() {
    let out = this.textContent ? this.textContent + '\n' : ''
    for (const c of this.children) out += c.allText ? c.allText() : ''
    return out
  }
  find(pred) {
    if (pred(this)) return this
    for (const c of this.children) {
      const hit = c.find ? c.find(pred) : (pred(c) ? c : null)
      if (hit) return hit
    }
    return null
  }
}

function makeFakeAudio() {
  const stats = { params: 0, targetWrites: 0, directValueWrites: 0, sourcesStarted: 0, oscillatorsStarted: 0, oneShotStarts: 0 }
  const continuousBandpass = []
  let trackingContinuous = true
  function makeParam(initial = 0) {
    let value = initial
    const p = {
      writes: [],
      setTargetAtTime(v, t, tau) {
        if (!Number.isFinite(v) || !Number.isFinite(t) || !(tau > 0)) throw new Error('bad setTargetAtTime args')
        stats.targetWrites++
        p.writes.push({ v, t, tau })
        value = v
      },
      setValueAtTime(v, t) { p.writes.push({ v, t, ramp: 'set' }); value = v },
      linearRampToValueAtTime(v, t) { p.writes.push({ v, t, ramp: 'linear' }); value = v },
      exponentialRampToValueAtTime(v, t) { p.writes.push({ v, t, ramp: 'exp' }); value = v },
      cancelScheduledValues() {}
    }
    Object.defineProperty(p, 'value', {
      get() { return value },
      set(v) { stats.directValueWrites++; value = v }
    })
    stats.params++
    return p
  }
  const ctx = {
    sampleRate: 48000,
    currentTime: 0,
    state: 'running',
    destination: { name: 'destination' },
    createGain() {
      return { name: 'gain', gain: makeParam(1), connect(d) { return d }, disconnect() {} }
    },
    createBiquadFilter() {
      const f = { name: 'filter', type: 'lowpass', frequency: makeParam(350), Q: makeParam(1), gain: makeParam(0), connect(d) { if (trackingContinuous && d && d.gain) continuousBandpass.push({ filt: f, gain: d.gain }); return d }, disconnect() {} }
      return f
    },
    createBuffer(channels, length, rate) {
      const data = new Float32Array(length)
      return { numberOfChannels: channels, length, sampleRate: rate, getChannelData() { return data } }
    },
    createBufferSource() {
      return {
        name: 'bufferSource', buffer: null, loop: false,
        connect(d) { return d }, disconnect() {},
        start() { stats.sourcesStarted++; stats.oneShotStarts++ }, stop() {}
      }
    },
    createOscillator() {
      return {
        name: 'osc', type: 'sine', frequency: makeParam(440), detune: makeParam(0),
        connect(d) { return d }, disconnect() {},
        start() { stats.oscillatorsStarted++; stats.oneShotStarts++ }, stop() {}
      }
    }
  }
  return { ctx, stats, continuousBandpass, setTrackContinuous: v => { trackingContinuous = v } }
}

function makeMockThree() {
  const counts = { Vector3: 0, BufferGeometry: 0, BufferAttribute: 0, ShaderMaterial: 0, Points: 0 }
  class Vector3 {
    constructor(x = 0, y = 0, z = 0) { counts.Vector3++; this.x = x; this.y = y; this.z = z }
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this }
    applyQuaternion(q) {
      const x = this.x, y = this.y, z = this.z, qx = q.x || 0, qy = q.y || 0, qz = q.z || 0, qw = q.w ?? 1
      const ix = qw * x + qy * z - qz * y, iy = qw * y + qz * x - qx * z, iz = qw * z + qx * y - qy * x, iw = -qx * x - qy * y - qz * z
      this.x = ix * qw + iw * -qx + iy * -qz - iz * -qy
      this.y = iy * qw + iw * -qy + iz * -qx - ix * -qz
      this.z = iz * qw + iw * -qz + ix * -qy - iy * -qx
      return this
    }
  }
  class BufferAttribute {
    constructor(array, itemSize) { counts.BufferAttribute++; this.array = array; this.itemSize = itemSize; this.count = array.length / itemSize; this.needsUpdate = false }
  }
  class BufferGeometry {
    constructor() { counts.BufferGeometry++; this.attributes = {}; this.disposed = false }
    setAttribute(name, attr) { this.attributes[name] = attr }
    dispose() { this.disposed = true }
  }
  class ShaderMaterial {
    constructor(opts = {}) { counts.ShaderMaterial++; Object.assign(this, opts); this.disposed = false }
    dispose() { this.disposed = true }
  }
  class Points {
    constructor(geometry, material) { counts.Points++; this.geometry = geometry; this.material = material; this.visible = true }
  }
  const THREE = { Vector3, BufferAttribute, BufferGeometry, ShaderMaterial, Points, AdditiveBlending: 2, NormalBlending: 1 }
  return { THREE, counts }
}

function makeMockScene() {
  return {
    children: [],
    add(o) { if (o) this.children.push(o) },
    remove(o) { const i = this.children.indexOf(o); if (i >= 0) this.children.splice(i, 1) }
  }
}

function sampleTelemetry(overrides = {}) {
  const wheels = [
    { front: true, X: 1.46, Y: -0.835, slipRatio: 0.12, slipAngle: 0.05, combinedSlip: 0.9, usage: 0.92, fx: -3200, fy: 3800, load: 5600, omega: 80, spin: 1, steer: 0.1, compression: 0.022, compressionRate: 0.01, dampingForce: 420, onKerb: false, kerbHeight: 0, locked: false, absActive: true, tcActive: false },
    { front: false, X: -1.46, Y: -0.835, slipRatio: 0.08, slipAngle: 0.04, combinedSlip: 0.5, usage: 0.55, fx: -1100, fy: 1500, load: 3300, omega: 82, spin: 2, steer: 0, compression: 0.008, compressionRate: 0, dampingForce: 120, onKerb: false, kerbHeight: 0, locked: false, absActive: false, tcActive: true },
    { front: true, X: 1.46, Y: 0.835, slipRatio: 0.11, slipAngle: 0.06, combinedSlip: 0.95, usage: 0.95, fx: -3300, fy: 3900, load: 5700, omega: 81, spin: 3, steer: 0.1, compression: 0.024, compressionRate: 0.01, dampingForce: 450, onKerb: false, kerbHeight: 0, locked: false, absActive: true, tcActive: false },
    { front: false, X: -1.46, Y: 0.835, slipRatio: 0.07, slipAngle: 0.03, combinedSlip: 0.45, usage: 0.5, fx: -1000, fy: 1400, load: 3250, omega: 83, spin: 4, steer: 0, compression: 0.007, compressionRate: 0, dampingForce: 100, onKerb: false, kerbHeight: 0, locked: false, absActive: false, tcActive: true }
  ]
  return Object.assign({
    physicsVersion: '1.0.0', configHash: 'abc12345', stepCount: 1234, dt: 1 / 240,
    speedKmh: 123.4, speedMs: 34.28, throttle: 0.62, brake: 0.18, handbrake: 0, steering: 0.32, steerRad: 0.08,
    u: 34, w: 0.4, yawRate: 0.42, lateralVelocity: 1.35, bodySlipAngleDeg: 4.2, ax: 1.2, ay: 6.4,
    kineticEnergy: 760000, rotationalEnergy: 4200, totalEnergy: 764200,
    gear: 4, reverse: false, rpm: 6100, driveTorque: 900, lsdTorque: 30,
    absEnabled: true, tcEnabled: false, absActive: true, tcActive: false,
    brakePressure: [400, 0, 410, 0],
    frontTireSlip: 0.115, rearTireSlip: 0.075, frontSlipAngleDeg: 3.2, rearSlipAngleDeg: 2.1,
    frontGripUsage: 0.935, rearGripUsage: 0.525, frontGripAvail: 11300, rearGripAvail: 6550,
    wheels,
    pitchRad: 0.004, rollRad: -0.012, heaveM: -0.015, pitchRate: 0.02, rollRate: 0.05, heaveRate: 0.01,
    suspensionCompression: [0.022, 0.024, 0.008, 0.007],
    suspensionDamping: [420, 450, 120, 100],
    wallContactActive: true, wallSide: 1, wallMaterial: 'armco',
    wallNormalImpulse: 1200, wallTangentialImpulse: 320, wallImpactSpeed: 4.2, wallSlideSpeed: 11.3,
    wallContactDuration: 0.42, wallSeverity: 2, contactCount: 2,
    contacts: Array.from({ length: 8 }, (_, i) => ({ active: i < 2, vertexIndex: i, bodyX: i < 2 ? 1.2 : 0, bodyY: i < 2 ? 0.5 : 0, normalBodyX: 0.2, normalBodyY: 0.98, depth: 0.01, vnPre: 4.2, vt: -11, lambdaN: 600, lambdaT: 160, mu: 0.54, wallKind: 'armco', isNew: i === 0 })),
    impactSeq: 7, lastImpact: { seq: 7, severity: 2, speed: 4.2, normalImpulse: 1200, tangentialImpulse: 320, bodyX: 1.2, bodyY: 0.5, normalBodyX: 0.2, normalBodyY: 0.98, wallKind: 'armco', slide: -11 },
    scrapeIntensity: 0.55, safetyClampCount: 0, kerbIntensity: 0.2, wetness: 0.3, rain: 0, d: 1900, x: 0.3, lane: 3.97, half: 5.2,
    lapWallImpacts: 2, lapSevereImpacts: 1, lapWallRideSeconds: 0.42, lapClean: false, currentVehicleState: 'CONTROLLED_OVERSTEER'
  }, overrides)
}

async function runModuleTests() {
  group('Module contracts (Node mocks): debug-panel.js + driving-feedback.js')
  const req = createRequire(import.meta.url)
  const debugPath = path.join(ROOT, 'assets', 'driving', 'debug-panel.js')
  const fbPath = path.join(ROOT, 'assets', 'driving', 'driving-feedback.js')
  const had = {}
  for (const k of ['document', 'window', 'location', 'navigator', 'performance', 'AudioContext'])
    had[k] = Object.getOwnPropertyDescriptor(globalThis, k)
  const setGlobal = (k, value) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true })
  const restore = () => {
    for (const k of Object.keys(had)) {
      try {
        if (had[k] === undefined) delete globalThis[k]
        else Object.defineProperty(globalThis, k, had[k])
      } catch {}
    }
  }
  const freshRequire = p => { delete req.cache[req.resolve(p)]; return req(p) }

  // ---- debug-panel.js ----
  checkAsync('debug-panel: hidden by default, F8 toggle, ?debug=1, close button, 20Hz throttle, fields', async () => {
    const winListeners = {}
    const body = new MockElement('body')
    setGlobal('document', {
      body, documentElement: body,
      createElement: tag => new MockElement(tag),
      querySelector: () => null
    })
    setGlobal('window', { addEventListener: (t, fn) => { (winListeners[t] ||= []).push(fn) } })
    setGlobal('location', { search: '' })
    const panel = freshRequire(debugPath)
    assert(typeof panel.init === 'function' && typeof panel.setVisible === 'function' && typeof panel.toggle === 'function' && typeof panel.isVisible === 'function' && typeof panel.update === 'function', 'API surface missing')

    panel.update({})
    panel.update(null)
    assert(panel.isVisible() === false, 'must default hidden')

    let fakeNow = 1000
    const realPerf = globalThis.performance
    try { setGlobal('performance', { now: () => fakeNow }) } catch {}
    const toggles = { abs: 0, tc: 0 }
    let assist = { absEnabled: true, tcEnabled: false }
    const sample = sampleTelemetry()
    panel.init({
      getTelemetry: () => sample,
      getConfig: () => ({ version: '1.0.0', configHash: 'abc12345' }),
      onToggleAbs: () => { toggles.abs++; assist = { ...assist, absEnabled: !assist.absEnabled } },
      onToggleTc: () => { toggles.tc++; assist = { ...assist, tcEnabled: !assist.tcEnabled } },
      getAssistState: () => assist
    })
    assert(panel.isVisible() === false, 'init with no ?debug must stay hidden')
    const rootEl = body.children.find(c => c.id === 'guiaDebugPanel')
    assert(rootEl, 'panel element not built')
    assert(rootEl.style.display === 'none', 'hidden panel style.display !== none')

    let prevented = false
    for (const fn of winListeners.keydown || []) fn({ code: 'F8', key: 'F8', preventDefault() { prevented = true } })
    assert(panel.isVisible() === true && rootEl.style.display === 'block', 'F8 did not open panel')
    assert(prevented, 'F8 should preventDefault')
    panel.update(sample)
    const text = rootEl.allText()
    const requiredLabels = ['Vehicle Physics Debug', 'version 1.0.0', 'config abc12345', 'Speed', 'Throttle', 'Brake', 'Handbrake', 'Steering', 'Front Tire Slip', 'Rear Tire Slip', 'Front Grip', 'Rear Grip', 'Yaw Rate', 'Lateral Velocity', 'Suspension Compression', 'Suspension Damping', 'Collision Normal Impulse', 'Collision Tangential Impulse', 'Wall Contact Duration', 'Wall Severity', 'Wall Material', 'Current Vehicle State', 'CONTROLLED_OVERSTEER', 'ABS', 'TC', 'Safety Clamp']
    for (const label of requiredLabels) assert(text.includes(label), `panel missing label/text: ${label}`)
    assert(text.includes('123.4 km/h') && text.includes('34.28 m/s'), 'speed values missing')
    assert(text.includes('22.0') && text.includes('24.0') && text.includes('8.0') && text.includes('7.0'), 'suspension compression values missing: ' + text)
    assert(text.includes('420') && text.includes('450') && text.includes('120') && text.includes('100'), 'suspension damping values missing')
    assert(text.includes('1200.0 N·s') && text.includes('320.0 N·s'), 'collision impulse values missing')
    assert(text.includes('0.42 s') && text.includes('armco'), 'wall contact diagnostics missing')

    // Fallback wheel mapping when wheel objects lack front/Y: display slots FL/FR/RL/RR map to physics [0,2,1,3].
    fakeNow += 100
    panel.update(sampleTelemetry({
      wheels: [{}, {}, {}, {}],
      suspensionCompression: [0.022, 0.008, 0.024, 0.007],
      suspensionDamping: [420, 120, 450, 100]
    }))
    const fallbackText = rootEl.allText()
    assert(fallbackText.includes('FL 22.0 · FR 24.0 · RL 8.0 · RR 7.0 mm'), 'fallback wheel slot mapping broken: ' + fallbackText)
    assert(fallbackText.includes('FL 420 · FR 450 · RL 120 · RR 100 N'), 'fallback damping mapping broken')

    // 20Hz throttle: change within 45ms window must not re-render; after 50ms it must.
    fakeNow = 5000
    panel.update(sampleTelemetry())
    fakeNow = 5020
    panel.update(sampleTelemetry({ speedKmh: 222.2 }))
    assert(!rootEl.allText().includes('222.2 km/h'), 'update should be throttled (~20Hz)')
    fakeNow = 5080
    panel.update(sampleTelemetry({ speedKmh: 222.2 }))
    assert(rootEl.allText().includes('222.2 km/h'), 'update after throttle window did not render')

    const absBtn = rootEl.find(e => e.id === 'guiaDebugAbs')
    const tcBtn = rootEl.find(e => e.id === 'guiaDebugTc')
    assert(absBtn && tcBtn, 'ABS/TC toggle buttons missing')
    assert(absBtn.tabIndex === -1 && tcBtn.tabIndex === -1, 'assist toggle buttons must not take keyboard focus')
    let blurs = 0
    absBtn.blur = () => { blurs++ }
    tcBtn.blur = () => { blurs++ }
    absBtn.onclick({ stopPropagation() {}, currentTarget: absBtn })
    tcBtn.onclick({ stopPropagation() {}, currentTarget: tcBtn })
    assert(toggles.abs === 1 && toggles.tc === 1, 'assist toggle callbacks not called')
    assert(blurs === 2, 'assist toggle buttons should blur after click')
    fakeNow += 100
    panel.update(sampleTelemetry())
    assert(absBtn.textContent.includes('OFF') && tcBtn.textContent.includes('ON'), 'assist button labels did not update: ' + absBtn.textContent + ' / ' + tcBtn.textContent)

    const closeBtn = rootEl.find(e => e.textContent === '×' || (e.attributes && (e.attributes['aria-label'] || '').includes('關閉')))
    assert(closeBtn, 'close button missing')
    closeBtn.onclick({ stopPropagation() {} })
    assert(panel.isVisible() === false && rootEl.style.display === 'none', 'close button did not hide panel')

    // URL ?debug=1 instance opens by default.
    setGlobal('location', { search: '?debug=1' })
    const panel2 = freshRequire(debugPath)
    const body2 = new MockElement('body')
    setGlobal('document', { body: body2, documentElement: body2, createElement: t => new MockElement(t) })
    panel2.init({ getTelemetry: () => ({}), getConfig: () => null, getAssistState: () => ({}) })
    assert(panel2.isVisible() === true, '?debug=1 must open panel')
    panel2.update(undefined)
    panel2.update({})
    assert(panel2.toggle() === false && panel2.isVisible() === false, 'toggle failed')
    globalThis.performance = realPerf
    return 'fields, F8, close, URL, throttle, toggles OK'
  })

  // ---- driving-feedback.js: audio contract ----
  checkAsync('driving-feedback: reuses shared AudioContext, no .value writes, smoothed params, edge-triggered impact', async () => {
    let newAudioCalls = 0
    setGlobal('AudioContext', class { constructor() { newAudioCalls++ } })
    try {
      const fb = freshRequire(fbPath)
      for (const k of ['init', 'attachAudio', 'setAudioEnabled', 'quiet', 'reset', 'update', 'setParticlesVisible'])
        assert(typeof fb[k] === 'function', `GuiaFeedback.${k} missing`)
      const out0 = fb.update({})
      assert(finArray(out0), 'update before init must return finite camera object')
      assert(fb.attachAudio(null) === false && fb.attachAudio(undefined) === false, 'invalid context must be rejected safely')
      const fake = makeFakeAudio()
      assert(fb.attachAudio(fake.ctx) === true, 'attachAudio failed on valid context')
      fake.setTrackContinuous(false)
      assert(newAudioCalls === 0, 'module must NEVER construct its own AudioContext')
      const nodesAfter = fake.stats.params + fake.stats.sourcesStarted + fake.stats.oscillatorsStarted
      assert(fb.attachAudio(fake.ctx) === true, 'reattach same context failed')
      assert(fake.stats.params + fake.stats.sourcesStarted + fake.stats.oscillatorsStarted === nodesAfter, 'reattach same context should not rebuild graph')

      fb.init({ scene: null, THREE: null, mobileRender: false })
      fb.reset()
      const baseStarts = fake.stats.oneShotStarts
      fb.update({ telemetry: sampleTelemetry({ impactSeq: 0, lastImpact: { seq: 0, severity: 0, speed: 0, wallKind: null } }), dt: 1 / 60, inRace: true, view: 0 })
      assert(fake.stats.oneShotStarts === baseStarts, 'initial impactSeq sample must not fire an impact')
      const t1 = sampleTelemetry({ impactSeq: 1, lastImpact: { seq: 1, severity: 3, speed: 12, wallKind: 'armco', bodyX: 1.2, bodyY: 0.5, normalBodyX: 0.2, normalBodyY: 0.98 }, speedMs: 30, speedKmh: 108 })
      fb.update({ telemetry: t1, dt: 1 / 60, inRace: true, view: 0 })
      const afterArmco = fake.stats.oneShotStarts
      assert(afterArmco > baseStarts, 'impactSeq edge did not trigger collision audio')
      fb.update({ telemetry: t1, dt: 1 / 60, inRace: true, view: 0 })
      assert(fake.stats.oneShotStarts === afterArmco, 'same impactSeq must not retrigger audio')
      const t2 = sampleTelemetry({ impactSeq: 2, lastImpact: { seq: 2, severity: 1, speed: 2, wallKind: 'cement', bodyX: -1.0, bodyY: 0.4, normalBodyX: 0, normalBodyY: 0.98 } })
      fb.update({ telemetry: t2, dt: 1 / 60, inRace: true, view: 0 })
      assert(fake.stats.oneShotStarts > afterArmco, 'second impactSeq did not trigger audio')
      for (let i = 0; i < 25; i++) fb.update({ telemetry: sampleTelemetry({ impactSeq: 2, absActive: true, brake: 0.9, wallContactActive: true, scrapeIntensity: 0.8, kerbIntensity: 0.8, wetness: 0.8 }), dt: 1 / 60, inRace: true, view: 0 })
      assert(fake.stats.params > 25, 'audio graph params not built')
      assert(fake.stats.directValueWrites === 0, 'audio params must never be written via .value')
      assert(fb.setAudioEnabled(false) === false && fb.setAudioEnabled(true) === true, 'setAudioEnabled return mismatch')
      fb.quiet()
      assert(fake.stats.directValueWrites === 0, 'quiet must use smoothed params')
      fake.ctx.state = 'suspended'
      const suspendedWrites = fake.stats.targetWrites
      for (let i = 0; i < 20; i++) fb.update({ telemetry: sampleTelemetry({ impactSeq: 3, lastImpact: { seq: 3, severity: 2, speed: 6, wallKind: 'armco' }, absActive: true, brake: 0.9, wallContactActive: true, scrapeIntensity: 0.8, kerbIntensity: 0.8, wetness: 0.8 }), dt: 1 / 60, inRace: true, view: 0 })
      assert(fake.stats.targetWrites === suspendedWrites, 'suspended AudioContext must not schedule setTargetAtTime')
      fake.ctx.state = 'running'
      const startsBeforeReset = fake.stats.oneShotStarts
      fb.reset()
      fb.update({ telemetry: t2, dt: 1 / 60, inRace: true, view: 0 })
      assert(fake.stats.oneShotStarts === startsBeforeReset, 'reset followed by same seq must not fire impact')
      fb.setAudioEnabled(true)
      const cruise = sampleTelemetry({
        impactSeq: 2, speedMs: 50, speedKmh: 180, frontTireSlip: 0.06, rearTireSlip: 0.08,
        frontSlipAngleDeg: 0.5, rearSlipAngleDeg: 0.5, brake: 0, wetness: 0, wallContactActive: false, scrapeIntensity: 0, wallSlideSpeed: 0, kerbIntensity: 0, absActive: false,
        wheels: sampleTelemetry().wheels.map(w => ({ ...w, locked: false, absActive: false, slipRatio: 0.07, slipAngle: 0.01, combinedSlip: 0.4 }))
      })
      for (let i = 0; i < 30; i++) fb.update({ telemetry: cruise, dt: 1 / 60, inRace: true, view: 0 })
      const leaked = fake.continuousBandpass.filter(b => b.filt.type === 'bandpass' && b.filt.frequency.value >= 400 && b.gain.value > 0.001)
      assert(leaked.length === 0, 'straight-line cruise leaked screech gain: ' + JSON.stringify(leaked.map(b => ({ f: b.filt.frequency.value, g: b.gain.value }))))
      fb.update({ telemetry: null, dt: 0, inRace: false })
      fb.update({ telemetry: { impactSeq: 'x', wheels: [null] }, dt: NaN })
      assert(fake.stats.directValueWrites === 0, 'invalid telemetry wrote .value')
      return 'shared context reused, 0 AudioContext creations, 0 direct .value writes'
    } finally {
      try { if (had.AudioContext === undefined) delete globalThis.AudioContext; else Object.defineProperty(globalThis, 'AudioContext', had.AudioContext) } catch {}
    }
  })

  // ---- driving-feedback.js: particles / camera / haptics ----
  checkAsync('driving-feedback: pooled particles (no per-frame alloc), half budget mobile, local mapping, camera return, haptics', async () => {
    const fb = freshRequire(fbPath)
    const mock = makeMockThree()
    const scene = makeMockScene()
    const transformCalls = []
    const carMesh = {
      quaternion: { x: 0, y: 0, z: 0, w: 1 },
      localToWorld(v) {
        transformCalls.push([v.x, v.y, v.z])
        v.x += 100; v.y += 1; v.z += 5
        return v
      }
    }
    fb.init({ scene, THREE: mock.THREE, mobileRender: false })
    assert(scene.children.length === 3, 'expected 3 particle pools (spark/smoke/water)')
    assert(typeof fb.setParticlesVisible === 'function', 'setParticlesVisible missing')
    assert(fb.setParticlesVisible(false) === false && scene.children.every(p => p.visible === false), 'setParticlesVisible(false) did not hide pools')
    assert(fb.setParticlesVisible(true) === true && scene.children.every(p => p.visible === true), 'setParticlesVisible(true) did not restore pools')
    const poolSizes = () => scene.children.map(p => p.geometry.attributes.position.count)
    const desktop = poolSizes()
    assert(desktop[0] === 56 && desktop[1] === 44 && desktop[2] === 32, 'desktop pool budgets unexpected: ' + desktop.join(','))
    const countsAfterInit = { ...mock.counts }

    fb.reset()
    const telemetry = sampleTelemetry({ impactSeq: 0 })
    const frozen = JSON.stringify({ u: telemetry.u, w: telemetry.w, x: telemetry.x })
    const r1 = fb.update({ telemetry, carMesh, dt: 1 / 60, inRace: true, view: 0, v: 30 })
    const keys = Object.keys(r1).sort().join(',')
    assert(keys === 'fovDelta,latOffset,shakeRoll,shakeX,shakeY,shakeZ', 'camera return keys mismatch: ' + keys)
    assert(finArray(r1), 'camera return values not finite')
    const r2 = fb.update({ telemetry, carMesh, dt: 1 / 60, inRace: true, view: 0, v: 30 })
    assert(r1 === r2, 'camera return object must be reused (zero allocation)')
    assert(JSON.stringify({ u: telemetry.u, w: telemetry.w, x: telemetry.x }) === frozen, 'module must not mutate telemetry/physics')

    transformCalls.length = 0
    fb.update({ telemetry: sampleTelemetry({ impactSeq: 1, lastImpact: { seq: 1, severity: 4, speed: 16, wallKind: 'armco', bodyX: 1.2, bodyY: 0.5, normalBodyX: 0.2, normalBodyY: 0.98 } }), carMesh, dt: 1 / 60, inRace: true, view: 0 })
    assert(transformCalls.some(c => Math.abs(c[0] - 0.5) < 1e-9 && Math.abs(c[1] - 0.42) < 1e-9 && Math.abs(c[2] + 1.2) < 1e-9), 'impact spark local mapping must be (bodyY, 0.42, -bodyX); got ' + JSON.stringify(transformCalls.slice(0, 4)))
    const sparkPool = scene.children[0]
    let sparkActive = 0
    for (let i = 0; i < sparkPool.geometry.attributes.pcolor.array.length; i += 4)
      if (sparkPool.geometry.attributes.pcolor.array[i + 3] > 0.01) sparkActive++
    assert(sparkActive > 0, 'impact did not spawn spark particles')
    const sparkPos = sparkPool.geometry.attributes.position.array
    let sparkInWorld = 0
    for (let i = 0; i < sparkPool.geometry.attributes.pcolor.array.length; i += 4) {
      if (sparkPool.geometry.attributes.pcolor.array[i + 3] > 0.01 && sparkPos[Math.floor(i / 4) * 3] > 99) sparkInWorld++
    }
    assert(sparkInWorld > 0, 'sparks not placed through carMesh.localToWorld')

    const baseWheels = sampleTelemetry().wheels
    const active = sampleTelemetry({
      impactSeq: 1, wallContactActive: true, scrapeIntensity: 0.9, wallSlideSpeed: 18, speedMs: 32, speedKmh: 115,
      wetness: 0.4, kerbIntensity: 0.5,
      wheels: baseWheels.map(w => ({ ...w, locked: !w.front, combinedSlip: !w.front ? 1.6 : 0.8, slipRatio: !w.front ? -0.9 : 0.12 }))
    })
    for (let i = 0; i < 90; i++) fb.update({ telemetry: active, carMesh, dt: 1 / 60, inRace: true, view: 0 })
    for (const k of ['Vector3', 'BufferGeometry', 'BufferAttribute', 'ShaderMaterial', 'Points'])
      assert(mock.counts[k] === countsAfterInit[k], `per-frame allocation detected: ${k} +${mock.counts[k] - countsAfterInit[k]}`)
    const activeCount = pool => {
      const col = pool.geometry.attributes.pcolor.array
      let n = 0
      for (let i = 3; i < col.length; i += 4) if (col[i] > 0.005) n++
      return n
    }
    assert(activeCount(scene.children[1]) > 0, 'smoke particles not spawned for high slip/locked wheels')
    assert(activeCount(scene.children[2]) > 0, 'water spray particles not spawned in wet conditions')
    assert(activeCount(scene.children[0]) > 0, 'scrape sparks not spawned during wall contact')

    // Paused: particles must freeze in place (no integration) while dirty uploads still work.
    const sparkPosBeforePause = Array.from(scene.children[0].geometry.attributes.position.array)
    for (let i = 0; i < 10; i++) fb.update({ telemetry: active, carMesh, dt: 1 / 60, inRace: false, view: 0 })
    const sparkPosAfterPause = scene.children[0].geometry.attributes.position.array
    assert(sparkPosBeforePause.every((v, i) => v === sparkPosAfterPause[i]), 'paused particles kept integrating position')

    // nativeRainSpray should strongly suppress the duplicate water spray pool.
    const wetTelemetry = sampleTelemetry({ impactSeq: 0, wallContactActive: false, scrapeIntensity: 0, wetness: 0.8, speedMs: 32, wheels: baseWheels })
    fb.reset()
    for (let i = 0; i < 120; i++) fb.update({ telemetry: wetTelemetry, carMesh, dt: 1 / 60, inRace: true, view: 0 })
    const normalWater = activeCount(scene.children[2])
    fb.reset()
    for (let i = 0; i < 120; i++) fb.update({ telemetry: wetTelemetry, carMesh, dt: 1 / 60, inRace: true, view: 0, nativeRainSpray: true })
    const nativeWater = activeCount(scene.children[2])
    assert(normalWater > 0, 'water spray baseline run spawned nothing')
    assert(nativeWater < normalWater * 0.5, `nativeRainSpray should suppress duplicate water spray: ${nativeWater} vs ${normalWater}`)

    // Camera: chase responds to impact / lateral acceleration / FOV; cockpit damped.
    fb.reset()
    fb.update({ telemetry: sampleTelemetry({ impactSeq: 0 }), carMesh, dt: 1 / 60, inRace: true, view: 0 })
    const hit = sampleTelemetry({ impactSeq: 1, lastImpact: { seq: 1, severity: 4, speed: 18, wallKind: 'armco' }, ay: 12, speedMs: 55, ax: 8 })
    let chaseM = 0, chaseFov = 0, chaseLat = 0
    for (let i = 0; i < 30; i++) {
      const o = fb.update({ telemetry: hit, carMesh, dt: 1 / 60, inRace: true, view: 0 })
      chaseM = Math.max(chaseM, Math.abs(o.shakeX) + Math.abs(o.shakeY) + Math.abs(o.shakeZ) + Math.abs(o.shakeRoll) * 5)
      chaseFov = Math.max(chaseFov, Math.abs(o.fovDelta)); chaseLat = Math.max(chaseLat, Math.abs(o.latOffset))
    }
    assert(chaseM > 0.02, 'impact produced no camera shake: ' + chaseM)
    assert(chaseFov > 0.1, 'speed/acceleration FOV supplement too weak: ' + chaseFov)
    assert(chaseLat > 0.005, 'lateral inertia offset too weak: ' + chaseLat)
    fb.reset()
    fb.update({ telemetry: sampleTelemetry({ impactSeq: 0 }), carMesh, dt: 1 / 60, inRace: true, view: 0, trackShot: true })
    let shotFov = 0, shotLat = 0, shotRoll = 0
    for (let i = 0; i < 30; i++) {
      const o = fb.update({ telemetry: hit, carMesh, dt: 1 / 60, inRace: true, view: 0, trackShot: true })
      shotFov = Math.max(shotFov, Math.abs(o.fovDelta)); shotLat = Math.max(shotLat, Math.abs(o.latOffset)); shotRoll = Math.max(shotRoll, Math.abs(o.shakeRoll))
    }
    assert(shotFov > 0.05 && shotFov < chaseFov * 0.9, 'trackShot should damp FOV supplement: ' + shotFov + ' vs ' + chaseFov)
    assert(shotLat > 0.002 && shotLat < chaseLat * 0.9, 'trackShot should damp lateral offset: ' + shotLat + ' vs ' + chaseLat)
    fb.reset()
    fb.update({ telemetry: sampleTelemetry({ impactSeq: 0 }), carMesh, dt: 1 / 60, inRace: true, view: 1 })
    let driverMax = 0
    for (let i = 0; i < 30; i++) {
      const o = fb.update({ telemetry: hit, carMesh, dt: 1 / 60, inRace: true, view: 1 })
      driverMax = Math.max(driverMax, Math.abs(o.shakeX) + Math.abs(o.shakeY) + Math.abs(o.shakeZ) + Math.abs(o.shakeRoll) * 5)
    }
    assert(driverMax < chaseM * 0.8 && driverMax > 0, 'driver view shake should be damped but present: ' + driverMax + ' vs ' + chaseM)

    // Progressive dynamic FOV: strong speed expansion at 252 km/h and compression under heavy braking.
    fb.reset()
    let cruiseFov = 0
    const fast = sampleTelemetry({ impactSeq: 0, wallContactActive: false, speedMs: 70, ax: 4, ay: 0 })
    for (let i = 0; i < 45; i++) cruiseFov = fb.update({ telemetry: fast, carMesh, dt: 1 / 60, inRace: true, view: 0 }).fovDelta
    assert(cruiseFov >= 10, 'high-speed FOV expansion too weak: ' + cruiseFov)
    const hardBrake = sampleTelemetry({ impactSeq: 0, wallContactActive: false, speedMs: 30, ax: -18, ay: 0 })
    let brakeFov = cruiseFov
    for (let i = 0; i < 45; i++) brakeFov = fb.update({ telemetry: hardBrake, carMesh, dt: 1 / 60, inRace: true, view: 0 }).fovDelta
    assert(brakeFov < cruiseFov - 2, 'heavy braking did not compress FOV: brake=' + brakeFov + ' cruise=' + cruiseFov)

    const mobileScene = makeMockScene()
    fb.init({ scene: mobileScene, THREE: mock.THREE, mobileRender: true })
    const mobileSizes = mobileScene.children.map(p => p.geometry.attributes.position.count)
    assert(mobileSizes[0] === 28 && mobileSizes[1] === 22 && mobileSizes[2] === 16, 'mobile pool budgets not halved: ' + mobileSizes.join(','))
    assert(scene.children.length === 0, 'old pools should be removed from previous scene on re-init')

    const calls = []
    setGlobal('navigator', { getGamepads: () => [{ vibrationActuator: { playEffect: (type, params) => { calls.push({ type, params }); return Promise.resolve() } } }] })
    fb.reset()
    fb.update({ telemetry: sampleTelemetry({ impactSeq: 0 }), carMesh, dt: 1 / 60, inRace: true, view: 0 })
    const hit1 = sampleTelemetry({ impactSeq: 1, lastImpact: { seq: 1, severity: 3, speed: 10, wallKind: 'cement' }, wallContactActive: false })
    fb.update({ telemetry: hit1, carMesh, dt: 1 / 60, inRace: true, view: 0 })
    const impactCall = calls.find(c => c.type === 'dual-rumble' && c.params.duration > 100)
    assert(impactCall, 'impact did not trigger dual-rumble haptics: ' + JSON.stringify(calls[0]))
    assert(impactCall.params.duration > 0 && impactCall.params.strongMagnitude > 0.4 && impactCall.params.weakMagnitude > 0, 'haptic magnitudes invalid: ' + JSON.stringify(impactCall))
    const beforeScrape = calls.length
    const scrape = sampleTelemetry({ impactSeq: 1, wallContactActive: true, scrapeIntensity: 1, wallSlideSpeed: 16, kerbIntensity: 0 })
    for (let i = 0; i < 30; i++) fb.update({ telemetry: scrape, carMesh, dt: 1 / 60, inRace: true, view: 0 })
    const scrapeCalls = calls.length - beforeScrape
    assert(scrapeCalls > 0 && scrapeCalls <= 8, 'scrape haptics should be throttled, got ' + scrapeCalls + ' calls in 0.5s')
    setGlobal('navigator', { getGamepads: () => [{ vibrationActuator: { playEffect() { throw new Error('blocked') } } }] })
    fb.reset()
    fb.update({ telemetry: sampleTelemetry({ impactSeq: 0 }), carMesh, dt: 1 / 60, inRace: true, view: 0 })
    fb.update({ telemetry: sampleTelemetry({ impactSeq: 1, lastImpact: { seq: 1, severity: 4, speed: 12, wallKind: 'armco' } }), carMesh, dt: 1 / 60, inRace: true, view: 0 })
    fb.update({ telemetry: {}, dt: 1 / 60 })
    return `pools ${desktop.join('/')} -> mobile ${mobileSizes.join('/')}, zero per-frame alloc, haptics OK`
  })
  await asyncChain
  restore()
}

// ---------------------------------------------------------------------------
// Baseline + V1 shared driving scenarios
// ---------------------------------------------------------------------------
const SEGMENTS = [
  { name: 'Mandarin', label: '文華東方彎', d0: 1010, d1: 1112 },
  { name: 'Lisboa', label: '葡京彎', d0: 1832, d1: 1932 },
  { name: 'Songshan', label: '松山連彎（典型彎道）', d0: 3135, d1: 3208 }
]

function runScenario(runner, track, seg, scenario) {
  const entry = Math.min(42, (track.advisory[track.idx(seg.d0 + 8)] || 40) * 1.02)
  runner.reset({ d: seg.d0, x: 0, speed: entry })
  const entrySpeed = runner.speed
  let time = 0, wallTime = 0, maxYaw = 0, maxSlip = 0, maxAbsX = 0, lastSeq = 0, maxImpact = 0, dSide = -1, dFlipAt = 0, dImpacts = 0
  for (let i = 0; i < 240 * 20; i++) {
    const d = runner.d
    if (d >= seg.d1 || d < seg.d0 - 8) break
    const k = track.roadK[track.idx(d + 4)]
    const sign = k >= 0 ? 1 : -1
    let targetX = 0, gas = 0, brake = 0
    if (scenario === 'A') {
      targetX = clamp(k / 0.03, -1, 1) * 0.72
      const adv = Math.min(track.advisory[track.idx(d)], minAdvisory(track, d, 16))
      const targetSpeed = adv * 1.1
      if (runner.speed < targetSpeed - 0.8) gas = 1
      else if (runner.speed > targetSpeed + 0.8) { gas = 0; brake = clamp((runner.speed - targetSpeed) / 3.5, 0, 1) }
      else gas = 0.4
    } else if (scenario === 'B') {
      targetX = Math.abs(k) > 0.002 ? -sign * 1.25 : 0
      gas = 1
    } else if (scenario === 'C') {
      targetX = Math.abs(k) > 0.0025 ? -sign * 1.15 : 0
      const adv = Math.min(track.advisory[track.idx(d)], minAdvisory(track, d, 16))
      const targetSpeed = adv * 1.6
      if (runner.speed < targetSpeed - 0.8) gas = 1
      else if (runner.speed > targetSpeed + 0.8) { gas = 0; brake = clamp((runner.speed - targetSpeed) / 4, 0, 1) }
      else gas = 0.6
      if (Math.abs(k) > 0.012) { gas = 1; brake = 0 }
    } else {
      targetX = dSide * 1.65
      gas = 1
    }
    const look = clamp(8 + runner.speed * 0.2, 8, 20)
    const steer = purePursuit(runner, track, targetX, look)
    const tel = runner.step(STEP, { steer, gas, brake })
    time += STEP
    const curImpacts = runner.kind === 'v1' ? (finite(tel.lapWallImpacts) ? tel.lapWallImpacts : 0) : base.stats.impacts
    if (curImpacts > dImpacts) {
      dImpacts = curImpacts
      dSide = -dSide
      dFlipAt = time
    } else if (time - dFlipAt >= 1.1) {
      dSide = -dSide
      dFlipAt = time
    }
    if (tel.wallContactActive) wallTime += STEP
    maxYaw = Math.max(maxYaw, Math.abs(finite(tel.yawRate) ? tel.yawRate : runner.yaw))
    maxSlip = Math.max(maxSlip, Math.abs(finite(tel.bodySlipAngleDeg) ? tel.bodySlipAngleDeg : 0))
    maxAbsX = Math.max(maxAbsX, Math.abs(runner.x))
    if (tel.lastImpact && finite(tel.lastImpact.seq) && tel.lastImpact.seq > lastSeq) {
      lastSeq = tel.lastImpact.seq
      maxImpact = Math.max(maxImpact, finite(tel.lastImpact.speed) ? tel.lastImpact.speed : 0)
    }
  }
  const end = runner.telemetry
  const completed = runner.d >= seg.d1
  const exitSpeed = runner.speed
  let impacts = finite(end.lapWallImpacts) ? end.lapWallImpacts : 0
  let severe = finite(end.lapSevereImpacts) ? end.lapSevereImpacts : 0
  let clean = typeof end.lapClean === 'boolean' ? end.lapClean : impacts === 0
  if (runner.kind !== 'v1') {
    impacts = base.stats.impacts
    severe = base.stats.severe
    maxImpact = Math.max(maxImpact, base.stats.maxImpactSpeed)
    clean = severe === 0 && wallTime < 0.8
  }
  return {
    scenario, time, exitSpeedKmh: exitSpeed * 3.6, exitSpeed, entrySpeed, completed,
    wallTime, impacts, severe, maxImpact, maxYaw, maxSlip, maxAbsX, clean,
    safety: finite(end.safetyClampCount) ? end.safetyClampCount : 0
  }
}

function runAcceleration(runner, track, d0 = 4920) {
  runner.reset({ d: d0, x: 0, speed: 0 })
  let t100 = null, t200 = null, time = 0, wall = 0
  for (let i = 0; i < 240 * 20; i++) {
    const steer = runner.speed > 3 ? purePursuit(runner, track, 0, clamp(8 + runner.speed * 0.2, 8, 20)) : 0
    const tel = runner.step(STEP, { steer, gas: 1 })
    time += STEP
    if (tel.wallContactActive) wall += STEP
    const v = Math.hypot(tel.u, tel.w)
    if (t100 == null && v >= 100 / 3.6) t100 = time
    if (t200 == null && v >= 200 / 3.6) { t200 = time; break }
  }
  return { t100, t200, wall, exitKmh: runner.speed * 3.6, d: runner.d }
}

function runBraking(runner, track, kmh, opts = {}) {
  const absEnabled = opts.absEnabled ?? true
  runner.reset({ d: 4880, x: 0, speed: kmh / 3.6, wet: opts.wet ?? 0, rain: opts.rain ?? 0, absEnabled })
  const d0 = runner.d
  let time = 0, minPitch = 0, maxFront = 0, maxRear = 0, maxFrontComp = -Infinity, maxRearComp = -Infinity
  let frontCompAtMax = 0, rearCompAtMax = 0, minSlip = 0, minFrontSlip = 0, minRearSlip = 0
  let maxAx = 0, absSeen = false, absSteps = 0, lockSteps = 0, tcSeen = false, gripAt5 = null
  for (let i = 0; i < 240 * 10; i++) {
    const tel = runner.step(STEP, { steer: 0, gas: 0, brake: 1, absEnabled })
    if (finite(tel.pitchRad)) minPitch = Math.min(minPitch, tel.pitchRad)
    const fl = wheelAxle(tel, true), rl = wheelAxle(tel, false)
    if (fl > maxFront) {
      maxFront = fl
      frontCompAtMax = wheelAvg(tel, true, 'compression')
      rearCompAtMax = wheelAvg(tel, false, 'compression')
    }
    maxRear = Math.max(maxRear, rl)
    const cf = wheelAvg(tel, true, 'compression'), cr = wheelAvg(tel, false, 'compression')
    if (finite(cf)) maxFrontComp = Math.max(maxFrontComp, cf)
    if (finite(cr)) maxRearComp = Math.max(maxRearComp, cr)
    const fs = finite(tel.frontTireSlip) ? tel.frontTireSlip : 0
    const rs = finite(tel.rearTireSlip) ? tel.rearTireSlip : 0
    minSlip = Math.min(minSlip, fs, rs)
    minFrontSlip = Math.min(minFrontSlip, fs)
    minRearSlip = Math.min(minRearSlip, rs)
    if (Array.isArray(tel.wheels) && tel.wheels.some(w => w && w.locked)) lockSteps++
    if (tel.absActive) { absSeen = true; absSteps++ }
    if (tel.tcActive) tcSeen = true
    if (finite(tel.ax)) maxAx = Math.max(maxAx, Math.abs(tel.ax))
    if (i === 5 && Array.isArray(tel.wheels)) gripAt5 = tel.wheels.reduce((s, w) => s + (finite(w.load) ? w.load : 0), 0)
    time += STEP
    if (Math.hypot(tel.u, tel.w) < 0.5) break
  }
  const carParams = runner.kind === 'v1' ? runner.cp : base.params
  const G = runner.kind === 'v1' ? v1.config.G : 9.81
  const staticFront = carParams.M * G * carParams.FD
  return {
    dist: track.metresAt(runner.d) - track.metresAt(d0), time, minPitch,
    maxFront, maxRear, staticFront,
    maxFrontComp, maxRearComp, frontCompAtMax, rearCompAtMax,
    minSlip, minFrontSlip, minRearSlip, lockSteps, absSeen, absSteps, tcSeen, maxAx,
    endSpeed: runner.speed
  }
}

// ---------------------------------------------------------------------------
// Baseline suite
// ---------------------------------------------------------------------------
let baselineFairness = null
function runBaselineSuite() {
  group('Baseline physics (frozen main — reproduces pre-fix behaviour)')
  check('baseline loads; 8 makes and 18 cars initialise', () => {
    assert(BT.L === 6200, 'track L != 6200')
    assert(base.garage.length === 8, 'expected 8 makes')
    assert(base.roster.length === 18, 'expected 18 cars')
    for (const spec of base.garage) {
      base.selectCar(base.roster.find(r => r.spec === spec).number)
      const p = base.reset({ d: 500, speed: 30 })
      assert(finite(base.params.M) && finite(base.params.IZ) && base.params.gears.length === 6, 'bad car params')
      for (let i = 0; i < 60; i++) base.step(STEP, { gas: 0.3, steer: 0 })
      assert([p.u, p.w, p.r, base.d, base.x].every(finite), 'non-finite baseline state')
    }
    base.selectCar(31)
    return `L=${BT.L}, cars=${base.roster.length}, gearbox=${base.params.gears.map(g => g.toFixed(2)).join('/')}`
  })
  const accel = runAcceleration(makeBaseRunner(31), BT)
  check('baseline acceleration 0–100 / 0–200 km/h', () => {
    assert(accel.t100 > 0 && accel.t200 > accel.t100, 'invalid baseline acceleration times')
    return `0–100 ${f3(accel.t100)} s, 0–200 ${f3(accel.t200)} s`
  })
  const brk = [100, 180, 240].map(kmh => ({ kmh, ...runBraking(makeBaseRunner(31), BT, kmh) }))
  check('baseline braking distances (100/180/240 km/h)', () => {
    assert(brk[0].dist < brk[1].dist && brk[1].dist < brk[2].dist, 'baseline braking distance not monotonic')
    return brk.map(b => `${b.kmh} km/h → ${f1(b.dist)} m`).join(', ')
  })
  table('Baseline acceleration / braking', ['Metric', 'Value'], [
    ['0–100 km/h', f3(accel.t100) + ' s'],
    ['0–200 km/h', f3(accel.t200) + ' s'],
    ...brk.map(b => [`Brake ${b.kmh}→0 km/h`, `${f1(b.dist)} m (${f2(b.time)} s)`])
  ])

  check('baseline reproduces the wall-riding exploit (B/C/D faster than A)', () => {
    const rows = []
    const results = {}
    for (const seg of SEGMENTS) {
      results[seg.name] = {}
      for (const sc of ['A', 'B', 'C', 'D']) {
        const r = runScenario(makeBaseRunner(31), BT, seg, sc)
        results[seg.name][sc] = r
        rows.push([seg.label, sc, f3(r.time), f1(r.exitSpeedKmh), r.impacts, f1(r.maxImpact), f1(r.maxYaw), f2(r.wallTime), r.clean ? 'yes' : 'no'])
      }
    }
    baselineFairness = results
    table('Baseline fairness scenarios (same car/controller: A normal line, B wall-ride, C wall-assist, D repeated hits)', ['Segment', 'Scenario', 'Time s', 'Exit km/h', 'Impacts', 'Max hit m/s', 'Max yaw', 'Wall s', 'Clean'], rows)
    const segmentsWithCheat = SEGMENTS.filter(seg => {
      const r = results[seg.name]
      return ['B', 'C', 'D'].some(sc => r[sc].time < r.A.time)
    })
    assert(segmentsWithCheat.length >= 2, `expected wall exploit on >=2 segments, got ${segmentsWithCheat.length}`)
    const lis = results.Lisboa
    assert(Math.min(lis.B.time, lis.C.time, lis.D.time) < lis.A.time * 0.85, 'Lisboa wall-riding should clearly beat the normal line in baseline')
    return `exploit on ${segmentsWithCheat.map(s => s.name).join(', ')}; Lisboa A ${f2(lis.A.time)} s vs B ${f2(lis.B.time)} / C ${f2(lis.C.time)} / D ${f2(lis.D.time)} s`
  })
}

// ---------------------------------------------------------------------------
// V1 suite
// ---------------------------------------------------------------------------
function v1Car(number = 31) {
  const e = base.roster.find(r => r.number === number)
  return { entry: e, spec: e.spec, row: base.calibration[e.spec.id], cp: v1.physics.createCarParams(e.spec, base.calibration[e.spec.id], v1.config) }
}
function makeRawV1(number = 31, speed = 0, d = 500, x = 0, heading) {
  const c = v1Car(number)
  const p = v1.physics.createState(c.cp, speed)
  const pose = { d, x, heading: heading ?? v1.track.angle(d) }
  return { ...c, p, pose }
}
function rawStep(raw, input = {}, env = { wet: 0, rain: 0 }, h = STEP) {
  return v1.physics.stepVehicle(raw.p, raw.cp, v1.track, raw.pose, {
    steer: input.steer ?? 0, gas: input.gas ?? 0, brake: input.brake ?? 0, back: !!input.back,
    handbrake: input.handbrake ?? 0, absEnabled: input.absEnabled ?? true, tcEnabled: input.tcEnabled ?? true
  }, env, h, v1.config)
}

let brakingV1 = {}

function runV1Suite() {
  const T = v1.track
  const P = v1.physics
  const cfg = v1.config

  group('V1: configuration, car initialisation & suspension stability')
  check('config + track exports and advisory parity with baseline', () => {
    assert(cfg && typeof cfg === 'object', 'GuiaPhysicsConfig missing')
    assert(cfg.version === '1.0.0' && typeof cfg.configHash === 'string' && cfg.configHash.length > 0, 'version/configHash missing')
    for (const k of ['STEP', 'G', 'R', 'trackWidth', 'wall', 'brake', 'suspension', 'tire', 'steering', 'lsd', 'tc', 'fairness', 'cars'])
      assert(cfg[k] !== undefined, 'config missing ' + k)
    for (const [mat, e] of [['armco', 0.06], ['cement', 0.09], ['pack', 0.02]]) {
      assert(cfg.wall[mat] && cfg.wall[mat].e === e && finite(cfg.wall[mat].mu), 'wall material config mismatch ' + mat)
    }
    assert(cfg.suspension.rebound > cfg.suspension.bump * 1.5, 'rebound damping must exceed bump damping')
    for (const k of ['L', 'path', 'width', 'angles', 'curvature', 'lengths', 'runXY', 'slopes', 'verticalK', 'roadK', 'chain', 'sectorEnds', 'turns', 'advisory'])
      assert(T[k] !== undefined, 'track missing ' + k)
    for (const k of ['idx', 'wrap', 'diff', 'angle', 'half', 'lane', 'metresAt', 'stationAt', 'roadPlane', 'pointObj', 'sampleKerb', 'wallMaterialAt'])
      assert(typeof T[k] === 'function', 'track function missing ' + k)
    assert(T.L === 6200 && Math.abs(T.chain.at(-1) - 6120) < 1, 'track length unexpected')
    let maxAdvDiff = 0
    for (let i = 0; i < 6200; i++) maxAdvDiff = Math.max(maxAdvDiff, Math.abs(T.advisory[i] - BT.advisory[i]))
    assert(maxAdvDiff < 1e-9, 'advisory differs from frozen baseline: ' + maxAdvDiff)
    for (const d of [0, 500, 1084, 1900, 4690, 6100]) assertClose(T.half(d), BT.half(d), 1e-9, 'half mismatch')
    for (const d of [0, 500, 1084, 1900, 4690, 6100]) assertClose(T.angle(d), BT.angle(d), 1e-9, 'angle mismatch')
    return `version ${cfg.version} cfg ${cfg.configHash}, advisory maxΔ=${maxAdvDiff.toExponential(1)}`
  })

  check('all 8 makes initialise; 18 entries; normal frequencies satisfy ω·STEP < 0.3', () => {
    assert(base.garage.length === 8 && base.roster.length === 18, 'expected 8 makes / 18 entries')
    const nums = new Set(base.roster.map(r => r.number))
    assert(nums.size === 18, 'roster numbers not unique')
    let maxOmegaStep = 0
    const summary = []
    for (const spec of base.garage) {
      const cp = P.createCarParams(spec, base.calibration[spec.id], cfg)
      for (const k of ['M', 'IZ', 'CG', 'axle', 'FD', 'FRONT', 'REAR', 'brakeBias', 'brakeTorque', 'K', 'pitchI', 'rollI'])
        assert(finite(cp[k]) && cp[k] > 0, `car ${spec.make} bad param ${k}`)
      assert(cp.gears.length === 6 && cp.gears.every(g => finite(g) && g > 0), 'gears invalid')
      assert(cp.footprint.length === 8, 'footprint must have 8 vertices')
      assert(cp.FRONT + cp.REAR === cp.axle || Math.abs(cp.FRONT + cp.REAR - cp.axle) < 1e-9, 'wheelbase split mismatch')
      const heaveW = Math.sqrt(cp.K / cp.M)
      const pitchW = Math.sqrt(cp.K * cp.FRONT * cp.REAR / cp.pitchI)
      const rollW = Math.sqrt((cp.K / 4 + cfg.suspension.arbF + cfg.suspension.arbR) * cfg.trackWidth ** 2 / cp.rollI)
      assertClose(heaveW, 2 * Math.PI * cfg.suspension.heaveHz, 1e-6, 'heave frequency mismatch')
      assertClose(pitchW, 2 * Math.PI * cfg.suspension.pitchHz, 1e-6, 'pitch frequency mismatch')
      assertClose(rollW, 2 * Math.PI * cfg.suspension.rollHz, 1e-6, 'roll frequency mismatch')
      maxOmegaStep = Math.max(maxOmegaStep, heaveW * STEP, pitchW * STEP, rollW * STEP)
      // 1 s driving + 0.5 s settle: finite and non-negative loads.
      const raw = makeRawV1(base.roster.find(r => r.spec === spec).number, 30, 500)
      for (let i = 0; i < 240; i++) rawStep(raw, { gas: 0.25, steer: 0 })
      const p = raw.p
      assert([p.u, p.w, p.r, p.pitch, p.heave, p.rollAngle, p.pitchRate, p.heaveRate, p.rollRate].every(finite), `car ${spec.make} produced non-finite state`)
      for (const w of p.wheels) {
        assert(finite(w.load) && w.load >= 0, `car ${spec.make} negative/NaN wheel load`)
        assert(finite(w.suspZ) && finite(w.suspVz) && finite(w.dampingForce), `car ${spec.make} suspension non-finite`)
      }
      summary.push({ make: spec.make, M: cp.M, wStep: (heaveW * STEP).toFixed(4) })
    }
    assert(maxOmegaStep < 0.3, `ω·STEP too large: ${maxOmegaStep}`)
    return `max ω·STEP=${maxOmegaStep.toFixed(5)} (limit 0.3); 8/8 makes finite`
  })

  check('suspension settles at rest with static wheel loads summing to M·g', () => {
    const raw = makeRawV1(31, 0, 500)
    for (let i = 0; i < 240; i++) rawStep(raw, {})
    const p = raw.p
    const M = raw.cp.M
    const sumLoad = p.wheels.reduce((s, w) => s + w.load, 0)
    assert(Math.abs(p.heave) < 2e-4 && Math.abs(p.pitch) < 2e-4 && Math.abs(p.rollAngle) < 2e-4, `rest attitude not settled: heave=${p.heave} pitch=${p.pitch} roll=${p.rollAngle}`)
    assertClose(sumLoad, M * cfg.G, M * cfg.G * 0.01, 'wheel loads do not sum to weight')
    assert(p.wheels.every(w => w.load > 0), 'unloaded wheel at rest')
    return `heave ${p.heave.toExponential(1)}, pitch ${p.pitch.toExponential(1)}, Σload ${sumLoad.toFixed(0)} N`
  })

  group('V1: acceleration, braking, ABS & weight transfer')
  const accelBase = runAcceleration(makeBaseRunner(31), BT)
  const accelV1 = runAcceleration(makeV1Runner(31), T)
  check('straight-line acceleration 0–100 / 0–200 km/h (V1)', () => {
    assert(accelV1.wall === 0, 'acceleration run touched a wall')
    assert(accelV1.t100 != null && accelV1.t200 != null, 'did not reach 200 km/h')
    assert(accelV1.t100 > 2.0 && accelV1.t100 < 5.0, `0–100 unexpected: ${accelV1.t100}`)
    assert(accelV1.t200 > accelV1.t100 + 2 && accelV1.t200 < 14, `0–200 unexpected: ${accelV1.t200}`)
    return `0–100 ${f3(accelV1.t100)} s (baseline ${f3(accelBase.t100)}), 0–200 ${f3(accelV1.t200)} s (baseline ${f3(accelBase.t200)})`
  })
  table('Acceleration comparison', ['Run', '0–100 km/h', '0–200 km/h', 'Exit km/h'], [
    ['Baseline (main)', f3(accelBase.t100) + ' s', f3(accelBase.t200) + ' s', f1(accelBase.exitKmh)],
    ['V1', f3(accelV1.t100) + ' s', f3(accelV1.t200) + ' s', f1(accelV1.exitKmh)]
  ])

  for (const kmh of [100, 180, 240]) {
    brakingV1[kmh] = {
      on: runBraking(makeV1Runner(31), T, kmh, { absEnabled: true }),
      off: runBraking(makeV1Runner(31), T, kmh, { absEnabled: false }),
      base: runBraking(makeBaseRunner(31), BT, kmh)
    }
  }
  check('braking 100/180/240 km/h: ABS on vs off, locking and grip limit', () => {
    const dists = [100, 180, 240].map(k => brakingV1[k].on.dist)
    assert(dists[0] < dists[1] && dists[1] < dists[2], 'braking distance must grow with speed: ' + dists.map(f1).join(','))
    assert(dists[0] > 18 && dists[0] < 50, '100 km/h braking distance out of range: ' + dists[0])
    assert(dists[2] > 80 && dists[2] < 220, '240 km/h braking distance out of range: ' + dists[2])
    for (const k of [100, 180, 240]) {
      const on = brakingV1[k].on, off = brakingV1[k].off
      assert(on.absSeen, `ABS never active at ${k} km/h`)
      assert(!off.absSeen, `ABS active even when disabled at ${k} km/h`)
      assert(on.lockSteps === 0, `ABS on locked wheels at ${k}: ${on.lockSteps}`)
      assert(off.lockSteps > 10 && off.minSlip < -0.8, `ABS off should lock wheels at ${k}: minSlip=${off.minSlip}`)
      assert(on.minSlip > -0.85, `ABS on slip too high at ${k}: ${on.minSlip}`)
      assert(on.dist <= off.dist + 0.5, `ABS on should not brake worse at ${k}: on=${on.dist} off=${off.dist}`)
      assert(on.maxAx > 12 && on.maxAx < 32, `deceleration not grip-limited at ${k}: ${on.maxAx}`)
    }
    return dists.map((d, i) => `${[100, 180, 240][i]} km/h: on ${f1(d)} m / off ${f1(brakingV1[[100, 180, 240][i]].off.dist)} m`).join(', ')
  })
  check('weight transfer under braking: nose-down pitch, front load/compression > rear', () => {
    const r = brakingV1[180].on
    assert(r.minPitch < -0.005, `brake dive pitch too small: ${r.minPitch}`)
    assert(r.maxFront > r.maxRear * 1.5, `front load not dominant: ${r.maxFront} vs ${r.maxRear}`)
    assert(r.maxFront > r.staticFront * 1.2, `front load did not rise above static: ${r.maxFront} vs ${r.staticFront}`)
    assert(r.frontCompAtMax > r.rearCompAtMax + 0.004, `front compression should exceed rear: ${r.frontCompAtMax} vs ${r.rearCompAtMax}`)
    assert(r.maxFrontComp > r.maxRearComp, `front compression max <= rear: ${r.maxFrontComp} vs ${r.maxRearComp}`)
    return `pitch ${f3(r.minPitch)} rad, front load ${f0(r.maxFront)} N vs rear ${f0(r.maxRear)} N, comp F ${f1(r.frontCompAtMax * 1000)} mm / R ${f1(r.rearCompAtMax * 1000)} mm`
  })
  {
    const rows = []
    for (const k of [100, 180, 240]) {
      const v = brakingV1[k]
      rows.push([`${k} km/h`, f1(v.on.dist), f1(v.off.dist), f1(v.base.dist), f3(v.on.time), f3(v.off.time), f3(v.on.minPitch), f1(v.on.maxAx)])
    }
    table('Braking comparison (distance m, time s)', ['Speed', 'V1 ABS on', 'V1 ABS off', 'Baseline', 'V1 t on', 'V1 t off', 'Brake pitch rad', 'Max |ax| m/s²'], rows)
  }

  group('V1: suspension damping, pitch/roll response & kerb excitation')
  check('acceleration squat: nose-up pitch and rear compression > front', () => {
    const r = makeV1Runner(31)
    r.reset({ d: 4920, x: 0, speed: 5 })
    let maxPitch = -Infinity, maxFront = -Infinity, maxRear = -Infinity
    for (let i = 0; i < 180; i++) {
      const tel = r.step(STEP, { gas: 1, steer: 0 })
      maxPitch = Math.max(maxPitch, tel.pitchRad)
      maxFront = Math.max(maxFront, wheelAvg(tel, true, 'compression'))
      maxRear = Math.max(maxRear, wheelAvg(tel, false, 'compression'))
    }
    assert(maxPitch > 0.002, `acceleration squat pitch too small: ${maxPitch}`)
    assert(maxRear > maxFront + 0.003, `rear should compress more under power: F=${maxFront} R=${maxRear}`)
    return `pitch +${f4(maxPitch)} rad, rear comp ${f1(maxRear * 1000)} mm vs front ${f1(maxFront * 1000)} mm`
  })
  check('steady-state cornering: right turn (fy > 0) rolls > 0 and loads outer (left, Y < 0) wheels more than inner', () => {
    const run = steer => {
      const r = makeV1Runner(31)
      r.reset({ d: 4920, x: 0, speed: 25 })
      let tel = null, wall = 0
      for (let i = 0; i < 240; i++) {
        tel = r.step(STEP, { steer, gas: 0.3 })
        if (tel.wallContactActive) wall++
      }
      const left = tel.wheels.filter(w => w.Y < 0).reduce((s, w) => s + w.load, 0)
      const right = tel.wheels.filter(w => w.Y > 0).reduce((s, w) => s + w.load, 0)
      return { r, tel, wall, left, right, fy: r.phys.fy, roll: r.phys.rollAngle }
    }
    const rightTurn = run(0.1)
    assert(rightTurn.wall === 0, `right-turn run touched wall (${rightTurn.wall} steps)`)
    assert(rightTurn.fy > 0, `expected fy > 0 for right turn, got ${rightTurn.fy}`)
    assert(rightTurn.roll > 0 && rightTurn.tel.rollRad > 0, `right turn rollAngle must be > 0 (right side rises): ${rightTurn.roll} / ${rightTurn.tel.rollRad}`)
    assert(rightTurn.left > rightTurn.right, `outer (left, Y<0) load ${rightTurn.left.toFixed(0)} N must exceed inner (right) ${rightTurn.right.toFixed(0)} N`)
    const leftTurn = run(-0.1)
    assert(leftTurn.wall === 0, `left-turn run touched wall (${leftTurn.wall} steps)`)
    assert(leftTurn.fy < 0, `expected fy < 0 for left turn, got ${leftTurn.fy}`)
    assert(leftTurn.roll < 0 && leftTurn.tel.rollRad < 0, `left turn rollAngle must be < 0: ${leftTurn.roll} / ${leftTurn.tel.rollRad}`)
    assert(leftTurn.right > leftTurn.left, `outer (right, Y>0) load ${leftTurn.right.toFixed(0)} N must exceed inner (left) ${leftTurn.left.toFixed(0)} N`)
    return `right: fy ${rightTurn.fy.toFixed(0)} N, roll ${f4(rightTurn.roll)} rad, L ${f0(rightTurn.left)} > R ${f0(rightTurn.right)} N; left: roll ${f4(leftTurn.roll)} rad, R ${f0(leftTurn.right)} > L ${f0(leftTurn.left)} N`
  })
  check('compression vs rebound damping asymmetry (rebound > bump)', () => {
    const run = hr => {
      const r = makeV1Runner(31)
      r.reset({ d: 500, x: 0, speed: 20 })
      r.phys.heaveRate = hr
      const tel = r.step(STEP, {})
      return wheelAvg(tel, true, 'dampingForce')
    }
    const comp = run(-0.05), reb = run(0.05)
    assert(comp > 0, 'compression damping force should be positive, got ' + comp)
    assert(reb < 0, 'rebound damping force should be negative, got ' + reb)
    const ratio = Math.abs(reb / comp)
    const expected = cfg.suspension.rebound / cfg.suspension.bump
    assert(ratio > 1.5, `rebound/bump damping ratio too small: ${ratio}`)
    assertClose(ratio, expected, 0.25, 'damping ratio should match config rebound/bump')
    return `bump ${f1(comp)} N vs rebound ${f1(reb)} N (ratio ${f2(ratio)}, config ${f2(expected)})`
  })
  check('brake release recovers without sustained oscillation', () => {
    const r = makeV1Runner(31)
    r.reset({ d: 4880, x: 0, speed: 160 / 3.6 })
    for (let i = 0; i < 144; i++) r.step(STEP, { brake: 1 })
    let lastPitch = r.phys.pitch, signChanges = 0, maxLate = 0
    for (let i = 0; i < 480; i++) {
      const tel = r.step(STEP, { gas: 0.1, steer: 0 })
      if ((tel.pitchRad > 0) !== (lastPitch > 0)) signChanges++
      lastPitch = tel.pitchRad
      if (i > 240) maxLate = Math.max(maxLate, Math.abs(tel.pitchRad))
    }
    assert(signChanges <= 8, `too many pitch oscillations after release: ${signChanges}`)
    assert(Math.abs(r.phys.pitch) < 0.002, `pitch does not settle: ${r.phys.pitch}`)
    assert(maxLate < 0.002, `late pitch oscillation too large: ${maxLate}`)
    return `sign changes ${signChanges}, final |pitch| ${Math.abs(r.phys.pitch).toExponential(1)} rad`
  })
  check('kerb excitation: kerbIntensity, wheel onKerb, damping and compression variation', () => {
    const z = 1084
    const x0 = (T.half(z) - 1.14) / T.lane(z)
    const r = makeV1Runner(31)
    r.reset({ d: 1072, x: x0, speed: 30 })
    let maxKerb = 0, onKerbSteps = 0, minLoad = Infinity, compMin = Infinity, compMax = -Infinity, maxDamping = 0, height = 0
    for (let i = 0; i < 420; i++) {
      const tel = r.step(STEP, { steer: (x0 - r.x) * 1.5, gas: 0.35 })
      maxKerb = Math.max(maxKerb, tel.kerbIntensity)
      if (tel.wheels.some(w => w.onKerb)) onKerbSteps++
      for (const w of tel.wheels) {
        minLoad = Math.min(minLoad, w.load)
        compMin = Math.min(compMin, w.compression)
        compMax = Math.max(compMax, w.compression)
        maxDamping = Math.max(maxDamping, Math.abs(w.dampingForce))
        height = Math.max(height, w.kerbHeight)
        assert(finite(w.load) && w.load >= 0, 'kerb produced negative/NaN load')
      }
      assert(finite(tel.heaveM) && finite(tel.pitchRad) && finite(tel.rollRad), 'kerb produced non-finite attitude')
    }
    assert(maxKerb > 0.1, `kerbIntensity too low: ${maxKerb}`)
    assert(onKerbSteps >= 10, `wheels on kerb too few steps: ${onKerbSteps}`)
    assert(height > 0, 'kerbHeight never positive')
    assert(compMax - compMin > 0.005, `suspension compression did not react to kerb: ${compMin}..${compMax}`)
    assert(maxDamping > 200, `kerb damping force too small: ${maxDamping}`)
    assert(minLoad >= 0 && minLoad < 1000, `kerb wheel load not preserved/limited: ${minLoad}`)
    return `kerbIntensity max ${f2(maxKerb)}, onKerb steps ${onKerbSteps}, comp range ${f1(compMin * 1000)}..${f1(compMax * 1000)} mm`
  })

  group('V1: cornering, trail braking, slip & recovery')
  check('trail braking deepens front load & yaw response vs coasting (both pedals remain live)', () => {
    const run = brake => {
      const r = makeV1Runner(31)
      r.reset({ d: 1832, x: 0, speed: 32 })
      let fl = 0, rl = 0, yaw = 0, fa = 0, steps = 0, h0 = r.heading, throttle = 0, brakePedal = 0
      for (let i = 0; i < 120; i++) {
        const tel = r.step(STEP, { steer: 0.22, gas: 0.15, brake })
        const fL = wheelAxle(tel, true), rL = wheelAxle(tel, false)
        fl += fL; rl += rL; yaw += Math.abs(tel.yawRate); fa += Math.abs(tel.frontSlipAngleDeg)
        throttle = tel.throttle; brakePedal = tel.brake; steps++
      }
      return { fl: fl / steps, rl: rl / steps, yaw: yaw / steps, heading: r.heading - h0, fa: fa / steps, throttle, brakePedal, speed: r.speed * 3.6 }
    }
    const coast = run(0), trail = run(0.35)
    assert(trail.fl > coast.fl * 1.08, `trail braking did not increase front load: ${trail.fl} vs ${coast.fl}`)
    assert(trail.rl < coast.rl * 0.94, `trail braking did not unload rear: ${trail.rl} vs ${coast.rl}`)
    assert(trail.yaw > coast.yaw * 1.15, `trail braking did not add yaw response: ${trail.yaw} vs ${coast.yaw}`)
    assert(trail.heading > coast.heading * 1.15, `trail braking did not rotate car more: ${trail.heading} vs ${coast.heading}`)
    assert(trail.throttle > 0.10 && trail.brakePedal > 0.25, `overlapping gas/brake were cut off: gas=${trail.throttle} brake=${trail.brakePedal}`)
    return `front load ${f0(coast.fl)}→${f0(trail.fl)} N, yaw ${f2(coast.yaw)}→${f2(trail.yaw)} rad/s, Δheading ${f2(coast.heading)}→${f2(trail.heading)} rad, gas ${f2(trail.throttle)}/brake ${f2(trail.brakePedal)}`
  })
  check('understeer: high-speed full steering saturates front, state UNDERSTEER', () => {
    const r = makeV1Runner(31)
    r.reset({ d: 1052, x: 0, speed: 42 })
    const states = new Set()
    let maxF = 0, maxR = 0, sumF = 0, sumR = 0, sumFUse = 0, sumRUse = 0, n = 0
    for (let i = 0; i < 180; i++) {
      const tel = r.step(STEP, { steer: 1, gas: 0.15 })
      states.add(tel.currentVehicleState)
      maxF = Math.max(maxF, Math.abs(tel.frontSlipAngleDeg))
      maxR = Math.max(maxR, Math.abs(tel.rearSlipAngleDeg))
      sumF += Math.abs(tel.frontSlipAngleDeg); sumR += Math.abs(tel.rearSlipAngleDeg); sumFUse += tel.frontGripUsage; sumRUse += tel.rearGripUsage; n++
    }
    assert(states.has('UNDERSTEER'), `vehicle state never UNDERSTEER: ${[...states].join(',')}`)
    assert(maxF > maxR * 1.5, `front slip angle should dominate rear: F=${f1(maxF)} R=${f1(maxR)}`)
    assert(sumFUse / n > sumRUse / n * 1.02, `front grip usage should exceed rear: ${sumFUse / n} vs ${sumRUse / n}`)
    assert(r.x < 0.5, 'understeering car should run wide toward the outside')
    return `states ${[...states].join('/')}, max slip angle F ${f1(maxF)}° R ${f1(maxR)}°, usage F ${f2(sumFUse / n)} R ${f2(sumRUse / n)}`
  })
  check('handbrake-induced controllable slide, counter-steer + throttle recovery', () => {
    const r = makeV1Runner(31)
    r.reset({ d: 5000, x: 0, speed: 20 })
    const states = new Set()
    let peak = 0, peakAt = 0, hbLocked = false, hbRearSlip = 0, maxRearAngle = 0, maxFrontAngle = 0
    for (let i = 0; i < 220; i++) {
      let inp
      if (i < 45) inp = { steer: 0.8, gas: 0.1, handbrake: 1 }
      else inp = { steer: -0.35, gas: 0.25, handbrake: 0 }
      const tel = r.step(STEP, inp)
      states.add(tel.currentVehicleState)
      const b = Math.abs(tel.bodySlipAngleDeg)
      if (b > peak) { peak = b; peakAt = i }
      maxRearAngle = Math.max(maxRearAngle, Math.abs(tel.rearSlipAngleDeg))
      maxFrontAngle = Math.max(maxFrontAngle, Math.abs(tel.frontSlipAngleDeg))
      if (i < 45) {
        if (tel.wheels.some(w => !w.front && w.locked)) hbLocked = true
        hbRearSlip = Math.min(hbRearSlip, tel.rearTireSlip)
      }
    }
    const tel = r.telemetry
    const endBeta = Math.abs(tel.bodySlipAngleDeg)
    assert(hbLocked && hbRearSlip < -0.8, `handbrake did not lock rear wheels: slip=${hbRearSlip}`)
    assert(peak >= 8, `handbrake + steer did not create a real slide: peak β ${f1(peak)}°`)
    assert(maxRearAngle >= maxFrontAngle * 0.9, `rear slip angle should exceed front in the slide: R=${f1(maxRearAngle)} F=${f1(maxFrontAngle)}`)
    assert(endBeta < 4 && endBeta < peak * 0.45, `counter-steer did not recover: peak ${f1(peak)}° → end ${f1(endBeta)}°`)
    assert(!['SPIN_OUT', 'WALL_CONTACT'].includes(tel.currentVehicleState), `car did not return to a stable state: ${tel.currentVehicleState}`)
    assert(Math.abs(r.x) < 0.95, 'recovery run drifted off track')
    return `peak β ${f1(peak)}° at step ${peakAt} → final ${f1(endBeta)}° (${tel.currentVehicleState}), rear locked ${hbLocked}`
  })
  check('counter-steer recovers an induced slip state (β decreases)', () => {
    const run = steer => {
      const raw = makeRawV1(31, 24, 500)
      raw.p.w = -4.23; raw.p.r = 0.65
      for (let i = 0; i < 90; i++) rawStep(raw, { steer })
      return { beta: Math.abs(P.getTelemetry(raw.p).bodySlipAngleDeg), r: raw.p.r }
    }
    const hold = run(0), counter = run(-0.6)
    assert(counter.beta < hold.beta * 0.6, `counter-steer should reduce body slip: hold ${f1(hold.beta)}° vs counter ${f1(counter.beta)}°`)
    assert(counter.beta < 8, `counter-steer did not stabilize slip: ${f1(counter.beta)}°`)
    return `|β| ${f1(hold.beta)}° (no counter-steer) → ${f1(counter.beta)}° (counter-steer), yaw ${f2(hold.r)}→${f2(counter.r)}`
  })
  check('handbrake bypasses ABS & TC; rear wheels lock', () => {
    const r = makeV1Runner(31)
    r.reset({ d: 5000, x: 0, speed: 25 })
    let rearLocked = false, abs = false, tc = false, minRear = 0, minFront = 0
    for (let i = 0; i < 60; i++) {
      const tel = r.step(STEP, { handbrake: 1, absEnabled: true, tcEnabled: true })
      minRear = Math.min(minRear, tel.rearTireSlip)
      minFront = Math.min(minFront, tel.frontTireSlip)
      if (tel.wheels.some(w => !w.front && w.locked)) rearLocked = true
      if (tel.absActive) abs = true
      if (tel.tcActive) tc = true
    }
    assert(rearLocked && minRear < -0.8, `handbrake rear lock missing: ${minRear}`)
    assert(!abs, 'handbrake must bypass ABS')
    assert(!tc, 'handbrake must bypass TC')
    assert(minFront > -0.6, `handbrake should not lock front wheels: ${minFront}`)
    return `rear slip ${f2(minRear)}, rear locked ${rearLocked}, ABS ${abs}, TC ${tc}`
  })
  check('TC independence: wet straight-line launch', () => {
    const run = tcEnabled => {
      const r = makeV1Runner(31, { wet: 1 })
      r.reset({ d: 4920, x: 0, speed: 3, wet: 1 })
      let maxRear = 0, tcSeen = false
      for (let i = 0; i < 180; i++) {
        const tel = r.step(STEP, { gas: 1, steer: 0, tcEnabled })
        maxRear = Math.max(maxRear, Math.abs(tel.rearTireSlip))
        if (tel.tcActive) tcSeen = true
      }
      return { maxRear, tcSeen }
    }
    const on = run(true), off = run(false)
    assert(on.tcSeen && !off.tcSeen, `TC active flags wrong: on=${on.tcSeen} off=${off.tcSeen}`)
    assert(on.maxRear < 0.8, `TC on should cap rear slip: ${on.maxRear}`)
    assert(off.maxRear > 1.5, `TC off should spin rear wheels: ${off.maxRear}`)
    assert(off.maxRear > on.maxRear * 3, 'TC effect too small')
    return `rear slip TC on ${f2(on.maxRear)} vs off ${f2(off.maxRear)} (wet=1.0)`
  })
  check('high-speed keyboard tap stability (150 ms full steer @ 180 km/h)', () => {
    const r = makeV1Runner(31)
    r.reset({ d: 400, x: 0, speed: 50 })
    let maxSteerDeg = 0, wallHit = false, maxLatG = 0
    for (let i = 0; i < 240; i++) {
      const tel = r.step(STEP, { steer: i < 36 ? 1 : 0, gas: 1, absEnabled: true, tcEnabled: true })
      maxSteerDeg = Math.max(maxSteerDeg, Math.abs(tel.steerRad) * 180 / Math.PI)
      maxLatG = Math.max(maxLatG, Math.abs(tel.ay) / 9.81)
      if (tel.wallContactActive) wallHit = true
    }
    assert(maxSteerDeg < 5.0, `high-speed steer too sensitive: ${f2(maxSteerDeg)}°`)
    assert(!wallHit, '150 ms keyboard tap at 180 km/h slammed into barrier')
    return `maxSteer ${f2(maxSteerDeg)}°, maxLat ${f2(maxLatG)} g, endX ${f2(r.x * T.lane(r.d))} m, wallHit ${wallHit}`
  })
  check('medium-speed hold-and-release cornering linearity (100 km/h)', () => {
    const openTrack = Object.assign(Object.create(T), { half: () => 500, lane: () => 500 })
    const c = v1Car(31)
    const p = P.createState(c.cp, 27.8)
    const q = { d: 400, x: 0, heading: openTrack.angle(400) }
    let ayHold = 0, maxAyAfter = 0, maxFrontAng = 0
    for (let i = 0; i < 200; i++) {
      P.stepVehicle(p, c.cp, openTrack, q, { steer: i < 120 ? 1 : 0, gas: 1, absEnabled: true, tcEnabled: true }, { wet: 0 }, STEP, cfg)
      const tel = P.getTelemetry(p)
      maxFrontAng = Math.max(maxFrontAng, Math.abs(tel.frontSlipAngleDeg))
      if (i === 119) ayHold = Math.abs(tel.ay) / 9.81
      if (i >= 120) maxAyAfter = Math.max(maxAyAfter, Math.abs(tel.ay) / 9.81)
    }
    const ayJump = maxAyAfter - ayHold
    assert(maxFrontAng < 14, `front slip angle washed out: ${f1(maxFrontAng)}°`)
    assert(ayJump <= 0.15, `cornering snapped on key release: ay ${f2(ayHold)}g -> ${f2(maxAyAfter)}g (+${f2(ayJump)}g)`)
    return `maxFrontAng ${f1(maxFrontAng)}°, ayHold ${f2(ayHold)} g -> maxAfter ${f2(maxAyAfter)} g (Δ+${f2(ayJump)} g)`
  })
  check('full-throttle handbrake clutch-kick & sustained keyboard drift (TC on)', () => {
    const openTrack = Object.assign(Object.create(T), { half: () => 500, lane: () => 500 })
    const c = v1Car(31)
    const p = P.createState(c.cp, 22.2)
    const q = { d: 400, x: 0, heading: openTrack.angle(400) }
    let minHbRpm = Infinity, rearLocked = false, peakBeta = 0, driftSec = 0, maxYaw = 0, steerCmd = 0
    for (let i = 0; i < 600; i++) {
      const sec = i * STEP
      const beta = Math.atan2(p.w, Math.abs(p.u) + 0.01) * 180 / Math.PI
      const hb = sec < 0.22 ? 1 : 0
      if (i % 14 === 0) {
        if (sec < 0.25) steerCmd = 1
        else if (sec < 1.7) steerCmd = (beta < -22 || p.r > 1.2) ? -1 : (beta > -14 && p.r < 0.8) ? 1 : 0
        else steerCmd = (beta < -3 || p.r > 0.25) ? -1 : (beta > 3 || p.r < -0.25) ? 1 : 0
      }
      P.stepVehicle(p, c.cp, openTrack, q, { steer: steerCmd, gas: 1, handbrake: hb, absEnabled: true, tcEnabled: true }, { wet: 0 }, STEP, cfg)
      const tel = P.getTelemetry(p)
      const b = Math.abs(tel.bodySlipAngleDeg)
      if (hb) {
        minHbRpm = Math.min(minHbRpm, tel.rpm)
        if (tel.wheels.some(w => !w.front && w.locked)) rearLocked = true
      }
      peakBeta = Math.max(peakBeta, b)
      maxYaw = Math.max(maxYaw, Math.abs(tel.yawRate))
      if (b >= 10 && b <= 38) driftSec += STEP
    }
    const endBeta = Math.abs(P.getTelemetry(p).bodySlipAngleDeg)
    assert(minHbRpm > 4500, `engine bogged down under handbrake: min RPM ${f0(minHbRpm)}`)
    assert(rearLocked, 'rear wheels did not lock under full-throttle handbrake clutch-kick')
    assert(driftSec >= 0.8, `sustained drift too short: ${f2(driftSec)} s`)
    assert(peakBeta < 42 && maxYaw < 2.6, `drift spun out: peakBeta ${f1(peakBeta)}°, maxYaw ${f2(maxYaw)}`)
    return `HB minRPM ${f0(minHbRpm)}, peak β ${f1(peakBeta)}°, drift ${f2(driftSec)} s, maxYaw ${f2(maxYaw)} rad/s, exit β ${f1(endBeta)}°`
  })
  check('human-keyboard handbrake drift (Space+D hold & counter-steer recovery without spinout)', () => {
    const openTrack = Object.assign(Object.create(T), { half: () => 500, lane: () => 500 })
    const runDrift = (holdSec, counterSec, totalSec) => {
      const c = v1Car(31)
      const p = P.createState(c.cp, 110 / 3.6)
      const q = { d: 400, x: 0, heading: openTrack.angle(400) }
      let rearLocked = false, maxB = 0, driftSec = 0
      const steps = Math.round(totalSec / STEP)
      for (let i = 0; i < steps; i++) {
        const sec = i * STEP
        const hb = sec < holdSec ? 1 : 0
        const steer = sec < holdSec ? 1 : (sec < holdSec + counterSec ? -1 : 0)
        P.stepVehicle(p, c.cp, openTrack, q, { steer, gas: 1, brake: 0, handbrake: hb, absEnabled: true, tcEnabled: true }, { wet: 0 }, STEP, cfg)
        const tel = P.getTelemetry(p)
        const b = Math.abs(tel.bodySlipAngleDeg)
        if (hb && tel.wheels.some(w => !w.front && w.locked)) rearLocked = true
        maxB = Math.max(maxB, b)
        if (b >= 10 && b <= 38) driftSec += STEP
      }
      const end = P.getTelemetry(p)
      return { rearLocked, maxB, driftSec, endBeta: Math.abs(end.bodySlipAngleDeg), endSpeedKmh: end.speedKmh }
    }
    const neutral = runDrift(0.50, 0, 2.50)
    assert(neutral.rearLocked, 'handbrake did not lock rear wheels during 0.50s hold')
    assert(neutral.maxB >= 18 && neutral.maxB < 42, `0.50s Space+D drift angle out of range: ${f1(neutral.maxB)}°`)
    assert(neutral.driftSec >= 0.5, `0.50s Space+D drift duration too short: ${f2(neutral.driftSec)} s`)
    assert(neutral.endBeta < 5, `0.50s Space+D did not settle cleanly: endBeta=${f1(neutral.endBeta)}°`)
    assert(neutral.endSpeedKmh > 100, `0.50s Space+D bogged speed down: ${f1(neutral.endSpeedKmh)} km/h`)

    const counter = runDrift(0.40, 0.40, 2.50)
    assert(counter.rearLocked, 'handbrake did not lock rear wheels during 0.40s+counter test')
    assert(counter.maxB < 38, `counter-steer triggered snap spinout: maxB=${f1(counter.maxB)}°`)
    assert(counter.endBeta < 5, `counter-steer did not settle cleanly: endBeta=${f1(counter.endBeta)}°`)
    assert(counter.endSpeedKmh > 110, `counter-steer lost too much speed: ${f1(counter.endSpeedKmh)} km/h`)
    return `neutral maxB ${f1(neutral.maxB)}° (${f2(neutral.driftSec)} s, exit ${f0(neutral.endSpeedKmh)} km/h); counter maxB ${f1(counter.maxB)}° (exit ${f0(counter.endSpeedKmh)} km/h)`
  })

  group('V1: continuous wetness gradient')
  const wetLevels = [0, 0.54, 0.78, 1.0]
  const wetRuns = wetLevels.map(wet => {
    const r = makeV1Runner(31, { wet })
    r.reset({ d: 4880, x: 0, speed: 160 / 3.6, wet, rain: wet >= 1 ? 1 : wet >= 0.78 ? 0.6 : 0 })
    const d0 = r.d
    let grip5 = null, step = 0
    for (; step < 240 * 10; step++) {
      const tel = r.step(STEP, { brake: 1, steer: 0 })
      if (step === 5) grip5 = tel.frontGripAvail + tel.rearGripAvail
      if (Math.hypot(tel.u, tel.w) < 0.5) break
    }
    return { wet, dist: T.metresAt(r.d) - T.metresAt(d0), grip5, time: step * STEP }
  })
  check('wet gradient: braking distance increases, grip decreases (dry > clearing > light rain > heavy rain)', () => {
    const gripRef = wetRuns[0].grip5
    for (let i = 1; i < wetRuns.length; i++) {
      assert(wetRuns[i].dist > wetRuns[i - 1].dist * 1.02, `braking distance not increasing at wet=${wetRuns[i].wet}: ${wetRuns.map(r => f1(r.dist)).join(',')}`)
      assert(wetRuns[i].grip5 < wetRuns[i - 1].grip5 * 0.995, `grip availability not decreasing at wet=${wetRuns[i].wet}: ${wetRuns.map(r => f0(r.grip5)).join(',')}`)
    }
    const loss = 1 - wetRuns[3].grip5 / gripRef
    assert(loss > 0.20 && loss < 0.30, `heavy rain grip loss unexpected: ${(loss * 100).toFixed(1)}%`)
    assert(wetRuns[1].grip5 / gripRef > 0.82 && wetRuns[1].grip5 / gripRef < 0.93, 'after-rain grip loss unexpected')
    return wetRuns.map(r => `wet ${r.wet}: ${f1(r.dist)} m (grip ${(r.grip5 / gripRef * 100).toFixed(1)}%)`).join('; ')
  })
  table('Wetness gradient (160→0 km/h, ABS on)', ['wetness', 'Braking distance m', 'Grip availability N', 'Grip vs dry', 'Time s'], wetRuns.map(r => [
    r.wet.toFixed(2), f1(r.dist), f0(r.grip5), (r.grip5 / wetRuns[0].grip5 * 100).toFixed(1) + '%', f2(r.time)
  ]))

  group('V1: collision physics (energy, impulses, severity, sustained contact)')
  check('randomized solver invariant: KE+RE never increases; λN≥0, |λT|≤μλN; safetyClamp=0', () => {
    let n = 0, maxGain = -Infinity, safety = 0, badLambda = 0
    const c = v1Car(31)
    for (const d of [1084, 1900, 4690, 5000]) for (const side of [-1, 1]) for (let j = 0; j < 12; j++) {
      const p = P.createState(c.cp, 46)
      const ang = (j / 11) * 1.4 - 0.7
      const extent = Math.max(...c.cp.footprint.map(([X, Y]) => X * Math.sin(ang) + side * Y * Math.cos(ang)))
      const q = { d, off: side * (T.half(d) - extent + 0.07), heading: T.angle(d) + ang * side }
      p.w = side * (j % 6); p.r = side * Math.sin(j) * 2
      const before = P.getTelemetry(p).totalEnergy
      P.solveWallContact(p, c.cp, T, q, STEP, cfg)
      const after = P.getTelemetry(p).totalEnergy
      const gain = after - before
      if (gain > maxGain) maxGain = gain
      if (gain > 1e-6) throw new Error(`energy gain ${gain} at d=${d} side=${side} j=${j}`)
      for (const k of p.contacts) if (k.active) {
        if (!(k.lambdaN >= 0)) badLambda++
        if (Math.abs(k.lambdaT) > k.mu * k.lambdaN + 1e-8) badLambda++
      }
      safety += p.safetyClampCount
      assert([p.u, p.w, p.r, p.pitch, p.heave, p.rollAngle].every(finite), 'non-finite state after wall solve')
      n++
    }
    assert(badLambda === 0, `invalid friction/normal impulses: ${badLambda}`)
    assert(safety === 0, `safety clamp used ${safety} times (expected 0)`)
    return `${n} cases, max energy gain ${maxGain.toExponential(1)} J, safetyClamp ${safety}`
  })
  check('angular impulse sign follows contact corner (front/rear × left/right)', () => {
    const d = 5000, half = T.half(d), lane = T.lane(d), a = T.angle(d)
    const solve = (x, heading, w) => {
      const raw = makeRawV1(31, 0, d, x, heading)
      raw.p.w = w
      const before = P.getTelemetry(raw.p).totalEnergy
      const q = { d, x, heading }
      P.solveWallContact(raw.p, raw.cp, T, q, STEP, cfg)
      const after = P.getTelemetry(raw.p).totalEnergy
      const active = raw.p.contacts.filter(k => k.active)
      return { dr: raw.p.r, dw: raw.p.w - w, active, gain: after - before, safety: raw.p.safetyClampCount }
    }
    const cases = [
      ['front-right', (half - 1.2) / lane, a + 0.55, 12, -1, true],
      ['rear-right', (half - 1.2) / lane, a - 0.55, 12, 1, false],
      ['front-left', -(half - 1.2) / lane, a - 0.55, -12, 1, true],
      ['rear-left', -(half - 1.2) / lane, a + 0.55, -12, -1, false]
    ]
    const out = []
    for (const [name, x, heading, w, expectSign, expectFront] of cases) {
      const r = solve(x, heading, w)
      assert(r.active.length > 0, `${name}: no active contacts`)
      assert(r.gain <= 1e-6, `${name}: energy gain ${r.gain}`)
      assert(Math.sign(r.dr) === expectSign, `${name}: yaw impulse sign ${Math.sign(r.dr)} != ${expectSign} (dr=${r.dr})`)
      assert(r.active.every(k => expectFront ? k.bodyX > 0 : k.bodyX < 0), `${name}: contact vertex X sign mismatch`)
      assert(r.safety === 0, `${name}: safety clamp used`)
      out.push(`${name} Δr=${r.dr.toFixed(2)}`)
    }
    return out.join(', ')
  })
  check('severity levels 1–4 match impact speed thresholds; sub-threshold hit emits no event', () => {
    const d = 5000, half = T.half(d), lane = T.lane(d), a = T.angle(d)
    const res = []
    for (const [w, expected] of [[0.3, null], [1.5, 1], [5, 2], [11, 3], [20, 4]]) {
      const raw = makeRawV1(31, 0, d, (half - 1.05) / lane, a)
      raw.p.w = w
      const before = P.getTelemetry(raw.p).totalEnergy
      P.solveWallContact(raw.p, raw.cp, T, { d, x: (half - 1.05) / lane, heading: a }, STEP, cfg)
      const tel = P.getTelemetry(raw.p)
      assert(tel.totalEnergy <= before + 1e-6, `energy gain at side w=${w}`)
      if (expected == null) {
        assert(tel.impactSeq === 0, `sub-threshold impact emitted seq ${tel.impactSeq}`)
      } else {
        assert(tel.impactSeq >= 1, `impact missing for w=${w}`)
        assert(tel.lastImpact.severity === expected, `w=${w}: severity ${tel.lastImpact.severity} != ${expected}`)
        assert(tel.lastImpact.seq === tel.impactSeq, 'lastImpact.seq mismatch')
        assert(tel.lastImpact.wallKind === 'armco' || tel.lastImpact.wallKind === 'cement' || tel.lastImpact.wallKind === 'pack', 'wallKind missing')
        assert(finite(tel.lastImpact.normalImpulse) && tel.lastImpact.normalImpulse > 0, 'normal impulse missing')
      }
      assert(tel.safetyClampCount === 0, 'safety clamp used')
      res.push(`w=${w}→${tel.lastImpact.severity}`)
    }
    return res.join(', ')
  })
  check('full-step impacts (front / side / angled / sustained): energy, contacts, safetyClamp=0', () => {
    const d = 5000, half = T.half(d), lane = T.lane(d), a = T.angle(d)
    const run = (setup, mutate, steps, steer = 0) => {
      const r = makeV1Runner(31)
      r.reset(setup)
      if (mutate) mutate(r.phys)
      let invalid = 0, contactSteps = 0, peakNormal = 0, maxGain = -Infinity, firstSeq = 0, lastSeq = 0, maxDur = 0, maxContacts = 0
      let last = null
      for (let i = 0; i < steps; i++) {
        const pre = r.telemetry.totalEnergy
        const tel = r.step(STEP, { steer, gas: 0, brake: 0 })
        last = tel
        const post = tel.totalEnergy
        if (tel.wallContactActive || tel.contactCount > 0) {
          contactSteps++
          maxGain = Math.max(maxGain, post - pre)
          if (post > pre + 1e-6) invalid++
          peakNormal = Math.max(peakNormal, tel.wallNormalImpulse)
          maxContacts = Math.max(maxContacts, tel.contactCount)
          maxDur = Math.max(maxDur, tel.wallContactDuration)
        }
        if (tel.impactSeq > lastSeq) { if (!firstSeq) firstSeq = tel.impactSeq; lastSeq = tel.impactSeq }
      }
      return { r, last, invalid, contactSteps, peakNormal, maxGain, firstSeq, lastSeq, maxDur, maxContacts }
    }
    const front = run({ d, x: (half - 1.7) / lane, heading: a + 0.85, speed: 18 }, null, 180)
    assert(front.last.impactSeq >= 1, 'front hit produced no impact')
    assert(front.last.lastImpact.severity >= 2, `front hit severity too low: ${front.last.lastImpact.severity}`)
    assert(front.invalid === 0, `front hit gained energy ${front.invalid} times`)
    assert(front.last.safetyClampCount === 0, 'front hit used safety clamp')
    assert(front.maxContacts >= 1 && front.last.contacts.length === 8, 'contact bookkeeping broken')

    const side = run({ d, x: (half - 1.05) / lane, heading: a, speed: 0 }, p => { p.w = 6 }, 90)
    assert(side.last.impactSeq >= 1, 'side hit produced no impact')
    assert(side.last.lastImpact.severity === 2, `side hit severity expected 2, got ${side.last.lastImpact.severity}`)
    assert(side.invalid === 0 && side.last.safetyClampCount === 0, 'side hit violated energy/safety')

    const angled = run({ d, x: (half - 1.5) / lane, heading: a + 0.45, speed: 20 }, null, 140)
    assert(angled.last.impactSeq >= 1, 'angled hit produced no impact')
    assert(angled.invalid === 0 && angled.last.safetyClampCount === 0, 'angled hit violated energy/safety')

    const dS = 1888
    const sustained = run({ d: dS, x: -(T.half(dS) - 1.1) / T.lane(dS), heading: T.angle(dS), speed: 16 }, null, 300, -0.35)
    assert(sustained.contactSteps > 200, `sustained contact too short: ${sustained.contactSteps} steps`)
    assert(sustained.maxDur > 0.8, `wallContactDuration too short: ${sustained.maxDur}`)
    assert(sustained.invalid === 0, `sustained contact gained energy ${sustained.invalid} times`)
    assert(sustained.last.safetyClampCount === 0, 'sustained contact used safety clamp')
    assert(sustained.last.lapWallRideSeconds > 0.8 && sustained.last.lapClean === false, 'lap wall-ride fairness stats not updated')
    assert(sustained.last.contactCount > 0 && sustained.maxContacts > 0, 'sustained contact count missing')
    return `front sev ${front.last.lastImpact.severity} (${front.last.lastImpact.wallKind}); side sev ${side.last.lastImpact.severity}; angled maxN ${f0(angled.peakNormal)} N·s; sustained ${sustained.contactSteps} steps, ${f2(sustained.maxDur)} s, 0 energy gains`
  })

  group('V1: fairness scenarios A/B/C/D (same car, weather, assists, controller)')
  const fairnessRows = []
  const fairness = {}
  for (const seg of SEGMENTS) {
    fairness[seg.name] = {}
    for (const sc of ['A', 'B', 'C', 'D']) {
      const res = runScenario(makeV1Runner(31), T, seg, sc)
      fairness[seg.name][sc] = res
      fairnessRows.push([seg.label, sc, f3(res.time), f1(res.exitSpeedKmh), res.impacts, f1(res.maxImpact), f2(res.maxYaw), f2(res.wallTime), res.clean ? 'yes' : 'no'])
    }
  }
  table('V1 fairness scenarios (A normal racing line, B continuous wall-ride, C wall-assisted turn-in, D repeated hits)', ['Segment', 'Scenario', 'Time s', 'Exit km/h', 'Impacts', 'Max hit m/s', 'Max yaw', 'Wall s', 'Clean'], fairnessRows)
  for (const seg of SEGMENTS) {
    check(`${seg.label}: normal racing line A beats B (wall-ride), C (wall assist) and D (repeated hits)`, () => {
      const r = fairness[seg.name]
      assert(r.A.completed, `A did not finish segment: d=${r.A.exitSpeedKmh}`)
      assert(r.A.clean && r.A.wallTime === 0 && r.A.impacts === 0, `A was not clean: wall=${r.A.wallTime}, impacts=${r.A.impacts}`)
      assert(r.B.wallTime > 0.1 && r.B.impacts > 0, 'B did not actually ride the wall')
      assert(r.C.wallTime > 0.05, 'C did not use the wall')
      assert(r.D.impacts >= 2, `D should hit walls repeatedly, got ${r.D.impacts}`)
      assert(r.A.time < r.B.time, `A (${f3(r.A.time)} s) not faster than B (${f3(r.B.time)} s)`)
      assert(r.A.time < r.C.time, `A (${f3(r.A.time)} s) not faster than C (${f3(r.C.time)} s)`)
      assert(r.A.time < r.D.time, `A (${f3(r.A.time)} s) not faster than D (${f3(r.D.time)} s)`)
      return `A ${f2(r.A.time)} s < B ${f2(r.B.time)} / C ${f2(r.C.time)} / D ${f2(r.D.time)} s`
    })
    check(`${seg.label}: safetyClampCount === 0 in all fairness scenarios`, () => {
      for (const sc of ['A', 'B', 'C', 'D']) assert(fairness[seg.name][sc].safety === 0, `${sc} used safety clamp`)
      return '0'
    })
  }
  check('fairness summary: A total time beats B, C and D across all three segments', () => {
    const sum = sc => SEGMENTS.reduce((s, seg) => s + fairness[seg.name][sc].time, 0)
    const A = sum('A'), B = sum('B'), C = sum('C'), D = sum('D')
    assert(A < B, `total A ${f2(A)} >= B ${f2(B)}`)
    assert(A < C, `total A ${f2(A)} >= C ${f2(C)}`)
    assert(A < D, `total A ${f2(A)} >= D ${f2(D)}`)
    return `A ${f2(A)} s vs B ${f2(B)} / C ${f2(C)} / D ${f2(D)} s`
  })

  group('V1: telemetry contract & 30/60/120 FPS consistency')
  check('getTelemetry: complete field contract, preallocated identity, finite values', () => {
    const r = makeV1Runner(31)
    r.reset({ d: 1040, x: 0.1, speed: 30 })
    let tel = null
    for (let i = 0; i < 40; i++) tel = r.step(STEP, { steer: 0.2, gas: 0.4, brake: 0.05 })
    const t1 = P.getTelemetry(r.phys), t2 = P.getTelemetry(r.phys)
    assert(t1 === t2, 'getTelemetry must return a preallocated object')
    assert(t1.wheels.length === 4 && t1.wheels[0] === t2.wheels[0], 'wheels must be preallocated')
    assert(t1.contacts.length === 8 && t1.contacts[0] === t2.contacts[0], 'contacts must be preallocated')
    assert(t1.lastImpact === t2.lastImpact, 'lastImpact must be preallocated')
    assert(Array.isArray(t1.brakePressure) && t1.brakePressure.length === 4, 'brakePressure length')
    assert(t1.suspensionCompression.length === 4 && t1.suspensionDamping.length === 4, 'suspension arrays length')
    assert(t1.physicsVersion === cfg.version && t1.configHash === cfg.configHash, 'version/hash mismatch')
    assert(t1.dt === cfg.STEP && t1.stepCount === r.phys.stepCount, 'stepCount/dt mismatch')
    const scalar = ['speedKmh', 'speedMs', 'throttle', 'brake', 'handbrake', 'steering', 'steerRad', 'u', 'w', 'yawRate', 'lateralVelocity', 'bodySlipAngleDeg', 'ax', 'ay', 'kineticEnergy', 'rotationalEnergy', 'totalEnergy', 'gear', 'reverse', 'rpm', 'driveTorque', 'lsdTorque', 'absEnabled', 'tcEnabled', 'absActive', 'tcActive', 'frontTireSlip', 'rearTireSlip', 'frontSlipAngleDeg', 'rearSlipAngleDeg', 'frontGripUsage', 'rearGripUsage', 'frontGripAvail', 'rearGripAvail', 'pitchRad', 'rollRad', 'heaveM', 'pitchRate', 'rollRate', 'heaveRate', 'wallContactActive', 'wallSide', 'wallMaterial', 'wallNormalImpulse', 'wallTangentialImpulse', 'wallImpactSpeed', 'wallSlideSpeed', 'wallContactDuration', 'wallSeverity', 'contactCount', 'impactSeq', 'scrapeIntensity', 'safetyClampCount', 'kerbIntensity', 'wetness', 'rain', 'd', 'x', 'lane', 'half', 'lapWallImpacts', 'lapSevereImpacts', 'lapWallRideSeconds', 'lapClean', 'currentVehicleState']
    for (const k of scalar) {
      assert(k in t1, `telemetry missing ${k}`)
      if (typeof t1[k] === 'number') assert(finite(t1[k]), `telemetry.${k} not finite`)
    }
    assert(t1.currentVehicleState && ['GRIP', 'NEAR_LIMIT', 'LIGHT_SLIP', 'CONTROLLED_OVERSTEER', 'UNDERSTEER', 'SPIN_OUT', 'RECOVERY', 'WALL_CONTACT'].includes(t1.currentVehicleState), 'invalid vehicle state')
    for (const k of ['speedKmh', 'speedMs', 'throttle', 'brake', 'totalEnergy', 'frontTireSlip', 'rearTireSlip', 'pitchRad', 'rollRad', 'heaveM'])
      assert(k in t1, 'missing ' + k)
    const wheelKeys = ['front', 'X', 'Y', 'slipRatio', 'slipAngle', 'combinedSlip', 'usage', 'fx', 'fy', 'load', 'omega', 'spin', 'steer', 'compression', 'compressionRate', 'dampingForce', 'onKerb', 'kerbHeight', 'locked', 'absActive', 'tcActive']
    for (const w of t1.wheels) for (const k of wheelKeys) assert(k in w, `wheel missing ${k}`)
    for (const w of t1.wheels) for (const k of ['X', 'Y', 'load', 'omega', 'fx', 'fy']) assert(finite(w[k]), `wheel.${k} not finite`)
    const contactKeys = ['active', 'vertexIndex', 'bodyX', 'bodyY', 'normalBodyX', 'normalBodyY', 'depth', 'vnPre', 'vt', 'lambdaN', 'lambdaT', 'mu', 'wallKind', 'isNew']
    for (const c of t1.contacts) for (const k of contactKeys) assert(k in c, `contact missing ${k}`)
    for (const k of ['seq', 'severity', 'speed', 'normalImpulse', 'tangentialImpulse', 'bodyX', 'bodyY', 'normalBodyX', 'normalBodyY', 'wallKind'])
      assert(k in t1.lastImpact, `lastImpact missing ${k}`)
    // lastImpact.slide is used by the game's coach hook even though not in the locked list.
    assert('slide' in t1.lastImpact, 'lastImpact.slide missing')
    return `fields ${scalar.length + wheelKeys.length + contactKeys.length} OK; stepCount ${t1.stepCount}`
  })

  function runFixedFps(fps, seconds = 2.5) {
    const runner = makeV1Runner(31)
    runner.reset({ d: 1040, x: 0, speed: 26 })
    const targetSteps = Math.round(seconds / STEP)
    const frames = Math.round(fps * seconds)
    let acc = 0
    for (let f = 0; f < frames && runner.phys.stepCount < targetSteps; f++) {
      acc += 1 / fps
      while (acc >= STEP - 1e-12 && runner.phys.stepCount < targetSteps) {
        const t = runner.phys.stepCount * STEP
        const steer = clamp(0.35 * Math.sin(t * 2.2) + 0.1, -1, 1)
        const gas = clamp(0.45 + 0.25 * Math.sin(t * 3), 0, 1)
        const brake = clamp(0.15 * Math.max(0, Math.sin(t * 5)), 0, 1)
        runner.step(STEP, { steer, gas, brake })
        acc -= STEP
      }
    }
    return { fps, steps: runner.phys.stepCount, d: runner.d, x: runner.x, heading: runner.heading, u: runner.phys.u, w: runner.phys.w, r: runner.phys.r, telemetry: runner.telemetry }
  }
  check('30 / 60 / 120 FPS fixed-step accumulator produces identical state (<1e-9)', () => {
    const runs = [30, 60, 120].map(fps => runFixedFps(fps))
    assert(runs.every(r => r.steps === 600), 'step counts differ: ' + runs.map(r => r.steps).join(','))
    const ref = runs[0]
    for (const r of runs.slice(1)) {
      assertClose(r.d, ref.d, 1e-9, `d ${r.fps} vs 30 FPS`)
      assertClose(r.x, ref.x, 1e-9, `x ${r.fps} vs 30 FPS`)
      assertClose(r.heading, ref.heading, 1e-9, `heading ${r.fps} vs 30 FPS`)
      assertClose(r.u, ref.u, 1e-9, `u ${r.fps} vs 30 FPS`)
      assertClose(r.w, ref.w, 1e-9, `w ${r.fps} vs 30 FPS`)
      assertClose(r.r, ref.r, 1e-9, `r ${r.fps} vs 30 FPS`)
    }
    return runs.map(r => `${r.fps}Hz d=${r.d.toFixed(6)} x=${r.x.toFixed(6)} u=${r.u.toFixed(6)}`).join(' | ')
  })
}


// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function main() {
  console.log(`Guia physics harness — ${baselineOnly ? 'BASELINE ONLY' : 'BASELINE vs V1'}`)
  console.log(`baseline: frozen extraction of main:assets/guia-9aa265adc620.js`)
  if (!baselineOnly) console.log(`V1 modules: ${V1_DIR}`)

  runBaselineSuite()

  if (!baselineOnly) {
    try {
      v1 = loadV1()
      console.log(`V1 loaded: config ${v1.config.version} (${v1.config.configHash}), track L=${v1.track.L}`)
    } catch (err) {
      group('V1 module loading')
      check('load assets/driving/{physics-config,track-data,vehicle-physics}.js', () => {
        throw new Error(`cannot load V1 modules from ${V1_DIR}: ${err.message}. Pre-merge worktrees can pass --v1-dir <checkout>/assets/driving (or use --baseline-only).`)
      })
      await runModuleTests()
      await asyncChain
      process.exit(printReport() ? 1 : 0)
    }
    runV1Suite()
  }

  await runModuleTests()
  await asyncChain
  process.exit(printReport() ? 1 : 0)
}
main().catch(err => { console.error(err); process.exit(1) })
