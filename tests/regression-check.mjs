#!/usr/bin/env node
// Static integrity, SRI, syntax, local HTTP, bot lap-time invariant and
// optional headless-browser regression checks for Macau GP · Driving Foundation V1.
//
//   node tests/regression-check.mjs
//   node tests/regression-check.mjs --root <repo-or-staging-dir>
//   node tests/regression-check.mjs --no-browser

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import crypto from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { createBaseline } from './baseline-physics.mjs'

const SCRIPT_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const argv = process.argv.slice(2)
const rootArg = (() => {
  const i = argv.indexOf('--root')
  if (i >= 0 && argv[i + 1]) return argv[i + 1]
  const hit = argv.find(a => a.startsWith('--root='))
  return hit ? hit.slice('--root='.length) : null
})()
const ROOT = path.resolve(rootArg || process.env.GUIA_ROOT || SCRIPT_ROOT)
const noBrowser = argv.includes('--no-browser')
const ADVISORY_HASH = 'c4705c83'
const MAIN_SCRIPT = 'assets/guia-9aa265adc620.js'

const results = []
let sectionName = 'General'
function section(name) { sectionName = name; console.log(`\n=== ${name} ===`) }
async function runCheck(name, fn, opts = {}) {
  try {
    const detail = await fn()
    results.push({ section: sectionName, name, ok: true, skipped: !!opts.skip, detail: detail == null ? '' : String(detail) })
    console.log(`  [${opts.skip ? 'SKIP' : 'PASS'}] ${name}${detail ? ' — ' + detail : ''}`)
  } catch (err) {
    results.push({ section: sectionName, name, ok: false, skipped: false, detail: err && err.message ? err.message : String(err) })
    console.log(`  [FAIL] ${name} — ${err && err.message ? err.message : err}`)
  }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed') }
const sha256hex = buf => crypto.createHash('sha256').update(buf).digest('hex')
const sha256sri = buf => 'sha256-' + crypto.createHash('sha256').update(buf).digest('base64')
const rel = p => p.split(path.sep).join('/')

// ---------------------------------------------------------------------------
// index.html parsing helpers
// ---------------------------------------------------------------------------
function extractBalanced(text, start) {
  let depth = 0, inStr = false, esc = false
  for (let i = start; i < text.length; i++) {
    const ch = text[i]
    if (inStr) {
      if (esc) esc = false
      else if (ch === '\\') esc = true
      else if (ch === '"') inStr = false
    } else if (ch === '"') inStr = true
    else if (ch === '[') depth++
    else if (ch === ']') {
      depth--
      if (depth === 0) return text.slice(start, i + 1)
    }
  }
  throw new Error('unbalanced JSON array')
}
function parsePacks(html) {
  const at = html.indexOf('const packs=')
  if (at < 0) throw new Error('const packs= not found in index.html')
  const bracket = html.indexOf('[', at)
  return JSON.parse(extractBalanced(html, bracket))
}
function parseScripts(html) {
  const sri = html.match(/\/\* SRI:start \*\/([\s\S]*?)\/\* SRI:end \*\//)
  if (sri) {
    const list = JSON.parse(sri[1])
    if (!Array.isArray(list)) throw new Error('SRI block is not an array')
    return { mode: 'SRI block', scripts: list }
  }
  // Legacy pre-merge loader: game.src = '...' / game.integrity = '...'
  const scripts = []
  const re = /(?:game|script)\.src\s*=\s*['"]([^'"]+\.js)['"][\s\S]{0,240}?(?:game|script)\.integrity\s*=\s*['"](sha256-[^'"]+)['"]/g
  let m
  while ((m = re.exec(html))) scripts.push({ src: m[1], integrity: m[2], optional: false })
  if (!scripts.length) {
    const re2 = /src\s*[:=]\s*['"]([^'"]+\.js)['"][\s\S]{0,200}?integrity\s*[:=]\s*['"](sha256-[^'"]+)['"]/g
    while ((m = re2.exec(html))) scripts.push({ src: m[1], integrity: m[2], optional: false })
  }
  return { mode: 'legacy inline loader', scripts }
}

// ---------------------------------------------------------------------------
// HTTP static server for the repo/staging root
// ---------------------------------------------------------------------------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.css': 'text/css; charset=utf-8'
}
function startServer(root) {
  const server = http.createServer((req, res) => {
    try {
      const u = new URL(req.url || '/', 'http://localhost')
      let p = decodeURIComponent(u.pathname)
      if (p === '/favicon.ico') { res.writeHead(204); res.end(); return }
      if (p === '/') p = '/index.html'
      const full = path.normalize(path.join(root, p))
      if (full !== root && !full.startsWith(root + path.sep)) { res.writeHead(403); res.end('forbidden'); return }
      if (!fs.existsSync(full) || !fs.statSync(full).isFile()) { res.writeHead(404); res.end('not found'); return }
      const st = fs.statSync(full)
      res.writeHead(200, { 'Content-Type': MIME[path.extname(full).toLowerCase()] || 'application/octet-stream', 'Content-Length': st.size, 'Cache-Control': 'no-store' })
      if (req.method === 'HEAD') { res.end(); return }
      fs.createReadStream(full).pipe(res)
    } catch (err) {
      res.writeHead(500); res.end(String(err && err.message || err))
    }
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, url: `http://127.0.0.1:${server.address().port}/` }))
  })
}

// ---------------------------------------------------------------------------
// Headless browser (raw CDP for Chromium/Edge; Playwright if installed)
// ---------------------------------------------------------------------------
function findBrowser() {
  if (process.env.GUIA_BROWSER && fs.existsSync(process.env.GUIA_BROWSER)) return { kind: 'cdp', path: process.env.GUIA_BROWSER }
  const candidates = [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
  ]
  for (const p of candidates) if (fs.existsSync(p)) return { kind: 'cdp', path: p }
  const req = createRequire(path.join(SCRIPT_ROOT, 'probe.cjs'))
  for (const mod of ['playwright', 'playwright-core']) {
    try { req.resolve(mod); return { kind: 'playwright', module: mod } } catch {}
  }
  return null
}

async function browserCheckWithPlaywright(mod, url) {
  const req = createRequire(path.join(SCRIPT_ROOT, 'probe.cjs'))
  const { chromium } = req(mod)
  const browser = await chromium.launch({ headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--mute-audio'] })
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
    const errors = []
    const bad = []
    page.on('console', m => { if (m.type() === 'error') errors.push('console.error: ' + m.text()) })
    page.on('pageerror', e => errors.push('pageerror: ' + (e && e.message || e)))
    page.on('response', r => { if (r.status() >= 400 && !r.url().endsWith('/favicon.ico')) bad.push(`${r.status()} ${r.url()}`) })
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 })
    await page.waitForFunction(() => {
      const boot = document.getElementById('boot73')
      return !boot && document.querySelectorAll('#entryCards [data-car]').length === 18 && document.querySelectorAll('#grid button').length === 8
    }, null, { timeout: 90000 })
    const state = await page.evaluate(() => ({
      entries: document.querySelectorAll('#entryCards [data-car]').length,
      grid: document.querySelectorAll('#grid button').length,
      seats: document.querySelectorAll('#seats button').length,
      garage: !!document.getElementById('garage'),
      canvas: !!document.querySelector('canvas')
    }))
    assert(errors.length === 0, 'console/page errors: ' + errors.slice(0, 5).join(' | '))
    assert(bad.length === 0, 'HTTP errors: ' + bad.slice(0, 5).join(', '))
    return `Playwright: ${state.grid} makes, ${state.entries} cars, ${state.seats} seat buttons, 0 console/page errors`
  } finally {
    try { await browser.close() } catch {}
  }
}

async function browserCheckWithCdp(browserPath, url) {
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'guia-reg-'))
  let child = null, ws = null
  const killTree = () => {
    if (!child) return
    try {
      if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
      else child.kill('SIGKILL')
    } catch {}
    child = null
  }
  try {
    const args = [
      '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
      '--disable-background-networking', '--disable-component-update', '--mute-audio',
      '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist',
      '--window-size=1280,720', '--remote-debugging-port=0', `--user-data-dir=${userDir}`, 'about:blank'
    ]
    child = spawn(browserPath, args, { stdio: 'ignore', windowsHide: true })
    const portFile = path.join(userDir, 'DevToolsActivePort')
    let port = 0
    const t0 = Date.now()
    while (Date.now() - t0 < 20000) {
      if (fs.existsSync(portFile)) {
        const lines = fs.readFileSync(portFile, 'utf8').trim().split(/\r?\n/)
        if (lines[0] && Number(lines[0]) > 0) { port = Number(lines[0]); break }
      }
      // The Edge/Chrome launcher can exit 0 after handing off to its child process,
      // so only treat a non-zero exit as fatal while waiting for DevToolsActivePort.
      if (child.exitCode !== null && child.exitCode !== 0 && Date.now() - t0 > 3000) throw new Error('browser exited early with code ' + child.exitCode)
      await sleep(200)
    }
    if (!port) throw new Error('DevToolsActivePort not created')
    let target = null
    for (let i = 0; i < 40 && !target; i++) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
        target = list.find(t => t.type === 'page' && t.webSocketDebuggerUrl)
      } catch {}
      if (!target) await sleep(200)
    }
    if (!target) throw new Error('no CDP page target')
    ws = new WebSocket(target.webSocketDebuggerUrl)
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP WebSocket open timeout')), 10000)
      ws.addEventListener('open', () => { clearTimeout(timer); resolve() }, { once: true })
      ws.addEventListener('error', ev => { clearTimeout(timer); reject(new Error('CDP WebSocket error')) }, { once: true })
    })
    let nextId = 1
    const pending = new Map()
    const errors = []
    const badResponses = []
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = nextId++
      pending.set(id, { resolve, reject })
      try { ws.send(JSON.stringify({ id, method, params })) } catch (err) { pending.delete(id); reject(err) }
    })
    ws.addEventListener('message', ev => {
      let msg
      try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8')) } catch { return }
      if (msg.id != null) {
        const p = pending.get(msg.id)
        if (p) { pending.delete(msg.id); msg.error ? p.reject(new Error(msg.error.message || 'CDP error')) : p.resolve(msg.result) }
        return
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params.exceptionDetails || {}
        errors.push('pageerror: ' + (d.exception && d.exception.description || d.text || 'uncaught exception'))
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        const text = (msg.params.args || []).map(a => a.value !== undefined ? a.value : (a.description || a.type || '')).join(' ')
        errors.push('console.error: ' + text)
      } else if (msg.method === 'Log.entryAdded' && msg.params.entry && msg.params.entry.level === 'error') {
        errors.push('log.error: ' + msg.params.entry.text)
      } else if (msg.method === 'Network.responseReceived') {
        const r = msg.params.response || {}
        if (r.status >= 400 && !String(r.url).endsWith('/favicon.ico')) badResponses.push(`${r.status} ${r.url}`)
      } else if (msg.method === 'Network.loadingFailed') {
        if (msg.params.errorText && msg.params.errorText !== 'net::ERR_ABORTED') errors.push('network fail: ' + msg.params.errorText)
      }
    })
    await send('Runtime.enable')
    await send('Page.enable')
    await send('Log.enable')
    await send('Network.enable')
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false })
    const nav = await send('Page.navigate', { url })
    if (nav && nav.errorText) throw new Error('Page.navigate failed: ' + nav.errorText)
    const evalJs = async expr => {
      const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })
      if (r.exceptionDetails) throw new Error('eval failed: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text))
      return r.result ? r.result.value : undefined
    }
    const probe = `(()=>{const boot=document.getElementById('boot73');const entries=document.querySelectorAll('#entryCards [data-car]').length;const grid=document.querySelectorAll('#grid button').length;const seats=document.querySelectorAll('#seats button').length;const garage=document.getElementById('garage');return {ready:!boot&&entries===18&&grid===8&&seats>0&&!!garage,boot:!!boot,entries,grid,seats,garage:!!garage,canvas:!!document.querySelector('canvas'),note:document.querySelector('#boot73 strong')?.textContent||''}})()`
    let state = null
    const deadline = Date.now() + 90000
    while (Date.now() < deadline) {
      try { state = await evalJs(probe) } catch {}
      if (state && state.ready) break
      if (errors.some(e => e.startsWith('pageerror'))) break
      await sleep(400)
    }
    assert(state && state.ready, `garage not ready within timeout: ${JSON.stringify(state)} errors=${JSON.stringify(errors.slice(0, 4))}`)
    assert(state.grid === 8 && state.entries === 18 && state.seats > 0 && state.garage && state.canvas, `garage DOM incomplete: ${JSON.stringify(state)}`)
    assert(errors.length === 0, `console/page errors: ${errors.slice(0, 5).join(' | ')}`)
    assert(badResponses.length === 0, `HTTP errors: ${badResponses.slice(0, 5).join(', ')}`)
    try { await Promise.race([send('Browser.close'), sleep(1500)]) } catch {}
    return `headless ${path.basename(browserPath)}: ${state.grid} makes, ${state.entries} cars, ${state.seats} seat buttons, 0 console/page errors, 0 failed requests`
  } finally {
    try { if (ws) ws.close() } catch {}
    killTree()
    await sleep(250)
    try { fs.rmSync(userDir, { recursive: true, force: true }) } catch {}
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function main() {
  console.log(`Macau GP regression check — root: ${ROOT}`)
  const indexPath = path.join(ROOT, 'index.html')
  let html = ''
  let packs = null
  let scriptInfo = null

  section('Static integrity & SRI')

  await runCheck('index.html exists and declares 25 pack files', () => {
    assert(fs.existsSync(indexPath), 'index.html missing')
    html = fs.readFileSync(indexPath, 'utf8')
    packs = parsePacks(html)
    const files = packs.flatMap(p => p.list || [])
    assert(files.length === 25, `expected 25 pack JSON files, found ${files.length}`)
    assert(html.includes('id="boot73"') && html.includes('guia-9aa265adc620.js'), 'index.html missing boot loader / script reference')
    return `${packs.length} packs, ${files.length} JSON files, index ${(fs.statSync(indexPath).size / 1024).toFixed(0)} KB`
  })

  await runCheck('all 25 pack files exist with matching byte sizes and SHA-256', () => {
    assert(packs, 'packs unavailable')
    const files = packs.flatMap(p => p.list || [])
    let totalBytes = 0
    for (const f of files) {
      const full = path.join(ROOT, f.file)
      assert(fs.existsSync(full), `missing pack asset: ${f.file}`)
      const buf = fs.readFileSync(full)
      assert(buf.length === f.bytes, `${f.file}: bytes ${buf.length} != ${f.bytes}`)
      assert(sha256hex(buf) === f.hash, `${f.file}: SHA-256 mismatch`)
      totalBytes += buf.length
    }
    return `${files.length}/${files.length} verified, ${(totalBytes / 1048576).toFixed(1)} MB`
  })

  await runCheck('declared scripts exist and match SRI (sha256-base64)', () => {
    assert(html, 'index.html unavailable')
    scriptInfo = parseScripts(html)
    assert(scriptInfo.scripts.length > 0, 'no script entries parsed from index.html')
    let ok = 0, optionalMissing = 0
    for (const s of scriptInfo.scripts) {
      const full = path.join(ROOT, s.src)
      if (!fs.existsSync(full)) {
        if (s.optional) { optionalMissing++; continue }
        throw new Error(`missing required script ${s.src}`)
      }
      const actual = sha256sri(fs.readFileSync(full))
      assert(actual === s.integrity, `${s.src}: SRI ${actual} != ${s.integrity}`)
      ok++
    }
    assert(scriptInfo.scripts.some(s => s.src === MAIN_SCRIPT), `main script ${MAIN_SCRIPT} not listed`)
    if (scriptInfo.mode === 'SRI block') {
      const drivingDir = path.join(ROOT, 'assets', 'driving')
      if (fs.existsSync(drivingDir)) {
        const onDisk = fs.readdirSync(drivingDir).filter(f => f.endsWith('.js')).map(f => `assets/driving/${f}`)
        const listed = new Set(scriptInfo.scripts.map(s => s.src))
        for (const f of onDisk) assert(listed.has(f), `driving script not covered by index SRI list: ${f}`)
        for (const required of ['assets/driving/debug-panel.js', 'assets/driving/driving-feedback.js']) {
          if (onDisk.includes(required)) assert(listed.has(required), `optional module missing from SRI list: ${required}`)
        }
      }
      for (const req of ['assets/driving/physics-config.js', 'assets/driving/track-data.js', 'assets/driving/vehicle-physics.js']) {
        if (fs.existsSync(path.join(ROOT, req))) assert(scriptInfo.scripts.some(s => s.src === req && !s.optional), `${req} must be a required SRI script`)
      }
    }
    return `${scriptInfo.mode}: ${ok} verified, ${optionalMissing} optional missing`
  })

  await runCheck('all JS/MJS files pass `node --check`', () => {
    const files = new Set()
    const add = p => { if (p && fs.existsSync(path.join(ROOT, p))) files.add(rel(p)) }
    add(MAIN_SCRIPT)
    for (const s of (scriptInfo ? scriptInfo.scripts : [])) add(s.src)
    const scan = (dir, exts) => {
      if (!fs.existsSync(dir)) return
      for (const f of fs.readdirSync(dir).sort()) {
        if (!exts.some(ext => f.endsWith(ext))) continue
        const full = path.join(dir, f)
        if (fs.statSync(full).isFile()) add(rel(path.relative(ROOT, full)))
      }
    }
    scan(ROOT, ['.js', '.mjs'])
    scan(path.join(ROOT, 'assets'), ['.js', '.mjs'])
    scan(path.join(ROOT, 'assets', 'driving'), ['.js', '.mjs'])
    scan(path.join(ROOT, 'tests'), ['.js', '.mjs'])
    scan(path.join(ROOT, 'tools'), ['.js', '.mjs'])
    const list = [...files].sort()
    assert(list.length >= 2, 'no JS files found to check')
    for (const f of list) {
      const r = spawnSync(process.execPath, ['--check', f], { cwd: ROOT, encoding: 'utf8' })
      assert(r.status === 0, `${f}: ${(r.stderr || r.stdout || '').trim().split('\n').slice(0, 3).join(' ')}`)
    }
    return `${list.length}/${list.length} files OK`
  })

  section('Bot lap-time invariant (advisory / b.v)')

  await runCheck('AI bot speed model and cornerGuide/advisory constants unchanged', () => {
    const guia = fs.readFileSync(path.join(ROOT, MAIN_SCRIPT), 'utf8')
    const mustGuia = [
      'speed=Math.min(b.s,advisory[idx(b.z)]*(.83+.011*j))',
      'b.v=Math.max(0,b.v+clamp(speed-b.v,-24*h,(7.1-b.v*.073)*h))'
    ]
    for (const s of mustGuia) assert(guia.includes(s), 'bot model expression changed/missing in guia script: ' + s)
    const trackFile = path.join(ROOT, 'assets', 'driving', 'track-data.js')
    const trackSrc = fs.existsSync(trackFile) ? fs.readFileSync(trackFile, 'utf8') : ''
    const combined = guia + '\n' + trackSrc
    assert(combined.includes('advisory[i]=Math.min(advisory[i],Math.sqrt(advisory[i+1]**2+2*lengths[i]*(11.5+.0011*advisory[i+1]**2)))'), 'advisory backward-pass formula changed')
    assert(combined.includes('12.6/Math.max(.00001,bend-.00125)'), 'cornerGuide formula changed')
    return 'bot formulas + advisory backward pass intact'
  })

  await runCheck('frozen baseline advisory hash matches and V1 track advisory is identical', () => {
    const base = createBaseline()
    const adv = base.track.advisory, len = base.track.lengths
    let h = 2166136261
    for (let i = 0; i < adv.length; i++) {
      const s = adv[i].toFixed(6)
      for (let j = 0; j < s.length; j++) { h ^= s.charCodeAt(j); h = Math.imul(h, 16777619) }
    }
    const hash = (h >>> 0).toString(16).padStart(8, '0')
    assert(hash === ADVISORY_HASH, `baseline advisory hash ${hash} != frozen ${ADVISORY_HASH}`)
    let botRef = 0
    for (let i = 0; i < 6200; i++) botRef += len[i] / Math.max(1, adv[i] * 0.83)
    const trackFile = path.join(ROOT, 'assets', 'driving', 'track-data.js')
    let detail = `advisory hash ${hash}, bot ref lap ${botRef.toFixed(2)} s`
    if (fs.existsSync(trackFile)) {
      const req = createRequire(path.join(SCRIPT_ROOT, 'load.cjs'))
      const mod = req(trackFile)
      const track = mod.createTrack()
      let maxDiff = 0, lenDiff = 0
      for (let i = 0; i < 6200; i++) {
        maxDiff = Math.max(maxDiff, Math.abs(track.advisory[i] - adv[i]))
        lenDiff = Math.max(lenDiff, Math.abs(track.lengths[i] - len[i]))
      }
      assert(track.advisory.length === 6200 && maxDiff < 1e-9, `track-data advisory differs from baseline: maxΔ=${maxDiff}`)
      assert(lenDiff < 1e-6, `track-data lengths differ from baseline: maxΔ=${lenDiff}`)
      detail += `, V1 advisory maxΔ=${maxDiff.toExponential(1)}`
    } else {
      detail += ' (track-data.js not present; baseline hash only)'
    }
    return detail
  })

  section('Local static HTTP server')
  let httpCtx = null
  await runCheck('serves index.html, all pack JSON and declared scripts with HTTP 200', async () => {
    httpCtx = await startServer(ROOT)
    const get = async (p, method = 'GET') => fetch(httpCtx.url + p.replace(/^\//, ''), { method })
    const home = await get('')
    assert(home.status === 200, 'GET / status ' + home.status)
    const body = await home.text()
    assert(body.includes('id="boot73"') && body.includes('assets/'), 'served index.html content unexpected')
    const files = (packs || []).flatMap(p => p.list || [])
    for (const f of files) {
      const r = await get(f.file, 'HEAD')
      assert(r.status === 200, `HEAD ${f.file} -> ${r.status}`)
      assert(Number(r.headers.get('content-length')) === f.bytes, `${f.file} content-length mismatch`)
    }
    const scripts = scriptInfo ? scriptInfo.scripts : []
    for (const s of scripts) {
      if (!fs.existsSync(path.join(ROOT, s.src))) continue
      const r = await get(s.src, 'HEAD')
      assert(r.status === 200, `HEAD ${s.src} -> ${r.status}`)
      assert(Number(r.headers.get('content-length')) === fs.statSync(path.join(ROOT, s.src)).size, `${s.src} content-length mismatch`)
    }
    for (const p of ['assets/driving/debug-panel.js', 'assets/driving/driving-feedback.js']) {
      if (!fs.existsSync(path.join(ROOT, p))) continue
      const r = await get(p)
      assert(r.status === 200 && (await r.text()).includes('Guia'), `${p} not served correctly`)
    }
    const missing = await get('__definitely_missing__')
    assert(missing.status === 404, 'missing path should return 404')
    return `${files.length} packs + ${scripts.length} scripts + index + new modules → 200; 404 path checked`
  })

  section('Headless browser load check')
  await runCheck('garage DOM ready (8 makes / 18 cars), zero console errors / page errors', async () => {
    if (noBrowser) return 'skipped by --no-browser'
    const browser = findBrowser()
    if (!browser) return 'skipped — no Chromium/Edge/Playwright detected'
    assert(httpCtx, 'HTTP server not running')
    if (browser.kind === 'playwright') return await browserCheckWithPlaywright(browser.module, httpCtx.url)
    return await browserCheckWithCdp(browser.path, httpCtx.url)
  }, { skip: noBrowser || !findBrowser() })

  if (httpCtx) {
    try { httpCtx.server.closeAllConnections?.() } catch {}
    try { await new Promise(res => httpCtx.server.close(() => res())) } catch {}
  }

  const real = results.filter(r => !r.skipped)
  const passed = real.filter(r => r.ok).length
  const failed = real.length - passed
  const skipped = results.filter(r => r.skipped).length
  console.log(`\n================ REGRESSION SUMMARY: ${passed}/${real.length} passed, ${failed} failed${skipped ? `, ${skipped} skipped` : ''} ================`)
  process.exitCode = failed ? 1 : 0
}
main().catch(err => { console.error(err); process.exit(1) })
