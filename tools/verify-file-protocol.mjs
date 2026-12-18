#!/usr/bin/env node
// Verifies that index.html boots when opened straight from disk (file://),
// i.e. the "double-click the HTML file" path with no web server.
//
//   node tools/verify-file-protocol.mjs
//   node tools/verify-file-protocol.mjs --root <dir>
//   node tools/verify-file-protocol.mjs --scenes  (Windows D3D11, diagnostic fixtures)
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'

const SCRIPT_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const argv = process.argv.slice(2)
const rootArg = (() => {
  const i = argv.indexOf('--root')
  if (i >= 0 && argv[i + 1]) return argv[i + 1]
  const hit = argv.find(a => a.startsWith('--root='))
  return hit ? hit.slice('--root='.length) : null
})()
const ROOT = path.resolve(rootArg || SCRIPT_ROOT)

function findBrowser() {
  if (process.env.GUIA_BROWSER && fs.existsSync(process.env.GUIA_BROWSER)) return process.env.GUIA_BROWSER
  const candidates = [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
  ]
  return candidates.find(p => fs.existsSync(p)) || null
}

async function main() {
  const browserPath = findBrowser()
  if (!browserPath) throw new Error('no Chromium/Edge browser found (set GUIA_BROWSER)')
  const scenes = argv.includes('--scenes')
  const url = pathToFileURL(path.join(ROOT, 'index.html')).href + (scenes?'?debug=1':'')
  console.log('Macau GP file:// check — ' + url)

  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'guia-file-'))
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
    // No --allow-file-access-from-files: this must match a plain double-click.
    const args = [
      '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
      '--disable-background-networking', '--disable-component-update', '--mute-audio',
      ...(scenes?['--use-angle=d3d11','--force_high_performance_gpu']:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist']),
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
      ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('CDP WebSocket error')) }, { once: true })
    })
    let nextId = 1
    const pending = new Map()
    const errors = []
    const failed = []
    const loaded = []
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
        errors.push('console.error: ' + (msg.params.args || []).map(a => a.value !== undefined ? a.value : (a.description || a.type || '')).join(' '))
      } else if (msg.method === 'Log.entryAdded' && msg.params.entry && msg.params.entry.level === 'error') {
        errors.push('log.error: ' + msg.params.entry.text)
      } else if (msg.method === 'Network.requestWillBeSent' && /^https?:/i.test(msg.params.request.url)) {
        failed.push('external request: ' + msg.params.request.url)
      } else if (msg.method === 'Network.responseReceived') {
        const u = String((msg.params.response || {}).url || '')
        if (u.includes('/assets/packs/')) loaded.push(u)
      } else if (msg.method === 'Network.loadingFailed') {
        if (msg.params.errorText && msg.params.errorText !== 'net::ERR_ABORTED') failed.push(msg.params.errorText + ' ' + (msg.params.requestId || ''))
      }
    })
    await send('Runtime.enable')
    await send('Page.enable')
    await send('Log.enable')
    await send('Network.enable')
    await send('Network.setBlockedURLs', {urls:['http://*','https://*']})
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false })
    const nav = await send('Page.navigate', { url })
    if (nav && nav.errorText) throw new Error('Page.navigate failed: ' + nav.errorText)
    const evalJs = async expr => {
      const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })
      if (r.exceptionDetails) throw new Error('eval failed: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text))
      return r.result ? r.result.value : undefined
    }
    const probe = `(()=>{const boot=document.getElementById('boot73');const entries=document.querySelectorAll('#entryCards [data-car]').length;const grid=document.querySelectorAll('#grid button').length;const seats=document.querySelectorAll('#seats button').length;const garage=document.getElementById('garage');return {ready:!boot&&entries===18&&grid===8&&seats>0&&!!garage,boot:!!boot,entries,grid,seats,garage:!!garage,canvas:!!document.querySelector('canvas'),note:document.querySelector('#boot73 strong')?.textContent||'',proto:location.protocol,secure:isSecureContext,subtle:!!(globalThis.crypto&&crypto.subtle)}})()`
    let state = null
    const deadline = Date.now() + 120000
    while (Date.now() < deadline) {
      try { state = await evalJs(probe) } catch {}
      if (state && state.ready) break
      if (errors.some(e => e.startsWith('pageerror'))) break
      await sleep(500)
    }
    console.log('state:', JSON.stringify(state))
    console.log('offline packs loaded:', loaded.length)
    if (errors.length) console.log('errors:', errors.slice(0, 8))
    if (failed.length) console.log('failed requests:', failed.slice(0, 8))
    if (!(state && state.ready)) throw new Error(`garage not ready over file:// — ${JSON.stringify(state)}`)
    if (state.proto !== 'file:') throw new Error('page is not on file:// protocol')
    if (loaded.length !== 25 || new Set(loaded).size !== 25 || loaded.some(u=>!u.startsWith(new URL('assets/packs/',url).href)))
      throw new Error(`expected 25 distinct local pack scripts, saw ${loaded.length}`)
    if (errors.length) throw new Error('console/page errors: ' + errors.slice(0, 5).join(' | '))
    if (failed.length) throw new Error('failed requests: ' + failed.slice(0, 5).join(' | '))
    // Race smoke test: start a race from the garage and make sure nothing breaks.
    const errBefore = errors.length, failBefore = failed.length
    const started = await evalJs(`(()=>{const l=document.getElementById('launch');if(l)l.click();const m=document.getElementById('menu');if(m&&!m.hidden){const g=document.getElementById('go');if(g)g.click()}return {launch:!!l,menuHidden:m?m.hidden:null}})()`)
    await sleep(scenes?4500:12000)
    const racing = await evalJs(`({body:document.body.className,menuHidden:document.getElementById('menu')?.hidden??null,canvases:document.querySelectorAll('canvas').length,boot:!!document.getElementById('boot73')})`)
    console.log('race start:', JSON.stringify(started), '->', JSON.stringify(racing))
    if (!started?.launch || !racing?.menuHidden || racing.boot || racing.canvases < 2 ||
        !(await evalJs("document.getElementById('garage')?.hidden && !document.body.classList.contains('inpits')")))
      throw new Error('race did not leave the garage')
    if(scenes){
      const out=path.resolve('visual-evidence/scenes')
      fs.mkdirSync(out,{recursive:true})
      const inspect=async(name,action)=>{
        await evalJs(action)
        await evalJs('new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(()=>ok(true))))')
        const data=await evalJs(`(()=>{
          const ctx=gl.getContext(),ext=ctx.getExtension('WEBGL_debug_renderer_info')
          return {renderer:ext&&ctx.getParameter(ext.UNMASKED_RENDERER_WEBGL),state,view,d,t,v,
            weather:guiaWeather.id,wet:wetLevel.value,lake:lakeWet.value,pmrem:!!scene.environment,
            lamps:fleet.map(car=>car.children.filter(m=>m.isMesh&&['lamp','led'].includes(m.name)).length),
            quality:window.guiaVisual,error:ctx.getError()}
        })()`)
        console.log(name,JSON.stringify(data))
        if(data.error||errors.length)throw Error(errors.join(' | ')||'GL error '+data.error)
        if(name==='lake'&&!data.lake)throw Error('lake reflection not active')
        if(name==='storm'&&!data.wet)throw Error('wet reflection not active')
        const shot=await send('Page.captureScreenshot',{format:'jpeg',quality:88})
        fs.writeFileSync(path.join(out,name+'.jpg'),Buffer.from(shot.data,'base64'))
      }
      await send('Input.dispatchKeyEvent',{type:'keyDown',code:'F8',key:'F8'})
      await send('Input.dispatchKeyEvent',{type:'keyUp',code:'F8',key:'F8'})
      await inspect('clear','setRaceView(0,false)')
      await inspect('storm','setGuiaWeather("storm")')
      await inspect('braking','globalThis.savedTick=tick;tick=()=>{};phys.brake=1')
      await inspect('released','phys.brake=0;tick=savedTick')
      await inspect('cockpit','setRaceView(3,false)')
      await send('Input.dispatchKeyEvent',{type:'keyDown',code:'KeyJ',key:'j'})
      await inspect('wipe','true')
      await send('Input.dispatchKeyEvent',{type:'keyUp',code:'KeyJ',key:'j'})
      await inspect('clearing','setRaceView(1,false);setGuiaWeather("clearing")')
      await inspect('lake','setRaceView(2,false);d=phys.d=3710;heading=camHeading=angle(d);x=phys.x=0')
      await inspect('sunset','setRaceView(0,false);setGuiaWeather("sunset")')
      // Test fixtures change camera height only in the disposable CDP page.
      await inspect('sun-high','globalThis.savedLight=lightFrame;globalThis.heightOffset=65;lightFrame=()=>{cam.position.y+=heightOffset;cam.lookAt(cam.position.clone().add(sunDir));savedLight()}')
      await inspect('sun-low','heightOffset=0')
      await evalJs('lightFrame=savedLight')
      await inspect('pits','setGuiaWeather("clear");toPits()')
      await inspect('amg','showSelection(roster.find(e=>e.spec.id===4));setGuiaWeather("storm")')
      for(const param of ['hdr','post']){
        await send('Page.navigate',{url:url+'&'+param+'=0'})
        const until=Date.now()+90000
        while(Date.now()<until){
          await sleep(500)
          if(await evalJs('!!window.guiaVisual&&!document.querySelector("#boot73")&&document.querySelectorAll("#entryCards [data-car]").length===18').catch(()=>false))break
        }
        await inspect(param+'-off','setGuiaWeather("storm")')
        if(await evalJs('window.guiaVisual.'+param))throw Error('failed fallback '+param)
      }
    }
    if (errors.length > errBefore) throw new Error('errors after race start: ' + errors.slice(errBefore, errBefore + 5).join(' | '))
    if (failed.length > failBefore) throw new Error('failed requests after race start: ' + failed.slice(failBefore, failBefore + 5).join(' | '))
    console.log(`\n[PASS] file:// boot OK — ${state.grid} makes, ${state.entries} cars, ${state.seats} seat buttons, ${loaded.length} offline packs, 0 errors`)
    try { await Promise.race([send('Browser.close'), sleep(1500)]) } catch {}
  } finally {
    try { if (ws) ws.close() } catch {}
    killTree()
    await sleep(250)
    try { fs.rmSync(userDir, { recursive: true, force: true }) } catch {}
  }
}
main().catch(err => { console.error('[FAIL] ' + (err && err.message || err)); process.exit(1) })
