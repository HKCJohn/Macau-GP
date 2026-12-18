#!/usr/bin/env node
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repo = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const args = process.argv.slice(2)
if (args.includes('--help') || args.includes('-h')) {
  console.log('Use --append-dynamic with a completed --out DIR to refresh dynamic evidence only.')
  console.log('node tools/visual-check.mjs --out DIR [--root DIR] [--gpu d3d11|swiftshader] [--warmup MS] [--sample MS] [--adaptive] [--dynamic] [--smoke-only] [--no-http]')
  process.exit(0)
}
const option = (name, fallback) => args.includes(name) ? args[args.indexOf(name) + 1] : fallback
const root = path.resolve(option('--root', repo))
const out = path.resolve(option('--out', path.join(repo, 'visual-evidence', 'after')))
const gpu = option('--gpu', process.platform === 'win32' ? 'd3d11' : 'swiftshader')
const warmup = Number(option('--warmup', 5000))
const sample = Number(option('--sample', 30000))
const dynamic = args.includes('--dynamic')
const appendDynamic = args.includes('--append-dynamic')
const adaptive = args.includes('--adaptive')
const smokeOnly = args.includes('--smoke-only')
const noHttp = args.includes('--no-http')
assert(['d3d11', 'swiftshader'].includes(gpu) && warmup >= 0 && sample > 0, 'Invalid GPU, warmup or sample')

const browserPath = [process.env.GUIA_BROWSER,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/chromium', '/usr/bin/google-chrome',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
].find(candidate => candidate && fs.existsSync(candidate))
assert(browserPath, 'Set GUIA_BROWSER to an installed Chromium or Edge')
fs.mkdirSync(out, { recursive: true })
const hashFile = file => createHash('sha256').update(fs.readFileSync(path.join(root, file))).digest('hex')
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8')
const packStart = html.indexOf('const packs=') + 'const packs='.length
const packEnd = html.indexOf(',data=window.guiaData73', packStart)
assert(packEnd > packStart, 'Asset manifest declaration missing')
const expectedPacks = JSON.parse(html.slice(packStart, packEnd)).flatMap(group => group.list.map(pack => pack.file))
assert.equal(expectedPacks.length, 25)
const localPacks = expectedPacks.map(file => '/assets/packs/' + path.basename(file, '.json') + '.js')
const presets = ['clear', 'clearing', 'sunset', 'cloud', 'drizzle', 'storm']
const report = {
  root, browserPath, requestedGpu: gpu, warmupMs: warmup, sampleMs: sample, adaptive,
  comparison: { car: 911, mode: 'time trial', view: 'chase', trackStation: 25, time: 2.7, screenshotViewport: [1920, 1080], screenshotBuffer: [1600, 900] },
  hashes: Object.fromEntries(['index.html', 'assets/guia-9aa265adc620.js'].map(file => [file, hashFile(file)])),
  browser: null, captures: [], timings: [], sessions: [], checks: [], dynamic: [], garageResponse: []
}
if (appendDynamic) {
  const original = JSON.parse(fs.readFileSync(path.join(out,'report.json'),'utf8'))
  assert(original.passed && original.timings.length === 12 && !smokeOnly, 'Complete the comparison first')
  assert.deepEqual(original.hashes,report.hashes,'Game changed since sampling')
  assert.equal(original.requestedGpu,gpu)
  Object.assign(report,original,{dynamic:[],passed:false})
}
const writeReport = () => {
  if(appendDynamic && !report.passed)return
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n')
  const summary = { ...report, timings: report.timings.map(({ intervals, ...timing }) => timing) }
  const script = 'globalThis.guiaVisualReports??={};globalThis.guiaVisualReports[document.currentScript.dataset.phase]=' + JSON.stringify(summary) + ';\n'
  fs.writeFileSync(path.join(out, 'report.js'), script)
}
const note = (name, info) => { console.log(name, JSON.stringify(info)); writeReport() }
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'guia-visual-'))
const browser = spawn(browserPath, [
  '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
  '--disable-background-networking', '--disable-component-update', '--disable-renderer-backgrounding',
  '--mute-audio', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required',
  ...(gpu === 'd3d11' ? ['--use-angle=d3d11', '--force_high_performance_gpu'] :
    ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']),
  '--window-size=1920,1080', '--remote-debugging-port=0', `--user-data-dir=${directory}`, 'about:blank'
], { stdio: 'ignore', windowsHide: true })

let socket
let server
let session
let requestId = 0
const pending = new Map()
const watchGeo = `({weather:guiaWeather.id, car:choice.number, make:choice.spec.make, livery:choice.color,
  mode, view, state, inGarage, t, d, station:metresAt(d), x, heading, speed:v*3.6, countdown:startLights,
  launchPending, width:gl.domElement.width, height:gl.domElement.height, cssWidth:innerWidth, cssHeight:innerHeight,
  hud:!c.canvas.hidden, touch:touchQuery.matches, mobile:mobileRender, garageHidden:$('#garage').hidden, menuHidden:menu.hidden,
  brake:phys.brake, roadReflection:wetLevel.value, lakeReflection:lakeWet.value})`
const bind = (method, params = {}, deadline = 90000) => new Promise((resolve, reject) => {
  const id = ++requestId
  const timeout = setTimeout(() => {
    pending.delete(id)
    reject(new Error(`CDP timeout: ${method}`))
  }, deadline)
  pending.set(id, { resolve, reject, timeout })
  try {
    socket.send(JSON.stringify({ id, method, params }))
  } catch (error) {
    clearTimeout(timeout)
    pending.delete(id)
    reject(error)
  }
})
async function evaluate(expression, deadline = 90000) {
  const { result, exceptionDetails } = await bind('Runtime.evaluate', {
    expression, returnByValue: true, awaitPromise: true
  }, deadline)
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text)
  return result.value
}
async function until(name, predicate, timeout = 60000) {
  const end = Date.now() + timeout
  do {
    const value = await predicate()
    if (value) return value
    await sleep(100)
  } while (Date.now() < end)
  throw new Error('Timed out waiting for ' + name)
}
const afterFrames = (count = 2) => evaluate(`new Promise(resolve=>{
  let left=${count}; function next(){if(--left<=0){resolve(true);return}requestAnimationFrame(next)}
  requestAnimationFrame(next)
})`)
const metadata = () => evaluate(watchGeo)
const basename = file => path.basename(file).replaceAll(' ', '-')
const urlPath = url => decodeURIComponent(new URL(url).pathname)
const httpAllowed = url => session?.protocol === 'http:' && new URL(url).origin === session.origin
const externalUrl = url => /^(https?|wss?):/i.test(url) && !httpAllowed(url)

function event({ method, params }) {
  if (!session) return
  if (method === 'Fetch.requestPaused') {
    const action = externalUrl(params.request.url) ? 'Fetch.failRequest' : 'Fetch.continueRequest'
    const data = { requestId: params.requestId }
    if (action === 'Fetch.failRequest') {
      data.errorReason = 'BlockedByClient'
      session.external.push(params.request.url)
    }
    void bind(action, data).catch(error => session.errors.push(error.message))
  }
  if (method === 'Network.requestWillBeSent' && externalUrl(params.request.url)) session.external.push(params.request.url)
  if (method === 'Network.responseReceived') {
    const { status, url } = params.response
    if (status >= 400 && !url.endsWith('/favicon.ico')) session.errors.push(`HTTP ${status} ${url}`)
    if (/\/assets\/(?:packs\/[^/]+\.js|[^/]+\.json)$/.test(urlPath(url))) session.packs.push(url)
  }
  if (method === 'Network.loadingFailed' && params.errorText !== 'net::ERR_ABORTED') session.errors.push(params.errorText)
  if (method === 'Runtime.exceptionThrown') session.errors.push(params.exceptionDetails.exception?.description || params.exceptionDetails.text)
  if (method === 'Runtime.consoleAPICalled' && ['warning', 'error'].includes(params.type)) {
    const message = params.args.map(arg => arg.value ?? arg.description ?? arg.type).join(' ')
    session[params.type === 'error' ? 'errors' : 'warnings'].push(message)
  }
  if (method === 'Log.entryAdded') {
    const { level, text } = params.entry
    if (level === 'error') session.errors.push(text)
    if (level === 'warning' && !session.warnings.includes(text)) session.warnings.push(text)
  }
}
async function connect() {
  const portFile = path.join(directory, 'DevToolsActivePort')
  const port = await until('DevTools port', () => {
    if (browser.exitCode !== null && browser.exitCode !== 0) throw new Error('Browser exited: ' + browser.exitCode)
    return fs.existsSync(portFile) && Number(fs.readFileSync(portFile, 'utf8').split(/\r?\n/)[0])
  }, 20000)
  const cdp = 'http://127.0.0.1:' + port
  report.browser = await (await fetch(cdp + '/json/version')).json()
  delete report.browser.webSocketDebuggerUrl
  const target = await until('initial page', async () => (await (await fetch(cdp + '/json/list')).json()).find(entry => entry.type === 'page'))
  socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('CDP connect timeout')), 10000)
    socket.addEventListener('open', () => { clearTimeout(timer); resolve() }, { once: true })
    socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('CDP socket error')) }, { once: true })
  })
  socket.addEventListener('message', ({ data }) => {
    const msg = JSON.parse(data)
    if (msg.id === undefined) { event(msg); return }
    const call = pending.get(msg.id)
    if (!call) return
    pending.delete(msg.id)
    clearTimeout(call.timeout)
    if (msg.error) call.reject(new Error(msg.error.message))
    else call.resolve(msg.result)
  })
  for (const domain of ['Page', 'Runtime', 'Network', 'Log']) await bind(domain + '.enable')
  await bind('Network.setCacheDisabled', { cacheDisabled: true })
  await bind('Fetch.enable', { patterns: [{ urlPattern: 'http://*' }, { urlPattern: 'https://*' }] })
}
async function navigate(url, device) {
  const mobile = device === 'mobile'
  await bind('Emulation.setDeviceMetricsOverride', { width: mobile ? 960 : 1920, height: mobile ? 540 : 1080, deviceScaleFactor: 1, mobile })
  await bind('Emulation.setTouchEmulationEnabled', { enabled: mobile, maxTouchPoints: mobile ? 5 : 1 })
  session = { device, protocol: new URL(url).protocol, origin: new URL(url).origin, packs: [], external: [], errors: [], warnings: [] }
  report.sessions.push(session)
  const nav = await bind('Page.navigate', { url })
  assert(!nav.errorText, nav.errorText)
  await until(device + ' garage', async () => {
    if (session.errors.length) throw new Error(session.errors[0])
    return await evaluate(`location.href===${JSON.stringify(url)} && !document.getElementById('boot73') &&
      document.querySelectorAll('#entryCards [data-car]').length===18 &&
      document.querySelectorAll('#grid button').length===8 && typeof mobileRender!=='undefined'`)
  }, 180000)
  await afterFrames()
  const info = await evaluate(`(()=>{
    const context=gl.getContext(), info=context.getExtension('WEBGL_debug_renderer_info')
    return {board:info?context.getParameter(info.UNMASKED_RENDERER_WEBGL):context.getParameter(context.RENDERER),
      vendor:info?context.getParameter(info.UNMASKED_VENDOR_WEBGL):context.getParameter(context.VENDOR),
      mobile:mobileRender,touch:touchQuery.matches,webgl2:gl.capabilities.isWebGL2,
      samples:gl.capabilities.maxSamples,width:gl.domElement.width,height:gl.domElement.height,
      secure:isSecureContext,subtle:!!globalThis.crypto?.subtle, browserViewport:[innerWidth,innerHeight]}
  })()`)
  assert.equal(info.mobile, mobile, 'The emulated input did not select the expected renderer')
  assert.equal(info.touch, mobile)
  assert(info.secure && info.subtle, 'SHA-256 verification was unavailable in the browser')
  const actual = new Set(session.packs.map(url => {
    const pathname = urlPath(url)
    return pathname.slice(pathname.lastIndexOf('/assets/'))
  }))
  assert.deepEqual([...actual].sort(), [...(session.protocol === 'file:' ? localPacks : expectedPacks.map(file => '/' + file))].sort())
  assert.equal(session.external.length, 0, 'External request attempted')
  session.info = info
  note('garage', { protocol: session.protocol, device, packs: actual.size, ...info })
}
async function click(selector) {
  assert(await evaluate(`(()=>{const element=document.querySelector(${JSON.stringify(selector)});if(!element)return false;element.click();return true})()`), 'Missing control ' + selector)
}
const keyCodes = { KeyW: 87, KeyS: 83, KeyB: 66, KeyJ: 74, KeyP: 80, Space: 32, ArrowUp: 38, ArrowDown: 40, ShiftLeft: 16, Digit1: 49, Digit2: 50, Digit3: 51, Digit4: 52 }
async function key(code, down) {
  const key = code.startsWith('Key') ? code.slice(3).toLowerCase() : code.startsWith('Digit') ? code.slice(5) : { Space: ' ', ShiftLeft: 'Shift' }[code] || code
  await bind('Input.dispatchKeyEvent', { type: down ? 'rawKeyDown' : 'keyUp', key, code, windowsVirtualKeyCode: keyCodes[code] })
}
async function press(code) { await key(code, true); await key(code, false) }
async function holdUntil(code, name, condition) {
  await key(code, true)
  try { return await until(name, () => evaluate(condition), 45000) }
  finally { await key(code, false) }
}
const chooseSolo = () => click('#format [data-mode="2"]')
async function liveRace(checkControls) {
  await chooseSolo()
  await click('#launch')
  await afterFrames()
  const ready = await metadata()
  assert(ready.state === 'race' && ready.menuHidden && ready.garageHidden && !ready.inGarage, 'Race scene did not open')
  const frame = await bind('Page.captureScreenshot', { format: 'jpeg', quality: 35, fromSurface: true })
  assert(frame.data.length > 5000, 'Race screenshot has no usable content')
  await until('green light', () => evaluate('startLights===0 && !launchPending'), 90000)
  const layouts = [['KeyW', 'KeyS', 'Space']]
  if (checkControls) layouts.push(['ArrowUp', 'ArrowDown', 'ShiftLeft'])
  const inputs = []
  for (const [throttle, brake, handbrake] of layouts) {
    const accelerated = await holdUntil(throttle, throttle + ' acceleration', 'v>5 && v*3.6')
    const slowed = await holdUntil(brake, brake + ' braking', `v*3.6<${accelerated - 5} && v*3.6+1`) - 1
    await holdUntil(handbrake, handbrake + ' handbrake engagement', 'phys.handbrake>0.05')
    inputs.push({ throttle, brake, handbrake, accelerated, slowed })
  }
  await press('Digit4')
  assert.equal(await evaluate('view'), 3, 'Driver camera did not activate')
  await afterFrames()
  await press('Digit1')
  assert.equal(await evaluate('view'), 0, 'Chase camera did not reactivate')
  report.checks.push({ protocol: session.protocol, device: session.device, inputs, raceScreenshotBytes: Math.round(frame.data.length * .75), view: 'driver + chase' })
  note('race controls', report.checks.at(-1))
  await click('#toGarage')
  await afterFrames()
}
async function garageWeather(id) {
  await click('#pitWeather')
  const begin = await evaluate('performance.now()')
  await click(`#chooseSky [data-sky="${id}"]`)
  assert.equal(await evaluate('guiaWeather.id'), id)
  await afterFrames()
  report.garageResponse.push({weather:id,clickThroughFramesMs:await evaluate('performance.now()')-begin})
}
async function raceWeather(id) {
  for (let count = 0; count < presets.length && (await evaluate('guiaWeather.id')) !== id; count++) await press('KeyB')
  assert.equal(await evaluate('guiaWeather.id'), id)
  await afterFrames()
}
async function capture(name, group = report.captures) {
  await afterFrames()
  const info = await metadata()
  const result = await bind('Page.captureScreenshot', { format: 'png', fromSurface: true })
  const image = Buffer.from(result.data, 'base64')
  assert(image.length > 8000, 'Unexpectedly small screenshot ' + name)
  fs.writeFileSync(path.join(out, name), image)
  const record = { file: basename(name), ...info, sha256: createHash('sha256').update(image).digest('hex') }
  group.push(record)
  note('capture', record)
}
async function setupPose(station = 25, viewIndex = 0, freeze = false) {
  await evaluate(`(()=>{
    globalThis.visualOriginalTick??=tick
    globalThis.visualOriginalAdapt??=adapt
    tick=${freeze ? '()=>{}' : 'visualOriginalTick'}
    adapt=${freeze ? '()=>{}' : 'visualOriginalAdapt'}
    restoreRenderSize()
    d=stationAt(${station});x=0;heading=camHeading=angle(d);v=0
    phys.u=0;phys.w=0;phys.r=0;t=2.7;startLights=0;launchPending=false;accumulator=0
    keys.clear();setRaceView(${viewIndex},false)
    return true
  })()`)
}
async function benchmark(weather) {
  await setupPose()
  if (!adaptive && session.device === 'desktop') {
    await evaluate(`adapt=()=>{};renderWidth=1920;gl.setSize(1920,1080,false);true`)
  }
  const frames = await evaluate(`new Promise(resolve=>{
    const warmup=${warmup}, sample=${sample}
    let first=null,last,measureFrom
    const widths=new Set(), intervals=[]
    function measure(now){
      if(first===null){first=now;last=now}
      if(now-first>=warmup){
        if(measureFrom===undefined)measureFrom=now
        else{intervals.push(now-last);widths.add(gl.domElement.width+'x'+gl.domElement.height)}
      }
      if(measureFrom!==undefined && now-measureFrom>=sample && intervals.length>=3){
        resolve({intervals,widths:[...widths],elapsedMs:now-measureFrom});return
      }
      last=now;requestAnimationFrame(measure)
    }
    requestAnimationFrame(measure)
  })`, Math.max(90000, warmup + sample + 60000))
  const data = frames.intervals.slice().sort((a, b) => a - b)
  const percentile = p => data[Math.min(data.length - 1, Math.ceil(p * data.length) - 1)]
  const expected = session.device === 'mobile' ? '960x540' : '1920x1080'
  if (!adaptive) assert.deepEqual(frames.widths, [expected], 'Unexpected drawing-buffer size during performance sampling')
  const timing = {
    weather, device: session.device, n: data.length, measuredMs: frames.elapsedMs,
    medianMs: percentile(.5), p95Ms: percentile(.95),
    over16_7Percent: data.filter(value => value > 16.7).length * 100 / data.length,
    resolutions: frames.widths, adapted: adaptive && frames.widths.some(size => size !== (session.device === 'mobile' ? '960x540' : '1600x900')),
    intervals: frames.intervals
  }
  report.timings.push(timing)
  note('timing', { ...timing, intervals: undefined })
}
async function dynamicChecks() {
  for (const [weather, name, station, camera] of [
    ['clear', 'sun-open', 25, 0], ['clear', 'sun-buildings', 1020, 0],
    ['storm', 'wet-road', 25, 0], ['storm', 'lake', 3500, 2],
    ['storm', 'hood', 25, 1], ['storm', 'cockpit', 25, 3],
    ['clearing', 'after-rain', 25, 0], ['clear', 'clear-return', 25, 0]
  ]) {
    await raceWeather(weather)
    await setupPose(station, camera, true)
    await capture('dynamic-' + name + '.png', report.dynamic)
    if (name === 'cockpit') {
      await setupPose(station, camera)
      await press('KeyJ')
      await afterFrames(3)
      await capture('dynamic-cockpit-wiper-1.png', report.dynamic)
      await capture('dynamic-cockpit-wiper-2.png', report.dynamic)
    }
  }
  await raceWeather('sunset')
  await setupPose()
  await holdUntil('KeyW', 'brake comparison approach', 'v>7')
  await capture('dynamic-brakes-1-off.png', report.dynamic)
  await key('KeyS', true)
  try {
    await until('brake lights engaged', () => evaluate('phys.brake>0.6 && (tick=()=>{},true)'))
    await capture('dynamic-brakes-2-on.png', report.dynamic)
  } finally {
    await key('KeyS', false)
    await evaluate('tick=visualOriginalTick;true')
  }
  await until('brake lights released', () => evaluate('phys.brake<0.05 && (tick=()=>{},true)'))
  await capture('dynamic-brakes-3-released.png', report.dynamic)
  const brakes=report.dynamic.filter(item=>item.file.includes('brakes-'))
  assert(brakes[0].brake<.08 && brakes[1].brake>.6 && brakes[2].brake<.05)
  assert(report.dynamic.find(item=>item.file==='dynamic-lake.png').lakeReflection>0)
  assert(report.dynamic.find(item=>item.file==='dynamic-wet-road.png').roadReflection>0)
  await setupPose(25, 0)
  await press('KeyP')
  assert.equal(await evaluate('state'), 'pause')
  await press('KeyP')
  assert.equal(await evaluate('state'), 'race')
  await bind('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false })
  await capture('dynamic-resized.png', report.dynamic)
  await click('#toGarage')
  await afterFrames()
  const alternate = await evaluate(`(()=>{const next=roster.find(car=>car.number!==choice.number&&car.spec!==choice.spec);showSelection(next);return next.number})()`)
  assert.equal(await evaluate('choice.number'), alternate)
  await capture('dynamic-alternate-car.png', report.dynamic)
  await click('#launch')
  await afterFrames()
  assert.equal(await evaluate('state'), 'race')
  report.checks.push({ protocol: session.protocol, device: session.device, pauseAndResume: true, resized: true, alternateCar: alternate, returnedToRace: true })
}
async function visual(device) {
  await navigate(pathToFileURL(path.join(root, 'index.html')).href + '?car=911', device)
  if (device === 'desktop') await liveRace(true)
  if (smokeOnly) return
  if (appendDynamic) {
    await chooseSolo()
    await click('#launch')
    await afterFrames()
    return dynamicChecks()
  }
  if (device === 'desktop') {
    await evaluate('t=2.7;d=stationAt(25);x=0;v=0;heading=camHeading=angle(d);true')
    for (const weather of presets) {
      await garageWeather(weather)
      await capture('garage-' + weather + '.png')
    }
  }
  await chooseSolo()
  await click('#launch')
  await setupPose(25, 0, true)
  if (device === 'desktop') {
    for (const weather of presets) {
      await raceWeather(weather)
      await setupPose(25, 0, true)
      await capture('track-' + weather + '.png')
    }
  }
  for (const weather of presets) {
    await raceWeather(weather)
    await benchmark(weather)
  }
  if (device === 'desktop' && dynamic) await dynamicChecks()
}
async function localServer() {
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png' }
  server = http.createServer((req, res) => {
    const rel = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).replace(/^\/+/, '') || 'index.html'
    const file = path.resolve(root, rel)
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(rel === 'favicon.ico' ? 204 : 404).end(); return
    }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' })
    fs.createReadStream(file).pipe(res)
  })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  return `http://127.0.0.1:${server.address().port}/?car=911`
}
try {
  writeReport()
  await connect()
  await visual('desktop')
  if (!smokeOnly && !appendDynamic) await visual('mobile')
  if (!noHttp && !appendDynamic) {
    await navigate(await localServer(), 'desktop')
    await liveRace(true)
  }
  const faults = report.sessions.flatMap(({ errors, external }) => [...errors, ...external])
  assert.equal(faults.length, 0, faults.slice(0, 8).join(' | '))
  report.passed = true
  note('[PASS] browser visual check', { captures: report.captures.length, timings: report.timings.length, smoke: report.checks.length })
} catch (error) {
  report.passed = false
  report.failure = error.stack || error.message
  writeReport()
  console.error(report.failure)
  process.exitCode = 1
} finally {
  if (socket?.readyState === WebSocket.OPEN) {
    try { await bind('Browser.close', {}, 1000) } catch {}
    socket.close()
  }
  if (server) { server.closeAllConnections(); server.close() }
  if (browser.exitCode === null) {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(browser.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    else browser.kill()
  }
  await sleep(250)
  try { fs.rmSync(directory, { force: true, recursive: true }) } catch {}
}
