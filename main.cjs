const { readdirSync, readFileSync, openSync, writeSync, closeSync } = require('node:fs');

// main.cjs — nested JSON array in, dotted-column CSV out (see README.md).
// Entry is a CommonJS trampoline: main.ts is one require() line, so Node
// skips both ESM loading and type-stripping the program on every run.
// One scanner pass over the input text, no JSON.parse and no object
// graph: numbers are copied verbatim (the input already writes them as
// JSON.stringify would), plain strings are sliced out — a raw JSON string
// can hold a comma but never a quote, LF or CR, so their CSV quoting
// decision is one comma check — escaped strings are decoded with CSV
// quote-doubling fused into the decode, and arrays are copied as their
// own text less the whitespace between tokens (which is their
// JSON.stringify text).
// Key paths live in a trie keyed by single keys, so a dotted column name
// is built and hashed once per distinct path, not once per row; a dotted
// key and the same nested path merge into one column through a name
// registry on first sight of each path. Rows arrive with their keys in
// random order, so there is no shape sequence to cache: instead, a trie
// node with few children matches each incoming key against its known
// keys by startsWith (plus the closing quote), in any order — no key
// slice, no hash lookup. A node with many children switches to a Map
// keyed by the sliced key. An escaped key never matches by startsWith
// (its raw text differs from the decoded key), so it falls through to
// slice, decode, and lookup, and stays correct.
// A flat array (no nested array or object, no whitespace, no escapes)
// is taken in native scans: slice to the first ']', reject on any
// '{', backslash or whitespace or a later '[', and check the quote
// count is even so the ']' was not inside a string. Anything else
// takes the character scan. Short plain strings are checked for a
// backslash and a comma in one manual pass; long ones use native
// includes. A number ends at the first comma, '}' or whitespace.
// Cells are kept in two flat pre-sized arrays (column index in an
// Int32Array, finished cell text) with per-row start offsets; column
// indexes are rewritten to sorted positions in place before emit.
// Emit joins a reusable row array for dense rows, builds sparse rows
// from sorted positions and cached comma runs, and writes a sparse
// table into one pre-sized comma-filled Buffer at computed byte
// offsets.
const QRE2 = /[,\n\r]/;
const BADRE = /[{\\ \t\n\r]/;
const FLUSH_AT = 262144;
const LINEAR_MAX = 12;

const inDir = process.env.MAKEFUN_INPUT_DIR || '/input';
const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
const file = readdirSync(inDir)[0];
const text = readFileSync(inDir + '/' + file, 'utf8');
const n = text.length;
let i = 0;

const names = [];
const colIdx = Object.create(null);
const cap0 = Math.min(262144, Math.max(1024, n >> 3));
let idxArr = new Int32Array(cap0);
const cellArr = new Array(cap0);
const starts = [0];
let nc = 0;
const root = { name: '', prefix: '', idx: -1, keys: [], kids: [], map: null };

// Whitespace between tokens is the only text at or below code 32 there;
// every token character is above it, so skipping is one comparison.
function rawContent(firstEnd) {
  // i is at the opening quote and the first closing-quote candidate at
  // firstEnd has a backslash before it. Find the real end (a quote
  // preceded by an odd run of backslashes is escaped) and return the
  // raw content.
  let end = firstEnd;
  while (true) {
    let bs = 0, k = end - 1;
    while (text.charCodeAt(k) === 92) { bs++; k--; }
    if ((bs & 1) === 0) break;
    end = text.indexOf('"', end + 1);
  }
  const raw = text.slice(i + 1, end);
  i = end + 1;
  return raw;
}

function hex4(raw, p) {
  let v = 0;
  for (let t = 0; t < 4; t++) {
    const c = raw.charCodeAt(p + t);
    v = (v << 4) | (c >= 97 ? c - 87 : c >= 65 ? c - 55 : c - 48);
  }
  return v;
}

function decodePlain(raw) {
  let j = 0, seg = 0, out = '';
  while (true) {
    const b = raw.indexOf('\\', j);
    if (b < 0) { out += raw.slice(seg); return out; }
    out += raw.slice(seg, b);
    const e = raw.charCodeAt(b + 1);
    if (e === 117) { out += String.fromCharCode(hex4(raw, b + 2)); j = b + 6; }
    else {
      out += e === 110 ? '\n' : e === 116 ? '\t' : e === 114 ? '\r' : e === 98 ? '\b' : e === 102 ? '\f' : raw[b + 1];
      j = b + 2;
    }
    seg = j;
  }
}

// Decode an escaped string straight into its CSV field: inner quotes are
// doubled as they are decoded, and the need to quote is tracked on the way.
function decodeCell(raw) {
  let j = 0, seg = 0, out = '', needQ = false;
  while (true) {
    const b = raw.indexOf('\\', j);
    if (b < 0) {
      const s = raw.slice(seg);
      if (!needQ && s.includes(',')) needQ = true;
      out += s;
      break;
    }
    const s = raw.slice(seg, b);
    if (!needQ && s.includes(',')) needQ = true;
    out += s;
    const e = raw.charCodeAt(b + 1);
    if (e === 117) {
      const ch = String.fromCharCode(hex4(raw, b + 2));
      if (ch === '"') { out += '""'; needQ = true; }
      else { if (ch === ',' || ch === '\n' || ch === '\r') needQ = true; out += ch; }
      j = b + 6;
    } else if (e === 34) { out += '""'; needQ = true; j = b + 2; }
    else {
      out += e === 110 ? '\n' : e === 116 ? '\t' : e === 114 ? '\r' : e === 98 ? '\b' : e === 102 ? '\f' : raw[b + 1];
      if (e === 110 || e === 114) needQ = true;
      j = b + 2;
    }
    seg = j;
  }
  return needQ ? '"' + out + '"' : out;
}

function parseObject(node) {
  i++; // {
  while (text.charCodeAt(i) <= 32) i++;
  if (text.charCodeAt(i) === 125) { i++; return; }
  const keys = node.keys, kids = node.kids;
  let map = node.map;
  while (true) {
    const ks = i + 1;
    let kid;
    if (map === null) {
      for (let j = 0; j < keys.length; j++) {
        const k = keys[j];
        if (text.startsWith(k, ks) && text.charCodeAt(ks + k.length) === 34) {
          kid = kids[j];
          i = ks + k.length + 1;
          break;
        }
      }
    }
    if (kid === undefined) {
      const ke = text.indexOf('"', ks);
      let k = text.slice(ks, ke);
      if (k.includes('\\')) k = decodePlain(rawContent(ke));
      else i = ke + 1;
      if (map !== null) kid = map.get(k);
      else {
        for (let j = 0; j < keys.length; j++) {
          if (keys[j] === k) { kid = kids[j]; break; }
        }
      }
      if (kid === undefined) {
        const name = node.prefix + k;
        kid = { name, prefix: name + '.', idx: -1, keys: [], kids: [], map: null };
        keys.push(k);
        kids.push(kid);
        if (map !== null) map.set(k, kid);
        else if (keys.length > LINEAR_MAX) {
          map = new Map();
          for (let j = 0; j < keys.length; j++) map.set(keys[j], kids[j]);
          node.map = map;
        }
      }
    }
    while (text.charCodeAt(i) <= 32) i++;
    i++; // colon
    while (text.charCodeAt(i) <= 32) i++;
    const c = text.charCodeAt(i);
    if (c === 123) {
      parseObject(kid);
    } else {
      let cell;
      if (c === 34) {
        const s0 = i + 1;
        const e0 = text.indexOf('"', s0);
        if (e0 - s0 <= 96) {
          let bs = false, cm = false;
          for (let j = s0; j < e0; j++) {
            const d = text.charCodeAt(j);
            if (d === 92) { bs = true; break; }
            if (d === 44) cm = true;
          }
          if (bs) cell = decodeCell(rawContent(e0));
          else {
            i = e0 + 1;
            const s = text.slice(s0, e0);
            cell = cm ? '"' + s + '"' : s;
          }
        } else {
          const s = text.slice(s0, e0);
          if (!s.includes('\\')) { i = e0 + 1; cell = s.includes(',') ? '"' + s + '"' : s; }
          else cell = decodeCell(rawContent(e0));
        }
      } else if (c === 91) {
        // Array: copy its text less whitespace between tokens, which is
        // its JSON.stringify text. Flat arrays take native scans first.
        const start = i;
        let done = false;
        const e = text.indexOf(']', start);
        if (e - start > 24) {
          const s = text.slice(start, e + 1);
          if (!BADRE.test(s) && s.indexOf('[', 1) < 0) {
            let q = 0, p = -1;
            while ((p = s.indexOf('"', p + 1)) >= 0) q++;
            if ((q & 1) === 0) {
              i = e + 1;
              cell = q > 0
                ? '"' + s.replaceAll('"', '""') + '"'
                : s.includes(',') ? '"' + s + '"' : s;
              done = true;
            }
          }
        }
        if (!done) {
          let depth = 0, inStr = false, esc = false, hasWs = false, needQ = false, hasQ = false, j = i;
          while (j < n) {
            const d = text.charCodeAt(j);
            if (inStr) {
              if (esc) esc = false;
              else if (d === 92) esc = true;
              else if (d === 34) inStr = false;
            } else if (d === 34) { inStr = true; needQ = true; hasQ = true; }
            else if (d === 91 || d === 123) depth++;
            else if (d === 93 || d === 125) { depth--; if (depth === 0) { j++; break; } }
            else if (d === 44) needQ = true;
            else if (d === 32 || d === 10 || d === 13 || d === 9) hasWs = true;
            j++;
          }
          i = j;
          let s;
          if (!hasWs) {
            s = text.slice(start, j);
          } else {
            s = '';
            let seg = start;
            inStr = false; esc = false;
            for (let m = start; m < j; m++) {
              const d = text.charCodeAt(m);
              if (inStr) {
                if (esc) esc = false;
                else if (d === 92) esc = true;
                else if (d === 34) inStr = false;
              } else if (d === 34) inStr = true;
              else if (d === 32 || d === 10 || d === 13 || d === 9) { s += text.slice(seg, m); seg = m + 1; }
            }
            s += text.slice(seg, j);
          }
          cell = !needQ ? s : hasQ ? '"' + s.replaceAll('"', '""') + '"' : '"' + s + '"';
        }
      } else if (c === 116) { cell = 'true'; i += 4; }
      else if (c === 102) { cell = 'false'; i += 5; }
      else if (c === 110) { cell = ''; i += 4; }
      else {
        // Number: it ends at the first comma, '}' or whitespace, and
        // the input already writes it as JSON.stringify would; -0 is
        // the one form that would differ, so normalize it.
        const s = i;
        while (true) {
          const d = text.charCodeAt(i);
          if (d === 44 || d === 125 || d <= 32) break;
          i++;
        }
        cell = i - s === 2 && text.charCodeAt(s) === 45 && text.charCodeAt(s + 1) === 48
          ? '0'
          : text.slice(s, i);
      }
      let idx = kid.idx;
      if (idx < 0) {
        idx = colIdx[kid.name];
        if (idx === undefined) { idx = names.length; colIdx[kid.name] = idx; names.push(kid.name); }
        kid.idx = idx;
      }
      if (nc === idxArr.length) {
        const bigger = new Int32Array(nc * 2);
        bigger.set(idxArr);
        idxArr = bigger;
      }
      idxArr[nc] = idx;
      cellArr[nc] = cell;
      nc++;
    }
    while (text.charCodeAt(i) <= 32) i++;
    const d = text.charCodeAt(i);
    i++;
    if (d === 125) return;
    while (text.charCodeAt(i) <= 32) i++;
  }
}

while (text.charCodeAt(i) <= 32) i++;
i++; // [
while (text.charCodeAt(i) <= 32) i++;
if (text.charCodeAt(i) === 93) {
  i++;
} else {
  while (true) {
    parseObject(root);
    starts.push(nc);
    while (text.charCodeAt(i) <= 32) i++;
    const d = text.charCodeAt(i);
    i++;
    if (d === 93) break;
    while (text.charCodeAt(i) <= 32) i++;
  }
}

const sorted = names.slice().sort();
const posOf = new Int32Array(names.length);
for (let p = 0; p < sorted.length; p++) posOf[colIdx[sorted[p]]] = p;
for (let j = 0; j < nc; j++) idxArr[j] = posOf[idxArr[j]];
const ncols = sorted.length;

function quote(s) {
  return s.includes('"')
    ? '"' + s.replaceAll('"', '""') + '"'
    : QRE2.test(s) ? '"' + s + '"' : s;
}

const rows = starts.length - 1;
const fd = openSync(outDir + '/' + file.replace(/\.in$/, '.out'), 'w');
// Sparse tables (few cells per row against many columns) emit into one
// pre-sized Buffer pre-filled with commas: each cell is written once at
// its byte offset, so there is no per-row string rope to flatten and no
// UTF-8 re-encode of a mostly-commas string on write. Dense tables keep
// the reusable row-array join, which beats per-cell Buffer writes there.
let bufDone = false;
if (rows > 0 && ncols > 0 && nc * 6 < rows * ncols) {
  const headerCells = sorted.map(quote);
  let total = ncols;
  for (let q = 0; q < ncols; q++) total += Buffer.byteLength(headerCells[q]);
  const cellBytes = new Uint32Array(nc);
  for (let j = 0; j < nc; j++) cellBytes[j] = Buffer.byteLength(cellArr[j]);
  const rowOff = new Uint32Array(rows + 1);
  rowOff[0] = total;
  let maxCnt = 0;
  for (let r = 0; r < rows; r++) {
    const cnt = starts[r + 1] - starts[r];
    if (cnt > maxCnt) maxCnt = cnt;
    let len = ncols;
    for (let j = starts[r]; j < starts[r + 1]; j++) len += cellBytes[j];
    total += len;
    rowOff[r + 1] = total;
  }
  if (total <= 67108864 && maxCnt < 1048576) {
    const out = Buffer.alloc(total);
    out.fill(44); // ','
    let hp = 0;
    for (let q = 0; q < ncols; q++) { hp += out.write(headerCells[q], hp); hp++; }
    out[hp - 1] = 10;
    let packed = new Float64Array(1024);
    for (let r = 0; r < rows; r++) {
      const s0 = starts[r], cnt = starts[r + 1] - s0;
      out[rowOff[r + 1] - 1] = 10;
      if (cnt === 0) continue;
      if (packed.length < cnt) packed = new Float64Array(cnt * 2);
      for (let j = 0; j < cnt; j++) packed[j] = idxArr[s0 + j] * 1048576 + j;
      const sub = packed.subarray(0, cnt);
      sub.sort();
      let p = rowOff[r], prevPos = 0;
      for (let j = 0; j < cnt; j++) {
        const pk = sub[j];
        const pos = (pk / 1048576) | 0;
        p += pos - prevPos;
        prevPos = pos;
        p += out.write(cellArr[s0 + (pk - pos * 1048576)], p);
      }
    }
    writeSync(fd, out);
    bufDone = true;
  }
}
if (!bufDone) {
  const commas = [''];
  for (let g = 1; g <= ncols; g++) commas.push(commas[g - 1] + ',');
  const cells = new Array(ncols).fill('');
  let buf = sorted.map(quote).join(',') + '\n';
  let dirty = false;
  let packed = new Float64Array(1024);
  for (let r = 0; r < rows; r++) {
    const s0 = starts[r], e = starts[r + 1], cnt = e - s0;
    if (cnt * 6 < ncols && cnt < 1048576) {
      if (dirty) {
        const ps = starts[r - 1];
        for (let j = ps; j < s0; j++) cells[idxArr[j]] = '';
        dirty = false;
      }
      if (packed.length < cnt) packed = new Float64Array(cnt * 2);
      for (let j = 0; j < cnt; j++) packed[j] = idxArr[s0 + j] * 1048576 + j;
      const sub = packed.subarray(0, cnt);
      sub.sort();
      let line = '', prev = -1;
      for (let j = 0; j < cnt; j++) {
        const pk = sub[j];
        const pos = (pk / 1048576) | 0;
        line += commas[prev < 0 ? pos : pos - prev] + cellArr[s0 + (pk - pos * 1048576)];
        prev = pos;
      }
      line += commas[prev < 0 ? (ncols > 0 ? ncols - 1 : 0) : ncols - 1 - prev] + '\n';
      buf += line;
    } else {
      if (dirty && cnt < ncols) {
        const ps = starts[r - 1];
        for (let j = ps; j < s0; j++) cells[idxArr[j]] = '';
      }
      dirty = false;
      for (let j = s0; j < e; j++) cells[idxArr[j]] = cellArr[j];
      buf += cells.join(',') + '\n';
      if (cnt < ncols) {
        for (let j = s0; j < e; j++) cells[idxArr[j]] = '';
      } else dirty = true;
    }
    if (buf.length > FLUSH_AT) { writeSync(fd, buf); buf = ''; }
  }
  if (buf) writeSync(fd, buf);
}
closeSync(fd);
