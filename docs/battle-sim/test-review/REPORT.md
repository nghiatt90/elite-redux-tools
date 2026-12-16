# Unit-test review — combined report

Combines the six batch reports `tv1216g.md` through `tv1216l.md`. No code or test changes are included in this task.

## Totals

| Batch | Scope | Tests before | Removed | Tests after |
|---|---|---:|---:|---:|
| tv1216g | engine, abilities, lib, c-engine tools, pipeline | 862 | 7 | 855 |
| tv1216h | sim AI and driver | 1104 | 9 | 1096 |
| tv1216i | sim core files | 1582 | 6 | 1576 |
| tv1216j | sim cycle tests 3 to 99 | 2063 | 10 | 2053 |
| tv1216k | sim cycle tests 100 to 163 | 2810 | 16 | 2794 |
| tv1216l | sim named cycle tests | 1010 | 5 | 1005 |
| **Overall** | | **9431** | **53** | **9379** |

Sum check: before 862 + 1104 + 1582 + 2063 + 2810 + 1010 = **9431**; removed 7 + 9 + 6 + 10 + 16 + 5 = **53**; after 855 + 1096 + 1576 + 2053 + 2794 + 1005 = **9379**.

Note on the one-test difference between `before − removed` (9378) and `after` (9379): tv1216h removed 9 test blocks, but one of them (`driver/bench.test.ts`) is env-gated and was not in the `vitest list` counts that produced its before/after totals; the 8 active removals reconcile the counts (1104 − 8 = 1096).

## Removed, by reason

Across the six batches, 53 test blocks were removed: 13 asserts nothing real, 19 cannot fail, 17 exact duplicate, 0 permanently dead, 4 print-only measurement. Where a batch labelled a removal with two reasons (e.g. "Asserts nothing real / cannot fail"), it is counted under the first reason named.

### Asserts nothing real — 13

Examples (up to 5 of 13):
- `web/src/engine/calculate.test.ts` — `calculateMoveDamage -- ability dispatch is actually wired in > an ability not in the registry (or not damage-relevant) is silently a no-op, not an error`
- `web/src/engine/sim/ai/aiCheckViability.test.ts` — `move-effect switch -- representative case-by-case coverage > EFFECT_GROWTH scores under sun`
- `web/src/engine/sim/ai/aiScorers.test.ts` — `aiGetMoveEffectiveness > reads AI_EFFECTIVENESS_x2 (5) for a super-effective damaging move`
- `web/src/engine/sim/accuracy.test.ts` — `gap cases -- unported onAccuracy abilities, :1354-1362 > UNPORTED_ACCURACY_ABILITIES has no duplicate ids`
- `web/src/engine/sim/cycle150ibcd3cConfigNotes.test.ts` — `EFFECT_ENCORE (:1204): note is gone for a Mental Herb param holder and for no item`

### Cannot fail — 19

Examples (up to 5 of 19):
- `web/src/engine/calculate.test.ts` — `calculateMoveDamage -- Rollout/Ice Ball ... > counter 0, no Defense Curl: unboosted, same as the declared base power`
- `web/src/engine/sim/ai/aiPipeline.test.ts` — `doAiProcessing > dispatches AI_FLAG_TRY_TO_FAINT (bit 1) only to usable, positive-score slots`
- `web/src/engine/sim/moveEffects.test.ts` — `... > EFFECT_ION_DELUGE > costs PP and succeeds`
- `web/src/engine/sim/cycle4c4DoublesBranches.test.ts` — `the removed IsConfusionMoveEffect gap note is gone`
- `web/src/engine/sim/cycle110dChoiceAbilities.test.ts` — `the stale "not modelled" notes are gone`

### Exact duplicate — 17

Examples (up to 5 of 17):
- `web/src/engine/abilities/coverage.test.ts` — `ability registry coverage gate > a ported ability (AbilityImpl) is never also left in 99-unmodelled.ts`
- `web/src/engine/abilities/impl/27-infiltrate.test.ts` — `infiltrate batch AA > is never suppressed by Mold Breaker (checkMoldBreaker=FALSE -- an attacker trait, not a defender one)`
- `web/src/engine/sim/cycle84Effects.test.ts` — `raises user Speed by 1 when random % 2 === 0` (duplicate of `cycle84dConsumers.test.ts` → `draws setrandom 2 BEFORE accuracy check: roll 0 = Speed up`)
- `web/src/engine/sim/cycle139StatusTerms.test.ts` — `DEFAULT_EXPECTIMAX turns statusTerms on` (one of five copies)
- `web/src/engine/sim/cycle138Defects.test.ts` — `negative control: the same move id on a non-fixed effect still keeps its note` (duplicate of `cycle137MoveNotes.test.ts`)

### Permanently dead — 0

No removal was classified as permanently dead.

### Print-only measurement — 4

Examples (all 4):
- `tools/c-engine/ts/bridge.test.ts` — `C snapshot <-> BattleState bridge > logs the raw fresh-state diff for every snapshot`
- `web/src/engine/sim/driver/bench.test.ts` — `bench > times clone and step`
- `web/src/engine/sim/cyclechipPlan.test.ts` — `prints the per-position chip-plan tables`
- `web/src/engine/sim/cyclechipPlan.test.ts` — `prints the chip2 rollout and scoring tables`

## Possible simulator bugs

None. No batch reported a "Kept but suspicious" entry stating that an expected value may be wrong about the game. tv1216i, tv1216j, tv1216k and tv1216l each explicitly state that no test reviewed was found to assert an expected game value that disagrees with the pinned `eliteredux-source` C lines.

## Kept but suspicious (other)

- **tv1216g**
  - `web/src/engine/abilities/impl/15-ate-family-and-onstab.test.ts` — `ate family + onStab batch > Butterfly Wings/Lead Claws/Unicorn/Warriors Spear delegate their offensive multiplier`: Butterfly Wings only asserted `toBeDefined()` and its call result discarded; Warriors Spear never called; kept for the real Lead Claws/Unicorn assertions.
  - `web/src/engine/basePower.test.ts` — `applyMoveBehaviorDamage -- declarative modifiers against the real data > EFFECT_MISTY_TERRAIN_BOOST: the float literal is applied via Math.trunc, not the fixed-point path`: passes `terrain: null`, so the condition is false and only power 100 is asserted.
  - `web/src/lib/randomizer.test.ts` — `slot cost > a compound covering two conditions scores lower slot cost than needing two separate slots`: never compares a compound against two separate slots.
  - `tools/c-engine/ts/probe.test.ts`, `order.test.ts`, `ai.test.ts` — single assertion-free dump harnesses kept because `tools/c-engine/README.md` documents them.
  - `tools/c-engine/ts/capture.test.ts`, `turn1.test.ts`, `speed.test.ts`, `diffturn.test.ts` — assertion-free harnesses kept because checked-in scripts consume/run them.
  - `pipeline/tests/test_resolve.py` — `test_form_inherits_dex_but_not_stats`: the "not stats" half does not verify non-inheritance (read-only batch).
  - `pipeline/tests/test_oracle.py` — whole module skips via its `raw_oracle` fixture on `URLError`/`TimeoutError`, so an offline run silently skips the comparisons.
- **tv1216h**
  - `web/src/engine/sim/ai/aiCheckBadMove.test.ts` — `AI_CheckBadMove part 1 -- non-user-target checks > RETURN_SCORE_MINUS(10) for Contempt/Defiant/Competitive-class ability vs a stat-lowering move`: passes `MOVE_THUNDER_WAVE` (not stat-lowering), so the Defiant branch is never exercised; expects 100.
  - `web/src/engine/sim/ai/aiCheckBadMove.test.ts` — `AI_CheckBadMove part 1 -- any-target checks > throat chop zeroes the score for a sound move outright (return 0, not RETURN_SCORE_MINUS)`: `toBe(0)` sits behind `if (moveById.get('MOVE_ROAR')!.flags?.sound)`, so the claim can silently skip.
  - `web/src/engine/sim/ai/aiPipeline.test.ts` — `computeBattleAiScores > pushes one named gap line for AI_CheckBadMove and one for AI_CheckViability (both always-on bits for every trainer)`: title contradicts assertions.
  - `web/src/engine/sim/ai/aiSwitching.test.ts` — `getMostSuitableMonToSwitchInto: the Truant exclusion > a Truant reserve is NOT excluded when the opponent has no Protect/semi-invulnerable move`: only asserts `partyIndex !== PARTY_SIZE`; a slot-2 pick would also pass.
  - `web/src/engine/sim/ai/aiShouldSwitch.test.ts` — `shouldSwitch: ShouldSwitchIfWonderGuard > opponent has Wonder Guard but the AI's own move is already SE -- never triggers this helper (falls through to ShouldSwitchIfNaturalCure etc.)`: only asserts absence of a gap line.
  - `web/src/engine/sim/ai/aiCheckViability.test.ts` — several `>= 100` / `<= 100` bound tests whose title claims a specific bonus or penalty the assertion cannot distinguish from the 100 input (priority move, `MOVE_POWER_WEAK`, `EFFECT_EVASION_UP`, `EFFECT_MULTI_HIT` Rocky Helmet, `EFFECT_FLINCH_HIT`, `EFFECT_RESTORE_HP` Big Root, `EFFECT_PROTECT`, `EFFECT_STEALTH_ROCK`, `EFFECT_FORESIGHT`, `EFFECT_MIRACLE_EYE`, `EFFECT_PERISH_SONG`).
  - `web/src/engine/sim/ai/aiCheckViability.test.ts` — `move-effect switch -- representative case-by-case coverage > EFFECT_HAZE penalizes -3 when the partner shares the move effect (always false in singles, so no-op)`: asserts 100 for a branch the title says cannot run in singles.
  - `web/src/engine/sim/ai/aiCalcDamage.test.ts` — `aiGetTypeEffectiveness > reports UQ_4_12(2.0) = 2048 for a super-effective matchup (Water into Ground/Rock defender)`: title is stale; assertions are 512 (Ember vs Ground/Rock) and 4096 (Water Shuriken, 4x), self-consistent with the snapshot.
  - `web/src/engine/sim/driver/solver.bench.test.ts` — `solver on one fight > improves a team`: gated on `SIM_SOLVE`, set nowhere visible; kept per the env-gate rule.
  - `web/src/engine/sim/driver/smoke.test.ts`, `bossSmoke.test.ts` — `Simulation smoke run over boss fights > ...`, `Simulation smoke run over 55 boss trainers > ...`: gated on `SIM_SMOKE`, set nowhere visible; kept per the env-gate rule.
- **tv1216i**
  - `web/src/engine/sim/accuracy.test.ts` — `gap cases -- IsStatDropBlocked is an input now > a plain call carries no gap at all (the cycle 103 port removed it)` and the four `gap cases -- unported onAccuracy abilities, :1354-1362` no-gap tests (Commander on defender, Commander on attacker, Torrent, innate slot): only assert `result.gaps` is empty.
  - `web/src/engine/sim/moveEnd.test.ts` — `Conditional Gaps ... > no longer gaps (ABILITY_AFTERMATH) when the holder survives the hit`: only asserts absent Aftermath gap and empty `queuedExtraAttacks`; still a guard if the ability leaves `PORTED_DEFENDER_ABILITIES`.
  - `web/src/engine/sim/moveEffectsWeather.test.ts` — the six permanent/primal-weather failure tests (Sunny Day, Sandstorm, Hail, Eerie Fog, Hail under Desolate Land, Eerie Fog under Primordial Sea): assert only that active weather is unchanged; kept as negative cases paired with positive tests.
  - `web/src/engine/sim/turnAccuracyPp.test.ts` — `executeTurn: accuracy check ... > every accuracy input is derived, so a plain hit with no Pressure/Anticipation/Stockpile reports none of them as a structural gap`: only asserts absence of specific `unmodelled` prefixes.
  - `web/src/engine/sim/gaExperiment1.test.ts` — both tests (`runs GA and report comparison for SIM_GA_FIGHT`, `renders ga15-section.md from per-fight JSON files`): assertion-free report harness gated by `SIM_GA`; kept per the env-gate rule.
- **tv1216j**
  - `web/src/engine/sim/cycle3d3qDoubleBattle.test.ts`, `cycle3d3rPartnerAbilities.test.ts`, `cycle3d3sPartnerEffects.test.ts` — tests checking absence of `AI_DoubleBattle: partner-target attack-effect switch`, a prefix no source emits; kept because each also asserts a real score or `moveIndex`/rng outcome.
  - `web/src/engine/sim/cycle3d3oAngelsWrathStatus.test.ts` — `pushes no "is not modelled" note for any of the three moves`: only asserts absence of a generic note.
  - `web/src/engine/sim/cycle85Abilities.test.ts` — `Gallantry produces no state changes and clears onEntry gap note`, `Toxic Spill and Trash Heap clear onEntry gap note`: only assert absence of the generic onEntry note.
  - Gap-only regression guards for formerly unmodelled hooks: `cycle88cAbilities.test.ts`, `cycle89aAbilities.test.ts`, `cycle89bAbilities.test.ts`, `cycle95Abilities.test.ts`, `cycle97AiSwitch.test.ts`.
  - `web/src/engine/sim/cycle948PolicyComparison.test.ts` — `smoke run ...`: one tautological assertion (`won + !won === 2`) alongside real assertions in the same test.
  - `web/src/engine/sim/cycle38DoublesRoster.test.ts` and `cycle40DoublesStart.test.ts` — same deep-equal setup and core `strip(actual)` assertion; overlapping rather than exact duplicates.
  - `web/src/engine/sim/cycle944bFixedDamageRolls.test.ts` — `aiCalcDamage still estimates Seismic Toss with the ordinary formula`: only bounds `0 < ai.dmg < 37`.
- **tv1216k**
  - `web/src/engine/sim/cycle108FormAbilities.test.ts` — `the onWeather dispatcher reaches the reform and drops the old "species changes are not modelled" note` and `the onWeather dispatcher reaches the hail reform`: old note is never emitted but each also asserts the real `speciesId` reform.
  - `web/src/engine/sim/cycle108bAbilities.test.ts` — `the four old onEntry gap lines no longer appear`: absence-only, but a removed handler would re-emit the generic switch-in fallback note.
  - `web/src/engine/sim/cycle146Abilities.test.ts` — `no ABILITY_COOL_EXIT onEndTurn hook was not run line in unmodelled`: absence-only guard against the generic end-turn fallback.
  - `web/src/engine/sim/cycle150ibcd2Dancer.test.ts` — `dancerUsedMove already set blocks the copy, and the old gap note is gone`: old-gap assertion is dead, but block asserts `queuedExtraAttacks` and `dancerUsedMove`.
  - `web/src/engine/sim/cycle150ibcd3cConfigNotes.test.ts` — remaining `EFFECT_SUBSTITUTE` and `EFFECT_TORMENT` tests each assert a never-emitted `B_SOUND_SUBSTITUTE` / `B_MENTAL_HERB` note is absent, but also assert real scores (92/100, 94/100).
  - `web/src/engine/sim/cycle151eInventory.test.ts` — `the real inventory has no flag unit and no flag summary row`: all assertions negative, pins that a removed inventory kind stays removed.
  - `web/src/engine/sim/cycle151fSoulLinker.test.ts` and `cycle151fbDrain.test.ts` — absence of stale Soul Linker note strings, but deleting the handler would trigger the generic move-end fallback.
  - `web/src/engine/sim/cycle156WrapPressure.test.ts` — four `Pressure uses the suppression-aware check` cases filter for a no-longer-emitted phrase, but also assert the real PP delta (2 vs 1).
  - `web/src/engine/sim/cycle155dAuditAttribution.test.ts` — kept `isAiAdmissionNote` / `partitionAuditNotes` tests use hand-written note strings as inputs and exercise the classifier.
  - `web/src/engine/sim/cycle147StatusDefault.test.ts` — `DEFAULT_EXPECTIMAX has statusTerms === true`: kept as the single in-scope copy; `driver/evalScenarios.test.ts` (outside this batch's scope) still carries an identical copy.
- **tv1216l**
  - `web/src/engine/sim/cycles20gBatonBoostRisk.test.ts` — `${trainer}: prints support setup traces and used counts`: `SIM_SMOKE` gated, print-only body with a single `toBeDefined()`.
  - `web/src/engine/sim/cycles20iTeamSwitching.test.ts` — `${trainer}: reports turn 1 stay test numbers and lead action`: `SIM_SMOKE` gated, print-only body with a single `toBeDefined()`.
  - `web/src/engine/sim/cycletrcSetBuilder.test.ts` — `(e)-(g) builds 3 sets per species for E4 + Steven and satisfies Starmie/Kingdra checks`: `SIM_TRIAL` gated, set nowhere visible; kept on the never-remove list and per the env-gate rule.
  - `web/src/engine/sim/cyclega6AiPredictedMove.test.ts` — three pairs of identically bodied tests in two `for (const moveId of ...)` loops: distinct move ids/effect branches, overlapping rather than exact duplicates.
  - `web/src/engine/sim/cyclesb2D1Candidates.test.ts` — `(f) abilities and presets match the species and are copies`: repeats `expect(PRESETS).toEqual(before)` twice, alongside real assertions.
  - `web/src/engine/sim/cycles20mcRatKingDamage.test.ts` — `BST 320 holder: Attack x1.5, so physical damage is the 150-Atk roll array`: first checks a test-local oracle against a pasted literal, then also asserts production output.

## Pipeline candidates

Copied from tv1216g's report (these were not removed; pipeline tests were read-only):

None. No test under `pipeline/tests/test_*.py` clearly meets a removal rule (all have real assertions or real checks via helpers); the two weak/misleading pipeline tests noted above are left untouched because this change cannot edit `pipeline/`.

## Plain-English summary

Six reviews looked over about 9,400 unit tests for the battle simulator, the damage engine, abilities and the supporting tools. They removed 53 tests (one of them a benchmark that the counting command did not list), leaving 9,379 counted tests. The largest group, 19 tests, could not fail no matter how the code was broken. Another 17 were exact copies of another test, 13 checked nothing real, and 4 only printed numbers without checking anything. None were removed as permanently dead. Four of the reviews explicitly compared the expected numbers to the game's C source and found no test that disagreed with the game. Some tests that were kept are weak — they check only that a warning message is absent, miss a branch their title names, or are switched off by a setting nobody turns on — but nothing suggests the simulator gets the game wrong.
