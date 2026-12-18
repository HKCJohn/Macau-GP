#!/usr/bin/env node
// Builds script-loadable copies of the JSON asset packs so index.html also works
// when opened directly from disk (file://), where fetch() is blocked by the browser.
//
//   node tools/build-file-packs.mjs
//
// Each assets/<name>.json becomes assets/packs/<name>.js containing
//   window.__guiaPack73 && __guiaPack73("assets/<name>.json", "<exact JSON text>")
// The JSON text is byte-identical to the source file, so the loader can keep
// verifying byte length and SHA-256 on the file:// path as well.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const OUT_DIR = path.join(ROOT, 'assets', 'packs')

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
  throw new Error('unbalanced JSON array in index.html')
}

function parsePacks(html) {
  const at = html.indexOf('const packs=')
  if (at < 0) throw new Error('const packs= not found in index.html')
  return JSON.parse(extractBalanced(html, html.indexOf('[', at)))
}

// JSON.stringify leaves U+2028/U+2029 raw; older engines reject them in literals.
const jsString = s => JSON.stringify(s).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')

const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8')
const files = parsePacks(html).flatMap(p => p.list || [])
if (!files.length) throw new Error('no pack files declared in index.html')

fs.mkdirSync(OUT_DIR, { recursive: true })
const keep = new Set()
let total = 0
for (const { file, bytes, hash } of files) {
  const src = path.join(ROOT, file)
  const buf = fs.readFileSync(src)
  if (buf.length !== bytes) throw new Error(`${file}: ${buf.length} bytes != declared ${bytes}`)
  const actual = crypto.createHash('sha256').update(buf).digest('hex')
  if (actual !== hash) throw new Error(`${file}: SHA-256 mismatch`)
  const text = buf.toString('utf8')
  if (!Buffer.from(text, 'utf8').equals(buf)) throw new Error(`${file}: not valid UTF-8, cannot wrap losslessly`)
  JSON.parse(text) // fail fast on malformed JSON
  const name = path.basename(file).replace(/\.json$/, '.js')
  const out = path.join(OUT_DIR, name)
  fs.writeFileSync(out, `window.__guiaPack73&&__guiaPack73(${jsString(file)},${jsString(text)});\n`)
  keep.add(name)
  total += fs.statSync(out).size
  console.log(`  [OK] ${file} -> assets/packs/${name} (${(fs.statSync(out).size / 1048576).toFixed(2)} MB)`)
}

for (const stale of fs.readdirSync(OUT_DIR).filter(f => f.endsWith('.js') && !keep.has(f))) {
  fs.rmSync(path.join(OUT_DIR, stale))
  console.log(`  [--] removed stale assets/packs/${stale}`)
}
console.log(`\n${files.length} pack scripts written to assets/packs/ (${(total / 1048576).toFixed(1)} MB)`)
