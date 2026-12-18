// A tiny WebSocket client (also dependency free) used to exercise the server.
'use strict';
const net = require('net');
const tls = require('tls');
const crypto = require('crypto');

const url = new URL(process.argv[2]);
const name = process.argv[3] || 'tester';
const secs = Number(process.argv[4] || 3);
const key = crypto.randomBytes(16).toString('base64');

const isTls = url.protocol === 'https:' || url.protocol === 'wss:';
const port = Number(url.port || (isTls ? 443 : 80));
let sock;
function onConnect() {
  sock.write(
    'GET ' + (url.pathname || '/') + (url.search || '').replace(/^\?/, '?') + ' HTTP/1.1\r\n' +
    'Host: ' + url.hostname + '\r\n' +
    'Upgrade: websocket\r\nConnection: Upgrade\r\n' +
    'Sec-WebSocket-Key: ' + key + '\r\nSec-WebSocket-Version: 13\r\n\r\n');
}
sock = isTls
  ? tls.connect({ host: url.hostname, port, servername: url.hostname }, onConnect)
  : net.connect(port, url.hostname, onConnect);
sock.on('error', (e) => { console.log('socket error:', e.message); process.exit(1); });


let handshake = false;
let buf = Buffer.alloc(0);
let frames = 0, states = 0, welcome = null, lastCars = 0;

sock.on('data', (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  if (!handshake) {
    const end = buf.indexOf('\r\n\r\n');
    if (end < 0) return;
    const head = buf.subarray(0, end).toString();
    if (!/101/.test(head)) { console.log('handshake failed:', head.split('\r\n')[0]); process.exit(1); }
    handshake = true;
    buf = buf.subarray(end + 4);
    console.log('handshake ok');
  }
  for (;;) {
    if (buf.length < 2) break;
    let len = buf[1] & 0x7f, off = 2;
    if (len === 126) { if (buf.length < 4) break; len = buf.readUInt16BE(2); off = 4; }
    else if (len === 127) { if (buf.length < 10) break; len = Number(buf.readBigUInt64BE(2)); off = 10; }
    if (buf.length < off + len) break;
    const payload = buf.subarray(off, off + len).toString('utf8');
    buf = buf.subarray(off + len);
    frames++;
    if (payload[0] === '{') {
      const m = JSON.parse(payload);
      if (m.t === 'w') { welcome = m; console.log('welcome:', JSON.stringify(m)); }
      if (m.t === 's') {
        states++;
        lastCars = m.cars.length;
        if (states === 1) console.log('first snapshot cars:', m.cars.length);
        if (states === 20) {
          const me = m.cars.find(c => c[0] === welcome.id);
          console.log('my car:', JSON.stringify(me));
          console.log('sample cars:', JSON.stringify(m.cars.slice(0, 3)));
        }
      }
    }
  }
});

setInterval(() => {
  if (!handshake) return;
  const msg = Buffer.from(JSON.stringify({ t: 'i', s: 0.3, g: 1, b: 0, hb: false, ers: false }), 'utf8');
  const mask = crypto.randomBytes(4);
  const masked = Buffer.from(msg);
  for (let i = 0; i < masked.length; i++) masked[i] ^= mask[i & 3];
  const header = Buffer.alloc(2);
  header[0] = 0x81; header[1] = 0x80 | masked.length;
  sock.write(Buffer.concat([header, mask, masked]));
}, 50);

setTimeout(() => {
  console.log('frames:', frames, 'states:', states, 'cars in last snapshot:', lastCars);
  sock.destroy();
  process.exit(0);
}, secs * 1000);
