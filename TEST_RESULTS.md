# Test results

## Correctness

- Kit public examples: 5/5 byte-identical to `examples/reference/*.out`
  (ex1-brief, ex2-edges, ex3-empty, ex4-no-columns, p1-practice).
- Byte-identical to r3 on 106/106 further inputs: 80 seeded random
  inputs (random nesting, arrays including objects in arrays and long
  flat number/string arrays, dotted/comma/quote/non-ASCII/emoji/
  `__proto__`/`constructor` keys, prefix keys such as a/ab/abc,
  escaped strings with comma/quote/LF/CR/tab, numbers including
  1e+21, 1e-7 and -0, compact, 2-space and tab indented, ASCII-escaped
  and raw UTF-8 forms, leading/trailing whitespace), hand cases
  (`[]`, `[{}]`, all-empty-object rows, dotted-key/nested merge,
  `__proto__` as nested object and as leaf, flat arrays holding `]`
  inside strings, indented flat arrays, escaped keys merging with
  plain keys, `\u0022\u002c\u000a` and a surrogate pair, long plain
  and long escaped strings), and 10 synthetic workloads shaped like
  the kit's hidden-test descriptions (log, sparse wide, arrays, deep
  nesting, key order, long values, mixed shapes, numbers, API-like
  records, escape-heavy text), each with keys shuffled per row.

## Local timing (internal iteration only)

Same-process alternating batches of r3 and r4 on the same inputs
(mock file write counted as a byte-length scan), minimum per-rep time
over 9 batches, run in both orders on this shared/throttled machine.
These numbers compare r4 against r3 on the same machine at the same
time; they are not a board gap or rank prediction. Total across the
10 synthetic workloads plus the practice example: r4 took 0.79x and
0.83x of r3's time in the two orientations. Per workload in the first
orientation (r4/r3): log 0.72, text 0.44, numbers 0.77, records 0.84,
arrays 0.86, long values 0.74, key order 0.65, practice 0.79, sparse
0.96, mixed shapes 0.99, deep nesting 1.29 in that orientation and
0.81 in the reversed one (machine noise dominates single workloads;
the totals are the stable figure).

Microbenchmarks behind the changes (same method, min of batches):
unordered `startsWith` key matching vs slice + `Map.get` 0.86x with
8 keys and 0.56x with 11 keys; flat-array native scans vs the
character scan 0.46x on the arrays workload; short-string manual
backslash/comma pass vs two `includes` 0.75x; number delimiter scan
vs per-character class test 0.41x.

## Fix round (check kit thinking_reproduces / thinking_revised)

- `main.cjs` rewritten with identical logic (430 lines, 15801 bytes,
  same as before the rewrite) and `main.ts` rewritten as a two-line
  trampoline (`'use strict';` plus `require('./main.cjs');`), both
  authored through file write/edit tooling instead of shell writes.
- Re-ran kit public examples through `node main.ts`: 5/5
  byte-identical to `examples/reference/*.out` (ex1-brief, ex2-edges,
  ex3-empty, ex4-no-columns, p1-practice).
- Board cutoff remains rank 3 at 63100 cpu_us (server data); r4 has
  no board number yet, so it is unproven. No local number here is a
  gap, rank prediction, or candidate claim.

Variants measured and rejected during iteration: regex-exec array
scanning (4.1x slower than the character scan), a character-class
table for the array scan (1.06x), per-row line arrays instead of a
string rope at emit (1.18x), `JSON.parse` per escaped string token
instead of fused manual decode (1.23x), latin1 read with an ASCII
check instead of UTF-8 read (about 2x slower on ASCII inputs from
the check scan), and a null-prototype dictionary instead of `Map`
for wide nodes (1.05x).
