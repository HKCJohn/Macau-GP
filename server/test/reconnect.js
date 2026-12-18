// Kill the server under a running client and make sure it comes back by
// itself. This is what a free host does when it wakes up from a cold start.
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const BASE = process.argv[2] || 'http://127.0.0.1:8080';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const OUT = path.join(__dirname, '..', '..', 'shots_reconnect');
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
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  };
  await new Promise(r => ws.onopen = r);
  const send = (method, params) => new Promise(res => {
    const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params }));
  });
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Page.navigate', { url });

  const ev = async x => {
    const r = await send('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true });
    return r.result && r.result.result && r.result.result.value;
  };
  const status = async () => {
    const s = await ev('globalThis.__net?JSON.stringify({status:globalThis.__net.NET.status,on:globalThis.__net.NET.on}):"no net"');
    return s;
  };
  return { chrome, send, ev, status, tag };
}

(async () => {
  let server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, GAME_ROOT: process.env.GAME_ROOT || 'D:/桌面/Macau-GP-main', PORT: '8080' },
    detached: true, stdio: 'ignore',
  });
  server.unref();
  await sleep(3000);
  const c = await openClient(9351, BASE + '/index.html?room=rc&name=Reconnect', 'A');

  for (let i = 0; i < 40; i++) {
    const s = await c.status();
    if (s && s.includes('"online"')) break;
    await sleep(500);
  }
  console.log('1. connected          :', await c.status());

  // the server goes away
  console.log('   -> killing the server');
  server.kill();
  await sleep(4000);
  console.log('2. while it is down   :', await c.status());

  // and comes back
  console.log('   -> starting it again');
  server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, GAME_ROOT: process.env.GAME_ROOT || 'D:/桌面/Macau-GP-main', PORT: '8080' },
    detached: true, stdio: 'ignore',
  });
  server.unref();
  await sleep(9000);

  for (let i = 0; i < 20; i++) {
    const s = await c.status();
    if (s && s.includes('"online"')) { console.log('3. after it came back :', s, '(reconnected on its own)'); break; }
    if (i === 19) console.log('3. after it came back :', s, '(still not back)');
    await sleep(1000);
  }
  c.chrome.kill();
  process.exit(0);
})();
