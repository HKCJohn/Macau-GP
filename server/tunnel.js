'use strict';
// Run the game server and expose it on the public internet through a
// Cloudflare quick tunnel.
//
//   node tunnel.js
//
// It prints a https://xxxx.trycloudflare.com link that anyone can open -
// no account, no DNS, no port forwarding. The catch is that the server runs
// on this machine, so it stays up exactly as long as this process does, and
// the address changes every time it restarts.
//
// For a permanent address deploy the same server to a host (see DEPLOY.md).

const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const PORT = Number(process.env.PORT || 8080);
const GAME_ROOT = process.env.GAME_ROOT || path.join(__dirname, '..');
const CLOUDFLARED = path.join(__dirname, 'tools', 'cloudflared.exe');

if (!fs.existsSync(CLOUDFLARED)) {
  console.error('cloudflared not found at', CLOUDFLARED);
  console.error('download it from https://github.com/cloudflare/cloudflared/releases');
  process.exit(1);
}

const server = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
  env: { ...process.env, PORT: String(PORT), GAME_ROOT },
  stdio: 'inherit',
});

const tunnel = spawn(CLOUDFLARED, [
  'tunnel', '--no-autoupdate', '--url', 'http://127.0.0.1:' + PORT,
], { stdio: ['ignore', 'pipe', 'pipe'] });

let announced = false;
function watch(chunk) {
  const text = String(chunk);
  const m = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
  if (m && !announced) {
    announced = true;
    const url = m[0];
    console.log('');
    console.log('  ============================================================');
    console.log('   联机地址（把这个链接发给朋友）');
    console.log('');
    console.log('   ' + url);
    console.log('');
    console.log('   大厅   ' + url + '/');
    console.log('   游戏   ' + url + '/index.html?room=GP01');
    console.log('  ============================================================');
    console.log('');
  }
}
tunnel.stdout.on('data', watch);
tunnel.stderr.on('data', watch);

function bye(code) {
  try { server.kill(); } catch (e) { /* already gone */ }
  try { tunnel.kill(); } catch (e) { /* already gone */ }
  process.exit(code);
}
process.on('SIGINT', () => bye(0));
process.on('SIGTERM', () => bye(0));
server.on('exit', (c) => bye(c || 0));
tunnel.on('exit', (c) => bye(c || 0));
