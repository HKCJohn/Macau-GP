#!/usr/bin/env node
// Macau GP · Driving Foundation V1 — 圈速与多车多天气遥测对比工具
//
//   node tests/lap-compare.mjs [--root <dir>] [--json <outFile>] [--section <all|mandarin|lisboa|hairpin|lap>]
//
// 动态加载 <root>/assets/driving/{physics-config,track-data,vehicle-physics}.js，
// 并从 <root>/assets/guia-*.js 静态安全提取 garage / calibration / skyPresets（不执行任何 DOM 代码），
// 与内建 8 车元数据表做一致性校验。输出可直接用于规范 §15.4 测试报告的 Markdown 表格与结构化 JSON。

import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import fs from 'node:fs'
import vm from 'node:vm'

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------
const argv = process.argv.slice(2)
function argValue(name, fallback = null) {
  const i = argv.indexOf(name)
  if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--')) return argv[i + 1]
  const pref = name + '='
  const hit = argv.find(a => a.startsWith(pref))
  return hit ? hit.slice(pref.length) : fallback
}
const HELP = `Usage: node tests/lap-compare.mjs [options]

  --root <dir>       仓库根目录（默认：本脚本上级目录）。可指向任意含 assets/driving 的 worktree。
  --json <outFile>   可选：输出结构化 JSON 报告到文件。
  --section <name>   all（默认，全部 4 个关键弯 + 组合赛段 + 6.12 km 单圈）
                     | mandarin（文华东方弯） | lisboa（葡京弯） | hairpin（新濠发夹弯/渔翁街）
                     | lap（完整 6.12 km 单圈）
  --help             显示此帮助。`
if (argv.includes('--help') || argv.includes('-h')) { console.log(HELP); process.exit(0) }

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(argValue('--root') || path.join(SCRIPT_DIR, '..'))
const JSON_OUT = argValue('--json')
const SECTION = String(argValue('--section', 'all')).toLowerCase()
const SECTIONS = ['all', 'mandarin', 'lisboa', 'hairpin', 'lap']
if (!SECTIONS.includes(SECTION)) {
  console.error(`Unknown --section "${SECTION}". Expected one of: ${SECTIONS.join(', ')}`)
  process.exit(2)
}

const clamp = (v, a, b) => Math.min(b, Math.max(a, v))
const diff = a => Math.atan2(Math.sin(a), Math.cos(a))
const finite = v => typeof v === 'number' && Number.isFinite(v)
const f0 = v => finite(v) ? v.toFixed(0) : '—'
const f1 = v => finite(v) ? v.toFixed(1) : '—'
const f2 = v => finite(v) ? v.toFixed(2) : '—'
const f3 = v => finite(v) ? v.toFixed(3) : '—'

// ---------------------------------------------------------------------------
// Built-in reference data (exact snapshot of assets/guia-9aa265adc620.js)
// Used as a fallback and for the consistency check against the root's guia file.
// ---------------------------------------------------------------------------
const BUILTIN_GARAGE = [
  ['BMW', 'M4 GT3 EVO', 1305, -6.6, 2.91, 0.512, 7500, 407, 1.63, 0.78, 1.33, 2.51, 0.24, 0.73, '前置', 6, [31, 32, 89]],
  ['Lamborghini', 'Huracán GT3 EVO2', 1310, 0.7, 2.62, 0.432, 8650, 394, 1.72, 0.82, 1.16, 2.28, -0.18, 0.54, '中置', 10, [63]],
  ['Porsche', '911 GT3 R (992) Evo', 1335, 0, 2.51, 0.403, 9050, 398, 1.69, 0.805, 1.29, 2.29, 0.015, 0.58, '後置', 6, [911, 992, 618, 8]],
  ['McLaren', '720S GT3 Evo', 1290, -3.4, 2.68, 0.435, 8100, 405, 1.67, 0.775, 1.2, 2.32, -0.155, 0.515, '中置', 8, [5]],
  ['Mercedes-AMG', 'GT3 Evo', 1350, 1.3, 2.64, 0.508, 7650, 395, 1.6, 0.8, 1.27, 2.37, 0.34, 0.652, '前置', 8, [76, 77, 711]],
  ['Aston Martin', 'Vantage AMR GT3 EVO', 1300, -2.1, 2.71, 0.501, 7350, 400, 1.66, 0.805, 1.25, 2.34, 0.225, 0.644, '前置', 8, [7, 24]],
  ['Ferrari', '296 GT3 Evo', 1320, -3.1, 2.66, 0.443, 8050, 406, 1.73, 0.797, 1.21, 2.33, -0.1, 0.55, '中置', 6, [96, 83]],
  ['Audi', 'R8 LMS GT3 Evo II', 1320, -2.3, 2.65, 0.439, 8520, 401, 1.65, 0.81, 1.22, 2.3, -0.06, 0.58, '中置', 10, [66, 15]]
]
const BUILTIN_CALIBRATION = [
  [5.02, 2.04, 2.917, 2.4705],
  [4.56, 2.04, 2.62, 2.436],
  [4.619, 2.05, 2.507, 2.2975000000000003],
  [4.664, 2.04, 2.696, 2.503],
  [4.746, 2.049, 2.63, 2.3659999999999997],
  [4.495, 2.045, 2.705, 2.3445],
  [4.565, 2.05, 2.66, 2.349],
  [4.599, 1.997, 2.7, 2.362]
]
// Sky presets in the order required by the report: 晴天 / 黄昏 / 阴天 / 雨后放晴 / 细雨 / 大雨
const WEATHER_ORDER = [
  { id: 'clear', label: '晴天', wet: 0, rain: 0 },
  { id: 'sunset', label: '黄昏', wet: 0, rain: 0 },
  { id: 'cloud', label: '阴天', wet: 0, rain: 0 },
  { id: 'clearing', label: '雨后放晴', wet: 0.54, rain: 0 },
  { id: 'drizzle', label: '细雨', wet: 0.78, rain: 0.35 },
  { id: 'storm', label: '大雨', wet: 1, rain: 1 }
]

// ---------------------------------------------------------------------------
// Safe static extraction from assets/guia-*.js (no DOM / no game code executed)
// ---------------------------------------------------------------------------
function extractArrayLiteral(src, marker) {
  const i = src.indexOf(marker)
  if (i < 0) throw new Error(`marker not found: ${marker}`)
  const start = src.indexOf('[', i + marker.length - 1)
  if (start < 0) throw new Error(`array start not found after ${marker}`)
  let depth = 0, quote = null, esc = false
  for (let j = start; j < src.length; j++) {
    const ch = src[j]
    if (quote) {
      if (esc) esc = false
      else if (ch === '\\') esc = true
      else if (ch === quote) quote = null
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue }
    if (ch === '[') depth++
    else if (ch === ']') { depth--; if (depth === 0) return src.slice(start, j + 1) }
  }
  throw new Error(`unbalanced array literal after ${marker}`)
}
function evalLiteral(literal, label) {
  if (!/^[\s\[\]{}(),:'"`\p{L}\p{N}_.\-+?$]*$/u.test(literal) || literal.length > 200000) {
    throw new Error(`unexpected characters in ${label} literal`)
  }
  return vm.runInNewContext(`(${literal})`, Object.create(null), { timeout: 2000 })
}

function parseGuia(root) {
  const assets = path.join(root, 'assets')
  const preferred = path.join(assets, 'guia-9aa265adc620.js')
  const candidates = []
  if (fs.existsSync(preferred)) candidates.push(preferred)
  if (fs.existsSync(assets)) {
    for (const f of fs.readdirSync(assets).sort()) {
      if (/^guia-.*\.js$/.test(f)) {
        const p = path.join(assets, f)
        if (!candidates.includes(p)) candidates.push(p)
      }
    }
  }
  const errors = []
  for (const file of candidates) {
    try {
      const src = fs.readFileSync(file, 'utf8')
      const garageRows = evalLiteral(extractArrayLiteral(src, 'const garage='), 'garage')
      const calibration = evalLiteral(extractArrayLiteral(src, 'const calibration='), 'calibration')
      if (!Array.isArray(garageRows) || garageRows.length !== 8) throw new Error('garage is not 8 makes')
      if (!Array.isArray(calibration) || calibration.length !== 8) throw new Error('calibration is not 8 rows')
      let sky = null
      try { sky = evalLiteral(extractArrayLiteral(src, 'const skyPresets='), 'skyPresets') } catch (e) { errors.push(`${path.basename(file)} skyPresets: ${e.message}`) }
      return { ok: true, file, garageRows, calibration, sky, errors }
    } catch (e) {
      errors.push(`${path.basename(file)}: ${e.message}`)
    }
  }
  return { ok: false, file: null, garageRows: null, calibration: null, sky: null, errors }
}

function buildDataModel(guia) {
  const warnings = []
  let garageRows, calibration, sky = null
  if (guia.ok) {
    garageRows = guia.garageRows
    calibration = guia.calibration
    sky = guia.sky
  } else {
    garageRows = BUILTIN_GARAGE.map(r => r.map(v => Array.isArray(v) ? v.slice() : v))
    calibration = BUILTIN_CALIBRATION.map(r => r.slice())
    warnings.push('guia 文件缺失或解析失败，使用内建 8 车元数据表：' + (guia.errors.join('; ') || 'not found'))
  }
  // Consistency check against the built-in exact snapshot
  const mismatches = []
  if (garageRows.length !== BUILTIN_GARAGE.length) mismatches.push(`garage length ${garageRows.length} != ${BUILTIN_GARAGE.length}`)
  for (let i = 0; i < Math.min(garageRows.length, BUILTIN_GARAGE.length); i++) {
    const a = garageRows[i], b = BUILTIN_GARAGE[i]
    for (let f = 0; f < 16; f++) {
      const same = typeof b[f] === 'number' ? Math.abs(a[f] - b[f]) <= 1e-9 : a[f] === b[f]
      if (!same) mismatches.push(`${b[0]} field[${f}]: guia=${JSON.stringify(a[f])} builtin=${JSON.stringify(b[f])}`)
    }
    const seatNums = Array.isArray(a[16]) ? a[16].map(s => Array.isArray(s) ? s[0] : s) : []
    if (JSON.stringify(seatNums) !== JSON.stringify(b[16])) mismatches.push(`${b[0]} seats: guia=${JSON.stringify(seatNums)} builtin=${JSON.stringify(b[16])}`)
  }
  for (let i = 0; i < Math.min(calibration.length, BUILTIN_CALIBRATION.length); i++) {
    for (let c = 0; c < 4; c++) {
      if (Math.abs(calibration[i][c] - BUILTIN_CALIBRATION[i][c]) > 1e-9) mismatches.push(`calibration[${i}][${c}]: guia=${calibration[i][c]} builtin=${BUILTIN_CALIBRATION[i][c]}`)
    }
  }
  const weather = WEATHER_ORDER.map(w => {
    const p = Array.isArray(sky) ? sky.find(s => s && s.id === w.id) : null
    if (!p) return { ...w, source: 'builtin' }
    if (Math.abs(p.wet - w.wet) > 1e-9 || Math.abs(p.rain - w.rain) > 1e-9) {
      mismatches.push(`weather ${w.id}: guia wet=${p.wet} rain=${p.rain} builtin wet=${w.wet} rain=${w.rain}`)
    }
    return { ...w, wet: p.wet, rain: p.rain, source: 'guia' }
  })
  // Same transformation as guia: wb from calibration column 2
  const garage = garageRows.map(([make, model, weight, adjust, wb, bias, redline, kw, aero, drag, height, halfLen, cabin, nose, layout, cyl, seats], id) => ({
    id, make, model, weight, adjust, wb, bias, redline, kw, aero, drag, height, halfLen, cabin, nose, layout, cyl,
    seats: (seats || []).map(s => Array.isArray(s) ? s : [s])
  }))
  for (const spec of garage) { spec.baseWB = spec.wb; spec.wb = calibration[spec.id][2] }
  const roster = garage.flatMap(spec => spec.seats.map(([number, driver, team, color, accent]) => ({ spec, number, driver, team, color, accent })))
  return {
    garage, calibration, roster, weather,
    consistency: { ok: mismatches.length === 0, mismatches },
    guiaFile: guia.file ? path.relative(rootOf(guia.file), guia.file) : null,
    guiaParsed: guia.ok,
    guiaErrors: guia.errors,
    warnings
  }
}
function rootOf(file) { return path.resolve(file, '..', '..') }

// ---------------------------------------------------------------------------
// Load driving physics modules from <root>/assets/driving
// ---------------------------------------------------------------------------
function loadPhysics(root) {
  const dir = path.join(root, 'assets', 'driving')
  const files = ['physics-config.js', 'track-data.js', 'vehicle-physics.js']
  for (const f of files) {
    if (!fs.existsSync(path.join(dir, f))) throw new Error(`Missing ${path.join(dir, f)}`)
  }
  const req = createRequire(path.join(dir, 'lap-compare-loader.cjs'))
  const config = req(path.join(dir, 'physics-config.js'))
  const trackData = req(path.join(dir, 'track-data.js'))
  const physics = req(path.join(dir, 'vehicle-physics.js'))
  const track = trackData && typeof trackData.createTrack === 'function' ? trackData.createTrack() : trackData
  if (!track || typeof track.idx !== 'function' || typeof track.angle !== 'function' || typeof track.advisory === 'undefined') {
    throw new Error('track-data.js did not expose createTrack()')
  }
  for (const k of ['createCarParams', 'createState', 'stepVehicle', 'getTelemetry', 'solveWallContact']) {
    if (typeof physics[k] !== 'function') throw new Error(`vehicle-physics.js missing ${k}`)
  }
  return { dir, config, track, physics }
}

// ---------------------------------------------------------------------------
// Data loading + runtime helpers
// ---------------------------------------------------------------------------
let config, track, physics, STEP, G
let garage, calibration, roster, weatherPresets
let consistency, guiaInfo, loadWarnings = []

function initData() {
  const ph = loadPhysics(ROOT)
  config = ph.config
  track = ph.track
  physics = ph.physics
  STEP = config.STEP
  G = config.G
  const guia = parseGuia(ROOT)
  const model = buildDataModel(guia)
  garage = model.garage
  calibration = model.calibration
  roster = model.roster
  weatherPresets = model.weather
  consistency = model.consistency
  guiaInfo = { file: model.guiaFile, parsed: model.guiaParsed, errors: model.guiaErrors }
  loadWarnings = model.warnings
  return ph
}

// ---------------------------------------------------------------------------
// Vehicle runner
// ---------------------------------------------------------------------------
function makeRunner(number, init = {}) {
  const entry = roster.find(r => r.number === number) || roster[0]
  const spec = entry.spec
  const cp = physics.createCarParams(spec, calibration[spec.id], config)
  const env = { wet: init.wet ?? 0, rain: init.rain ?? 0 }
  const flags = { absEnabled: init.absEnabled ?? true, tcEnabled: init.tcEnabled ?? true }
  let phys, pose
  const runner = {
    entry, spec, cp,
    get phys() { return phys },
    get pose() { return pose },
    get d() { return pose.d },
    get x() { return pose.x },
    get heading() { return pose.heading },
    get speed() { return Math.hypot(phys.u, phys.w) },
    get yaw() { return phys.r },
    get wet() { return env.wet },
    get telemetry() { return physics.getTelemetry(phys) },
    reset(o = {}) {
      const d = o.d ?? 0
      phys = physics.createState(cp, o.speed ?? 0)
      pose = { d, x: o.x ?? 0, heading: o.heading ?? track.angle(d) }
      if (o.wet !== undefined) env.wet = o.wet
      if (o.rain !== undefined) env.rain = o.rain
      if (o.absEnabled !== undefined) flags.absEnabled = o.absEnabled
      if (o.tcEnabled !== undefined) flags.tcEnabled = o.tcEnabled
      return runner
    },
    step(input = {}) {
      physics.stepVehicle(phys, cp, track, pose, {
        steer: input.steer ?? 0,
        gas: input.gas ?? 0,
        brake: input.brake ?? 0,
        back: !!input.back,
        handbrake: input.handbrake ?? 0,
        absEnabled: input.absEnabled ?? flags.absEnabled,
        tcEnabled: input.tcEnabled ?? flags.tcEnabled
      }, env, STEP, config)
      return physics.getTelemetry(phys)
    }
  }
  runner.reset(init)
  return runner
}

function clonePhys(p) {
  const q = { ...p }
  q.contacts = p.contacts.map(c => ({ ...c }))
  q.wheels = p.wheels.map(w => ({ ...w }))
  q.lastImpact = { ...p.lastImpact }
  return q
}
const kinetic = (cp, p) => 0.5 * cp.M * (p.u * p.u + p.w * p.w) + 0.5 * cp.IZ * p.r * p.r

// ---------------------------------------------------------------------------
// Standard controller (shared by every experiment / fairness scenario)
//   - Curvature pure-pursuit with yaw + body-slip damping (counter-steer) and
//     a steering-rate limit (smooth human-like rack input).
//   - Speed target follows the track's advisory profile with a weather grip
//     scale sqrt(1 - wet * tire.wetLoss).
// ---------------------------------------------------------------------------
const LAP_CTRL = { gain: 0.92, slipDamp: 0.4, yawDamp: 0.05, smoothLine: 8, steerRate: 8, line: 0.78 }
const CORNER_CTRL = { gain: 1.0, slipDamp: 0.4, yawDamp: 0.05, smoothLine: 8, steerRate: 8, line: 0.78 }

function weatherSpeedScale(wet) {
  const w = wet || 0
  const loss = config.tire?.wetLoss ?? 0.24
  return Math.sqrt(Math.max(0.3, 1 - w * loss)) * (1 - 0.06 * w)
}

function makeDriver(opts = {}) {
  const o = { slipDamp: 0.4, yawDamp: 0.05, smoothLine: 8, steerRate: 8, line: 0.78, ...opts }
  let prevSteer = 0
  const lookFor = speed => clamp(7 + speed * 0.28, 7, 22)
  function steerTo(r, targetX, lookDist) {
    const d = r.d
    const p0 = track.pointObj(d, r.x * track.lane(d))
    const da = d + lookDist
    const p1 = track.pointObj(da, targetX * track.lane(da))
    const dx = p1.x - p0.x, dz = p1.z - p0.z
    const Ld = Math.hypot(dx, dz)
    const alpha = diff(Math.atan2(dx, -dz) - r.heading)
    const kappa = 2 * Math.sin(alpha) / Math.max(Ld, 1)
    const beta = Math.atan2(r.phys.w, Math.abs(r.phys.u) + 0.5)
    const delta = Math.atan(r.cp.axle * kappa) - o.yawDamp * r.yaw + o.slipDamp * beta
    const S = config.steering
    const lock = Math.min(S.max, S.base + S.range / (1 + (r.speed / S.knee) ** 2))
    let cmd = clamp(delta / lock, -1, 1)
    if (o.steerRate) {
      const maxStep = o.steerRate * STEP
      cmd = prevSteer + clamp(cmd - prevSteer, -maxStep, maxStep)
    }
    prevSteer = cmd
    return cmd
  }
  function lineTarget(d, lookDist, lineW = o.line) {
    if (o.smoothLine > 0) {
      let sum = 0, w = 0
      const half = o.smoothLine
      for (let j = -half; j <= half; j += 2) {
        const ww = 1 - Math.abs(j) / (half + 2)
        sum += track.roadK[track.idx(d + lookDist + j)] * ww
        w += ww
      }
      return clamp((sum / w) / 0.03, -1, 1) * lineW
    }
    return clamp(track.roadK[track.idx(d + lookDist)] / 0.03, -1, 1) * lineW
  }
  function pedals(r, gain, wScale) {
    let adv = Infinity
    const decel = r.wet > 0 ? 11 * Math.max(0.50, 0.85 * wScale * wScale) : 11
    const ahead = Math.ceil((r.speed * r.speed) / (2 * decel) + 12)
    for (let j = 0; j <= ahead; j += 2) adv = Math.min(adv, track.advisory[track.idx(r.d + j)])
    const ts = adv * gain * wScale
    let gas = 0, brake = 0
    if (r.speed < ts - 0.3) gas = 1
    else if (r.speed > ts + 0.3) { gas = 0; brake = clamp((r.speed - ts) * 1.2 + 0.15, 0, 1) }
    else gas = 0.35
    return { gas, brake, ts }
  }
  return { steerTo, lineTarget, pedals, lookFor, opts: o }
}

// Shared per-step pedal policy for fairness modes B / C / D.
function fairnessPedals(mode, d, speed, time, dSide = 1) {
  if (mode === 'B') {
    const k = track.roadK[track.idx(d + 4)]
    return { targetX: Math.abs(k) > 0.002 ? -Math.sign(k) * 1.35 : 0, gas: 1, brake: 0 }
  }
  if (mode === 'C') {
    const k = track.roadK[track.idx(d + 4)]
    let adv = Infinity
    for (let j = 0; j <= 16; j += 2) adv = Math.min(adv, track.advisory[track.idx(d + j)])
    const ts = adv * 1.55
    let gas = 0, brake = 0
    if (speed < ts - 0.8) gas = 1
    else if (speed > ts + 0.8) { gas = 0; brake = clamp((speed - ts) / 4, 0, 1) }
    else gas = 0.6
    if (Math.abs(k) > 0.012) { gas = 1; brake = 0 }
    return { targetX: Math.abs(k) > 0.0025 ? -Math.sign(k) * 1.25 : 0, gas, brake }
  }
  // D: repeated active wall hits — reactively flip side after each wall hit (1.1 s fallback)
  return { targetX: dSide * 1.65, gas: 1, brake: 0 }
}

// ---------------------------------------------------------------------------
// Measurement primitives
// ---------------------------------------------------------------------------
function makeMetrics() {
  return {
    time: 0, wallTime: 0, contacts: 0, contactSteps: 0,
    maxYaw: 0, maxAy: 0, maxAx: 0, maxSlipDeg: 0,
    minSpeed: Infinity, maxSpeed: 0, maxImpact: 0, lastSeq: 0,
    safety: 0, maxEnergyGain: 0, replayCount: 0, replaySafety: 0,
    completed: false
  }
}
function observeStep(m, tel, speed, dt) {
  m.time += dt
  if (tel.wallContactActive) { m.wallTime += dt; m.contacts++ }
  if (tel.contactCount > 0) m.contactSteps++
  m.maxYaw = Math.max(m.maxYaw, Math.abs(tel.yawRate))
  m.maxAy = Math.max(m.maxAy, Math.abs(tel.ay))
  m.maxAx = Math.max(m.maxAx, Math.abs(tel.ax))
  m.maxSlipDeg = Math.max(m.maxSlipDeg, Math.abs(tel.bodySlipAngleDeg))
  if (speed !== undefined) {
    if (speed < m.minSpeed) m.minSpeed = speed
    if (speed > m.maxSpeed) m.maxSpeed = speed
  }
  if (tel.lastImpact && finite(tel.lastImpact.seq) && tel.lastImpact.seq > m.lastSeq) {
    m.lastSeq = tel.lastImpact.seq
    m.maxImpact = Math.max(m.maxImpact, finite(tel.lastImpact.speed) ? tel.lastImpact.speed : 0)
  }
  if (finite(tel.safetyClampCount) && tel.safetyClampCount > m.safety) m.safety = tel.safetyClampCount
}
function replayCollisionEnergy(runner, snap, snapPose, m) {
  const before = kinetic(runner.cp, snap)
  physics.solveWallContact(snap, runner.cp, track, snapPose, STEP, config)
  const after = kinetic(runner.cp, snap)
  m.replayCount++
  m.maxEnergyGain = Math.max(m.maxEnergyGain, after - before)
  if (finite(snap.safetyClampCount)) m.replaySafety = Math.max(m.replaySafety, snap.safetyClampCount)
}

function runCorner(runner, corner, mode, opts = {}) {
  const ctrlOpts = mode === 'A' ? { ...CORNER_CTRL, ...(opts.ctrl || {}) } : { ...CORNER_CTRL, ...(opts.ctrl || {}) }
  const driver = makeDriver(ctrlOpts)
  const gain = opts.gain ?? CORNER_CTRL.gain
  const lineW = opts.line ?? CORNER_CTRL.line
  const adv0 = track.advisory[track.idx(corner.d0)]
  const adv1 = track.advisory[track.idx(corner.d0 + 10)]
  const entry = opts.entry ?? Math.min(42, Math.min(adv0, adv1) * 1.02)
  runner.reset({ d: corner.d0, x: 0, speed: entry, ...(opts.reset || {}) })
  const wScale = weatherSpeedScale(runner.wet)
  const m = makeMetrics()
  const maxT = opts.maxT ?? 40
  let dSide = -1, dFlipAt = 0, dImpacts = 0
  for (let i = 0; i < Math.round(maxT / STEP); i++) {
    const d = runner.d
    if (d >= corner.d1) { m.completed = true; break }
    if (d < corner.d0 - 12) break
    const look = driver.lookFor(runner.speed)
    let targetX = 0, gas = 0, brake = 0
    if (mode === 'A') {
      targetX = driver.lineTarget(d, look, lineW)
      const sp = driver.pedals(runner, gain, wScale)
      gas = sp.gas; brake = sp.brake
    } else {
      const fp = fairnessPedals(mode, d, runner.speed, m.time, dSide)
      targetX = fp.targetX; gas = fp.gas; brake = fp.brake
    }
    let snap = null, snapPose = null
    if (opts.trackEnergy) {
      const nearWall = Math.abs(runner.x) * track.lane(d) > track.half(d) - 5 || runner.phys.wallContactActive
      if (nearWall) { snap = clonePhys(runner.phys); snapPose = { d, x: runner.x, heading: runner.heading } }
    }
    const steer = driver.steerTo(runner, targetX, look)
    const tel = runner.step({ steer, gas, brake })
    observeStep(m, tel, runner.speed, STEP)
    if (tel.lapWallImpacts > dImpacts) {
      dImpacts = tel.lapWallImpacts; dSide = -dSide; dFlipAt = m.time
    } else if (m.time - dFlipAt >= 1.1) {
      dSide = -dSide; dFlipAt = m.time
    }
    if (snap) replayCollisionEnergy(runner, snap, snapPose, m)
  }
  const end = runner.telemetry
  return {
    time: m.time, entryKmh: entry * 3.6, exitKmh: runner.speed * 3.6,
    minKmh: finite(m.minSpeed) ? m.minSpeed * 3.6 : 0, maxKmh: m.maxSpeed * 3.6,
    maxYaw: m.maxYaw, maxAy: m.maxAy / G, maxAx: m.maxAx, maxSlipDeg: m.maxSlipDeg,
    impacts: end.lapWallImpacts, severe: end.lapSevereImpacts, maxImpact: m.maxImpact,
    wallTime: m.wallTime, contacts: m.contacts, contactSteps: m.contactSteps,
    clean: end.lapClean, safety: m.safety, completed: m.completed, d: runner.d,
    maxEnergyGain: Math.max(0, m.maxEnergyGain), replayCount: m.replayCount, replaySafety: m.replaySafety
  }
}

function runLap(runner, mode, opts = {}) {
  const ctrlOpts = { ...LAP_CTRL, ...(opts.ctrl || {}) }
  const driver = makeDriver(ctrlOpts)
  const gain = opts.gain ?? LAP_CTRL.gain
  const lineW = opts.line ?? LAP_CTRL.line
  runner.reset({ d: 0, x: 0, speed: 0, ...(opts.reset || {}) })
  const wScale = weatherSpeedScale(runner.wet)
  const m = makeMetrics()
  m.minSpeed = Infinity
  let minAfterLaunch = Infinity
  const maxT = opts.maxT ?? 320
  let dSide = -1, dFlipAt = 0, dImpacts = 0
  for (let i = 0; i < Math.round(maxT / STEP); i++) {
    const d = runner.d
    if (track.metresAt(d) >= 6120) { m.completed = true; break }
    const look = driver.lookFor(runner.speed)
    let targetX = 0, gas = 0, brake = 0
    if (mode === 'A') {
      targetX = driver.lineTarget(d, look, lineW)
      const sp = driver.pedals(runner, gain, wScale)
      gas = sp.gas; brake = sp.brake
    } else {
      const fp = fairnessPedals(mode, d, runner.speed, m.time, dSide)
      targetX = fp.targetX; gas = fp.gas; brake = fp.brake
    }
    let snap = null, snapPose = null
    if (opts.trackEnergy) {
      const nearWall = Math.abs(runner.x) * track.lane(d) > track.half(d) - 5 || runner.phys.wallContactActive
      if (nearWall) { snap = clonePhys(runner.phys); snapPose = { d, x: runner.x, heading: runner.heading } }
    }
    const steer = driver.steerTo(runner, targetX, look)
    const tel = runner.step({ steer, gas, brake })
    observeStep(m, tel, m.time > 1 ? runner.speed : undefined, STEP)
    if (tel.lapWallImpacts > dImpacts) {
      dImpacts = tel.lapWallImpacts; dSide = -dSide; dFlipAt = m.time
    } else if (m.time - dFlipAt >= 1.1) {
      dSide = -dSide; dFlipAt = m.time
    }
    if (m.time > 1 && runner.speed < minAfterLaunch) minAfterLaunch = runner.speed
    if (snap) replayCollisionEnergy(runner, snap, snapPose, m)
  }
  const end = runner.telemetry
  return {
    time: m.time, metres: track.metresAt(runner.d), exitKmh: runner.speed * 3.6,
    minKmh: finite(minAfterLaunch) ? minAfterLaunch * 3.6 : 0, maxKmh: m.maxSpeed * 3.6,
    maxYaw: m.maxYaw, maxAy: m.maxAy / G, maxAx: m.maxAx, maxSlipDeg: m.maxSlipDeg,
    impacts: end.lapWallImpacts, severe: end.lapSevereImpacts, maxImpact: m.maxImpact,
    wallTime: m.wallTime, contacts: m.contacts, contactSteps: m.contactSteps,
    clean: end.lapClean, safety: m.safety, completed: m.completed, d: runner.d,
    maxEnergyGain: Math.max(0, m.maxEnergyGain), replayCount: m.replayCount, replaySafety: m.replaySafety
  }
}

// ---------------------------------------------------------------------------
// Experiment 1 primitives: acceleration, braking, cornering
// ---------------------------------------------------------------------------
function measureAccel(number, opts = {}) {
  const r = makeRunner(number, { wet: opts.wet ?? 0, rain: opts.rain ?? 0, absEnabled: opts.abs ?? true, tcEnabled: opts.tc ?? true })
  const driver = makeDriver(LAP_CTRL)
  const d0 = 4880
  r.reset({ d: d0, x: 0, speed: 0 })
  const staticFront = r.cp.M * G * r.cp.FD
  let time = 0, t100 = null, t200 = null, dist200 = null, wallTime = 0, maxRearSlip = 0, minFront = Infinity, maxYaw = 0
  for (let i = 0; i < Math.round(20 / STEP); i++) {
    const steer = r.speed > 2 ? driver.steerTo(r, 0, driver.lookFor(r.speed)) : 0
    const tel = r.step({ steer, gas: 1 })
    time += STEP
    if (tel.wallContactActive) wallTime += STEP
    for (const w of tel.wheels) if (!w.front) maxRearSlip = Math.max(maxRearSlip, Math.abs(w.slipRatio))
    let fl = 0
    for (const w of tel.wheels) if (w.front) fl += w.load
    minFront = Math.min(minFront, fl)
    maxYaw = Math.max(maxYaw, Math.abs(tel.yawRate))
    if (t100 == null && r.speed >= 100 / 3.6) t100 = time
    if (t200 == null && r.speed >= 200 / 3.6) {
      t200 = time
      dist200 = track.metresAt(r.d) - track.metresAt(d0)
      break
    }
  }
  return { t100, t200, dist200, wallTime, maxRearSlip, frontLoadFullThrottle: minFront / staticFront, maxYaw }
}

function measureBrake(number, kmh, opts = {}) {
  const r = makeRunner(number, { wet: opts.wet ?? 0, rain: opts.rain ?? 0, absEnabled: opts.abs ?? true, tcEnabled: opts.tc ?? true })
  const d0 = 4880
  r.reset({ d: d0, x: 0, speed: kmh / 3.6 })
  const staticFront = r.cp.M * G * r.cp.FD
  let time = 0, maxFront = 0, maxRear = 0, frontShareAtMax = 0, minPitch = 0, maxAx = 0, absSteps = 0, lockSteps = 0, wallTime = 0
  for (let i = 0; i < Math.round(15 / STEP); i++) {
    const tel = r.step({ steer: 0, gas: 0, brake: 1 })
    time += STEP
    if (tel.wallContactActive) wallTime += STEP
    let fl = 0, rl = 0
    for (const w of tel.wheels) { if (w.front) fl += w.load; else rl += w.load }
    if (fl > maxFront) { maxFront = fl; frontShareAtMax = fl / Math.max(1, fl + rl) }
    maxRear = Math.max(maxRear, rl)
    minPitch = Math.min(minPitch, tel.pitchRad)
    maxAx = Math.max(maxAx, Math.abs(tel.ax))
    if (tel.absActive) absSteps++
    if (tel.wheels.some(w => w.locked)) lockSteps++
    if (Math.hypot(tel.u, tel.w) < 0.3) break
  }
  return {
    dist: track.metresAt(r.d) - track.metresAt(d0), time,
    frontLoadRatio: maxFront / staticFront, frontSharePct: frontShareAtMax * 100,
    maxRear, minPitch, maxAx, absSteps, lockSteps, wallTime
  }
}

function measureLaunch(number, opts = {}) {
  const r = makeRunner(number, { wet: opts.wet ?? 0, rain: opts.rain ?? 0, absEnabled: opts.abs ?? true, tcEnabled: opts.tc ?? true })
  r.reset({ d: 4880, x: 0, speed: 0 })
  let time = 0, t100 = null, maxRearSlip = 0, tcSteps = 0, absSteps = 0, wallTime = 0, maxYaw = 0
  for (let i = 0; i < Math.round(15 / STEP); i++) {
    const tel = r.step({ steer: 0, gas: 1 })
    time += STEP
    if (tel.wallContactActive) wallTime += STEP
    if (tel.tcActive) tcSteps++
    if (tel.absActive) absSteps++
    for (const w of tel.wheels) if (!w.front) maxRearSlip = Math.max(maxRearSlip, Math.abs(w.slipRatio))
    maxYaw = Math.max(maxYaw, Math.abs(tel.yawRate))
    if (t100 == null && r.speed >= 100 / 3.6) { t100 = time; break }
  }
  return { t100, maxRearSlip, tcSteps, absSteps, wallTime, maxYaw }
}

// ---------------------------------------------------------------------------
// Trail braking vs straight-line braking into Lisboa bend
// ---------------------------------------------------------------------------
function measureCornerEntry(number, mode, opts = {}) {
  const r = makeRunner(number, { absEnabled: opts.abs ?? true, tcEnabled: opts.tc ?? true })
  const d0 = opts.d0 ?? 1780
  const dBrake = opts.dBrake ?? 1830
  const dApex = opts.dApex ?? 1898
  const d1 = opts.d1 ?? 1932
  const vApex = opts.vApex ?? 17.5
  const entry = opts.entry ?? 34
  const vHold = opts.vHold ?? entry
  const driver = makeDriver({ ...LAP_CTRL, smoothLine: 0, slipDamp: 0.4, yawDamp: 0.05, steerRate: 8, line: 0.78 })
  r.reset({ d: d0, x: 0, speed: entry })
  const staticFront = r.cp.M * G * r.cp.FD
  let time = 0, maxFrontLoad = 0, frontAtTurn = 0, frontAtApex = 0, apexSpeed = null
  let maxYaw = 0, maxAy = 0, maxSlip = 0, minKmh = Infinity, wallTime = 0, maxImpact = 0, lastSeq = 0, absSteps = 0, lockSteps = 0
  let completed = false
  for (let i = 0; i < Math.round(30 / STEP); i++) {
    const d = r.d
    if (d >= d1) { completed = true; break }
    const look = driver.lookFor(r.speed)
    const targetX = driver.lineTarget(d, look, 0.78)
    let gas = 0, brake = 0
    if (mode === 'straight') {
      if (d < dBrake) {
        gas = r.speed < vHold - 0.2 ? 0.6 : 0.25
        brake = r.speed > vHold + 0.5 ? 0.5 : 0
      } else if (r.speed > vApex + 0.15) {
        gas = 0
        brake = clamp((r.speed - vApex) * 0.9 + 0.1, 0, 1)
      } else gas = 0.45
    } else {
      if (d < dBrake) {
        gas = r.speed < vHold - 0.2 ? 0.6 : 0.25
      } else if (d < dApex) {
        const dec = opts.decel ?? ((entry * entry - vApex * vApex) / (2 * Math.max(1, dApex - dBrake)))
        const target = Math.sqrt(vApex * vApex + 2 * dec * Math.max(0, dApex - d))
        if (r.speed > target + 0.05) { brake = clamp((r.speed - target) * 1.6 + 0.06, 0, 1); gas = 0 }
        else { gas = 0.45; brake = 0 }
      } else gas = 1
    }
    const steer = driver.steerTo(r, targetX, look)
    const tel = r.step({ steer, gas, brake })
    time += STEP
    if (tel.wallContactActive) wallTime += STEP
    let fl = 0
    for (const w of tel.wheels) if (w.front) fl += w.load
    maxFrontLoad = Math.max(maxFrontLoad, fl)
    if (Math.abs(d - 1865) < 0.6) frontAtTurn = fl
    if (Math.abs(d - dApex) < 0.6) { apexSpeed = r.speed; frontAtApex = fl }
    maxYaw = Math.max(maxYaw, Math.abs(tel.yawRate))
    maxAy = Math.max(maxAy, Math.abs(tel.ay))
    maxSlip = Math.max(maxSlip, Math.abs(tel.bodySlipAngleDeg))
    minKmh = Math.min(minKmh, r.speed * 3.6)
    if (tel.absActive) absSteps++
    if (tel.wheels.some(w => w.locked)) lockSteps++
    if (tel.lastImpact && tel.lastImpact.seq > lastSeq) { lastSeq = tel.lastImpact.seq; maxImpact = Math.max(maxImpact, tel.lastImpact.speed) }
  }
  const end = r.telemetry
  return {
    time, apexKmh: apexSpeed == null ? null : apexSpeed * 3.6, exitKmh: r.speed * 3.6, minKmh,
    frontAtTurnRatio: frontAtTurn / staticFront, frontAtApexRatio: frontAtApex / staticFront,
    maxFrontRatio: maxFrontLoad / staticFront, maxYaw, maxAy: maxAy / G, maxSlip,
    wallTime, impacts: end.lapWallImpacts, maxImpact, absSteps, lockSteps, clean: end.lapClean, completed
  }
}

// ---------------------------------------------------------------------------
// Report plumbing
// ---------------------------------------------------------------------------
const report = {
  meta: {}, checks: [],
  experiments: { carComparison: null, weather: null, fairness: null, assists: null }
}
let printedChecks = 0
function check(id, name, ok, detail = '') {
  const c = { id, name, ok: !!ok, detail: String(detail) }
  report.checks.push(c)
  console.log(`- [${c.ok ? 'PASS' : 'FAIL'}] ${name}${detail ? ' — ' + detail : ''}`)
  return c.ok
}
function mdTable(headers, rows) {
  const esc = v => String(v ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
  const out = []
  out.push('| ' + headers.map(esc).join(' | ') + ' |')
  out.push('| ' + headers.map(() => '---').join(' | ') + ' |')
  for (const row of rows) out.push('| ' + row.map(esc).join(' | ') + ' |')
  return out.join('\n')
}
function h2(t) { console.log(`\n## ${t}\n`) }
function h3(t) { console.log(`\n### ${t}\n`) }
function jsonSafe(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (Array.isArray(v)) return v.map(jsonSafe)
  if (v && typeof v === 'object') {
    const o = {}
    for (const k of Object.keys(v)) o[k] = jsonSafe(v[k])
    return o
  }
  return v
}

// ---------------------------------------------------------------------------
// Experiments
// ---------------------------------------------------------------------------
const ALL_CORNERS = [
  { key: 'mandarin', label: '文華東方彎', d0: 1010, d1: 1112 },
  { key: 'lisboa', label: '葡京彎', d0: 1832, d1: 1932 },
  { key: 'hairpin', label: '新濠髮夾彎（漁翁街）', d0: 4520, d1: 4780 },
  { key: 'yueweng', label: '漁翁彎', d0: 5255, d1: 5380 }
]
const singleCorner = ['mandarin', 'lisboa', 'hairpin'].includes(SECTION)
const selectedCorners = singleCorner ? ALL_CORNERS.filter(c => c.key === SECTION) : ALL_CORNERS
const doLap = SECTION === 'all' || SECTION === 'lap'
const doCorners = SECTION !== 'lap'

function combinedOf(results, corners) {
  const times = corners.map(c => results[c.key].time)
  const sum = times.reduce((a, b) => a + b, 0)
  const ok = corners.every(c => results[c.key].completed)
  const clean = corners.every(c => results[c.key].clean)
  const impacts = corners.reduce((s, c) => s + results[c.key].impacts, 0)
  const maxImpact = Math.max(...corners.map(c => results[c.key].maxImpact || 0))
  const maxYaw = Math.max(...corners.map(c => results[c.key].maxYaw || 0))
  const wallTime = corners.reduce((s, c) => s + results[c.key].wallTime, 0)
  const maxEnergyGain = Math.max(...corners.map(c => results[c.key].maxEnergyGain || 0))
  const safety = corners.reduce((s, c) => s + (results[c.key].safety || 0), 0)
  const completed = ok
  const exitKmh = corners[corners.length - 1] ? results[corners[corners.length - 1].key].exitKmh : null
  return { time: sum, completed, clean, impacts, maxImpact, maxYaw, wallTime, maxEnergyGain, safety, exitKmh, isCombined: true }
}

// ------------------------------- Experiment 1 ------------------------------
function runExperiment1() {
  h2('实验 1：全 8 品牌 GT3 性能与手感差异对照（晴天干地 · ABS 开 · TC 开 · 标准控制器）')
  const rows = []
  const segmentRows = []
  let allInitOk = true, allCornerClean = true, allLapClean = true, monotonicAccel = true
  for (const spec of garage) {
    const rep = roster.find(r => r.spec === spec)
    const number = rep.number
    const accel = measureAccel(number)
    const brake = measureBrake(number, 200)
    let cornerRes = null
    let lap = null
    if (doCorners) {
      cornerRes = {}
      for (const c of selectedCorners) cornerRes[c.key] = runCorner(makeRunner(number), c, 'A', {})
    }
    if (doLap) lap = runLap(makeRunner(number), 'A', {})
    let peakLatG = doCorners
      ? Math.max(...selectedCorners.map(c => cornerRes[c.key].maxAy))
      : (lap ? lap.maxAy : 0)
    if (doLap) peakLatG = Math.max(peakLatG, lap ? lap.maxAy : 0)
    if (!(finite(accel.t100) && finite(accel.t200) && finite(brake.dist))) allInitOk = false
    if (!(accel.t100 < accel.t200)) monotonicAccel = false
    if (cornerRes) for (const c of selectedCorners) if (!cornerRes[c.key].clean || !cornerRes[c.key].completed) allCornerClean = false
    if (lap && (!lap.clean || !lap.completed)) allLapClean = false
    const combined = cornerRes ? combinedOf(cornerRes, selectedCorners) : null
    const row = {
      number, make: spec.make, model: spec.model, layout: spec.layout,
      massKg: spec.weight, powerKw: spec.kw, powerToWeight: spec.kw / (spec.weight / 1000),
      accel, brake, peakLatG,
      corners: cornerRes ? Object.fromEntries(selectedCorners.map(c => [c.key, cornerRes[c.key]])) : null,
      combined, lap
    }
    rows.push(row)
  }
  // main performance table
  const perfHeaders = ['品牌', '车型', '布局', '质量 kg', '功率 kW', '0–100 km/h s', '0–200 km/h s', '200→0 制动 m', '制动时间 s', '满油前轴载荷比', '重刹前轴载荷比', '重刹前轴占比 %', '弯道峰值横向 G']
  if (doLap) { perfHeaders.push('单圈 6.12 km s'); perfHeaders.push('单圈 Clean'); perfHeaders.push('单圈碰撞') }
  const perfRows = rows.map(r => {
    const out = [
      r.make, r.model, r.layout, f0(r.massKg), f0(r.powerKw),
      f2(r.accel.t100), f2(r.accel.t200), f1(r.brake.dist), f2(r.brake.time),
      f2(r.accel.frontLoadFullThrottle), f2(r.brake.frontLoadRatio), f1(r.brake.frontSharePct),
      f2(r.peakLatG)
    ]
    if (doLap) out.push(f1(r.lap.time), r.lap.clean ? 'yes' : 'no', String(r.lap.impacts))
    return out
  })
  console.log(mdTable(perfHeaders, perfRows))
  if (doCorners) {
    h3('关键赛段与组合赛段用时（标准控制器 A）')
    const segHeaders = ['品牌', '车型', ...selectedCorners.map(c => c.label + ' s'), '组合赛段 s']
    if (doLap) segHeaders.push('单圈 s')
    segHeaders.push('Clean Lap')
    const segRows = rows.map(r => {
      const out = [r.make, r.model, ...selectedCorners.map(c => f2(r.corners[c.key].time)), f2(r.combined.time)]
      if (doLap) out.push(f1(r.lap.time))
      const clean = selectedCorners.every(c => r.corners[c.key].clean) && (!doLap || r.lap.clean)
      out.push(clean ? 'yes' : 'no')
      return out
    })
    console.log(mdTable(segHeaders, segRows))
  }
  check('exp1.init', '实验 1：8 品牌 GT3 均可初始化并完成 0–100 / 0–200 / 200→0 制动测试', allInitOk, `${garage.length} 品牌，0–100 ${f2(Math.min(...rows.map(r => r.accel.t100)))}–${f2(Math.max(...rows.map(r => r.accel.t100)))} s`)
  check('exp1.accel', '实验 1：全部车辆 0–200 km/h 用时大于 0–100 km/h（加速单调）', monotonicAccel)
  if (doCorners) check('exp1.corners', '实验 1：全部车辆关键赛段 Clean Lap 且完成', allCornerClean, `${selectedCorners.map(c => c.label).join(' / ')}`)
  if (doLap) check('exp1.lap', '实验 1：全部车辆完整 6.12 km 单圈 Clean Lap 且完成', allLapClean)
  report.experiments.carComparison = {
    corners: selectedCorners.map(c => ({ key: c.key, label: c.label, d0: c.d0, d1: c.d1 })),
    rows: rows.map(r => ({
      number: r.number, make: r.make, model: r.model, layout: r.layout, massKg: r.massKg, powerKw: r.powerKw,
      accel: r.accel, brake: r.brake, peakLatG: r.peakLatG,
      corners: r.corners, combined: r.combined, lap: r.lap
    }))
  }
  return rows
}

// ------------------------------- Experiment 2 ------------------------------
function runExperiment2() {
  h2('实验 2：6 种天气预设对制动距离、弯速与赛段时间的连续影响（#31 BMW M4 GT3 EVO · 标准控制器 · ABS/TC 开）')
  const number = 31
  const rows = []
  for (const w of weatherPresets) {
    const reset = { wet: w.wet, rain: w.rain }
    const brake = measureBrake(number, 160, { wet: w.wet, rain: w.rain })
    const corners = {}
    for (const c of selectedCorners) corners[c.key] = runCorner(makeRunner(number), c, 'A', { reset })
    const combined = combinedOf(corners, selectedCorners)
    const lap = doLap ? runLap(makeRunner(number), 'A', { reset }) : null
    rows.push({ id: w.id, label: w.label, wet: w.wet, rain: w.rain, brake, corners, combined, lap })
  }
  h3('天气对制动与弯速的影响')
  const headersA = ['天气', 'wetness', 'rain', '160→0 制动距离 m', '制动时间 s', '最大减速度 m/s²', 'ABS 介入步数', ...selectedCorners.map(c => c.label + ' 弯速 km/h')]
  console.log(mdTable(headersA, rows.map(r => [
    r.label, f2(r.wet), f2(r.rain), f1(r.brake.dist), f2(r.brake.time), f1(r.brake.maxAx), String(r.brake.absSteps),
    ...selectedCorners.map(c => f0(r.corners[c.key].minKmh))
  ])))
  h3('天气对赛段时间的影响')
  const headersB = ['天气', ...selectedCorners.map(c => c.label + ' 用时 s'), '组合赛段 s']
  if (doLap) headersB.push('单圈 6.12 km s', '单圈 Clean')
  console.log(mdTable(headersB, rows.map(r => {
    const out = [r.label, ...selectedCorners.map(c => f2(r.corners[c.key].time)), f2(r.combined.time)]
    if (doLap) out.push(f1(r.lap.time), r.lap.clean ? 'yes' : 'no')
    return out
  })))
  // assertions
  const wetOrder = rows.map(r => r.brake.dist)
  const brakeMono = rows.every((r, i) => i === 0 || r.brake.dist >= rows[i - 1].brake.dist - 1e-6)
  check('exp2.brake', '实验 2：制动距离随天气湿滑度单调增加（晴天 → 雨后放晴 → 细雨 → 大雨）', brakeMono, rows.map(r => `${r.label} ${f1(r.brake.dist)} m`).join(' → '))
  let cornerMono = true
  for (const c of selectedCorners) {
    const vals = rows.map(r => r.corners[c.key].minKmh)
    if (!vals.every((v, i) => i === 0 || v <= vals[i - 1] + 1e-6)) cornerMono = false
  }
  check('exp2.cornerSpeed', '实验 2：弯道最低速度随湿滑度单调下降', cornerMono, selectedCorners.map(c => `${c.label} ${rows.map(r => f0(r.corners[c.key].minKmh)).join('/')}`).join('; '))
  const comboMono = rows.every((r, i) => i === 0 || r.combined.time >= rows[i - 1].combined.time - 1e-6)
  check('exp2.combined', '实验 2：组合赛段用时随湿滑度单调增加', comboMono, rows.map(r => `${r.label} ${f2(r.combined.time)} s`).join(' → '))
  if (doLap) {
    const lapMono = rows.every((r, i) => i === 0 || r.lap.time >= rows[i - 1].lap.time - 1e-6)
    check('exp2.lap', '实验 2：完整单圈用时随湿滑度单调增加', lapMono, rows.map(r => `${r.label} ${f1(r.lap.time)} s`).join(' → '))
  }
  report.experiments.weather = { car: 31, rows }
  return rows
}

// ------------------------------- Experiment 3 ------------------------------
function summarizeFairness(scenarioResults, corners) {
  const modes = ['A', 'B', 'C', 'D']
  const perMode = {}
  for (const m of modes) {
    const list = corners.map(c => scenarioResults[c.key][m])
    perMode[m] = {
      time: list.reduce((s, x) => s + x.time, 0),
      exitKmh: list.length ? list[list.length - 1].exitKmh : null,
      impacts: list.reduce((s, x) => s + x.impacts, 0),
      maxImpact: Math.max(...list.map(x => x.maxImpact || 0)),
      maxYaw: Math.max(...list.map(x => x.maxYaw || 0)),
      wallTime: list.reduce((s, x) => s + x.wallTime, 0),
      maxEnergyGain: Math.max(...list.map(x => x.maxEnergyGain || 0)),
      safety: list.reduce((s, x) => s + (x.safety || 0), 0),
      clean: list.every(x => x.clean),
      completed: list.every(x => x.completed)
    }
  }
  return perMode
}

function runExperiment3() {
  h2('实验 3：公平性四模式对比（A 正常走线 / B 持续贴墙 / C 护栏辅助转向 / D 多次主动撞墙 · #31 BMW · 晴天干地 · ABS/TC 开）')
  const number = 31
  const modes = [
    ['A', 'A 正常走线'], ['B', 'B 持续贴墙'], ['C', 'C 护栏辅助转向'], ['D', 'D 多次主动撞墙']
  ]
  const out = { segments: {}, combined: null, lap: null, checks: [] }
  const segmentRows = []
  if (doCorners) {
    for (const c of selectedCorners) {
      out.segments[c.key] = {}
      for (const [m] of modes) out.segments[c.key][m] = runCorner(makeRunner(number), c, m, { trackEnergy: true })
    }
    const combined = summarizeFairness(out.segments, selectedCorners)
    out.combined = combined
    for (const c of selectedCorners) {
      const res = out.segments[c.key]
      for (const [m, label] of modes) {
        const r = res[m]
        const loss = res.A.exitKmh - r.exitKmh
        segmentRows.push([
          c.label, label, f3(r.time), f1(r.exitKmh), String(r.impacts), f1(r.maxImpact),
          (loss >= 0 ? '+' : '') + f1(loss), f2(r.maxYaw), f2(r.wallTime), f2(r.maxEnergyGain),
          String(r.safety), r.clean ? 'yes' : 'no', r.completed ? 'yes' : 'no'
        ])
      }
    }
    for (const [m, label] of modes) {
      const r = combined[m]
      const loss = combined.A.exitKmh - r.exitKmh
      segmentRows.push([
        '组合赛段', label, f3(r.time), f1(r.exitKmh), String(r.impacts), f1(r.maxImpact),
        (loss >= 0 ? '+' : '') + f1(loss), f2(r.maxYaw), f2(r.wallTime), f2(r.maxEnergyGain),
        String(r.safety), r.clean ? 'yes' : 'no', r.completed ? 'yes' : 'no'
      ])
    }
    console.log(mdTable(['赛段', '模式', '用时 s', '出口速度 km/h', '碰撞次数', '最大法向撞击 m/s', '速度损失(相对A) km/h', '最大偏航角速度 rad/s', '贴墙时长 s', '最大动能增幅 J', '安全夹紧', 'Clean Lap', '完成'], segmentRows))
  }
  if (doLap) {
    const lap = {}
    for (const [m] of modes) lap[m] = runLap(makeRunner(number), m, { trackEnergy: true })
    out.lap = lap
    h3('完整 6.12 km 单圈公平性（A/B/C/D）')
    const lapRows = modes.map(([m, label]) => {
      const r = lap[m]
      const loss = lap.A.exitKmh - r.exitKmh
      return [label, f1(r.time), f1(r.exitKmh), String(r.impacts), f1(r.maxImpact), (loss >= 0 ? '+' : '') + f1(loss), f2(r.maxYaw), f2(r.wallTime), f2(r.maxEnergyGain), String(r.safety), r.clean ? 'yes' : 'no', r.completed ? 'yes' : 'no']
    })
    console.log(mdTable(['模式', '用时 s', '出口速度 km/h', '碰撞次数', '最大法向撞击 m/s', '速度损失(相对A) km/h', '最大偏航角速度 rad/s', '贴墙时长 s', '最大动能增幅 J', '安全夹紧', 'Clean Lap', '完成'], lapRows))
  }
  // ---- assertions ----
  if (doCorners) {
    for (const c of selectedCorners) {
      const res = out.segments[c.key]
      const aClean = res.A.completed && res.A.clean && res.A.severe === 0 && res.A.wallTime < (config.fairness?.rideLimit ?? 0.8)
      check(`fair.${c.key}.Aclean`, `${c.label}：A 正常走线完成且 Clean Lap`, aClean, `A ${f3(res.A.time)} s，出口 ${f1(res.A.exitKmh)} km/h，碰撞 ${res.A.impacts}，贴墙 ${f2(res.A.wallTime)} s`)
      const faster = res.A.completed && ['B', 'C', 'D'].every(m => res.A.time < res[m].time)
      check(`fair.${c.key}.beats`, `${c.label}：A 正常走线快于 B / C / D`, faster, `A ${f3(res.A.time)} s vs B ${f3(res.B.time)} / C ${f3(res.C.time)} / D ${f3(res.D.time)} s`)
      const bUses = res.B.wallTime > 0.05 && res.B.impacts > 0
      const cUses = res.C.wallTime > 0.05
      const dHits = res.D.impacts >= 2
      check(`fair.${c.key}.scenarios`, `${c.label}：B/C 确实贴墙、D 多次撞击（场景有效）`, bUses && cUses && dHits, `B 贴墙 ${f2(res.B.wallTime)} s/${res.B.impacts} 撞，C 贴墙 ${f2(res.C.wallTime)} s，D ${res.D.impacts} 撞`)
    }
    const A = out.combined.A
    const combinedFaster = A.completed && ['B', 'C', 'D'].every(m => A.time < out.combined[m].time)
    check('fair.combined.beats', '组合赛段：A 正常走线总用时快于 B / C / D', combinedFaster, `A ${f3(A.time)} s vs B ${f3(out.combined.B.time)} / C ${f3(out.combined.C.time)} / D ${f3(out.combined.D.time)} s`)
  }
  // collision energy & safety clamps across every fairness run
  const allRuns = []
  if (doCorners) for (const c of selectedCorners) for (const [m] of modes) allRuns.push({ label: `${c.label}/${m}`, r: out.segments[c.key][m] })
  if (doLap) for (const [m] of modes) allRuns.push({ label: `LAP/${m}`, r: out.lap[m] })
  const maxGain = Math.max(...allRuns.map(x => x.r.maxEnergyGain || 0))
  const totalReplays = allRuns.reduce((s, x) => s + (x.r.replayCount || 0), 0)
  const totalSafety = allRuns.reduce((s, x) => s + (x.r.safety || 0), 0)
  const replaySafety = allRuns.reduce((s, x) => s + (x.r.replaySafety || 0), 0)
  check('fair.energy', '所有公平性场景：护栏碰撞零动能增幅（逐步重放 solveWallContact，碰撞前后总动能增量 ≤ 0）', maxGain <= 1e-6, `重放 ${totalReplays} 次，最大动能增幅 ${maxGain.toExponential(2)} J`)
  check('fair.safety', '所有公平性场景：零安全夹紧（safetyClampCount === 0）', totalSafety === 0 && replaySafety === 0, `实跑 ${totalSafety}，碰撞重放 ${replaySafety}`)
  if (doLap) {
    const lap = out.lap
    const aClean = lap.A.completed && lap.A.clean && lap.A.severe === 0
    check('fair.lap.Aclean', '完整单圈：A 正常走线 Clean Lap 且完成', aClean, `A ${f1(lap.A.time)} s，碰撞 ${lap.A.impacts}，贴墙 ${f2(lap.A.wallTime)} s`)
    const lapFaster = lap.A.completed && ['B', 'C', 'D'].every(m => lap.A.time < lap[m].time)
    check('fair.lap.beats', '完整单圈：A 正常走线快于 B / C / D', lapFaster, `A ${f1(lap.A.time)} s vs B ${f1(lap.B.time)} / C ${f1(lap.C.time)} / D ${f1(lap.D.time)} s`)
  }
  report.experiments.fairness = out
  return out
}

// ------------------------------- Experiment 4 ------------------------------
function runExperiment4() {
  h2('实验 4：ABS / TC 四种独立组合与拖刹 vs 纯直刹入弯效果对比（#31 BMW M4 GT3 EVO）')
  const number = 31
  const combos = [
    { key: 'abs+tc', label: 'ABS+TC', abs: true, tc: true },
    { key: 'abs', label: '仅ABS', abs: true, tc: false },
    { key: 'tc', label: '仅TC', abs: false, tc: true },
    { key: 'off', label: '全关', abs: false, tc: false }
  ]
  const rows = []
  for (const combo of combos) {
    const brakeDry = measureBrake(number, 200, { abs: combo.abs, tc: combo.tc })
    const brakeWet = measureBrake(number, 160, { abs: combo.abs, tc: combo.tc, wet: 1, rain: 1 })
    const launchWet = measureLaunch(number, { abs: combo.abs, tc: combo.tc, wet: 1, rain: 1 })
    let corners = null, combined = null
    if (doCorners) {
      corners = {}
      for (const c of selectedCorners) corners[c.key] = runCorner(makeRunner(number), c, 'A', { reset: { absEnabled: combo.abs, tcEnabled: combo.tc } })
      combined = combinedOf(corners, selectedCorners)
    }
    const lap = doLap ? runLap(makeRunner(number), 'A', { reset: { absEnabled: combo.abs, tcEnabled: combo.tc } }) : null
    rows.push({ ...combo, brakeDry, brakeWet, launchWet, corners, combined, lap })
  }
  h3('ABS / TC 四种独立组合')
  const headers = ['辅助组合', '200→0 干地 m', '制动时间 s', '锁死步数', '最大减速度 m/s²', '160→0 湿地 m', '湿地锁死步数', '湿地 0–100 s', '后轮最大滑移率', 'TC 介入步数']
  if (doCorners) headers.push('组合赛段 s', 'Clean')
  if (doLap) headers.push('单圈 s', '单圈 Clean')
  console.log(mdTable(headers, rows.map(r => {
    const out = [
      r.label, f1(r.brakeDry.dist), f2(r.brakeDry.time), String(r.brakeDry.lockSteps), f1(r.brakeDry.maxAx),
      f1(r.brakeWet.dist), String(r.brakeWet.lockSteps), f2(r.launchWet.t100), f2(r.launchWet.maxRearSlip), String(r.launchWet.tcSteps)
    ]
    if (doCorners) out.push(f2(r.combined.time), r.combined.clean ? 'yes' : 'no')
    if (doLap) out.push(f1(r.lap.time), r.lap.clean ? 'yes' : 'no')
    return out
  })))
  // assertions
  const absOn = rows.find(r => r.key === 'abs+tc'), absOff = rows.find(r => r.key === 'off')
  const tcOn = rows.find(r => r.key === 'abs+tc'), tcOff = rows.find(r => r.key === 'abs')
  check('exp4.abs', 'ABS 独立工作：开 ABS 零锁死且干/湿地制动距离不劣于关 ABS', absOn.brakeDry.lockSteps === 0 && absOn.brakeWet.lockSteps === 0 && absOff.brakeDry.lockSteps > 0 && absOn.brakeDry.dist <= absOff.brakeDry.dist && absOn.brakeWet.dist <= absOff.brakeWet.dist, `ABS+TC 干 ${f1(absOn.brakeDry.dist)} m / 湿 ${f1(absOn.brakeWet.dist)} m（0 锁死）vs 全关 干 ${f1(absOff.brakeDry.dist)} m / 湿 ${f1(absOff.brakeWet.dist)} m（锁死 ${absOff.brakeDry.lockSteps}/${absOff.brakeWet.lockSteps} 步）`)
  check('exp4.tc', 'TC 独立工作：开 TC 显著抑制湿地起步后轮打滑并缩短 0–100 加速', tcOn.launchWet.maxRearSlip < tcOff.launchWet.maxRearSlip * 0.5 && tcOn.launchWet.t100 < tcOff.launchWet.t100, `TC 开 后轮滑移率 ${f2(tcOn.launchWet.maxRearSlip)} / 0–100 ${f2(tcOn.launchWet.t100)} s vs TC 关 ${f2(tcOff.launchWet.maxRearSlip)} / ${f2(tcOff.launchWet.t100)} s`)

  let trail = null, straight = null
  if (SECTION === 'all' || SECTION === 'lisboa' || SECTION === 'lap') {
    straight = measureCornerEntry(number, 'straight')
    trail = measureCornerEntry(number, 'trail')
    h3('拖刹 vs 纯直刹入弯（葡京弯，同入弯速度 34 m/s，同弯心目标 17.5 m/s）')
    const th = ['入弯策略', '用时 s', '弯心速度 km/h', '出口速度 km/h', '入弯前轴载荷比(×静态)', '弯心前轴载荷比(×静态)', '最大前轴载荷比(×静态)', '最大偏航角速度 rad/s', '最大横向 G', '最大车身滑移角 °', '贴墙时长 s', '碰撞', 'Clean']
    console.log(mdTable(th, [
      ['纯直刹入弯', f3(straight.time), f1(straight.apexKmh), f1(straight.exitKmh), f2(straight.frontAtTurnRatio), f2(straight.frontAtApexRatio), f2(straight.maxFrontRatio), f2(straight.maxYaw), f2(straight.maxAy), f1(straight.maxSlip), f2(straight.wallTime), String(straight.impacts), straight.clean ? 'yes' : 'no'],
      ['拖刹入弯', f3(trail.time), f1(trail.apexKmh), f1(trail.exitKmh), f2(trail.frontAtTurnRatio), f2(trail.frontAtApexRatio), f2(trail.maxFrontRatio), f2(trail.maxYaw), f2(trail.maxAy), f1(trail.maxSlip), f2(trail.wallTime), String(trail.impacts), trail.clean ? 'yes' : 'no']
    ]))
    check('exp4.trail.clean', '拖刹与纯直刹入弯均完成且 Clean Lap（无撞墙）', straight.clean && trail.clean && straight.completed && trail.completed && straight.impacts === 0 && trail.impacts === 0, `直刹 ${f3(straight.time)} s / 拖刹 ${f3(trail.time)} s，碰撞 ${straight.impacts}/${trail.impacts}`)
    check('exp4.trail.load', '拖刹在入弯点加深前轴载荷转移（前轴载荷比 > 纯直刹）', trail.frontAtTurnRatio > straight.frontAtTurnRatio, `直刹 ${f2(straight.frontAtTurnRatio)}× vs 拖刹 ${f2(trail.frontAtTurnRatio)}× 静态前轴载荷`)
    check('exp4.trail.yaw', '拖刹提升入弯偏航响应与横向 G（最大偏航角速度 > 纯直刹）', trail.maxYaw > straight.maxYaw, `直刹 ${f2(straight.maxYaw)} vs 拖刹 ${f2(trail.maxYaw)} rad/s；横向 G ${f2(straight.maxAy)} vs ${f2(trail.maxAy)}`)
    check('exp4.trail.faster', '拖刹入弯快于纯直刹入弯（用时更短、出口速度更高）', trail.time < straight.time && trail.exitKmh > straight.exitKmh, `直刹 ${f3(straight.time)} s / 出口 ${f1(straight.exitKmh)} km/h vs 拖刹 ${f3(trail.time)} s / 出口 ${f1(trail.exitKmh)} km/h`)
  }
  report.experiments.assists = { combos: rows, trailBraking: { straight, trail } }
  return rows
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
function main() {
  const started = new Date()
  let ph
  try {
    ph = initData()
  } catch (err) {
    console.error(`[lap-compare] 无法加载物理模块：${err.message}`)
    console.error(`[lap-compare] root = ${ROOT}`)
    console.error('[lap-compare] 请确认 <root>/assets/driving/{physics-config,track-data,vehicle-physics}.js 存在（例如 --root 指向包含 Codex 物理提交的 worktree）。')
    process.exit(2)
  }
  const meta = {
    tool: 'tests/lap-compare.mjs',
    generatedAt: started.toISOString(),
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    root: ROOT,
    section: SECTION,
    physicsDir: path.relative(ROOT, ph.dir) || 'assets/driving',
    configVersion: config.version,
    configHash: config.configHash,
    step: STEP,
    track: { L: track.L, lengthMetres: track.metresAt(track.L), sectors: track.sectorEnds },
    cars: { makes: garage.length, entries: roster.length },
    guia: guiaInfo,
    builtinConsistency: consistency,
    weatherPresets: weatherPresets.map(w => ({ id: w.id, label: w.label, wet: w.wet, rain: w.rain }))
  }
  report.meta = meta

  console.log('# Macau GP · 圈速与多车多天气遥测对比报告（lap-compare）\n')
  console.log(mdTable(['项目', '值'], [
    ['运行时间', started.toISOString()],
    ['Node', process.version],
    ['仓库根目录 (--root)', ROOT],
    ['物理模块目录', path.join('assets', 'driving')],
    ['物理配置', `v${config.version} · configHash ${config.configHash}`],
    ['物理步长', `${f2(STEP * 1000)} ms (${Math.round(1 / STEP)} Hz)`],
    ['赛道', `L=${track.L} 索引 · ${f1(track.metresAt(track.L))} m · 分段终点 ${track.sectorEnds.join('/')}`],
    ['车辆数据', `${garage.length} 品牌 / ${roster.length} 辆车`],
    ['guia 数据源', guiaInfo.file || '—（使用内建 8 车表）'],
    ['实验范围 (--section)', SECTION]
  ]))
  if (loadWarnings.length) for (const w of loadWarnings) console.log(`\n> 警告：${w}`)
  check('data.consistency', `车表一致性校验：内建 8 车元数据 / calibration / 天气预设 与 ${guiaInfo.file || 'guia'} 一致`, consistency.ok, consistency.ok ? `8/8 品牌一致，calibration 8/8 行一致` : consistency.mismatches.slice(0, 6).join('; '))

  runExperiment1()
  runExperiment2()
  runExperiment3()
  runExperiment4()

  const failed = report.checks.filter(c => !c.ok)
  h2('汇总')
  console.log(mdTable(['检查项', '结果'], [
    ['总检查项', String(report.checks.length)],
    ['通过', String(report.checks.length - failed.length)],
    ['失败', String(failed.length)]
  ]))
  if (failed.length) {
    console.log('\n失败项：')
    for (const c of failed) console.log(`- [FAIL] ${c.name}${c.detail ? ' — ' + c.detail : ''}`)
  }
  console.log(`\n${failed.length ? '结果：存在未通过断言（物理公平性/调校尚未达标，详见上表）。' : '结果：全部断言通过。'}`)

  if (JSON_OUT) {
    const outPath = path.resolve(JSON_OUT)
    fs.mkdirSync(path.dirname(outPath), { recursive: true })
    fs.writeFileSync(outPath, JSON.stringify(jsonSafe(report), null, 2) + '\n', 'utf8')
    console.log(`\nJSON 报告已写入：${outPath}`)
  }
  process.exitCode = failed.length ? 1 : 0
}

main()
