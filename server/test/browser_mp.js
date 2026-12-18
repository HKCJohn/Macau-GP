// Two browser instances join the same room and we check they can see each
// other. This is the end-to-end proof: real clients, real WebSocket, real
// server-authoritative physics.
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const BASE = process.argv[2] || 'http://localhost:8080';
const OUT = process.argv[3] || path.join(__dirname, '..', '..', 'shots_mp');
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
fs.mkdirSync(OUT, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function openClient(port, url, tag) {
  const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-sandbox',
    '--remote-debugging-port=' + port,
    '--window-size=1100,680', '--hide-scrollbars', 'about:blank',
  ], { stdio: 'ignore' });

  let wsUrl = null;
  for (let i = 0; i < 40 && !wsUrl; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const pg = list.find(t => t.type === 'page');
      if (pg) wsUrl = pg.webSocketDebuggerUrl;
    } catch (e) { /* not up yet */ }
    if (!wsUrl) await sleep(400);
  }
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const pending = new Map();
  const errors = [];
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    if (m.method === 'Runtime.exceptionThrown') {
      errors.push(m.params.exceptionDetails.text + ' ' +
        (m.params.exceptionDetails.exception || {}).description);
    }
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      errors.push(m.params.args.map(a => a.value || a.description).join(' '));
    }
  };
  await new Promise(r => ws.onopen = r);
  const send = (method, params) => new Promise(res => {
    const i = ++id; pending.set(i, res);
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  const evalJs = expr => send('Runtime.evaluate', {
    expression: expr, returnByValue: true, awaitPromise: true,
  }).then(r => r.result && r.result.result && r.result.result.value);

  await send('Page.enable'); await send('Runtime.enable');
  await send('Page.navigate', { url });
  await sleep(5000);
  const shot = async name => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(OUT, name + '.png'), Buffer.from(r.result.data, 'base64'));
  };
  return { chrome, ws, send, evalJs, shot, errors, tag };
}

(async () => {
  const a = await openClient(9341, BASE + '/index.html?room=mp&name=Alpha&car=31', 'A');
  const b = await openClient(9342, BASE + '/index.html?room=mp&name=Bravo&car=911', 'B');
  console.log('both clients loaded');
  // hold the throttle so the cars actually move
  if (!process.env.NOKEY) for (const c of [a, b]) {
    await c.send('Input.dispatchKeyEvent', { type: 'keyDown', code: 'KeyW', key: 'w', windowsVirtualKeyCode: 87 });
  }

  // leave the garage and start the race
  for (const c of [a, b]) {
    await c.evalJs("document.querySelector('#go')&&document.querySelector('#go').click()");
  }
  console.log('race started, waiting out the lights...');
  await sleep(45000);

  for (const c of [a, b]) {
    const info = await c.evalJs(`JSON.stringify({
      net: !!globalThis.__net,
      on: globalThis.__net ? globalThis.__net.NET.on : null,
      status: globalThis.__net ? globalThis.__net.NET.status : null,
      id: globalThis.__net ? globalThis.__net.NET.id : null,
      remotes: globalThis.__net ? globalThis.__net.NET.remotes.size : null,
      cars: globalThis.__game ? globalThis.__game.cars.length : null,
      bots: globalThis.__game ? globalThis.__game.bots.length : null,
      d: globalThis.__game ? Math.round(globalThis.__game.d) : null,
      state: globalThis.__game ? globalThis.__game.state : null,
      self: globalThis.__net ? JSON.stringify(globalThis.__net.NET.self) : null,
      netFn: typeof globalThis.__net,
      keys: globalThis.__game ? globalThis.__game.keys : null,
      analog: globalThis.__game ? JSON.stringify(globalThis.__game.analog) : null,
      rev: globalThis.__game ? globalThis.__game.reverse : null
    })`);
    console.log('client ' + c.tag + ':', info);
    await c.shot('client_' + c.tag);
  }

  console.log('A errors:', a.errors.length, a.errors.slice(0, 3).join(' | '));
  console.log('B errors:', b.errors.length, b.errors.slice(0, 3).join(' | '));
  console.log('shots in', OUT);
  a.chrome.kill(); b.chrome.kill();
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
