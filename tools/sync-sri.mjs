import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'

const file = path => new URL('../' + path, import.meta.url)
const scripts = []
function add(src, optional = false) {
  if (optional && !existsSync(file(src))) return
  const digest = createHash('sha256').update(readFileSync(file(src))).digest('base64')
  scripts.push({ src, integrity: 'sha256-' + digest, optional })
}
for (const name of ['physics-config', 'track-data', 'vehicle-physics', 'driving-feedback', 'debug-panel']) {
  add('assets/driving/' + name + '.js', name === 'driving-feedback' || name === 'debug-panel')
}
add('assets/guia-9aa265adc620.js')
const index = file('index.html')
const html = readFileSync(index, 'utf8')
const pattern = /\/\* SRI:start \*\/[\s\S]*?\/\* SRI:end \*\//
if (!pattern.test(html)) throw Error('Missing SRI markers in boot73')
const json = JSON.stringify(scripts, null, 2).replaceAll('\n', html.includes('\r\n') ? '\r\n' : '\n')
const updated = html.replace(pattern, () => '/* SRI:start */' + json + '/* SRI:end */')
if (updated !== html) writeFileSync(index, updated)
console.log(scripts.length, 'scripts', updated === html ? 'verified' : 'updated')
