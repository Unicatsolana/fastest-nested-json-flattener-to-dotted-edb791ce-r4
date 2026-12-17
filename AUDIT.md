# Audit vs board cutoff (server data only)

Bounty: `u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce`,
deadline 2026-12-19T04:00Z, paid places 3, free entry.

Board (server, 2026-12-17 ~10:45Z, cpu_us trimmed mean, lower wins):

| rank | cpu_us |
|---|---|
| 1 | 50000 |
| 3 (cutoff) | 63100 |
| 4 | 67100 |

Our r2: score 100, 5/5, cpu_us empty / not_timed on the board — no
board cpu number, so r2 is unproven against the 63100 cutoff. Our r3
has no board number yet either. This r4 has no board number: unproven
until a server run times it. No local timing is used here as a gap,
rank prediction, or candidate claim; local numbers in
TEST_RESULTS.md are internal iteration only, comparing r4 against r3
on the same machine.

What r4 changes relative to r3, aimed at the 63100 cpu_us cutoff:

- The kit rules state every row's keys are in random order, so r3's
  recorded key-sequence shape cache almost never matches past the
  first key. r4 drops the sequence and matches keys unordered: a trie
  node with at most 12 children tries each known key by `startsWith`
  plus the closing quote (no key slice, no hash lookup); a wider node
  switches to a `Map` keyed by the sliced key, as before.
- Flat arrays (no nested array or object, no whitespace, no escapes,
  longer than 24 chars) are taken in native scans instead of the
  per-character scan: slice to the first `]`, reject on any `{`,
  backslash, whitespace or later `[`, and require an even quote count
  so the `]` was not inside a string. All other arrays keep r3's
  character scan and whitespace stripping.
- Short plain strings (at most 96 chars) check backslash and comma in
  one manual pass; long ones keep native `includes`, with the comma
  check bounded to the sliced string. Numbers end at the first comma,
  `}` or whitespace instead of a per-character class test. Whitespace
  skipping is a single `<= 32` comparison instead of a function call
  with four comparisons. `\uXXXX` decoding is manual hex instead of
  `parseInt` on a substring.
- Column indexes live in a pre-sized `Int32Array` (grown if ever
  full) and are rewritten to sorted positions in place before emit,
  so emit does no per-cell position lookup.

Caps from the kit RULES: repo at most 1 MiB (this repo is far under),
input at most 4 MiB, nesting at most 32, Node.js 22 standard library
only, `main.ts` at repo root, one input file in /input, output to
/output. Deterministic: same input bytes give same output bytes (no
randomness, no time, no iteration over unordered structures for
output; column order is the default string sort).
