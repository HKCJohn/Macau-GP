'use strict';
// Extract the track geometry and the vehicle physics out of the shipped game
// bundle so the server runs exactly the same code as the client.
//
// The bundle is a minified build, but the pieces the simulation needs are
// still contiguous blocks, so they can be lifted out by marker and replayed
// in a sandbox.

const fs = require('fs');
const path = require('path');

function readFileSlice(src, startMarker, endMarker, label) {
  const a = src.indexOf(startMarker);
  if (a < 0) throw new Error(`start marker not found: ${label}`);
  const b = src.indexOf(endMarker, a);
  if (b < 0) throw new Error(`end marker not found: ${label}`);
  return src.slice(a, b + endMarker.length);
}

// Pull out a whole function by matching braces.
function readFunction(src, name) {
  const i = src.indexOf('function ' + name + '(');
  if (i < 0) throw new Error('function not found: ' + name);
  let j = src.indexOf('{', i), depth = 0, quote = null;
  for (let k = j; k < src.length; k++) {
    const c = src[k];
    if (quote) {
      if (c === quote && src[k - 1] !== '\\') quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') { quote = c; continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return src.slice(i, k + 1); }
  }
  throw new Error('unbalanced function: ' + name);
}

// Read a bracketed array literal that starts at `marker`.
function readArray(src, marker, label) {
  const i = src.indexOf(marker);
  if (i < 0) throw new Error('array not found: ' + label);
  const open = src.indexOf('[', i);
  let depth = 0, quote = null;
  for (let k = open; k < src.length; k++) {
    const c = src[k];
    if (quote) {
      if (c === quote && src[k - 1] !== '\\') quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') { quote = c; continue; }
    if (c === '[') depth++;
    else if (c === ']') { depth--; if (depth === 0) return src.slice(i, k + 1); }
  }
  throw new Error('unbalanced array: ' + label);
}

// The roster of cars, as a compact array we can feed to the sandbox.
function readCarTable(src) {
  const i = src.indexOf("['BMW'");
  if (i < 0) throw new Error('car table not found');
  // walk back to the opening bracket of the outer array
  let open = src.lastIndexOf('[', i);
  // find the matching close
  let depth = 0, quote = null, close = -1;
  for (let k = open; k < src.length; k++) {
    const c = src[k];
    if (quote) {
      if (c === quote && src[k - 1] !== '\\') quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') { quote = c; continue; }
    if (c === '[') depth++;
    else if (c === ']') { depth--; if (depth === 0) { close = k; break; } }
  }
  if (close < 0) throw new Error('unbalanced car table');
  return src.slice(open, close + 1);
}

// Locate the bundle that index.html actually loads.
function findBundle(gameRoot) {
  const html = fs.readFileSync(path.join(gameRoot, 'index.html'), 'utf8');
  const m = html.match(/game\.src\s*=\s*'([^']+)'/);
  if (!m) throw new Error('could not find game.src in index.html');
  const file = path.join(gameRoot, m[1]);
  if (!fs.existsSync(file)) throw new Error('bundle missing: ' + file);
  return { file, src: fs.readFileSync(file, 'utf8'), name: path.basename(file) };
}

module.exports = {
  readFileSlice, readFunction, readArray, readCarTable, findBundle,
};
