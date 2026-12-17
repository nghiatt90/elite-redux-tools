# `runInventory` profile (item-inventory tests)

Measured 2026-12-18 on commit `8071934`, Node v24.19.0, vitest 5.1.0, 8 CPUs.
No source file was changed; the two temporary test files and their instrumented
copies of `itemInventory.ts` were deleted after the measurements (they were not
committed). The baseline inputs are exactly the `sharedSources` object at the
top of `web/src/engine/sim/cycle152cInventory.test.ts`: 507 test source files
(490 non-AI + 17 AI, 507 distinct source strings, 7,794,670 raw characters),
119 production files, the C hold-trigger sources and battle scripts, AI trigger
sources, the fling source and mega rows.

## Exact commands used

- `npm --prefix web test -- --run src/engine/sim/cyclepl1218bProfile.test.ts`
  (temporary test; imported an instrumented copy of `itemInventory.ts` to count
  helper calls and time each phase, plus a Node `inspector` CPU profile).
- `npm --prefix web test -- --run src/engine/sim/cyclepl1218bProfileReal.test.ts`
  (temporary test; imported the unmodified `itemInventory.ts` and profiled one
  baseline call with `node:inspector` `Profiler` at a 1 ms sampling interval;
  the same test also timed one `environmentInventory.runInventory` call and,
  separately, three single-candidate variants and their combination).

Both commands targeted only the named temporary file. The plain baseline call
was also measured in a separate process as a second unmodified run (19,970.6 ms
vs 19,882.9 ms below), and the temporary instrumented copy measured 20,792.9 ms
(the wrapper's `performance.now()` calls add roughly 0.9 s, ~4%).

## 1. One baseline `runInventory(loadItems(), sharedSources)` call

- **Total: 19,883 ms** (19.883 s; unmodified `itemInventory.ts`, CPU-profiling
  run). Result: 637 units (412 ported, 204 unported, 24 registeredUntested,
  21 allowlisted).
- **The `sharedSources` call with default options** (`runInventory(items)` with
  no options, as used in two `cycle152d3Enigma` tests) measured 21,977 ms
  (instrumented; 1.1 s slower because it re-reads the engine/test corpus).

### Top 10 functions by CPU self time (unmodified, 19,916.7 ms sampled)

V8 report lines are from the transpiled module; names and source lines below
are from the actual sources.

| # | Function (source) | Self ms | % |
|---|---|---:|---:|
| 1 | `stripComments` (`web/src/engine/sim/driver/moveInventory.ts:209`) | 4,337.2 | 21.8% |
| 2 | `stripTestTitles` (`itemInventory.ts:899`) | 4,268.8 | 21.4% |
| 3 | `stripSkippedTests` (`itemInventory.ts:859`) | 2,295.4 | 11.5% |
| 4 | `tokenAppears` (`itemInventory.ts:811`) | 1,578.8 | 7.9% |
| 5 | anonymous test-source filter callback in `runInventory` | 1,563.9 | 7.9% |
| 6 | anonymous `.map((line) => ...)` callback in `stripComments` | 863.4 | 4.3% |
| 7 | anonymous test-source filter callback in `classifyToken` (`itemInventory.ts:1543`) | 719.7 | 3.6% |
| 8 | anonymous `find` callback in `findMegaStoneTestFile` (`itemInventory.ts:1630`) | 649.8 | 3.3% |
| 9 | anonymous test-source filter callback in `runInventory` (second loop) | 604.9 | 3.0% |
| 10 | `cleanTestSource` (`itemInventory.ts:927`) | 266.3 | 1.3% |

Other profile entries: native `RegExp: ...` frames together 1,902.6 ms,
`escapeRegExp` 196.8 ms, garbage collection 153.4 ms, `findMegaStoneTestFile`
own frame 67.4 ms, `classifyToken` own frame 34.7 ms.

### Phase breakdown (instrumented copy, 20,792.9 ms total)

| Phase (source region in `runInventory`) | ms | % |
|---|---:|---:|
| `hold-trigger` unit loop | 10,842.7 | 52.1% |
| `ai-trigger` unit loop | 3,354.6 | 16.1% |
| `mega-stone` unit loop (270 `findMegaStoneTestFile` calls) | 3,232.9 | 15.6% |
| `item-data` unit loop | 1,709.3 | 8.2% |
| synthetic hold-trigger unit loop | 950.6 | 4.6% |
| fling block | 466.0 | 2.2% |
| natural-gift block | 213.0 | 1.0% |
| C/battle-script trigger scans | 16.6 | 0.1% |
| setup, preprocessing, summaries, result assembly | ~6.9 | <0.1% |

The fixed scans of the C sources are negligible (16.6 ms); essentially all of
the time is in the per-unit test-source classification loops.

### Helper call counts per `runInventory` call

| Helper | Calls per call | Time |
|---|---:|---|
| `tokenAppears` | **789,654** | Unmodified CPU profile: 1,578.8 ms own frame + 196.8 ms `escapeRegExp` = 1,775.6 ms, plus its share of 1,902.6 ms native `RegExp` frames. Instrumented wrapper total 4,668.3 ms (inflated by 1.58 M `performance.now()` reads). Each call compiles a fresh `RegExp` after escaping the token. |
| `escapeRegExp` | 789,654 | 196.8 ms own frame (called only by `tokenAppears`) |
| `cleanTestSource` | **227,848** | Instrumented inclusive 15,803.7 ms; unmodified profile self time of the cleaning pipeline (`stripComments` + its line callback + `stripTestTitles` + `stripSkippedTests` + `cleanTestSource`) is 12,031.1 ms. Only 507 distinct source strings exist, so ~449× redundant. |
| `stripComments` | 227,967 | 4,337.2 ms own frame (plus 863.4 ms line callback) |
| `stripTestTitles` | 227,848 | 4,268.8 ms |
| `stripSkippedTests` | 227,848 | 2,295.4 ms |
| `extractFunctionBody` | 182 | 17.6 ms own frame (21.4 ms instrumented) |
| `checkProductionEvidenceForSite` | 328 | 27.9 ms instrumented |
| `classifyToken` | 78 | 3,333.7 ms instrumented inclusive (34.7 ms own frame + 719.7 ms filter callback) |
| `findMegaStoneTestFile` | 270 | 3,229.4 ms instrumented inclusive (67.4 ms own frame + 649.8 ms callback + the cleaning it triggers) |
| `scanHoldEffectHits` | 11 | 14.4 ms |
| `scanBattleScriptHoldHits` | 1 | 1.9 ms |
| `syntheticTriggerSites` | 1 | 0.1 ms |
| `parseFlingItems` | 1 | 0.6 ms |

`extractFunctionBody` also builds one `RegExp` per call, but only 182 times
(17.6 ms), so it is not a target. The per-token helper is `tokenAppears`.

## 2. Calls made by the six files

Wall times are the 2026-12-17 measurements in `docs/battle-sim/suite-durations.md`.
Call counts are actual executed calls, from the call sites and the file-local
`baselineResult` / `withoutTestsCache` caches (no skipped tests):

| File | `runInventory` module | Executed calls | Wall (s) | ms per call vs wall |
|---|---|---:|---:|---|
| `cycle151bInventory.test.ts` | **`moveInventory.ts`** (not `itemInventory.ts`) | 41 | 249.77 | 6,092 ms avg (implied by wall/41; mixed whole-corpus and per-move calls) |
| `cycle152cInventory.test.ts` | `itemInventory.ts` | 12 | 249.05 | 20,754 ms avg; measured baseline 19,883 ms |
| `cycle152dInventory.test.ts` | `itemInventory.ts` | 9 | 163.52 | 18,169 ms avg |
| `cycle152d2Inventory.test.ts` | `itemInventory.ts` | 9 (8 full scans + 1 invalid-allowlist call that throws before scanning) | 161.36 | 17,929 ms avg over 9; ~20,170 ms per full scan |
| `cycle152d3Enigma.test.ts` | `itemInventory.ts` | 6 | 132.52 | 22,087 ms avg; measured default-options call 21,977 ms (instrumented) |
| `cycle154cMonochampEvidence.test.ts` | **`environmentInventory.ts`** (not `itemInventory.ts`) | 18 | 125.55 | 6,975 ms avg; measured `environmentInventory` call 7,062 ms |

Only four of the six files call `itemInventory.runInventory`: they make 36
executed calls (35 full scans + 1 immediate throw) and account for 706.45 s of
the 1,081.77 s six-file worker time. `cycle151bInventory.test.ts` (249.77 s)
calls `moveInventory.runInventory`; `cycle154cMonochampEvidence.test.ts`
(125.55 s) calls `environmentInventory.runInventory`. Speeding up
`itemInventory.runInventory` alone leaves those two files unchanged.

`cycle152c` caches its baseline and each `testSourcesWithout` key; `cycle152d`
caches its baseline (the 6 mutation calls are the rest); `cycle152d2` caches
its baseline and one call rejects the invalid allowlist before doing any scan;
`cycle152d3` makes 6 calls because the 4 simulation tests before its inventory
tests make none.

## 3. Speed-up candidates

All three were tested in temporary copies; each single-change variant and the
combined variant produced `JSON.stringify(result)` byte-identical to the
baseline (637 units, 412 ported). None changes `runInventory`'s output.

1. **Memoise `cleanTestSource` by source string (or clean the 507 test sources
   once per call instead of per unit).** Evidence: 227,848 calls over only 507
   distinct source strings (449× average repetition); the cleaning pipeline
   accounts for 12,031.1 ms of CPU self time (60.5% of the baseline profile).
   A temporary `Map<string, string>` cache keyed by the full source string cut a
   baseline call from 19,877 ms to **2,510 ms** (17,367 ms saved, 87%),
   byte-identical output. Output safety: `cleanTestSource` is a pure string
   function; keying on the complete source text (not the file path, which can
   be reused with a stubbed source in mutation tests) gives the same result for
   every input. A per-`runInventory` cache is already enough to remove the
   repetition; a module-level cache also shares work across the multiple calls
   in one test file (507 entries, ~8 MB of raw text before cleaning).
2. **Check the filename before cleaning in `findMegaStoneTestFile`
   (`itemInventory.ts:1637-1643`).** Evidence: it is called 270 times (once per
   mega stone), and currently calls `cleanTestSource(file.source)` for every
   non-AI, non-driver test file before checking
   `file.file.endsWith('cycle152d4MegaStones.test.ts')`; the mega-stone phase
   is 3,232.9 ms. A temporary reorder (filename check first, then clean only the
   one qualifying file) cut a baseline call from 19,877 ms to **16,012 ms**
   (3,865 ms saved, 19%), byte-identical output. Output safety: it is a pure
   short-circuit reorder of a conjunction whose first term is a filename test;
   the skipped `cleanTestSource` work has no side effects and only feeds the
   token checks that follow the filename test.
3. **Cache the compiled `RegExp` per token in `tokenAppears`.** Evidence:
   789,654 calls per baseline each call `new RegExp(...)` after
   `escapeRegExp(token)`; unmodified CPU profile shows 1,578.8 ms in
   `tokenAppears` + 196.8 ms in `escapeRegExp`, plus native regex execution
   (1,902.6 ms across all regex users). A temporary `Map<string, RegExp>` cache
   keyed by token cut a baseline call from 19,877 ms to **18,599 ms**
   (1,278 ms saved, 6.4%), byte-identical output. Output safety: the regex has
   no `g` or `y` flag, so `.test` is stateless and reuse returns the same
   boolean; the cache key is the token string and the pattern is a pure
   function of it.

Combining all three in a temporary copy took a baseline call from 19,877 ms to
**2,224 ms** (~89% reduction) with byte-identical output. Candidate 1 is the
dominant win; candidate 2 is independent and cheap; candidate 3 is the
remaining per-token cost after caching the cleaning.

## 4. moveInventory runInventory

Measured 2026-12-18 on commit `e3f900d4`, Node v24.19.0, vitest 5.1.0. Inputs: first full call
in `cycle151bInventory.test.ts`, `runInventory(loadMoves(), loadMoveBehaviors(), { scripts: parseScripts() })`
(1945 units, 1720 ported). V8 lines are transpiled; temp files were moved out after measuring.
**Total: 6,713.7 ms** for one unmodified call (1 ms `node:inspector` profiler); 6,967.8 ms
with call-count wrappers on a copy of `moveInventory.ts`.

### Top 10 functions by CPU self time (unmodified, 6,713.7 ms sampled)

| # | Function (source) | Self ms | % |
|---|---|---:|---:|
| 1 | `stripCommentsPreservingLayout` (`abilityHookInventory.ts:1026`) | 5,724.1 | 85.3% |
| 2 | (garbage collector) | 540.6 | 8.1% |
| 3 | anonymous callback (`moveInventory.ts`, transpiled :1836) | 128.2 | 1.9% |
| 4 | `buildTestEvidence` (`moveInventory.ts:2093`) | 43.2 | 0.6% |
| 5 | `stripComments` (`moveInventory.ts:209`) | 42.2 | 0.6% |
| 6 | `post` (`node:inspector`, profiler overhead) | 40.5 | 0.6% |
| 7 | `locateFunctionSlice` (`abilityHookInventory.ts:302`) | 39.1 | 0.6% |
| 8 | anonymous callback (`moveInventory.ts`, transpiled :1458) | 31.9 | 0.5% |
| 9 | `wrapperFunctionNames` (`moveInventory.ts:2014`) | 14.6 | 0.2% |
| 10 | `matchPair` (`moveInventory.ts:506`) | 12.4 | 0.2% |

### Helper calls vs distinct inputs (one instrumented call)

| Helper | Calls | Distinct inputs | Ratio |
|---|---:|---:|---:|
| `stripCommentsPreservingLayout` (via `extractRawFunctionSlice`) | 216 | 5 source strings | 43.2x |
| `tryExtractFunctionSlice(source, declaration)` | 216 | 207 | 1.0x (5 distinct `source`) |
| `stripComments` | 1,054 | 1,039 | 1.0x |
| `stripNoteOnlyBlocks` | 149 | 136 | 1.1x |
| `stripStringLiterals` | 205 | 197 | 1.0x |
| `stripDeadCode` | 1 | 1 | 1.0x |
| `new RegExp` (all sites) | 7,132 | 172 patterns | 41.5x |

Only `stripCommentsPreservingLayout` and the per-call `new RegExp` (in
`wrapperFunctionNames` and `callsAny`) clear the 10x rule; `stripCommentsPreservingLayout`
is memoised with `memoString` and the flagless call patterns use a cached `RegExp` in
`inventoryMemo.ts`.
