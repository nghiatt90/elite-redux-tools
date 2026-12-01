# Turn-1 C-vs-TS bridge classification (Vikunja 507 / A2, revised for A2b)

Snapshots: `/home/nghiatruong/er-c-engine/diff/states/f0_t1.json` ... `f5_t1.json` (C seed 7000).
TS side: `createSession(buildFightSetup(...))` for the same fight, exactly `bridge.test.ts` `freshTsState`.
Fight index: 0 Sidney, 1 Phoebe, 2 Glacia (attack), 3 Drake, 4 Steven, 5 Glacia (stall).

Legend: **B** bridge bug (fixed in `bridge.ts`), **R** representation (normalised in `bridge.ts`),
**S** seed-dependent (left; listed for A3), **F** fixture/input difference (left; for the lead),
**D** real deterministic TS divergence (left; for the lead).

Diff entries at the A2 classification: **187** (32/29/34/31/30/31 for f0..f5); after the A2 B/R
fixes: **99** (17/16/19/15/14/18). After A2b (undo the mono-type and null/`false` converters, compare
the optional fields at diff time instead): **102** (18/16/19/15/15/19). The per-fight tables below
list the entries that remain after every bridge fix; each is S, F or D. The three re-appearing
`mon.types[1]` rows are real deterministic divergences (D), not representation.

## f0 - Sidney (18 remaining entries)

| # | path | C value | TS value | class | reason |
|---|------|---------|----------|-------|--------|
| 1 | `battlers[0].mon.hp` | `190` | `194` | S | Pre-turn MOVE_SCRATCH by battler 1 (Alakazam) landed before turn 1; damage roll differs. Seed-dependent. |
| 2 | `battlers[0].mon.hiddenPowerType` | `"ICE"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. No HP-typed move in these teams. |
| 3 | `battlers[0].takenDmg` | `37` | `33` | S | Pre-turn MOVE_SCRATCH by battler 1 (Alakazam) landed before turn 1; damage roll differs. Seed-dependent. |
| 4 | `battlers[1].mon.types[1]` | `"DARK"` | `"MYSTERY"` | D | C battle start repeats type1 in type2 for a mono species (Cmd_switchindataupdate copies `gBaseStats[].type2`; battle_script_commands.c:5017-5021); TS battle start fills slot 1 with MYSTERY (buildParty.ts:41-49), but the TS writes the duplicate spelling itself on SET_BATTLER_TYPE paths (moveEffects.ts:2583, moveEnd.ts:2341). The bridge must not normalise it. |
| 5 | `sides[0].party[0].hp` | `190` | `194` | S | Pre-turn MOVE_SCRATCH by battler 1 (Alakazam) landed before turn 1; damage roll differs. Seed-dependent. |
| 6 | `sides[0].party[0].hiddenPowerType` | `"ICE"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. No HP-typed move in these teams. |
| 7 | `sides[0].party[1].hiddenPowerType` | `"ICE"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. No HP-typed move in these teams. |
| 8 | `sides[0].party[1].gender` | `"FEMALE"` | `"MALE"` | F | C uses GetGenderFromSpeciesAndPersonality on the packed personality (pokemon.c:1297-1309; snap.py:69-77); TS resolveGender uses only the species ratio and defaults mixed-ratio species to MALE (buildParty.ts:34-39). No Attract/Rivalry; the only Cute Charm mon (f5 Blissey) is fixed-female and agrees. |
| 9 | `sides[0].party[2].hiddenPowerType` | `"GHOST"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. No HP-typed move in these teams. |
| 10 | `sides[0].party[3].hiddenPowerType` | `"ROCK"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. No HP-typed move in these teams. |
| 11 | `sides[0].party[4].hiddenPowerType` | `"FLYING"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. No HP-typed move in these teams. |
| 12 | `sides[0].party[4].gender` | `"FEMALE"` | `"MALE"` | F | C uses GetGenderFromSpeciesAndPersonality on the packed personality (pokemon.c:1297-1309; snap.py:69-77); TS resolveGender uses only the species ratio and defaults mixed-ratio species to MALE (buildParty.ts:34-39). No Attract/Rivalry; the only Cute Charm mon (f5 Blissey) is fixed-female and agrees. |
| 13 | `sides[0].party[5].hiddenPowerType` | `"GROUND"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. No HP-typed move in these teams. |
| 14 | `battleHistory.moveHistory[1][1]` | `"MOVE_SCRATCH"` | `null` | D | C records every move in BattleHistory.moveHistory (battle_ai_util.c:483-487); no TS code writes battleHistory.moveHistory -- only create.ts:362-363 initialises the ring, and a grep for the field finds no other writer -- so the TS ring stays null. A missing writer, not a seed artefact. |
| 15 | `battleHistory.moveHistoryIndex[1]` | `1` | `0` | D | C records every move in BattleHistory.moveHistory and advances moveHistoryIndex (battle_ai_util.c:483-487); no TS code writes either field -- only create.ts:362-363 initialises them -- so the index stays 0. A missing writer, not a seed artefact. |
| 16 | `battleTypeFlags` | `12` | `8` | D | C ORs BATTLE_TYPE_IS_MASTER (1<<2) into a non-link trainer battle (battle_main.c:788; battle.h:50); TS battleTypeFlagsFor returns BATTLE_TYPE_TRAINER only (battleFormat.ts:73-81). |
| 17 | `mega.triggerSpriteId` | `255` | `0` | D | C sets mega.triggerSpriteId = 0xFF while no mega-trigger sprite exists (battle_controller_player.c:4408; battle_interface.c:1199); TS createMegaEvolutionState sets 0 and never updates it (create.ts:555). |
| 18 | `battleEventsDone` | `false` | `true` | D | C HandleBattleEvents resets battleEventDone to BATTLE_EVENTS_NOT_DONE on exit (battle_main.c:5890-5897), so it is 0 at the between-turns point; TS runBattleEvents leaves it true (battleEvents.ts:699-703) and createSession runs it at battle start (session.ts:588-595). |

## f1 - Phoebe (16 remaining entries)

| # | path | C value | TS value | class | reason |
|---|------|---------|----------|-------|--------|
| 1 | `battlers[0].mon.hiddenPowerType` | `"ICE"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. No HP-typed move in these teams. |
| 2 | `battlers[0].illusion.set` | `true` | `false` | D | C GetIllusionMonPtr lazily calls SetIllusionMon, which sets illusion.set = 1 for every battler it is asked about (battle_util.c:8283-8304), and the C pre-turn sequence asks about both leads; TS sets it only inside the switch-in ability path (switchInAbility.ts:1119), which did not run for these leads. |
| 3 | `battlers[1].illusion.set` | `true` | `false` | D | Same as above. |
| 4 | `sides[0].party[0].hiddenPowerType` | `"ICE"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. No HP-typed move in these teams. |
| 5 | `sides[0].party[1].hiddenPowerType` | `"ICE"` | `null` | F | Same as above. |
| 6 | `sides[0].party[1].gender` | `"FEMALE"` | `"MALE"` | F | C uses GetGenderFromSpeciesAndPersonality on the packed personality (pokemon.c:1297-1309; snap.py:69-77); TS resolveGender uses only the species ratio and defaults mixed-ratio species to MALE (buildParty.ts:34-39). No Attract/Rivalry; the only Cute Charm mon (f5 Blissey) is fixed-female and agrees. |
| 7 | `sides[0].party[2].hiddenPowerType` | `"GHOST"` | `null` | F | Same-hpType reason as #4. |
| 8 | `sides[0].party[3].hiddenPowerType` | `"ROCK"` | `null` | F | Same-hpType reason as #4. |
| 9 | `sides[0].party[4].hiddenPowerType` | `"FLYING"` | `null` | F | Same-hpType reason as #4. |
| 10 | `sides[0].party[4].gender` | `"FEMALE"` | `"MALE"` | F | Same-gender reason as #6. |
| 11 | `sides[0].party[5].hiddenPowerType` | `"GROUND"` | `null` | F | Same-hpType reason as #4. |
| 12 | `sides[1].party[4].gender` | `"FEMALE"` | `"MALE"` | F | Same-gender reason as #6. |
| 13 | `sides[1].party[5].gender` | `"FEMALE"` | `"MALE"` | F | Same-gender reason as #6. |
| 14 | `battleTypeFlags` | `12` | `8` | D | C ORs BATTLE_TYPE_IS_MASTER (1<<2) into a non-link trainer battle (battle_main.c:788; battle.h:50); TS battleTypeFlagsFor returns BATTLE_TYPE_TRAINER only (battleFormat.ts:73-81). |
| 15 | `mega.triggerSpriteId` | `255` | `0` | D | C sets mega.triggerSpriteId = 0xFF while no mega-trigger sprite exists (battle_controller_player.c:4408; battle_interface.c:1199); TS createMegaEvolutionState sets 0 and never updates it (create.ts:555). |
| 16 | `battleEventsDone` | `false` | `true` | D | C HandleBattleEvents resets battleEventDone to BATTLE_EVENTS_NOT_DONE on exit (battle_main.c:5890-5897), so it is 0 at the between-turns point; TS runBattleEvents leaves it true (battleEvents.ts:699-703) and createSession runs it at battle start (session.ts:588-595). |

## f2 - Glacia (attack) (19 remaining entries)

| # | path | C value | TS value | class | reason |
|---|------|---------|----------|-------|--------|
| 1 | `battlers[0].mon.hiddenPowerType` | `"ICE"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. No HP-typed move in these teams. |
| 2 | `battlers[0].illusion.set` | `true` | `false` | D | C GetIllusionMonPtr lazily calls SetIllusionMon, which sets illusion.set = 1 for every battler it is asked about (battle_util.c:8283-8304), and the C pre-turn sequence asks about both leads; TS sets it only inside the switch-in ability path (switchInAbility.ts:1119), which did not run for these leads. |
| 3 | `battlers[1].mon.gender` | `"FEMALE"` | `"MALE"` | F | C uses GetGenderFromSpeciesAndPersonality on the packed personality (pokemon.c:1297-1309; snap.py:69-77); TS resolveGender uses only the species ratio and defaults mixed-ratio species to MALE (buildParty.ts:34-39). No Attract/Rivalry. |
| 4 | `battlers[1].illusion.set` | `true` | `false` | D | Same as #2. |
| 5 | `sides[0].party[0].hiddenPowerType` | `"ICE"` | `null` | F | Same-hpType reason as #1. |
| 6 | `sides[0].party[1].hiddenPowerType` | `"ICE"` | `null` | F | Same-hpType reason as #1. |
| 7 | `sides[0].party[1].gender` | `"FEMALE"` | `"MALE"` | F | Same-gender reason as #3. |
| 8 | `sides[0].party[2].hiddenPowerType` | `"GHOST"` | `null` | F | Same-hpType reason as #1. |
| 9 | `sides[0].party[3].hiddenPowerType` | `"PSYCHIC"` | `null` | F | Same-hpType reason as #1. |
| 10 | `sides[0].party[4].hiddenPowerType` | `"FLYING"` | `null` | F | Same-hpType reason as #1. |
| 11 | `sides[0].party[4].gender` | `"FEMALE"` | `"MALE"` | F | Same-gender reason as #3. |
| 12 | `sides[0].party[5].hiddenPowerType` | `"GROUND"` | `null` | F | Same-hpType reason as #1. |
| 13 | `sides[0].party[5].gender` | `"FEMALE"` | `"MALE"` | F | Same-gender reason as #3. |
| 14 | `sides[1].party[0].gender` | `"FEMALE"` | `"MALE"` | F | Same-gender reason as #3. |
| 15 | `sides[1].party[2].gender` | `"FEMALE"` | `"MALE"` | F | Same-gender reason as #3. |
| 16 | `sides[1].party[3].gender` | `"FEMALE"` | `"MALE"` | F | Same-gender reason as #3. |
| 17 | `battleTypeFlags` | `12` | `8` | D | C ORs BATTLE_TYPE_IS_MASTER (1<<2) into a non-link trainer battle (battle_main.c:788; battle.h:50); TS battleTypeFlagsFor returns BATTLE_TYPE_TRAINER only (battleFormat.ts:73-81). |
| 18 | `mega.triggerSpriteId` | `255` | `0` | D | C sets mega.triggerSpriteId = 0xFF while no mega-trigger sprite exists (battle_controller_player.c:4408; battle_interface.c:1199); TS createMegaEvolutionState sets 0 and never updates it (create.ts:555). |
| 19 | `battleEventsDone` | `false` | `true` | D | C HandleBattleEvents resets battleEventDone to BATTLE_EVENTS_NOT_DONE on exit (battle_main.c:5890-5897), so it is 0 at the between-turns point; TS runBattleEvents leaves it true (battleEvents.ts:699-703) and createSession runs it at battle start (session.ts:588-595). |

## f3 - Drake (15 remaining entries)

| # | path | C value | TS value | class | reason |
|---|------|---------|----------|-------|--------|
| 1 | `battlers[0].mon.hiddenPowerType` | `"ICE"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. No HP-typed move in these teams. |
| 2 | `battlers[0].illusion.set` | `true` | `false` | D | C GetIllusionMonPtr lazily calls SetIllusionMon, which sets illusion.set = 1 for every battler it is asked about (battle_util.c:8283-8304), and the C pre-turn sequence asks about both leads; TS sets it only inside the switch-in ability path (switchInAbility.ts:1119), which did not run for these leads. |
| 3 | `battlers[1].illusion.set` | `true` | `false` | D | Same as #2. |
| 4 | `sides[0].party[0].hiddenPowerType` | `"ICE"` | `null` | F | Same-hpType reason as #1. |
| 5 | `sides[0].party[1].hiddenPowerType` | `"ICE"` | `null` | F | Same-hpType reason as #1. |
| 6 | `sides[0].party[1].gender` | `"FEMALE"` | `"MALE"` | F | Gender reason: C GetGenderFromSpeciesAndPersonality on the packed personality (pokemon.c:1297-1309; snap.py:69-77); TS resolveGender uses only the species ratio and defaults mixed-ratio species to MALE (buildParty.ts:34-39). |
| 7 | `sides[0].party[2].hiddenPowerType` | `"GHOST"` | `null` | F | Same-hpType reason as #1. |
| 8 | `sides[0].party[3].hiddenPowerType` | `"PSYCHIC"` | `null` | F | Same-hpType reason as #1. |
| 9 | `sides[0].party[4].hiddenPowerType` | `"FLYING"` | `null` | F | Same-hpType reason as #1. |
| 10 | `sides[0].party[4].gender` | `"FEMALE"` | `"MALE"` | F | Same-gender reason as #6. |
| 11 | `sides[0].party[5].hiddenPowerType` | `"GROUND"` | `null` | F | Same-hpType reason as #1. |
| 12 | `sides[0].party[5].gender` | `"FEMALE"` | `"MALE"` | F | Same-gender reason as #6. |
| 13 | `battleTypeFlags` | `12` | `8` | D | C ORs BATTLE_TYPE_IS_MASTER (1<<2) into a non-link trainer battle (battle_main.c:788; battle.h:50); TS battleTypeFlagsFor returns BATTLE_TYPE_TRAINER only (battleFormat.ts:73-81). |
| 14 | `mega.triggerSpriteId` | `255` | `0` | D | C sets mega.triggerSpriteId = 0xFF while no mega-trigger sprite exists (battle_controller_player.c:4408; battle_interface.c:1199); TS createMegaEvolutionState sets 0 and never updates it (create.ts:555). |
| 15 | `battleEventsDone` | `false` | `true` | D | C HandleBattleEvents resets battleEventDone to BATTLE_EVENTS_NOT_DONE on exit (battle_main.c:5890-5897), so it is 0 at the between-turns point; TS runBattleEvents leaves it true (battleEvents.ts:699-703) and createSession runs it at battle start (session.ts:588-595). |

## f4 - Steven (15 remaining entries)

| # | path | C value | TS value | class | reason |
|---|------|---------|----------|-------|--------|
| 1 | `battlers[0].mon.hiddenPowerType` | `"ICE"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. No HP-typed move in these teams. |
| 2 | `battlers[0].illusion.set` | `true` | `false` | D | C GetIllusionMonPtr lazily calls SetIllusionMon, which sets illusion.set = 1 for every battler it is asked about (battle_util.c:8283-8304), and the C pre-turn sequence asks about both leads; TS sets it only inside the switch-in ability path (switchInAbility.ts:1119), which did not run for these leads. |
| 3 | `battlers[1].mon.types[1]` | `"PSYCHIC"` | `"MYSTERY"` | D | C battle start repeats type1 in type2 for a mono species (battle_script_commands.c:5017-5021); TS battle start fills slot 1 with MYSTERY (buildParty.ts:41-49), but the TS writes the duplicate spelling itself (moveEffects.ts:2583, moveEnd.ts:2341). Not normalised. |
| 4 | `battlers[1].illusion.set` | `true` | `false` | D | Same as #2. |
| 5 | `sides[0].party[0].hiddenPowerType` | `"ICE"` | `null` | F | Same-hpType reason as #1. |
| 6 | `sides[0].party[1].hiddenPowerType` | `"ICE"` | `null` | F | Same-hpType reason as #1. |
| 7 | `sides[0].party[1].gender` | `"FEMALE"` | `"MALE"` | F | Gender reason: C GetGenderFromSpeciesAndPersonality on the packed personality (pokemon.c:1297-1309; snap.py:69-77); TS resolveGender uses only the species ratio and defaults mixed-ratio species to MALE (buildParty.ts:34-39). |
| 8 | `sides[0].party[2].hiddenPowerType` | `"GHOST"` | `null` | F | Same-hpType reason as #1. |
| 9 | `sides[0].party[3].hiddenPowerType` | `"ROCK"` | `null` | F | Same-hpType reason as #1. |
| 10 | `sides[0].party[4].hiddenPowerType` | `"FLYING"` | `null` | F | Same-hpType reason as #1. |
| 11 | `sides[0].party[4].gender` | `"FEMALE"` | `"MALE"` | F | Same-gender reason as #7. |
| 12 | `sides[0].party[5].hiddenPowerType` | `"GROUND"` | `null` | F | Same-hpType reason as #1. |
| 13 | `battleTypeFlags` | `12` | `8` | D | C ORs BATTLE_TYPE_IS_MASTER (1<<2) into a non-link trainer battle (battle_main.c:788; battle.h:50); TS battleTypeFlagsFor returns BATTLE_TYPE_TRAINER only (battleFormat.ts:73-81). |
| 14 | `mega.triggerSpriteId` | `255` | `0` | D | C sets mega.triggerSpriteId = 0xFF while no mega-trigger sprite exists (battle_controller_player.c:4408; battle_interface.c:1199); TS createMegaEvolutionState sets 0 and never updates it (create.ts:555). |
| 15 | `battleEventsDone` | `false` | `true` | D | C HandleBattleEvents resets battleEventDone to BATTLE_EVENTS_NOT_DONE on exit (battle_main.c:5890-5897), so it is 0 at the between-turns point; TS runBattleEvents leaves it true (battleEvents.ts:699-703) and createSession runs it at battle start (session.ts:588-595). |

## f5 - Glacia (stall) (19 remaining entries)

| # | path | C value | TS value | class | reason |
|---|------|---------|----------|-------|--------|
| 1 | `battlers[0].mon.types[1]` | `"NORMAL"` | `"MYSTERY"` | D | C battle start repeats type1 in type2 for a mono species (battle_script_commands.c:5017-5021); TS battle start fills slot 1 with MYSTERY (buildParty.ts:41-49), but the TS writes the duplicate spelling itself (moveEffects.ts:2583, moveEnd.ts:2341). Not normalised. |
| 2 | `battlers[0].mon.hiddenPowerType` | `"ICE"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. No HP-typed move in these teams. |
| 3 | `battlers[0].illusion.set` | `true` | `false` | D | C GetIllusionMonPtr lazily calls SetIllusionMon, which sets illusion.set = 1 for every battler it is asked about (battle_util.c:8283-8304), and the C pre-turn sequence asks about both leads; TS sets it only inside the switch-in ability path (switchInAbility.ts:1119), which did not run for these leads. |
| 4 | `battlers[1].mon.gender` | `"FEMALE"` | `"MALE"` | F | C uses GetGenderFromSpeciesAndPersonality on the packed personality (pokemon.c:1297-1309; snap.py:69-77); TS resolveGender uses only the species ratio and defaults mixed-ratio species to MALE (buildParty.ts:34-39). No Attract/Rivalry; the only Cute Charm mon (this fight's Blissey) is fixed-female and agrees. |
| 5 | `battlers[1].illusion.set` | `true` | `false` | D | Same as #3. |
| 6 | `sides[0].party[0].hiddenPowerType` | `"ICE"` | `null` | F | Same-hpType reason as #2. |
| 7 | `sides[0].party[1].hiddenPowerType` | `"ICE"` | `null` | F | Same-hpType reason as #2. |
| 8 | `sides[0].party[1].gender` | `"FEMALE"` | `"MALE"` | F | Same-gender reason as #4. |
| 9 | `sides[0].party[2].hiddenPowerType` | `"GHOST"` | `null` | F | Same-hpType reason as #2. |
| 10 | `sides[0].party[3].hiddenPowerType` | `"ROCK"` | `null` | F | Same-hpType reason as #2. |
| 11 | `sides[0].party[4].hiddenPowerType` | `"FLYING"` | `null` | F | Same-hpType reason as #2. |
| 12 | `sides[0].party[4].gender` | `"FEMALE"` | `"MALE"` | F | Same-gender reason as #4. |
| 13 | `sides[0].party[5].hiddenPowerType` | `"GROUND"` | `null` | F | Same-hpType reason as #2. |
| 14 | `sides[1].party[0].gender` | `"FEMALE"` | `"MALE"` | F | Same-gender reason as #4. |
| 15 | `sides[1].party[2].gender` | `"FEMALE"` | `"MALE"` | F | Same-gender reason as #4. |
| 16 | `sides[1].party[3].gender` | `"FEMALE"` | `"MALE"` | F | Same-gender reason as #4. |
| 17 | `battleTypeFlags` | `12` | `8` | D | C ORs BATTLE_TYPE_IS_MASTER (1<<2) into a non-link trainer battle (battle_main.c:788; battle.h:50); TS battleTypeFlagsFor returns BATTLE_TYPE_TRAINER only (battleFormat.ts:73-81). |
| 18 | `mega.triggerSpriteId` | `255` | `0` | D | C sets mega.triggerSpriteId = 0xFF while no mega-trigger sprite exists (battle_controller_player.c:4408; battle_interface.c:1199); TS createMegaEvolutionState sets 0 and never updates it (create.ts:555). |
| 19 | `battleEventsDone` | `false` | `true` | D | C HandleBattleEvents resets battleEventDone to BATTLE_EVENTS_NOT_DONE on exit (battle_main.c:5890-5897), so it is 0 at the between-turns point; TS runBattleEvents leaves it true (battleEvents.ts:699-703) and createSession runs it at battle start (session.ts:588-595). |

## S items (for A3)

All in f0. Cause: a pre-turn MOVE_SCRATCH from battler 1 (Alakazam) resolved before turn 1 on both sides;
the damage roll differs (C 37 taken -> 190 HP, TS 33 -> 194 HP). Cannot be judged from one seed.
(The two `battleHistory` rows that used to sit here are now D: the missing writer is deterministic.)

- `battlers[0].mon.hp`: C `190` vs TS `194`
- `battlers[0].takenDmg`: C `37` vs TS `33`
- `sides[0].party[0].hp`: C `190` vs TS `194`

## F items (for the lead)

**f0 Sidney**
- `battlers[0].mon.hiddenPowerType` (SPECIES_SCYTHER_MEGA): C `"ICE"` vs TS `null` - hiddenPowerType
- `sides[0].party[0].hiddenPowerType` (SPECIES_SCYTHER_MEGA): C `"ICE"` vs TS `null` - hiddenPowerType
- `sides[0].party[1].hiddenPowerType` (SPECIES_KINGDRA_MEGA): C `"ICE"` vs TS `null` - hiddenPowerType
- `sides[0].party[1].gender` (SPECIES_KINGDRA_MEGA): C `"FEMALE"` vs TS `"MALE"` - gender
- `sides[0].party[2].hiddenPowerType` (SPECIES_KAIOSEA): C `"GHOST"` vs TS `null` - hiddenPowerType
- `sides[0].party[3].hiddenPowerType` (SPECIES_STARMIE_MEGA): C `"ROCK"` vs TS `null` - hiddenPowerType
- `sides[0].party[4].hiddenPowerType` (SPECIES_MR_MIME): C `"FLYING"` vs TS `null` - hiddenPowerType
- `sides[0].party[4].gender` (SPECIES_MR_MIME): C `"FEMALE"` vs TS `"MALE"` - gender
- `sides[0].party[5].hiddenPowerType` (SPECIES_SOPRANICE): C `"GROUND"` vs TS `null` - hiddenPowerType

**f1 Phoebe**
- `battlers[0].mon.hiddenPowerType` (SPECIES_KINGDRA_MEGA): C `"ICE"` vs TS `null` - hiddenPowerType
- `sides[0].party[0].hiddenPowerType` (SPECIES_KINGDRA_MEGA): C `"ICE"` vs TS `null` - hiddenPowerType
- `sides[0].party[1].hiddenPowerType` (SPECIES_KAIOSEA): C `"ICE"` vs TS `null` - hiddenPowerType
- `sides[0].party[1].gender` (SPECIES_KAIOSEA): C `"FEMALE"` vs TS `"MALE"` - gender
- `sides[0].party[2].hiddenPowerType` (SPECIES_STARMIE_MEGA): C `"GHOST"` vs TS `null` - hiddenPowerType
- `sides[0].party[3].hiddenPowerType` (SPECIES_MR_MIME): C `"ROCK"` vs TS `null` - hiddenPowerType
- `sides[0].party[4].hiddenPowerType` (SPECIES_SCYTHER_MEGA): C `"FLYING"` vs TS `null` - hiddenPowerType
- `sides[0].party[4].gender` (SPECIES_SCYTHER_MEGA): C `"FEMALE"` vs TS `"MALE"` - gender
- `sides[0].party[5].hiddenPowerType` (SPECIES_SOPRANICE): C `"GROUND"` vs TS `null` - hiddenPowerType
- `sides[1].party[4].gender` (SPECIES_HOUNDOOM_REDUX): C `"FEMALE"` vs TS `"MALE"` - gender
- `sides[1].party[5].gender` (SPECIES_GYARADEATH): C `"FEMALE"` vs TS `"MALE"` - gender

**f2 Glacia (attack)**
- `battlers[0].mon.hiddenPowerType` (SPECIES_SOPRANICE): C `"ICE"` vs TS `null` - hiddenPowerType
- `battlers[1].mon.gender` (SPECIES_LAPRAS): C `"FEMALE"` vs TS `"MALE"` - gender
- `sides[0].party[0].hiddenPowerType` (SPECIES_SOPRANICE): C `"ICE"` vs TS `null` - hiddenPowerType
- `sides[0].party[1].hiddenPowerType` (SPECIES_KINGDRA_MEGA): C `"ICE"` vs TS `null` - hiddenPowerType
- `sides[0].party[1].gender` (SPECIES_KINGDRA_MEGA): C `"FEMALE"` vs TS `"MALE"` - gender
- `sides[0].party[2].hiddenPowerType` (SPECIES_KAIOSEA): C `"GHOST"` vs TS `null` - hiddenPowerType
- `sides[0].party[3].hiddenPowerType` (SPECIES_STARMIE_MEGA): C `"PSYCHIC"` vs TS `null` - hiddenPowerType
- `sides[0].party[4].hiddenPowerType` (SPECIES_MR_MIME): C `"FLYING"` vs TS `null` - hiddenPowerType
- `sides[0].party[4].gender` (SPECIES_MR_MIME): C `"FEMALE"` vs TS `"MALE"` - gender
- `sides[0].party[5].hiddenPowerType` (SPECIES_SCYTHER_MEGA): C `"GROUND"` vs TS `null` - hiddenPowerType
- `sides[0].party[5].gender` (SPECIES_SCYTHER_MEGA): C `"FEMALE"` vs TS `"MALE"` - gender
- `sides[1].party[0].gender` (SPECIES_LAPRAS): C `"FEMALE"` vs TS `"MALE"` - gender
- `sides[1].party[2].gender` (SPECIES_DEWGONG): C `"FEMALE"` vs TS `"MALE"` - gender
- `sides[1].party[3].gender` (SPECIES_BEEDRILL_REDUX): C `"FEMALE"` vs TS `"MALE"` - gender

**f3 Drake**
- `battlers[0].mon.hiddenPowerType` (SPECIES_SOPRANICE): C `"ICE"` vs TS `null` - hiddenPowerType
- `sides[0].party[0].hiddenPowerType` (SPECIES_SOPRANICE): C `"ICE"` vs TS `null` - hiddenPowerType
- `sides[0].party[1].hiddenPowerType` (SPECIES_KINGDRA_MEGA): C `"ICE"` vs TS `null` - hiddenPowerType
- `sides[0].party[1].gender` (SPECIES_KINGDRA_MEGA): C `"FEMALE"` vs TS `"MALE"` - gender
- `sides[0].party[2].hiddenPowerType` (SPECIES_KAIOSEA): C `"GHOST"` vs TS `null` - hiddenPowerType
- `sides[0].party[3].hiddenPowerType` (SPECIES_STARMIE_MEGA): C `"PSYCHIC"` vs TS `null` - hiddenPowerType
- `sides[0].party[4].hiddenPowerType` (SPECIES_MR_MIME): C `"FLYING"` vs TS `null` - hiddenPowerType
- `sides[0].party[4].gender` (SPECIES_MR_MIME): C `"FEMALE"` vs TS `"MALE"` - gender
- `sides[0].party[5].hiddenPowerType` (SPECIES_SCYTHER_MEGA): C `"GROUND"` vs TS `null` - hiddenPowerType
- `sides[0].party[5].gender` (SPECIES_SCYTHER_MEGA): C `"FEMALE"` vs TS `"MALE"` - gender

**f4 Steven**
- `battlers[0].mon.hiddenPowerType` (SPECIES_STARMIE_MEGA): C `"ICE"` vs TS `null` - hiddenPowerType
- `sides[0].party[0].hiddenPowerType` (SPECIES_STARMIE_MEGA): C `"ICE"` vs TS `null` - hiddenPowerType
- `sides[0].party[1].hiddenPowerType` (SPECIES_KINGDRA_MEGA): C `"ICE"` vs TS `null` - hiddenPowerType
- `sides[0].party[1].gender` (SPECIES_KINGDRA_MEGA): C `"FEMALE"` vs TS `"MALE"` - gender
- `sides[0].party[2].hiddenPowerType` (SPECIES_KAIOSEA): C `"GHOST"` vs TS `null` - hiddenPowerType
- `sides[0].party[3].hiddenPowerType` (SPECIES_MR_MIME): C `"ROCK"` vs TS `null` - hiddenPowerType
- `sides[0].party[4].hiddenPowerType` (SPECIES_SCYTHER_MEGA): C `"FLYING"` vs TS `null` - hiddenPowerType
- `sides[0].party[4].gender` (SPECIES_SCYTHER_MEGA): C `"FEMALE"` vs TS `"MALE"` - gender
- `sides[0].party[5].hiddenPowerType` (SPECIES_SOPRANICE): C `"GROUND"` vs TS `null` - hiddenPowerType

**f5 Glacia (stall)**
- `battlers[0].mon.hiddenPowerType` (SPECIES_LICKILICKY): C `"ICE"` vs TS `null` - hiddenPowerType
- `battlers[1].mon.gender` (SPECIES_LAPRAS): C `"FEMALE"` vs TS `"MALE"` - gender
- `sides[0].party[0].hiddenPowerType` (SPECIES_LICKILICKY): C `"ICE"` vs TS `null` - hiddenPowerType
- `sides[0].party[1].hiddenPowerType` (SPECIES_WEEZING): C `"ICE"` vs TS `null` - hiddenPowerType
- `sides[0].party[1].gender` (SPECIES_WEEZING): C `"FEMALE"` vs TS `"MALE"` - gender
- `sides[0].party[2].hiddenPowerType` (SPECIES_RHYPERIOR): C `"GHOST"` vs TS `null` - hiddenPowerType
- `sides[0].party[3].hiddenPowerType` (SPECIES_BLISSEY): C `"ROCK"` vs TS `null` - hiddenPowerType
- `sides[0].party[4].hiddenPowerType` (SPECIES_TANGROWTH): C `"FLYING"` vs TS `null` - hiddenPowerType
- `sides[0].party[4].gender` (SPECIES_TANGROWTH): C `"FEMALE"` vs TS `"MALE"` - gender
- `sides[0].party[5].hiddenPowerType` (SPECIES_KANGASKHAN_MEGA): C `"GROUND"` vs TS `null` - hiddenPowerType
- `sides[1].party[0].gender` (SPECIES_LAPRAS): C `"FEMALE"` vs TS `"MALE"` - gender
- `sides[1].party[2].gender` (SPECIES_DEWGONG): C `"FEMALE"` vs TS `"MALE"` - gender
- `sides[1].party[3].gender` (SPECIES_BEEDRILL_REDUX): C `"FEMALE"` vs TS `"MALE"` - gender

Which side is right: for gender the C is faithful to the game (personality-derived); for hpType the
field is an independent RNG roll at BoxMon creation, so neither spelling is "wrong" - the TS fixture simply
does not carry it. Battle math: none of the player teams know Hidden Power / Secret Power / Techno Blast,
and none know Attract; the only Cute Charm holder (f5 Blissey) is fixed-female and its gender agrees.

## D items (for the lead)

- `battlers[*].mon.types[1]` (f0 battler 1 Dark, f4 battler 1 Psychic, f5 battler 0 Normal): C repeats type1 in type2 for a mono species (battle_script_commands.c:5017-5021); TS battle start writes MYSTERY (buildParty.ts:41-49). The TS does write the duplicate spelling itself elsewhere (moveEffects.ts:2583, :6318, :6487, moveEnd.ts:2341, :5504, onWeather.ts:226, endTurn.ts:1807), so the bridge applies the C triple verbatim.
- `battleHistory.moveHistory[*][*]` and `battleHistory.moveHistoryIndex[*]` (f0): C records every move and advances the ring (battle_ai_util.c:483-487); no TS code writes either field -- only `create.ts:362-363` initialises them -- so they stay null/0.
- `battleTypeFlags` (all fights): C `12` vs TS `8` - C ORs BATTLE_TYPE_IS_MASTER (1<<2) into a non-link trainer battle (battle_main.c:788; battle.h:50); TS battleTypeFlagsFor returns BATTLE_TYPE_TRAINER only (battleFormat.ts:73-81).
- `mega.triggerSpriteId` (all fights): C `255` vs TS `0` - C sets mega.triggerSpriteId = 0xFF while no mega-trigger sprite exists (battle_controller_player.c:4408; battle_interface.c:1199); TS createMegaEvolutionState sets 0 and never updates it (create.ts:555).
- `battleEventsDone` (all fights): C `false` vs TS `true` - C HandleBattleEvents resets battleEventDone to BATTLE_EVENTS_NOT_DONE on exit (battle_main.c:5890-5897), so it is 0 at the between-turns point; TS runBattleEvents leaves it true (battleEvents.ts:699-703) and createSession runs it at battle start (session.ts:588-595).
- `battlers[*].illusion.set` (f1-f5, both battlers): C `true` vs TS `false` - C GetIllusionMonPtr lazily calls SetIllusionMon, which sets illusion.set = 1 for every battler it is asked about (battle_util.c:8283-8304), and the C pre-turn sequence asks about both leads; TS sets it only inside the switch-in ability path (switchInAbility.ts:1119), which did not run for these leads.

## Bridge fixes and compare-time equivalences in `tools/c-engine/ts/bridge.ts`

| pattern | class | handling | test |
|---------|-------|----------|------|
| `battlers[*].lastHitByType` | R | contextual converter using `lastHitBy` (0xFF -> null) | `reads lastHitByType as null when gLastHitBy is BATTLER_NONE ...` |
| `battlers[*].illusion.partyId` | B | remap only when `illusion.on` | `does not remap a party-index sentinel ...` / `still remaps a meaningful illusion.partyId` |
| `field.wishPartyId[*]` | B | remap only when `wishCounter != 0` | `does not remap a party-index sentinel ...` |
| `mega.*` species ids | B | resolve raw u16 via optional `speciesNames` map | `resolves raw numeric mega species ids ...` |
| `battlers[*].mon.types[*]` | D | element-wise identity (A2b reverted the mono-collapse) | `applies the C mono-species duplicate type verbatim, not as MYSTERY (D)` |
| `battlers[*].roostTypes[*]` | R | whole-array `roostTypesToTs` (all-zero -> absent) - kept, see below | `keeps the neutral roostTypes field absent instead of [undefined, undefined] (R)` |
| `battlers[*].usedHeldItem`, `changedItem` | compare-time | converter identity (apply writes C `null`); `diffSnapshot` treats `undefined` and `null` as equal via `EQUIVALENT_SPELLINGS` | `applies the C null/false item fields verbatim and forgives the absent TS spelling` |
| `battlers[*].ateBerry` | compare-time | `asBool` (apply writes C `false`); diff treats `undefined` and `false` as equal | same |

`EQUIVALENT_SPELLINGS` (next to `UNMAPPED_TS`) is the one table of loose comparisons; no other path gets
one. It exists because the TS produces the C spelling itself on other paths, so a converter would rewrite
a value the sim writes: `usedHeldItem = null` (endTurn.ts:1304, moveEnd.ts:6375, moveEffects.ts:4039,
:11230), `changedItem = null` (moveEnd.ts:8023, moveEffects.ts:9483), `ateBerry = true`
(moveEffects.ts:9193). Applying the C `null`/`false` verbatim and forgiving only the fresh-state absent
spelling keeps mid-battle snapshots from inventing diffs.

`roostTypes` keeps the A2 whole-array converter, not compare-time equality. Its only TS writers are the
Roost effect's three branches (moveEffects.ts:2582, :2585, :2588) and every one of them writes a real
pre-Roost pair containing FLYING; no TS writer produces the neutral pair. Its only reader is ENDTURN_ROOST
(endTurn.ts:2292), which spells the neutral state as absent via `?? ['NORMAL', 'NORMAL']`. So the C
all-zero triple and the absent TS field are the only equivalent spellings, and no other spelling needs
forgiving.

The `speciesNames` map is the only API addition: an optional `Map<number, string>` accepted by
`buildConverters` / `applySnapshot` / `diffSnapshot`, built in the test from `loadSimData().speciesById`
(`speciesNum` -> `id`). Without it a non-zero id is passed through unchanged (the previous behaviour).
