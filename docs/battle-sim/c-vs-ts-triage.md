# C engine vs TS sim: confirmed-divergence triage (B2)

- Base tree: this worktree, `a6d179b2f52c8e0a548ab1bfb0323cc4f56c71c5` (branch `c-engine-harness`).
- C engine: Elite Redux `eliteredux-source` at pinned `bdebcbb` + `harness_entry.patch`, mGBA harness, `ER_LEVEL=80`.
- Inputs: `/home/nghiatruong/er-c-engine/diff/b1/sweep_summary.json`, and per state
  `/home/nghiatruong/er-c-engine/diff/b1/states/<state>/{compare.txt,confirm/compare.txt,c.jsonl,c.raw.jsonl,ts.jsonl}`;
  pre-fix sweep in `/home/nghiatruong/er-c-engine/diff/b1-pre-ce1/`; snapshots in
  `/home/nghiatruong/er-c-engine/diff/states/`.
- A line counts as confirmed only when the sweep compare (N=100) and the confirm compare (N=200, fresh seeds)
  flag the same `(slot, feature)`. Recomputing that intersection from the compare files gives **211 lines in
  25 states** (the same 211 the summary's `confirmed_rows` carry). `diffturn_compare.py`'s rule is unchanged.
- Bridge check: for every state inspected, `bridge.diffSnapshot(applySnapshot(session, snap), snap)` is empty.
  Fields the bridge does not compare (party `types`/`abilities`; see G5) were checked by hand.
- TS sim unchanged; this task only fixes `tools/c-engine/`.

## Summary

| group | class | states | confirmed lines |
|---|---|---|---|
| G1 Steel Beam recoil vs Impenetrable (`magicGuard`) | TS | f3_t1, f3_t1_mega, f3_t2_faint_replacement, f3_t4_weather | 39 |
| G2 sound-move on-hit abilities (Resonance / Beautiful Music) | TS | f3_t1, f3_t1_mega, f2_t1, f2_t1_weather | 6 |
| G3 Dark Void status penalty via `CanTargetFaintAi` | TS | f0_t7_weather, f0_t8_low_hp | 23 |
| G4 Minion Control per-hit secondary rolls | TS | f0_t2_mega | 3 |
| G5 opponent replacement: mono-type party `types[1]` padding | TS | f0_t2_mega, f4_t1, f4_t1_terrain, f4_t4_status | 29 |
| G6 Psychic Terrain priority-move block | TS | f4_t1, f4_t1_terrain | 12 |
| G7 opponent replacement via `GetBestMonDmg` | UNRESOLVED | f4_t5_weather, f5_t7_stat_stage | 5 |
| G8 AI move choice, Giratina Ominous Wind / Shadow Ball | UNRESOLVED | f1_t2_status | 4 |
| G9 AI move choice, Necrozma Prismatic Laser / Moongeist Beam | UNRESOLVED | f1_t8_ai_switch | 21 |
| G10 AI move choice, Kyurem White Dragon Pulse / Blizzard | UNRESOLVED | f2_t5_late_game | 10 |
| G11 AI move choice, Lapras Mega Blizzard / Sparkling Aria | UNRESOLVED | f5_t11_late_game, f5_t12_hazard, f5_t15_lock | 38 |
| G12 fainted battler keeps its stat stages | TS | f2_t7_stat_stage | 4 |
| G13 Neutralizing Gas not applied to the defender's own ability slots | TS | f5_t13_status | 2 |
| G14 toxic counter double-increment + toxic-turn damage | UNRESOLVED | f5_t19_weather | 5 |
| G15 harness: consecutive-seed RNG lattice | HARNESS (fixed) | f1_t3_faint_replacement | 2 |
| G16 harness: locked-move `foeMove`/`first` measurement | HARNESS (fixed) | f3_t11_lock | 8 |

All 211 lines appear in exactly one group.

---

## G1 — Steel Beam self-damage is not blocked by Impenetrable in the TS (TS)

**Lines (39).** `f3_t1` s0 foeHp/foeDmg; s1 foeHp/foeDmg/foeKo/foeSpeciesAfter; s2 foeHp/foeDmg;
s3 foeHp/foeDmg. `f3_t1_mega` the same ten. `f3_t4_weather` s0–s3 foeHp/foeDmg. `f3_t2_faint_replacement`
s0 foeHp/foeDmg/foeKo/foeSpeciesAfter; s2 foeDmg/foeKo/foeSpeciesAfter; s3 foeDmg/foeHp/foeKo/foeSpeciesAfter.

**C.** Dialga Origin's innates are `PRIMAL_ARMOR`, `IMPENETRABLE`, `POWER_CORE` (pre-state). Impenetrable is
`.magicGuard = TRUE` (`src/abilities.cc:4215-4217`). `BattleScript_EffectSteelBeam` skips the self-damage with
`jumpifmagicguard BS_ATTACKER` (`data/battle_scripts_1.s:90-92`), i.e. `BATTLER_HAS_MAGIC_GUARD` ->
`IsMagicGuardProtected` (`src/battle_util.c:2384`). Against the foe's own Steel Beam the C therefore records
only the player's attack damage: at `f3_t1` slot 0 C `foeDmg` is 79–140 over 200 runs (mean 89).

**TS.** `turn.ts:4799` applies the Steel Beam self-damage unless
`attackerIsRecoilImmune` (`turn.ts:706-711`), which checks the literal ids `ABILITY_MAGIC_GUARD` plus
`NO_RECOIL_ABILITIES` (`moveEnd.ts:245-249` = Bruteforce/Rock Head/Steel Barrel). It does not consult the
`magicGuard` flag, so `ABILITY_IMPENETRABLE` (registered with `flags: { magicGuard: true }` in
`abilities/impl/00-flags.ts:37`) is invisible to it. The Steel Beam path is the only recoil path that uses this
helper; `moveEnd.ts:3285` already uses `isMagicGuardProtected` (`endTurn.ts:392-406`, flag-based).

**Evidence.** One TS run at `f3_t1` slot 0 (`SNAP=f3_t1 SLOT=0 SEED=2000000`): the player's Synchronoise deals
`targetDamage 92`; the foe's own Steel Beam logs `attackerDamage 162` (`maxHp/2` = 325/2); the foe's HP goes
325 -> 71, i.e. `foeDmg 254`. The C at the same state deals 79–140. Across the four states every C `foeDmg`
series is ~the move damage alone, every TS series is move damage + 162 (slots 0/1) or +70 (Boomburst's
recoil) etc.; `foeKo`/`foeSpeciesAfter` follow because the extra 162 faints the foe. The same cause covers
`f3_t4_weather`, where all four slots show C `foeDmg 0` and TS `162`.

**Fix brief.** `/home/nghiatruong/er-c-engine/diff/b2/queue/steel-beam-impenetrable.md`.

## G2 — the sim's sound-move on-hit abilities do not reproduce the C's one-status-per-hit (TS)

**Lines (6).** `f3_t1` s1 foeStatus1 (C `BLEED` 87/100 vs TS `NONE` 200); `f3_t1_mega` s1 foeStatus1
(C `BLEED` 99/200 vs TS none). `f2_t1` s0 playerHp/playerDmg, s2 playerDmg; `f2_t1_weather` s2 playerDmg.

**C.** Sopranice's innates are `RESONANCE` (sound move: 50% bleed, `src/abilities.cc:7871-7880`) and
`BEAUTIFUL_MUSIC` (sound move: 50% infatuation, `:7838-7846`); the same two hooks live in
`data/v2.65beta/abilityHooks.json`. Both are `onAttacker` hooks run from `HandleAttackerAbility`
(`src/battle_util.c:9011-9042`, looped at `:4491-4494`).

**TS.** The sim's damage engine does not know these abilities at all: the run notes print
`ABILITY_RESONANCE: not in the ability manifest at all` and `ABILITY_BEAUTIFUL_MUSIC: ...` (observed in the
`f3_t1`/`f2_t1` scoring traces). A separate sim path applies them (the f2_t1 runs do show `status1` bleed and
`status2` infatuation), but with different rates and not in `f3_t1`.

**Evidence.**
- `f3_t1` slot 1 (Boomburst, sound): C foe `BLEED` in 87/100, TS 0/100.
- `f2_t1` slot 0 (Synchronoise, sound), joint status of the foe over 100 C and 100 TS runs:
  C `{bleed 52, infatuation 26, both 0}`; TS `{bleed 51, infatuation 54, both 28}`. The two C hooks are
  mutually exclusive; the TS's two hooks co-fire. Infatuation halves the *attacker's* SpAtk, so it halves the
  damage the player takes in that run: TS `playerDmg` mean 114.4 vs C 137.9 (`f2_t1` s0), and 117.2 vs 136.9
  (s2); `f2_t1_weather` s2 115.2 vs 139.0. A spread-seed C rerun (stride 104729) still never co-fires the two
  statuses (bleed-only 62, infatuation-only 18, both 0), so this is not the seed schedule. What the C code
  path is that serializes them (a single queued `BattleScriptCall` from the ability hook, most plausibly) is
  not pinned down; the *behavioural* divergence is.

**Fix brief.** `/home/nghiatruong/er-c-engine/diff/b2/queue/sound-onhit-abilities.md`.

## G3 — the -20 "status move while the player can faint me" penalty fires in the TS but not in the C (TS)

**Lines (23).** `f0_t7_weather`: every slot's playerHp/playerDmg/foeMove/playerStatus1 (16).
`f0_t8_low_hp`: s0–s3 foeMove; s3 playerHp/playerDmg/playerStatus1 (7).

**C.** `AI_CheckViability` subtracts 20 for a status move when `CanTargetFaintAi(battlerDef, battlerAtk)`
(`src/battle_ai_main.c:2581`). `CanTargetFaintAi` (`src/battle_ai_util.c:955-968`) reads
`AI_DATA->simulatedDmg[battlerDef][battlerAtk][moves[i]]` — the third index is the **move id**, and the first
two are swapped relative to every writer (`battle_ai_main.c:263` writes `[attacker][target][slot]`), so it is
an out-of-struct read; its result is whatever memory lies there. In both states the C's score for Dark Void
stays the highest (the post-turn `AI_ThinkingStruct.score` dump reads `(103,101,98,98)`/`(105,101,98,98)` for
slots 0–3), and the C chooses Dark Void 200/200.

**TS.** `aiCheckViability.ts:1571-1574` applies the same -20 using `canTargetFaintAi`
(`aiScorers.ts:143-155`), which *recomputes* `aiCalcDamage` for each of the player's moves. It therefore
returns a meaningful answer, not the C's garbage read. For `f0_t7_weather` it computes Snipe Shot 565 >= 226
and Dragon Pulse 362 >= 226, so the penalty fires: the TS's per-move scores are `[85,99,102,97]`
(Dark Void 85, Moongeist Beam 102). The whole turn changes: TS uses Moongeist Beam (damage 109–192, no sleep),
the C uses Dark Void (damage 0–58 + `SLEEP(2..4)`), and every downstream playerHp/playerDmg/playerStatus1 line
follows. Trace: `BIT 2` (AI_FLAG_CHECK_VIABILITY) `[100,99,102,98] -> [83,99,102,97]`; 100 − 20 + 3 (sleep
score) = 83 exactly.

**Fix brief.** `/home/nghiatruong/er-c-engine/diff/b2/queue/ai-can-target-faint-ai-status-penalty.md`.

## G4 — Minion Control's per-hit secondary rolls are not modelled (TS)

**Lines (3).** `f0_t2_mega` s0/s1/s2 playerStatus1: C `FROSTBITE` 90/85/84 of 200 vs TS 18/18/18.

**C.** Alakazam Mega's ability is `MINION_CONTROL` (pre-state `abilities[0]`), whose hook is
`.onParentalBond -> PARENTAL_BOND_MINION_CONTROL` (`src/abilities.cc:7505-7507`); the ability text is
"Moves hit an additional time for every healthy party member ... Each hit rolls secondary effects
independently." Ice Beam's frostbite rider therefore rolls once per hit (about 5 hits -> 1-0.9^5 ≈ 41%).

**TS.** The run's gap list carries Minion Control only as a damage-count note; the secondary-effect path rolls
once, so the TS's rate is the single-hit ~10% (18/200 = 9%). The TS concentrates the same total damage
(`playerDmg` 196.8 vs 201.0) but applies the status once.

**Fix brief.** `/home/nghiatruong/er-c-engine/diff/b2/queue/minion-control-secondaries.md`.

## G5 — opponent's forced switch-in: the sim's bench `types[1]` is MYSTERY, the C's `gBaseStats.type2` repeats `type1` (TS)

**Lines (29).** `f0_t2_mega` s0 foeHp/foeSpeciesAfter; `f4_t1` s0/s1/s2 foeHp/foeSpeciesAfter/`statStages`
(8); `f4_t1_terrain` s0/s1/s2 (7); `f4_t4_status` all 12 (s0–s3 foeHp/statStages/foeSpeciesAfter).

**C.** The generated C duplicates a mono-type species' type into `type2`:
`tools/codegen/src/er/data/BaseStatsGenerator.kt:38-45` writes `.type2 = species.type.name` when `type2` is
unset. `GetBestMonOffensive` (`src/battle_ai_switch_items.c:876-936`) multiplies
`GetTypeModifier(atkType1..atkType2, defType1..defType2)` in **unnormalised UQ_4_12 in a u32**; with
`atkType2 == atkType1` the extra multiplications are skipped and the product stays non-zero, so the mono-type
candidate wins and its super-effective move check returns it. In `f4_t4_status` the C therefore sends
`SPECIES_ZACIAN` (-> `ZACIAN_CROWNED_SWORD`, party slot 1); in `f4_t1`/`f4_t1_terrain` also Zacian; in
`f0_t2_mega` `SPECIES_DARKRAI`. Every run is identical.

**TS.** `buildParty.ts:41-49` fills a mono species' `types` slot 1 with `MYSTERY`. `getBestMonOffensive`
(`aiSwitching.ts:175-245`, product loop at `:216-236`) then multiplies by `MYSTERY`'s neutral 1.0 twice more.
Because every factor is in unnormalised UQ, the third/fourth multiply overflows u32 to **0** and the
mono-type candidate drops out of the offensive pass; the fallback `getBestMonDmg` (`:247-275`) picks a
different species. Observed picks: `f4_t4` TS `METAGROSS` (party slot 5) for 200/200; `f4_t1` TS
`KARTANA_FALLEN` (slot 4) 196/200; `f0_t2_mega` TS `KINGAMBIT` (slot 3). The downstream foeHp/statStages rows
are the different replacement's HP and switch-in ability (`f[1:+1]` for Zacian vs `f[4:+1]` for Metagross).

**Verification.** Party order and species match exactly between the applied TS state and the C snapshot; the
only difference is the derived bench `types`. The bridge does not compare party types (`UNMAPPED_TS`:
`snap.py party_mon() does not emit types`), so this is a real representation difference, not a broken apply.

**Fix brief.** `/home/nghiatruong/er-c-engine/diff/b2/queue/party-type2-mono-padding.md`.

## G6 — Psychic Terrain does not block priority moves in the sim (TS)

**Lines (12).** `f4_t1` and `f4_t1_terrain`, slot 3 only: playerHp, foeHp, playerDmg, foeDmg, statStages,
playerPpSpent.

**C.** The pre-state is Psychic Terrain (`field.statuses = 512 = STATUS_FIELD_PSYCHIC_TERRAIN`,
`include/constants/battle.h:369`; `terrainTimer 8`), set by Mewtwo's Psychic Surge. The player's slot-3 move is
Aqua Jet (+1 priority). `CANCELLER_PSYCHIC_TERRAIN` (`src/battle_util.c:3542-3551`) cancels a priority move
from the opposing side against a grounded target: `BattleScript_MoveUsedPsychicTerrainPrevents`, no PP is
deducted. The C records `playerPpSpent = 0`, `foeDmg = 0` (Aqua Jet did nothing), and the player takes the
foe's attack.

**TS.** `attackCanceller.ts` has no implementation of the case: the header says
`CANCELLER_PSYCHIC_TERRAIN Unreachable -- field.statuses' PSYCHIC_TERRAIN bit has no writer`
(`attackCanceller.ts:83-84`) and the ladder simply skips it (`:676`). The bridge applies the C's
`field.statuses` verbatim, so the bit *is* set, but the canceller does not read it. The TS's Aqua Jet hits
(218–285), spends 1 PP, and in ~30% of runs KOs the foe before Psystrike; `playerDmg` drops from the C's
130–211 to 0–211.

**Fix brief.** `/home/nghiatruong/er-c-engine/diff/b2/queue/psychic-terrain-priority.md`.

## G7 — opponent replacement through `GetBestMonDmg` (UNRESOLVED)

**Lines (5).** `f4_t5_weather` s0 foeHp/statStages/foeSpeciesAfter; `f5_t7_stat_stage` s1 foeHp/foeSpeciesAfter.

**Evidence.** Both engines reach the damage fallback (`GetBestMonDmg`) because the offensive pass selects no
candidate, then choose different species: `f4_t5` C `SPECIES_KARTANA_FALLEN` (slot 4) 200/200 vs TS
`SPECIES_METAGROSS` (slot 5) 200/200; `f5_t7` C `SPECIES_CHIEN_PAO` (slot 4) vs TS `SPECIES_KYUREM_WHITE`
(slot 1). Recomputed TS per-candidate `aiCalcPartyMonDamage` for `f4_t5` gives Kartana 275 / Metagross 334, so
the TS's `GetBestMonDmg` legitimately picks Metagross under its own estimates; the C's estimate must order
them the other way (Kartana first). The C's per-candidate damage values are not exposed by any harness dump,
and a breakpoint on `GetBestMonDmg` was not attempted (the harness has no gdb hook). **Unknown:** which input
(bench stats/item/ability, or the AI damage scenario for a bench mon) makes the C rank Kartana above
Metagross. `f5_t7`'s TS pick of Kyurem White may instead be the offensive pass, not the damage fallback,
which would be a different sub-cause; it was not isolated.

## G8 — AI move choice, Giratina Origin (UNRESOLVED)

**Lines (4).** `f1_t2_status` s0–s3 foeMove: C `OMINOUS_WIND` 51 / `SHADOW_BALL` 49, TS `SHADOW_BALL` 100.

**Evidence.** The two moves are tied in the C (the 51/49 split is the `Random() % numOfBestMoves` tie-break,
`battle_ai_main.c:320-338`), while the TS scores them strictly: `[102,102,102,103]`, Shadow Ball 103. All other
features pass. The 1-point gap is introduced somewhere in the flag pipeline (`BIT 8`/AI_FLAG_HP_AWARE gives
Shadow Ball +1, Ominous Wind 0), but no C per-scorer output exists to compare against; the post-turn
`AI_ThinkingStruct.score` dump is not a reliable oracle here (it is overwritten by later scoring passes and
does not always agree with the move actually chosen). **Unknown:** which scorer's 1 point differs.

## G9 — AI move choice, Necrozma Dawn Wings (UNRESOLVED)

**Lines (21).** `f1_t8_ai_switch` s0–s3 foeMove/playerHp/playerDmg/playerKo/playerSpeciesAfter, plus s3
statStages.

**Evidence.** C `PRISMATIC_LASER` 400/400; TS `MOONGEIST_BEAM` 400/400. TS scores `[103,97,97,97]`
(Moongeist Beam slot 0, Prismatic Laser slot 1 97). The TS's AI damage estimates are `Moongeist 290`,
`Prismatic 170`; that ordering is explained by the defender Kaiosea's Multiscale halving Prismatic while
Moongeist's `ignoresAbility` flag (`moves.json`) bypasses it. The C's AI must nevertheless prefer Prismatic
(the two moves are 120/140 BP). The C's per-move scores are not observable. The whole turn then differs
(Prismatic is a recharge move and hits harder: C playerDmg 109–227 vs TS 212–259; the player faints in the
TS runs). **Unknown:** which C scorer ranks Prismatic Laser above Moongeist Beam.

## G10 — AI move choice, Kyurem White (UNRESOLVED)

**Lines (10).** `f2_t5_late_game` s0–s3 foeMove; s3 playerHp/playerDmg/playerKo/foeHp/foeDmg/playerSpeciesAfter.

**Evidence.** C `DRAGON_PULSE` 200/200; TS `BLIZZARD` 200/200. TS scores `[104,86,101,96]` (Blizzard 104,
Dragon Pulse 101) and its AI damage estimates are Blizzard 418 / Dragon Pulse 684 — so the damage term does
*not* explain the TS pick (the scoring pass does). The C picks Dragon Pulse every run. **Unknown:** which
scorer's few-point difference orders them.

## G11 — AI move choice, Lapras Mega Blizzard / Sparkling Aria (UNRESOLVED)

**Lines (38).**
- `f5_t11_late_game` (13): s0 playerHp/playerDmg/foeMove; s1 playerHp/playerDmg/foeMove;
  s2 playerHp/foeHp/playerDmg/foeDmg/foeMove/playerStatus1; s3 foeMove.
- `f5_t12_hazard` (15): s0 playerHp/playerDmg/foeMove/playerStatus1;
  s1 playerHp/playerDmg/foeMove/playerStatus1;
  s2 playerHp/foeHp/playerDmg/foeDmg/foeMove/playerStatus1; s3 foeMove.
- `f5_t15_lock` (10): s0 playerHp/foeHp/playerDmg/foeDmg/foeKo/foeMove/foeStatus1/foeSpeciesAfter/
  playerPpSpent/foePpSpent.

**Evidence.** C `BLIZZARD` 200/200 (every slot, every state); TS `SPARKLING_ARIA` 200/200 (except
`f5_t15_lock`, where the TS's scores are `[80,80,80,81]` and Sparkling Aria wins by 1). The TS's scores:
`f5_t11` `[100,98,98,101]`, `f5_t12` same shape, `f5_t15` `[80,80,80,81]` (AI_CheckBadMove subtracts a flat 20
from all four moves in that state, then HP_AWARE adds 1 to Sparkling Aria). Blizzard and Sparkling Aria are
1–3 points apart in the TS; the C consistently orders Blizzard first. Because the moves differ, the C also
applies frostbite (`playerStatus1 FROSTBITE` 33–36/200) where the TS does not, deals more/less damage, and the
PP-spent/species rows follow. **Unknown:** which scorer's 1–3 point difference differs from the C.

## G12 — fainting does not reset the battler's stat stages in the sim (TS)

**Lines (4).** `f2_t7_stat_stage` s0–s3 `statStages`: C `p[4:-1,5:-1] f[-]` (187–191/200) vs TS `p[-] f[-]`.

**C.** The pre-state's active Mr Mime has SpDef/Accuracy stage 7 and 24 HP. The foe KOs it. `FaintClearSetData`
starts with `for (i = 0; i < NUM_BATTLE_STATS; i++) gBattleMons[gActiveBattler].statStages[i] =
DEFAULT_STAT_STAGE;` (`src/battle_main.c:2948-2951`), so the fainted battler's stages read 6/6 at the
between-turns snapshot (the replacement has not entered yet).

**TS.** `applyDamage`'s faint block (`turn.ts:1697-1712`) pushes the battler, clears cross-links, increments
`faintedCount`, sets `retaliateTimer` and calls `clearBattlerLastTakenMove`, but never resets `statStages` (nor
the rest of `FaintClearSetData`: `status2`, `statuses3/4`, volatiles, last-move fields). The TS post state
keeps `... 7,7`. Both engines KO the Mr Mime in 92–96% of runs, so this is not a KO-rate artefact — it is the
missing faint clear.

**Fix brief.** `/home/nghiatruong/er-c-engine/diff/b2/queue/faint-stat-stage-reset.md`.

## G13 — Neutralizing Gas is not applied to a battler's own ability slots in the damage step (TS)

**Lines (2).** `f5_t13_status` s2 foeHp/foeDmg: C `53.8` mean (23–76) vs TS `34.0` (23–37).

**C.** The player Weezing has `ABILITY_NEUTRALIZING_GAS` and the field timer is active
(`field.timers.neutralizingGas = 1`). Under the gas, the foe Lapras Mega's innate `ICE_SCALES`
(`onDefensiveMultiplier { if (IS_MOVE_SPECIAL(move)) MUL(.5); }`, `abilities.cc:3342-3348`) is suppressed
through `IsSuppressed` (`battle_util.c:9255-9261`), so Fire Blast does full damage. The C's distribution's
upper half (39–76) is that full damage plus crits; the lower tail is the runs where the gas holder is
replaced mid-turn.

**TS.** `isSimAbilitySuppressed` (`statBuffs.ts:147-160`) implements the gas check, but the damage resolver
passes raw slots: `buildBattlerBattleState` sets `abilitySlots: mon.abilities` (`bridge.ts:600`), and
`damageResolver.ts` only blanks the *defender's partner* slots (`suppressSlotsForAlly`, `:74-95`). The
defender's own suppressed `ICE_SCALES` therefore still halves Fire Blast in the engine, giving the TS's
halved 23–37 range.

**Fix brief.** `/home/nghiatruong/er-c-engine/diff/b2/queue/neutralizing-gas-damage.md`.

## G14 — toxic turn counter and toxic damage (UNRESOLVED)

**Lines (5).** `f5_t19_weather` s0 playerHp/foeHp/playerDmg/foeDmg/foeStatus1.

**Evidence.** The pre-state foe's `status1 = 0x180` (toxic counter 1). After the turn: C `0x380` (counter 3) in
91/100 at slot 0 and `0x280` (2) otherwise; TS `0x280` (2) 400/400. So in the C the counter increments twice in
a turn when the player uses Seismic Toss (slot 0), and once otherwise; the TS always increments once. The
counter difference also explains part of the C's larger foeDmg/foeHp (extra toxic damage). The *player*-side
rows are the opposite direction (C playerDmg 131 vs TS 197), so they are not explained by the counter.
Checked: the TS's `runBadPoison` (`endTurn.ts:560-598`) increments-then-reads exactly as
`battle_util.c:2532-2540`; no extra end-turn pass is obvious. **Unknown:** why the C increments twice on the
Seismic Toss branch, and what makes the C's incoming Blue Flare damage lower.

## G15 — HARNESS: consecutive-seed RNG lattice (HARNESS, fixed)

**Lines (2).** `f1_t3_faint_replacement` s2 playerHp/playerDmg: C post-HP takes only
`{64, 73, 75, 84}`-ish values over 200 runs (damage 145/154–156/165) while the TS is uniform 141–169.

**Cause.** `diffturn_c.py` reseeds `gRngValue` and then burns a fixed number of frames before the damage roll;
the count depends on which move slot the player selects (menu navigation). Seeds were consecutive
(`seedbase + i`), so after that fixed number of LCG steps the upper 16 bits — what `Random()` returns — move
too little between seeds and the damage percentile lands on a handful of values. Only slot 2's frame offset
produced the visible lattice. The TS's own generator samples uniformly, so the two distributions differ even
though the mechanic is identical. Confirm seeds (a different base) reproduced the same clusters.

**Fix.** Added `SEEDSTRIDE` (default 1 = historical) to `tools/c-engine/diffturn_c.py` and
`tools/c-engine/ts/diffturn.test.ts` (`seed_for`, `SEEDBASE + i * SEEDSTRIDE`). Before: `f1_t3` slot 2 sweep
C 145/154–156/165 vs TS uniform (2 confirmed lines); after a stride-104729 rerun of both engines and
`diffturn_compare.py`: `SUMMARY features=15 pass=15 diverge=0 slots=[2]`.

## G16 — HARNESS: locked two-turn move reported as `foeMove NONE` (HARNESS, fixed)

**Lines (8).** `f3_t11_lock` s0–s3 `first` and `foeMove`: C `first` {0 or none}, `foeMove NONE` 200/200; TS
`first 1`, `foeMove MOVE_FREEZE_SHOCK` 200/200.

**Cause.** The foe is mid-Freeze-Shock: the pre-state's `glob.lockedMoves[1] = MOVE_FREEZE_SHOCK`. The C
executes the locked move without ever writing `gChosenMoveByBattler`, so `diffturn_c.py`'s `foeMove` (read from
`gChosenMoveByBattler`) was `NONE`, and its `first` (the first `(battler, move)` matching a chosen move) missed
the foe's action. Both engines' post snapshots have `lastMove/lastResultingMove = MOVE_FREEZE_SHOCK`, so the
mechanic agrees; only the measurement was wrong.

**Fix.** `diffturn_c.py` now reads `gLockedMoves[0..1]` after `loadfile`, counts a locked move as a turn action
(`turn_move_is_tracked`) and falls back to the locked foe move for `foeMove` (`foe_move_label`). Before: 8
confirmed lines, C `(first, foeMove)` = `{(None,'NONE'),(0,'NONE')}`; after, C = `{(1,'MOVE_FREEZE_SHOCK')}`
400/400 and `diffturn_compare.py` on a fresh N=100 run of the same state reports **0 DIVERGE lines** (was 8).
Test: `tools/c-engine/tests/test_diffturn_seed.py`.

---

## Whole-battle fight 4 (Steven): could a confirmed group explain the turn-count KS?

Fight 4 fails the whole-battle gate: C mean 8.24 turns (median 8) vs TS 9.62 (median 9), turn KS p=7.8e-9;
win rates are 0 on both sides and the foe-mons-remaining means differ (C 4.97 vs TS 3.96, i.e. the TS leaves
one more foe alive on average). The confirmed fight-4 groups are G5 (f4_t1, f4_t1_terrain, f4_t4_status
replacement), G6 (f4_t1/f4_t1_terrain Aqua Jet vs Psychic Terrain) and G7 (f4_t5_weather replacement).
None is shown to explain the longer TS battles:

- **G6** makes the TS deal *more* early damage (Aqua Jet connects instead of being cancelled), which shortens
  battles, not lengthens them. It also spends PP the C keeps, which in a random-move policy could stall a move
  later, but the effect is small and opposite to the observed direction.
- **G5** swaps the incoming foe: C `ZACIAN_CROWNED_SWORD` (262 HP) vs TS `KARTANA_FALLEN` (370 HP) /
  `METAGROSS` (243 HP). Kartana is 108 HP bulkier and could keep the foe alive longer in the runs where the
  TS picks it, but it picks Metagross in the *same* f4_t4 state (243 HP, slightly less bulky than Zacian), so
  the direction is state-dependent.
- **G7** swaps `KARTANA_FALLEN` (370) for `METAGROSS` (243) at f4_t5, i.e. again state-dependent.

So the confirmed fight-4 groups contain a plausible partial contributor (the TS occasionally keeps a much
bulkier replacement — Kartana 370 — alive), but nothing in the measured per-turn features demonstrates the
turn-count gap. The whole-battle comparison does not record the replacement sequence, so this link is **not
established**. It remains open; a follow-up that logs the foe's replacement species per turn on both engines
would settle it.
