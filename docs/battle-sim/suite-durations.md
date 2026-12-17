# Web test suite durations

Measured 2026-12-17 (run 23:04:12-23:12:49).

- Command: `npm --prefix web run test -- --reporter=json --outputFile=/tmp/vitest-durations.json`
- Total wall time: 516.8 s (8m 36.8s)
- Test files: 577
- Test suites: 3059 passed, 0 failed
- Tests: 10309 (10283 passed, 26 pending, 0 failed)
- Vitest workers: default (no `test.pool` configured in `web/vite.config.ts` or `web/vitest.config.ts`)

Per-file times are the vitest JSON `testResults[]` wall times (`endTime - startTime`). The 40 slowest files:

| File | Wall (s) | Tests | Slowest test | Slowest (s) |
|---|---:|---:|---|---:|
| `web/src/engine/sim/driver/runFixtureMulti.test.ts` | 356.84 | 2 | emits the two partner multi fights with includeDoubles | 351.47 |
| `web/src/engine/sim/cycle151bInventory.test.ts` | 249.77 | 17 | the five plain-hit effects are ported through the routing chain, and die with their entry | 63.83 |
| `web/src/engine/sim/cycle152cInventory.test.ts` | 249.05 | 8 | Natural Gift type: stub handler -> unported; remove test -> registeredUntested | 61.86 |
| `web/src/engine/sim/driver/juanChainFixture.test.ts` | 217.50 | 4 | emits TRAINER_JUAN_1 with includeDoubles and keeps it skipped without | 201.55 |
| `web/src/engine/sim/driver/searchFixtureSets.test.ts` | 194.98 | 6 | searches fight 0 without moving the baseline out of reach or mutating the input | 194.98 |
| `web/src/engine/sim/driver/runFixtureDoubles.test.ts` | 171.45 | 1 | emits the forced-double fight with includeDoubles | 171.45 |
| `web/src/engine/sim/cycle152dInventory.test.ts` | 163.52 | 8 | Clear Amulet Gulp Missile branch: stub handler -> unported; remove its tests -> registeredUntested | 41.55 |
| `web/src/engine/sim/cycle152d2Inventory.test.ts` | 161.36 | 10 | CHANGE_TYPE_ON_ITEM: stub the branch -> unported; remove its tests -> registeredUntested | 41.13 |
| `web/src/engine/sim/cycle152d3Enigma.test.ts` | 132.52 | 8 | flips each ported unit to unported when its production branch token is stubbed | 67.00 |
| `web/src/engine/sim/cycle154cMonochampEvidence.test.ts` | 125.55 | 6 | requires the site evidence, not only the feed, for each conditional port | 96.66 |
| `web/src/engine/sim/driver/runFixtureDeferred.test.ts` | 117.48 | 1 | builds deferred singles for real with includeDeferred, using their derived level | 117.48 |
| `web/src/engine/sim/cyclesb2BPhantomPass.test.ts` | 81.58 | 8 | (c) determinism | 24.68 |
| `web/src/engine/sim/cycletrcSetBuilder.test.ts` | 73.22 | 10 | (3) the builder never adds a recovery or Wish move, even when the unit is weak | 39.97 |
| `web/src/engine/sim/cycle152d4MegaStones.test.ts` | 73.04 | 6 | mutation: removing production evidence or test evidence un-ports the 266 units | 49.81 |
| `web/src/engine/sim/driver/explainVariants.test.ts` | 54.81 | 3 | the top row matches the unrestricted buildUnitSets set 1 | 35.52 |
| `web/src/engine/sim/cyclepl1216zSelfKo.test.ts` | 52.89 | 3 | (b) Jumpluff does not pick Misty Explosion against Steven | 30.93 |
| `web/src/engine/sim/driver/environmentInventory.test.ts` | 39.32 | 66 | 7. real mutation of the unmodified corpus for REFLECT/SPIKES/STEALTH_ROCK via runInventory | 21.60 |
| `web/src/engine/sim/driver/cycled3-4ScoreChain.test.ts` | 35.10 | 8 | smoke: both v1 derived chains run a no-heal sequence on a fixed seed | 16.74 |
| `web/src/lib/speciesJoin.test.ts` | 34.87 | 7 | three locks: same total, same slot-cost breakdown, same species | 10.99 |
| `web/src/engine/sim/cycle151dInventory.test.ts` | 33.80 | 14 | DMG_TO_HP_FROM_MOVE is handled only while its production line exists | 6.90 |
| `web/src/engine/sim/cyclepl1216uChoiceUtility.test.ts` | 32.96 | 2 | (b) Roxanne sets with a setup or weather move never pair it with a Choice item | 32.96 |
| `web/src/engine/sim/cycle154bEnvironmentUnits.test.ts` | 30.31 | 4 | flips only the eleven conditional ports when the driver assigns a non-null champion type | 30.25 |
| `web/src/engine/sim/cyclepl1216yAbilityOrder.test.ts` | 29.38 | 4 | Jumpluff gets a singles ability when every ability ties on the damage table | 17.41 |
| `web/src/engine/sim/cyclesb2D1Candidates.test.ts` | 26.90 | 9 | (a) shortlist rule: no carried moves, top-L damaging first, all outside non-damaging kept | 9.92 |
| `web/src/engine/sim/driver/setPresets.test.ts` | 23.59 | 4 | the unrestricted builder scores at least as high as either old preset alone | 12.15 |
| `web/src/engine/sim/cycle152gInventory.test.ts` | 22.96 | 3 | classifies both Booster Energy ScoreSwitchInAbility sites as ai-trigger | 22.96 |
| `web/src/lib/randomizer.integration.test.ts` | 22.78 | 8 | is order-independent when paired with a reachable one | 12.75 |
| `web/src/engine/sim/cyclepl1216vMoveDrawbacks.test.ts` | 20.58 | 2 | (b) Roxanne sets drop Snore and Sudowoodo drops Focus Punch | 20.58 |
| `web/src/engine/sim/driver/evalFixture.test.ts` | 19.99 | 9 | is deterministic for identical inputs | 7.72 |
| `web/src/engine/sim/driver/searchFixtureRoles.test.ts` | 18.56 | 6 | searches fight 0 without moving the baseline out of reach or mutating the input | 18.55 |
| `web/src/lib/randomizer.test.ts` | 17.08 | 18 | promoted results are stable across rerolls (deterministic top-K) | 8.77 |
| `web/src/engine/sim/cyclechipPlan.test.ts` | 17.06 | 39 | f3_ga_g004_t2: all rollouts have valid stop reasons and bounded turns | 2.67 |
| `web/src/engine/sim/cycle948PolicyComparison.test.ts` | 16.29 | 16 | matches playExpectimaxBattle on outcome, turns and both parties' final HP | 8.27 |
| `web/src/engine/sim/cycle5hChainDoubles.test.ts` | 14.55 | 6 | 1. hand-built one-stage double chain runs, reproduces direct fightSpec call and differs from format-less | 7.14 |
| `web/src/engine/sim/cycle151cInventory.test.ts` | 13.99 | 15 | a real effect the dispatch does not consume stays unhandled behind the modifier bits | 7.15 |
| `web/src/engine/sim/driver/evalScenarios.test.ts` | 13.32 | 55 | positive: Spore is chosen on at least 6 of 8 seeds | 0.74 |
| `web/src/engine/sim/cyclepl1217iFixtureDoubles.test.ts` | 12.99 | 6 | playRoleFixtureGame plays a double fight through the stand-in | 5.02 |
| `web/src/engine/sim/driver/searchFixtureLeads.test.ts` | 12.89 | 7 | searches fight 0 and returns a fixture differing only in that lead | 12.88 |
| `web/src/engine/sim/cyclega1GenePlumbing.test.ts` | 12.39 | 5 | (b) explicit default overrides match playComparisonGame defaults on Sidney | 9.78 |
| `web/src/engine/sim/cycle6a2JuanChain.test.ts` | 11.59 | 3 | 3. both stages run to an outcome or stop on loss, cross-checking scoreChain | 7.15 |

Top 10 files account for 64.0% of total per-file wall time (2022.5 s of 3161.4 s).

## Notes

- Total per-file time (3161.4 s) exceeds run wall time (516.8 s) because vitest runs test files in parallel workers.
- Across all 577 files, 224 have a single slowest test >50% of their wall time (most are small files with one test). The 26 among the 40 slowest table files:
  - `web/src/engine/sim/driver/runFixtureMulti.test.ts`: 98.5% (351.47 s of 356.84 s) -- emits the two partner multi fights with includeDoubles
  - `web/src/engine/sim/driver/juanChainFixture.test.ts`: 92.7% (201.55 s of 217.50 s) -- emits TRAINER_JUAN_1 with includeDoubles and keeps it skipped without
  - `web/src/engine/sim/driver/searchFixtureSets.test.ts`: 100.0% (194.98 s of 194.98 s) -- searches fight 0 without moving the baseline out of reach or mutating the input
  - `web/src/engine/sim/driver/runFixtureDoubles.test.ts`: 100.0% (171.45 s of 171.45 s) -- emits the forced-double fight with includeDoubles
  - `web/src/engine/sim/cycle152d3Enigma.test.ts`: 50.6% (67.00 s of 132.52 s) -- flips each ported unit to unported when its production branch token is stubbed
  - `web/src/engine/sim/cycle154cMonochampEvidence.test.ts`: 77.0% (96.66 s of 125.55 s) -- requires the site evidence, not only the feed, for each conditional port
  - `web/src/engine/sim/driver/runFixtureDeferred.test.ts`: 100.0% (117.48 s of 117.48 s) -- builds deferred singles for real with includeDeferred, using their derived level
  - `web/src/engine/sim/cycletrcSetBuilder.test.ts`: 54.6% (39.97 s of 73.22 s) -- (3) the builder never adds a recovery or Wish move, even when the unit is weak
  - `web/src/engine/sim/cycle152d4MegaStones.test.ts`: 68.2% (49.81 s of 73.04 s) -- mutation: removing production evidence or test evidence un-ports the 266 units
  - `web/src/engine/sim/driver/explainVariants.test.ts`: 64.8% (35.52 s of 54.81 s) -- the top row matches the unrestricted buildUnitSets set 1
  - `web/src/engine/sim/cyclepl1216zSelfKo.test.ts`: 58.5% (30.93 s of 52.89 s) -- (b) Jumpluff does not pick Misty Explosion against Steven
  - `web/src/engine/sim/driver/environmentInventory.test.ts`: 54.9% (21.60 s of 39.32 s) -- 7. real mutation of the unmodified corpus for REFLECT/SPIKES/STEALTH_ROCK via runInventory
  - `web/src/engine/sim/cyclepl1216uChoiceUtility.test.ts`: 100.0% (32.96 s of 32.96 s) -- (b) Roxanne sets with a setup or weather move never pair it with a Choice item
  - `web/src/engine/sim/cycle154bEnvironmentUnits.test.ts`: 99.8% (30.25 s of 30.31 s) -- flips only the eleven conditional ports when the driver assigns a non-null champion type
  - `web/src/engine/sim/cyclepl1216yAbilityOrder.test.ts`: 59.3% (17.41 s of 29.38 s) -- Jumpluff gets a singles ability when every ability ties on the damage table
  - `web/src/engine/sim/driver/setPresets.test.ts`: 51.5% (12.15 s of 23.59 s) -- the unrestricted builder scores at least as high as either old preset alone
  - `web/src/engine/sim/cycle152gInventory.test.ts`: 100.0% (22.96 s of 22.96 s) -- classifies both Booster Energy ScoreSwitchInAbility sites as ai-trigger
  - `web/src/lib/randomizer.integration.test.ts`: 56.0% (12.75 s of 22.78 s) -- is order-independent when paired with a reachable one
  - `web/src/engine/sim/cyclepl1216vMoveDrawbacks.test.ts`: 100.0% (20.58 s of 20.58 s) -- (b) Roxanne sets drop Snore and Sudowoodo drops Focus Punch
  - `web/src/engine/sim/driver/searchFixtureRoles.test.ts`: 100.0% (18.55 s of 18.56 s) -- searches fight 0 without moving the baseline out of reach or mutating the input
  - `web/src/lib/randomizer.test.ts`: 51.4% (8.77 s of 17.08 s) -- promoted results are stable across rerolls (deterministic top-K)
  - `web/src/engine/sim/cycle948PolicyComparison.test.ts`: 50.8% (8.27 s of 16.29 s) -- matches playExpectimaxBattle on outcome, turns and both parties' final HP
  - `web/src/engine/sim/cycle151cInventory.test.ts`: 51.1% (7.15 s of 13.99 s) -- a real effect the dispatch does not consume stays unhandled behind the modifier bits
  - `web/src/engine/sim/driver/searchFixtureLeads.test.ts`: 100.0% (12.88 s of 12.89 s) -- searches fight 0 and returns a fixture differing only in that lead
  - `web/src/engine/sim/cyclega1GenePlumbing.test.ts`: 79.0% (9.78 s of 12.39 s) -- (b) explicit default overrides match playComparisonGame defaults on Sidney
  - `web/src/engine/sim/cycle6a2JuanChain.test.ts`: 61.7% (7.15 s of 11.59 s) -- 3. both stages run to an outcome or stop on loss, cross-checking scoreChain
