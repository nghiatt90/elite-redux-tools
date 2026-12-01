# Turn-1 C-vs-TS bridge classification (Vikunja 507 / A2)

Snapshots: `/home/nghiatruong/er-c-engine/diff/states/f0_t1.json` ... `f5_t1.json` (C seed 7000).
TS side: `createSession(buildFightSetup(...))` for the same fight, exactly `bridge.test.ts` `freshTsState`.
Fight index: 0 Sidney, 1 Phoebe, 2 Glacia (attack), 3 Drake, 4 Steven, 5 Glacia (stall).

Legend: **B** bridge bug (fixed in `bridge.ts`), **R** representation (normalised in `bridge.ts`),
**S** seed-dependent (left; listed for A3), **F** fixture/input difference (left; for the lead),
**D** real deterministic TS divergence (left; for the lead).

Diff entries before fixes: **187** (32/29/34/31/30/31 for f0..f5); after B/R fixes: **99** (17 / 16 / 19 / 15 / 14 / 18). Every remaining entry is S, F or D.

## f0 - Sidney (32 initial entries)

| # | path | C value | TS value | class | reason |
|---|------|---------|----------|-------|--------|
| 1 | `battlers[0].mon.hp` | `190` | `194` | S | Pre-turn MOVE_SCRATCH by battler 1 (Alakazam) landed before turn 1; damage roll differs. C event: battleHistory.moveHistory[1][1] = MOVE_SCRATCH, lastHitBy[0] = 1, takenDmg[0] = 37. Seed-dependent. |
| 2 | `battlers[0].mon.hiddenPowerType` | `"ICE"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. Opponent side matches (trainers.json TYPE_NORMAL; buildParty.ts:138). No HP-typed move in these teams. |
| 3 | `battlers[0].takenDmg` | `37` | `33` | S | Pre-turn MOVE_SCRATCH by battler 1 (Alakazam) landed before turn 1; damage roll differs. C event: battleHistory.moveHistory[1][1] = MOVE_SCRATCH, lastHitBy[0] = 1, takenDmg[0] = 37. Seed-dependent. |
| 4 | `battlers[0].usedHeldItem` | `null` | `(absent)` | R | TS optional field absent means ITEM_NONE (state.ts:395-401; aiCheckViability.ts:1212-1215); C null. Fixed with nullToUndefined. |
| 5 | `battlers[0].ateBerry` | `false` | `(absent)` | R | TS optional flag absent means "has not eaten"; the only writer sets true (state.ts:402-408; moveEffects.ts:9193); C false. Fixed with falseToUndefined. |
| 6 | `battlers[0].changedItem` | `null` | `(absent)` | R | TS optional field absent means ITEM_NONE (state.ts:409-413; endTurn.ts:1049); C null. Fixed with nullToUndefined. |
| 7 | `battlers[0].roostTypes[0]` | `"NORMAL"` | `(absent)` | R | C AllocZeroed [0,0] is the never-Roosted state; ENDTURN_ROOST reads absent as ['NORMAL','NORMAL'] (state.ts:421-425; endTurn.ts:2292). Fixed by converting the whole array to absent. |
| 8 | `battlers[0].roostTypes[1]` | `"NORMAL"` | `(absent)` | R | C AllocZeroed [0,0] is the never-Roosted state; ENDTURN_ROOST reads absent as ['NORMAL','NORMAL'] (state.ts:421-425; endTurn.ts:2292). Fixed by converting the whole array to absent. |
| 9 | `battlers[0].illusion.partyId` | `0` | `1` | B | Bridge reorder remapped ClearIllusionMon's zero (battle_util.c:8294); partyId is only meaningful when illusion.on is set (battle_util.c:8316-8319). Fixed: remap only when on. |
| 10 | `battlers[1].mon.types[1]` | `"DARK"` | `"MYSTERY"` | R | snap.py emits the C battle mon types verbatim (snap.py:155); for a mono species the C copies gBaseStats.type2 == type1 (battle_script_commands.c:5017-5021), while TS resolveTypes lists the species once and fills slot 1 with MYSTERY (buildParty.ts:41-49). Fixed by typesToTs. |
| 11 | `battlers[1].lastHitByType` | `"NORMAL"` | `null` | R | C 0 is TYPE_NORMAL and also what a zeroed field holds; gLastHitBy is BATTLER_NONE (0xFF) while no hit has landed (constants.ts:96, create.ts:394). Fixed by a contextual converter using lastHitBy. |
| 12 | `battlers[1].usedHeldItem` | `null` | `(absent)` | R | TS optional field absent means ITEM_NONE (state.ts:395-401; aiCheckViability.ts:1212-1215); C null. Fixed with nullToUndefined. |
| 13 | `battlers[1].ateBerry` | `false` | `(absent)` | R | TS optional flag absent means "has not eaten"; the only writer sets true (state.ts:402-408; moveEffects.ts:9193); C false. Fixed with falseToUndefined. |
| 14 | `battlers[1].changedItem` | `null` | `(absent)` | R | TS optional field absent means ITEM_NONE (state.ts:409-413; endTurn.ts:1049); C null. Fixed with nullToUndefined. |
| 15 | `battlers[1].roostTypes[0]` | `"NORMAL"` | `(absent)` | R | C AllocZeroed [0,0] is the never-Roosted state; ENDTURN_ROOST reads absent as ['NORMAL','NORMAL'] (state.ts:421-425; endTurn.ts:2292). Fixed by converting the whole array to absent. |
| 16 | `battlers[1].roostTypes[1]` | `"NORMAL"` | `(absent)` | R | C AllocZeroed [0,0] is the never-Roosted state; ENDTURN_ROOST reads absent as ['NORMAL','NORMAL'] (state.ts:421-425; endTurn.ts:2292). Fixed by converting the whole array to absent. |
| 17 | `sides[0].party[0].hp` | `190` | `194` | S | Pre-turn MOVE_SCRATCH by battler 1 (Alakazam) landed before turn 1; damage roll differs. C event: battleHistory.moveHistory[1][1] = MOVE_SCRATCH, lastHitBy[0] = 1, takenDmg[0] = 37. Seed-dependent. |
| 18 | `sides[0].party[0].hiddenPowerType` | `"ICE"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. Opponent side matches (trainers.json TYPE_NORMAL; buildParty.ts:138). No HP-typed move in these teams. |
| 19 | `sides[0].party[1].hiddenPowerType` | `"ICE"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. Opponent side matches (trainers.json TYPE_NORMAL; buildParty.ts:138). No HP-typed move in these teams. |
| 20 | `sides[0].party[1].gender` | `"FEMALE"` | `"MALE"` | F | C uses GetGenderFromSpeciesAndPersonality on the packed personality (pokemon.c:1297-1309; snap.py:69-77); TS resolveGender uses only the species ratio and defaults mixed-ratio species to MALE (buildParty.ts:34-39). No Attract/Rivalry; the only Cute Charm mon (f5 Blissey) is fixed-female and agrees. |
| 21 | `sides[0].party[2].hiddenPowerType` | `"GHOST"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. Opponent side matches (trainers.json TYPE_NORMAL; buildParty.ts:138). No HP-typed move in these teams. |
| 22 | `sides[0].party[3].hiddenPowerType` | `"ROCK"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. Opponent side matches (trainers.json TYPE_NORMAL; buildParty.ts:138). No HP-typed move in these teams. |
| 23 | `sides[0].party[4].hiddenPowerType` | `"FLYING"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. Opponent side matches (trainers.json TYPE_NORMAL; buildParty.ts:138). No HP-typed move in these teams. |
| 24 | `sides[0].party[4].gender` | `"FEMALE"` | `"MALE"` | F | C uses GetGenderFromSpeciesAndPersonality on the packed personality (pokemon.c:1297-1309; snap.py:69-77); TS resolveGender uses only the species ratio and defaults mixed-ratio species to MALE (buildParty.ts:34-39). No Attract/Rivalry; the only Cute Charm mon (f5 Blissey) is fixed-female and agrees. |
| 25 | `sides[0].party[5].hiddenPowerType` | `"GROUND"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. Opponent side matches (trainers.json TYPE_NORMAL; buildParty.ts:138). No HP-typed move in these teams. |
| 26 | `field.wishPartyId[0]` | `0` | `1` | B | Bridge reorder remapped the AllocZeroed 0, but wishPartyId is only meaningful while wishCounter != 0 (battle.h:338-339). Fixed: skip the remap when wishCounter == 0. |
| 27 | `field.wishPartyId[2]` | `0` | `1` | B | Bridge reorder remapped the AllocZeroed 0, but wishPartyId is only meaningful while wishCounter != 0 (battle.h:338-339). Fixed: skip the remap when wishCounter == 0. |
| 28 | `battleHistory.moveHistory[1][1]` | `"MOVE_SCRATCH"` | `null` | S | The C records the pre-turn Scratch in BattleHistory.moveHistory (battle_ai_util.c:483-487); TS has no writer for the ring (only initialised at create.ts:362-363), so it stays null/0. Only non-empty because the pre-turn attack fired; seed-dependent. |
| 29 | `battleHistory.moveHistoryIndex[1]` | `1` | `0` | S | The C records the pre-turn Scratch in BattleHistory.moveHistory (battle_ai_util.c:483-487); TS has no writer for the ring (only initialised at create.ts:362-363), so it stays null/0. Only non-empty because the pre-turn attack fired; seed-dependent. |
| 30 | `battleTypeFlags` | `12` | `8` | D | C ORs BATTLE_TYPE_IS_MASTER (1<<2) into a non-link trainer battle (battle_main.c:788; battle.h:50); TS battleTypeFlagsFor returns BATTLE_TYPE_TRAINER only (battleFormat.ts:73-81). |
| 31 | `mega.triggerSpriteId` | `255` | `0` | D | C sets mega.triggerSpriteId = 0xFF while no mega-trigger sprite exists (battle_controller_player.c:4408; battle_interface.c:1199); TS createMegaEvolutionState sets 0 and never updates it (create.ts:555). |
| 32 | `battleEventsDone` | `false` | `true` | D | C HandleBattleEvents resets battleEventDone to BATTLE_EVENTS_NOT_DONE on exit (battle_main.c:5890-5897), so it is 0 at the between-turns point; TS runBattleEvents leaves it true (battleEvents.ts:699-703) and createSession runs it at battle start (session.ts:588-595). |

## f1 - Phoebe (29 initial entries)

| # | path | C value | TS value | class | reason |
|---|------|---------|----------|-------|--------|
| 1 | `battlers[0].mon.hiddenPowerType` | `"ICE"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. Opponent side matches (trainers.json TYPE_NORMAL; buildParty.ts:138). No HP-typed move in these teams. |
| 2 | `battlers[0].lastHitByType` | `"NORMAL"` | `null` | R | C 0 is TYPE_NORMAL and also what a zeroed field holds; gLastHitBy is BATTLER_NONE (0xFF) while no hit has landed (constants.ts:96, create.ts:394). Fixed by a contextual converter using lastHitBy. |
| 3 | `battlers[0].usedHeldItem` | `null` | `(absent)` | R | TS optional field absent means ITEM_NONE (state.ts:395-401; aiCheckViability.ts:1212-1215); C null. Fixed with nullToUndefined. |
| 4 | `battlers[0].ateBerry` | `false` | `(absent)` | R | TS optional flag absent means "has not eaten"; the only writer sets true (state.ts:402-408; moveEffects.ts:9193); C false. Fixed with falseToUndefined. |
| 5 | `battlers[0].changedItem` | `null` | `(absent)` | R | TS optional field absent means ITEM_NONE (state.ts:409-413; endTurn.ts:1049); C null. Fixed with nullToUndefined. |
| 6 | `battlers[0].roostTypes[0]` | `"NORMAL"` | `(absent)` | R | C AllocZeroed [0,0] is the never-Roosted state; ENDTURN_ROOST reads absent as ['NORMAL','NORMAL'] (state.ts:421-425; endTurn.ts:2292). Fixed by converting the whole array to absent. |
| 7 | `battlers[0].roostTypes[1]` | `"NORMAL"` | `(absent)` | R | C AllocZeroed [0,0] is the never-Roosted state; ENDTURN_ROOST reads absent as ['NORMAL','NORMAL'] (state.ts:421-425; endTurn.ts:2292). Fixed by converting the whole array to absent. |
| 8 | `battlers[0].illusion.set` | `true` | `false` | D | C GetIllusionMonPtr lazily calls SetIllusionMon, which sets illusion.set = 1 for every battler it is asked about (battle_util.c:8283-8304), and the C pre-turn sequence asks about both leads; TS sets it only inside the switch-in ability path (switchInAbility.ts:1119), which did not run for these leads. |
| 9 | `battlers[1].lastHitByType` | `"NORMAL"` | `null` | R | C 0 is TYPE_NORMAL and also what a zeroed field holds; gLastHitBy is BATTLER_NONE (0xFF) while no hit has landed (constants.ts:96, create.ts:394). Fixed by a contextual converter using lastHitBy. |
| 10 | `battlers[1].usedHeldItem` | `null` | `(absent)` | R | TS optional field absent means ITEM_NONE (state.ts:395-401; aiCheckViability.ts:1212-1215); C null. Fixed with nullToUndefined. |
| 11 | `battlers[1].ateBerry` | `false` | `(absent)` | R | TS optional flag absent means "has not eaten"; the only writer sets true (state.ts:402-408; moveEffects.ts:9193); C false. Fixed with falseToUndefined. |
| 12 | `battlers[1].changedItem` | `null` | `(absent)` | R | TS optional field absent means ITEM_NONE (state.ts:409-413; endTurn.ts:1049); C null. Fixed with nullToUndefined. |
| 13 | `battlers[1].roostTypes[0]` | `"NORMAL"` | `(absent)` | R | C AllocZeroed [0,0] is the never-Roosted state; ENDTURN_ROOST reads absent as ['NORMAL','NORMAL'] (state.ts:421-425; endTurn.ts:2292). Fixed by converting the whole array to absent. |
| 14 | `battlers[1].roostTypes[1]` | `"NORMAL"` | `(absent)` | R | C AllocZeroed [0,0] is the never-Roosted state; ENDTURN_ROOST reads absent as ['NORMAL','NORMAL'] (state.ts:421-425; endTurn.ts:2292). Fixed by converting the whole array to absent. |
| 15 | `battlers[1].illusion.set` | `true` | `false` | D | C GetIllusionMonPtr lazily calls SetIllusionMon, which sets illusion.set = 1 for every battler it is asked about (battle_util.c:8283-8304), and the C pre-turn sequence asks about both leads; TS sets it only inside the switch-in ability path (switchInAbility.ts:1119), which did not run for these leads. |
| 16 | `sides[0].party[0].hiddenPowerType` | `"ICE"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. Opponent side matches (trainers.json TYPE_NORMAL; buildParty.ts:138). No HP-typed move in these teams. |
| 17 | `sides[0].party[1].hiddenPowerType` | `"ICE"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. Opponent side matches (trainers.json TYPE_NORMAL; buildParty.ts:138). No HP-typed move in these teams. |
| 18 | `sides[0].party[1].gender` | `"FEMALE"` | `"MALE"` | F | C uses GetGenderFromSpeciesAndPersonality on the packed personality (pokemon.c:1297-1309; snap.py:69-77); TS resolveGender uses only the species ratio and defaults mixed-ratio species to MALE (buildParty.ts:34-39). No Attract/Rivalry; the only Cute Charm mon (f5 Blissey) is fixed-female and agrees. |
| 19 | `sides[0].party[2].hiddenPowerType` | `"GHOST"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. Opponent side matches (trainers.json TYPE_NORMAL; buildParty.ts:138). No HP-typed move in these teams. |
| 20 | `sides[0].party[3].hiddenPowerType` | `"ROCK"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. Opponent side matches (trainers.json TYPE_NORMAL; buildParty.ts:138). No HP-typed move in these teams. |
| 21 | `sides[0].party[4].hiddenPowerType` | `"FLYING"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. Opponent side matches (trainers.json TYPE_NORMAL; buildParty.ts:138). No HP-typed move in these teams. |
| 22 | `sides[0].party[4].gender` | `"FEMALE"` | `"MALE"` | F | C uses GetGenderFromSpeciesAndPersonality on the packed personality (pokemon.c:1297-1309; snap.py:69-77); TS resolveGender uses only the species ratio and defaults mixed-ratio species to MALE (buildParty.ts:34-39). No Attract/Rivalry; the only Cute Charm mon (f5 Blissey) is fixed-female and agrees. |
| 23 | `sides[0].party[5].hiddenPowerType` | `"GROUND"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. Opponent side matches (trainers.json TYPE_NORMAL; buildParty.ts:138). No HP-typed move in these teams. |
| 24 | `sides[1].party[4].gender` | `"FEMALE"` | `"MALE"` | F | C uses GetGenderFromSpeciesAndPersonality on the packed personality (pokemon.c:1297-1309; snap.py:69-77); TS resolveGender uses only the species ratio and defaults mixed-ratio species to MALE (buildParty.ts:34-39). No Attract/Rivalry; the only Cute Charm mon (f5 Blissey) is fixed-female and agrees. |
| 25 | `sides[1].party[5].gender` | `"FEMALE"` | `"MALE"` | F | C uses GetGenderFromSpeciesAndPersonality on the packed personality (pokemon.c:1297-1309; snap.py:69-77); TS resolveGender uses only the species ratio and defaults mixed-ratio species to MALE (buildParty.ts:34-39). No Attract/Rivalry; the only Cute Charm mon (f5 Blissey) is fixed-female and agrees. |
| 26 | `battleTypeFlags` | `12` | `8` | D | C ORs BATTLE_TYPE_IS_MASTER (1<<2) into a non-link trainer battle (battle_main.c:788; battle.h:50); TS battleTypeFlagsFor returns BATTLE_TYPE_TRAINER only (battleFormat.ts:73-81). |
| 27 | `mega.primalRevertedSpecies[1]` | `487` | `"SPECIES_GIRATINA"` | B | snap.py leaves gBattleStruct->mega species fields as raw u16 ids (snap.py:198); the TS MegaEvolutionState holds SPECIES_* names (state.ts:817-824). Fixed: resolve via a caller-supplied speciesNum->name map. |
| 28 | `mega.triggerSpriteId` | `255` | `0` | D | C sets mega.triggerSpriteId = 0xFF while no mega-trigger sprite exists (battle_controller_player.c:4408; battle_interface.c:1199); TS createMegaEvolutionState sets 0 and never updates it (create.ts:555). |
| 29 | `battleEventsDone` | `false` | `true` | D | C HandleBattleEvents resets battleEventDone to BATTLE_EVENTS_NOT_DONE on exit (battle_main.c:5890-5897), so it is 0 at the between-turns point; TS runBattleEvents leaves it true (battleEvents.ts:699-703) and createSession runs it at battle start (session.ts:588-595). |

## f2 - Glacia (attack) (34 initial entries)

| # | path | C value | TS value | class | reason |
|---|------|---------|----------|-------|--------|
| 1 | `battlers[0].mon.hiddenPowerType` | `"ICE"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. Opponent side matches (trainers.json TYPE_NORMAL; buildParty.ts:138). No HP-typed move in these teams. |
| 2 | `battlers[0].lastHitByType` | `"NORMAL"` | `null` | R | C 0 is TYPE_NORMAL and also what a zeroed field holds; gLastHitBy is BATTLER_NONE (0xFF) while no hit has landed (constants.ts:96, create.ts:394). Fixed by a contextual converter using lastHitBy. |
| 3 | `battlers[0].usedHeldItem` | `null` | `(absent)` | R | TS optional field absent means ITEM_NONE (state.ts:395-401; aiCheckViability.ts:1212-1215); C null. Fixed with nullToUndefined. |
| 4 | `battlers[0].ateBerry` | `false` | `(absent)` | R | TS optional flag absent means "has not eaten"; the only writer sets true (state.ts:402-408; moveEffects.ts:9193); C false. Fixed with falseToUndefined. |
| 5 | `battlers[0].changedItem` | `null` | `(absent)` | R | TS optional field absent means ITEM_NONE (state.ts:409-413; endTurn.ts:1049); C null. Fixed with nullToUndefined. |
| 6 | `battlers[0].roostTypes[0]` | `"NORMAL"` | `(absent)` | R | C AllocZeroed [0,0] is the never-Roosted state; ENDTURN_ROOST reads absent as ['NORMAL','NORMAL'] (state.ts:421-425; endTurn.ts:2292). Fixed by converting the whole array to absent. |
| 7 | `battlers[0].roostTypes[1]` | `"NORMAL"` | `(absent)` | R | C AllocZeroed [0,0] is the never-Roosted state; ENDTURN_ROOST reads absent as ['NORMAL','NORMAL'] (state.ts:421-425; endTurn.ts:2292). Fixed by converting the whole array to absent. |
| 8 | `battlers[0].illusion.set` | `true` | `false` | D | C GetIllusionMonPtr lazily calls SetIllusionMon, which sets illusion.set = 1 for every battler it is asked about (battle_util.c:8283-8304), and the C pre-turn sequence asks about both leads; TS sets it only inside the switch-in ability path (switchInAbility.ts:1119), which did not run for these leads. |
| 9 | `battlers[0].illusion.partyId` | `0` | `1` | B | Bridge reorder remapped ClearIllusionMon's zero (battle_util.c:8294); partyId is only meaningful when illusion.on is set (battle_util.c:8316-8319). Fixed: remap only when on. |
| 10 | `battlers[1].mon.gender` | `"FEMALE"` | `"MALE"` | F | C uses GetGenderFromSpeciesAndPersonality on the packed personality (pokemon.c:1297-1309; snap.py:69-77); TS resolveGender uses only the species ratio and defaults mixed-ratio species to MALE (buildParty.ts:34-39). No Attract/Rivalry; the only Cute Charm mon (f5 Blissey) is fixed-female and agrees. |
| 11 | `battlers[1].lastHitByType` | `"NORMAL"` | `null` | R | C 0 is TYPE_NORMAL and also what a zeroed field holds; gLastHitBy is BATTLER_NONE (0xFF) while no hit has landed (constants.ts:96, create.ts:394). Fixed by a contextual converter using lastHitBy. |
| 12 | `battlers[1].usedHeldItem` | `null` | `(absent)` | R | TS optional field absent means ITEM_NONE (state.ts:395-401; aiCheckViability.ts:1212-1215); C null. Fixed with nullToUndefined. |
| 13 | `battlers[1].ateBerry` | `false` | `(absent)` | R | TS optional flag absent means "has not eaten"; the only writer sets true (state.ts:402-408; moveEffects.ts:9193); C false. Fixed with falseToUndefined. |
| 14 | `battlers[1].changedItem` | `null` | `(absent)` | R | TS optional field absent means ITEM_NONE (state.ts:409-413; endTurn.ts:1049); C null. Fixed with nullToUndefined. |
| 15 | `battlers[1].roostTypes[0]` | `"NORMAL"` | `(absent)` | R | C AllocZeroed [0,0] is the never-Roosted state; ENDTURN_ROOST reads absent as ['NORMAL','NORMAL'] (state.ts:421-425; endTurn.ts:2292). Fixed by converting the whole array to absent. |
| 16 | `battlers[1].roostTypes[1]` | `"NORMAL"` | `(absent)` | R | C AllocZeroed [0,0] is the never-Roosted state; ENDTURN_ROOST reads absent as ['NORMAL','NORMAL'] (state.ts:421-425; endTurn.ts:2292). Fixed by converting the whole array to absent. |
| 17 | `battlers[1].illusion.set` | `true` | `false` | D | C GetIllusionMonPtr lazily calls SetIllusionMon, which sets illusion.set = 1 for every battler it is asked about (battle_util.c:8283-8304), and the C pre-turn sequence asks about both leads; TS sets it only inside the switch-in ability path (switchInAbility.ts:1119), which did not run for these leads. |
| 18 | `sides[0].party[0].hiddenPowerType` | `"ICE"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. Opponent side matches (trainers.json TYPE_NORMAL; buildParty.ts:138). No HP-typed move in these teams. |
| 19 | `sides[0].party[1].hiddenPowerType` | `"ICE"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. Opponent side matches (trainers.json TYPE_NORMAL; buildParty.ts:138). No HP-typed move in these teams. |
| 20 | `sides[0].party[1].gender` | `"FEMALE"` | `"MALE"` | F | C uses GetGenderFromSpeciesAndPersonality on the packed personality (pokemon.c:1297-1309; snap.py:69-77); TS resolveGender uses only the species ratio and defaults mixed-ratio species to MALE (buildParty.ts:34-39). No Attract/Rivalry; the only Cute Charm mon (f5 Blissey) is fixed-female and agrees. |
| 21 | `sides[0].party[2].hiddenPowerType` | `"GHOST"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. Opponent side matches (trainers.json TYPE_NORMAL; buildParty.ts:138). No HP-typed move in these teams. |
| 22 | `sides[0].party[3].hiddenPowerType` | `"PSYCHIC"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. Opponent side matches (trainers.json TYPE_NORMAL; buildParty.ts:138). No HP-typed move in these teams. |
| 23 | `sides[0].party[4].hiddenPowerType` | `"FLYING"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. Opponent side matches (trainers.json TYPE_NORMAL; buildParty.ts:138). No HP-typed move in these teams. |
| 24 | `sides[0].party[4].gender` | `"FEMALE"` | `"MALE"` | F | C uses GetGenderFromSpeciesAndPersonality on the packed personality (pokemon.c:1297-1309; snap.py:69-77); TS resolveGender uses only the species ratio and defaults mixed-ratio species to MALE (buildParty.ts:34-39). No Attract/Rivalry; the only Cute Charm mon (f5 Blissey) is fixed-female and agrees. |
| 25 | `sides[0].party[5].hiddenPowerType` | `"GROUND"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. Opponent side matches (trainers.json TYPE_NORMAL; buildParty.ts:138). No HP-typed move in these teams. |
| 26 | `sides[0].party[5].gender` | `"FEMALE"` | `"MALE"` | F | C uses GetGenderFromSpeciesAndPersonality on the packed personality (pokemon.c:1297-1309; snap.py:69-77); TS resolveGender uses only the species ratio and defaults mixed-ratio species to MALE (buildParty.ts:34-39). No Attract/Rivalry; the only Cute Charm mon (f5 Blissey) is fixed-female and agrees. |
| 27 | `sides[1].party[0].gender` | `"FEMALE"` | `"MALE"` | F | C uses GetGenderFromSpeciesAndPersonality on the packed personality (pokemon.c:1297-1309; snap.py:69-77); TS resolveGender uses only the species ratio and defaults mixed-ratio species to MALE (buildParty.ts:34-39). No Attract/Rivalry; the only Cute Charm mon (f5 Blissey) is fixed-female and agrees. |
| 28 | `sides[1].party[2].gender` | `"FEMALE"` | `"MALE"` | F | C uses GetGenderFromSpeciesAndPersonality on the packed personality (pokemon.c:1297-1309; snap.py:69-77); TS resolveGender uses only the species ratio and defaults mixed-ratio species to MALE (buildParty.ts:34-39). No Attract/Rivalry; the only Cute Charm mon (f5 Blissey) is fixed-female and agrees. |
| 29 | `sides[1].party[3].gender` | `"FEMALE"` | `"MALE"` | F | C uses GetGenderFromSpeciesAndPersonality on the packed personality (pokemon.c:1297-1309; snap.py:69-77); TS resolveGender uses only the species ratio and defaults mixed-ratio species to MALE (buildParty.ts:34-39). No Attract/Rivalry; the only Cute Charm mon (f5 Blissey) is fixed-female and agrees. |
| 30 | `field.wishPartyId[0]` | `0` | `1` | B | Bridge reorder remapped the AllocZeroed 0, but wishPartyId is only meaningful while wishCounter != 0 (battle.h:338-339). Fixed: skip the remap when wishCounter == 0. |
| 31 | `field.wishPartyId[2]` | `0` | `1` | B | Bridge reorder remapped the AllocZeroed 0, but wishPartyId is only meaningful while wishCounter != 0 (battle.h:338-339). Fixed: skip the remap when wishCounter == 0. |
| 32 | `battleTypeFlags` | `12` | `8` | D | C ORs BATTLE_TYPE_IS_MASTER (1<<2) into a non-link trainer battle (battle_main.c:788; battle.h:50); TS battleTypeFlagsFor returns BATTLE_TYPE_TRAINER only (battleFormat.ts:73-81). |
| 33 | `mega.triggerSpriteId` | `255` | `0` | D | C sets mega.triggerSpriteId = 0xFF while no mega-trigger sprite exists (battle_controller_player.c:4408; battle_interface.c:1199); TS createMegaEvolutionState sets 0 and never updates it (create.ts:555). |
| 34 | `battleEventsDone` | `false` | `true` | D | C HandleBattleEvents resets battleEventDone to BATTLE_EVENTS_NOT_DONE on exit (battle_main.c:5890-5897), so it is 0 at the between-turns point; TS runBattleEvents leaves it true (battleEvents.ts:699-703) and createSession runs it at battle start (session.ts:588-595). |

## f3 - Drake (31 initial entries)

| # | path | C value | TS value | class | reason |
|---|------|---------|----------|-------|--------|
| 1 | `battlers[0].mon.hiddenPowerType` | `"ICE"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. Opponent side matches (trainers.json TYPE_NORMAL; buildParty.ts:138). No HP-typed move in these teams. |
| 2 | `battlers[0].lastHitByType` | `"NORMAL"` | `null` | R | C 0 is TYPE_NORMAL and also what a zeroed field holds; gLastHitBy is BATTLER_NONE (0xFF) while no hit has landed (constants.ts:96, create.ts:394). Fixed by a contextual converter using lastHitBy. |
| 3 | `battlers[0].usedHeldItem` | `null` | `(absent)` | R | TS optional field absent means ITEM_NONE (state.ts:395-401; aiCheckViability.ts:1212-1215); C null. Fixed with nullToUndefined. |
| 4 | `battlers[0].ateBerry` | `false` | `(absent)` | R | TS optional flag absent means "has not eaten"; the only writer sets true (state.ts:402-408; moveEffects.ts:9193); C false. Fixed with falseToUndefined. |
| 5 | `battlers[0].changedItem` | `null` | `(absent)` | R | TS optional field absent means ITEM_NONE (state.ts:409-413; endTurn.ts:1049); C null. Fixed with nullToUndefined. |
| 6 | `battlers[0].roostTypes[0]` | `"NORMAL"` | `(absent)` | R | C AllocZeroed [0,0] is the never-Roosted state; ENDTURN_ROOST reads absent as ['NORMAL','NORMAL'] (state.ts:421-425; endTurn.ts:2292). Fixed by converting the whole array to absent. |
| 7 | `battlers[0].roostTypes[1]` | `"NORMAL"` | `(absent)` | R | C AllocZeroed [0,0] is the never-Roosted state; ENDTURN_ROOST reads absent as ['NORMAL','NORMAL'] (state.ts:421-425; endTurn.ts:2292). Fixed by converting the whole array to absent. |
| 8 | `battlers[0].illusion.set` | `true` | `false` | D | C GetIllusionMonPtr lazily calls SetIllusionMon, which sets illusion.set = 1 for every battler it is asked about (battle_util.c:8283-8304), and the C pre-turn sequence asks about both leads; TS sets it only inside the switch-in ability path (switchInAbility.ts:1119), which did not run for these leads. |
| 9 | `battlers[0].illusion.partyId` | `0` | `1` | B | Bridge reorder remapped ClearIllusionMon's zero (battle_util.c:8294); partyId is only meaningful when illusion.on is set (battle_util.c:8316-8319). Fixed: remap only when on. |
| 10 | `battlers[1].lastHitByType` | `"NORMAL"` | `null` | R | C 0 is TYPE_NORMAL and also what a zeroed field holds; gLastHitBy is BATTLER_NONE (0xFF) while no hit has landed (constants.ts:96, create.ts:394). Fixed by a contextual converter using lastHitBy. |
| 11 | `battlers[1].usedHeldItem` | `null` | `(absent)` | R | TS optional field absent means ITEM_NONE (state.ts:395-401; aiCheckViability.ts:1212-1215); C null. Fixed with nullToUndefined. |
| 12 | `battlers[1].ateBerry` | `false` | `(absent)` | R | TS optional flag absent means "has not eaten"; the only writer sets true (state.ts:402-408; moveEffects.ts:9193); C false. Fixed with falseToUndefined. |
| 13 | `battlers[1].changedItem` | `null` | `(absent)` | R | TS optional field absent means ITEM_NONE (state.ts:409-413; endTurn.ts:1049); C null. Fixed with nullToUndefined. |
| 14 | `battlers[1].roostTypes[0]` | `"NORMAL"` | `(absent)` | R | C AllocZeroed [0,0] is the never-Roosted state; ENDTURN_ROOST reads absent as ['NORMAL','NORMAL'] (state.ts:421-425; endTurn.ts:2292). Fixed by converting the whole array to absent. |
| 15 | `battlers[1].roostTypes[1]` | `"NORMAL"` | `(absent)` | R | C AllocZeroed [0,0] is the never-Roosted state; ENDTURN_ROOST reads absent as ['NORMAL','NORMAL'] (state.ts:421-425; endTurn.ts:2292). Fixed by converting the whole array to absent. |
| 16 | `battlers[1].illusion.set` | `true` | `false` | D | C GetIllusionMonPtr lazily calls SetIllusionMon, which sets illusion.set = 1 for every battler it is asked about (battle_util.c:8283-8304), and the C pre-turn sequence asks about both leads; TS sets it only inside the switch-in ability path (switchInAbility.ts:1119), which did not run for these leads. |
| 17 | `sides[0].party[0].hiddenPowerType` | `"ICE"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. Opponent side matches (trainers.json TYPE_NORMAL; buildParty.ts:138). No HP-typed move in these teams. |
| 18 | `sides[0].party[1].hiddenPowerType` | `"ICE"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. Opponent side matches (trainers.json TYPE_NORMAL; buildParty.ts:138). No HP-typed move in these teams. |
| 19 | `sides[0].party[1].gender` | `"FEMALE"` | `"MALE"` | F | C uses GetGenderFromSpeciesAndPersonality on the packed personality (pokemon.c:1297-1309; snap.py:69-77); TS resolveGender uses only the species ratio and defaults mixed-ratio species to MALE (buildParty.ts:34-39). No Attract/Rivalry; the only Cute Charm mon (f5 Blissey) is fixed-female and agrees. |
| 20 | `sides[0].party[2].hiddenPowerType` | `"GHOST"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. Opponent side matches (trainers.json TYPE_NORMAL; buildParty.ts:138). No HP-typed move in these teams. |
| 21 | `sides[0].party[3].hiddenPowerType` | `"PSYCHIC"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. Opponent side matches (trainers.json TYPE_NORMAL; buildParty.ts:138). No HP-typed move in these teams. |
| 22 | `sides[0].party[4].hiddenPowerType` | `"FLYING"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. Opponent side matches (trainers.json TYPE_NORMAL; buildParty.ts:138). No HP-typed move in these teams. |
| 23 | `sides[0].party[4].gender` | `"FEMALE"` | `"MALE"` | F | C uses GetGenderFromSpeciesAndPersonality on the packed personality (pokemon.c:1297-1309; snap.py:69-77); TS resolveGender uses only the species ratio and defaults mixed-ratio species to MALE (buildParty.ts:34-39). No Attract/Rivalry; the only Cute Charm mon (f5 Blissey) is fixed-female and agrees. |
| 24 | `sides[0].party[5].hiddenPowerType` | `"GROUND"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. Opponent side matches (trainers.json TYPE_NORMAL; buildParty.ts:138). No HP-typed move in these teams. |
| 25 | `sides[0].party[5].gender` | `"FEMALE"` | `"MALE"` | F | C uses GetGenderFromSpeciesAndPersonality on the packed personality (pokemon.c:1297-1309; snap.py:69-77); TS resolveGender uses only the species ratio and defaults mixed-ratio species to MALE (buildParty.ts:34-39). No Attract/Rivalry; the only Cute Charm mon (f5 Blissey) is fixed-female and agrees. |
| 26 | `field.wishPartyId[0]` | `0` | `1` | B | Bridge reorder remapped the AllocZeroed 0, but wishPartyId is only meaningful while wishCounter != 0 (battle.h:338-339). Fixed: skip the remap when wishCounter == 0. |
| 27 | `field.wishPartyId[2]` | `0` | `1` | B | Bridge reorder remapped the AllocZeroed 0, but wishPartyId is only meaningful while wishCounter != 0 (battle.h:338-339). Fixed: skip the remap when wishCounter == 0. |
| 28 | `battleTypeFlags` | `12` | `8` | D | C ORs BATTLE_TYPE_IS_MASTER (1<<2) into a non-link trainer battle (battle_main.c:788; battle.h:50); TS battleTypeFlagsFor returns BATTLE_TYPE_TRAINER only (battleFormat.ts:73-81). |
| 29 | `mega.primalRevertedSpecies[1]` | `483` | `"SPECIES_DIALGA"` | B | snap.py leaves gBattleStruct->mega species fields as raw u16 ids (snap.py:198); the TS MegaEvolutionState holds SPECIES_* names (state.ts:817-824). Fixed: resolve via a caller-supplied speciesNum->name map. |
| 30 | `mega.triggerSpriteId` | `255` | `0` | D | C sets mega.triggerSpriteId = 0xFF while no mega-trigger sprite exists (battle_controller_player.c:4408; battle_interface.c:1199); TS createMegaEvolutionState sets 0 and never updates it (create.ts:555). |
| 31 | `battleEventsDone` | `false` | `true` | D | C HandleBattleEvents resets battleEventDone to BATTLE_EVENTS_NOT_DONE on exit (battle_main.c:5890-5897), so it is 0 at the between-turns point; TS runBattleEvents leaves it true (battleEvents.ts:699-703) and createSession runs it at battle start (session.ts:588-595). |

## f4 - Steven (30 initial entries)

| # | path | C value | TS value | class | reason |
|---|------|---------|----------|-------|--------|
| 1 | `battlers[0].mon.hiddenPowerType` | `"ICE"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. Opponent side matches (trainers.json TYPE_NORMAL; buildParty.ts:138). No HP-typed move in these teams. |
| 2 | `battlers[0].lastHitByType` | `"NORMAL"` | `null` | R | C 0 is TYPE_NORMAL and also what a zeroed field holds; gLastHitBy is BATTLER_NONE (0xFF) while no hit has landed (constants.ts:96, create.ts:394). Fixed by a contextual converter using lastHitBy. |
| 3 | `battlers[0].usedHeldItem` | `null` | `(absent)` | R | TS optional field absent means ITEM_NONE (state.ts:395-401; aiCheckViability.ts:1212-1215); C null. Fixed with nullToUndefined. |
| 4 | `battlers[0].ateBerry` | `false` | `(absent)` | R | TS optional flag absent means "has not eaten"; the only writer sets true (state.ts:402-408; moveEffects.ts:9193); C false. Fixed with falseToUndefined. |
| 5 | `battlers[0].changedItem` | `null` | `(absent)` | R | TS optional field absent means ITEM_NONE (state.ts:409-413; endTurn.ts:1049); C null. Fixed with nullToUndefined. |
| 6 | `battlers[0].roostTypes[0]` | `"NORMAL"` | `(absent)` | R | C AllocZeroed [0,0] is the never-Roosted state; ENDTURN_ROOST reads absent as ['NORMAL','NORMAL'] (state.ts:421-425; endTurn.ts:2292). Fixed by converting the whole array to absent. |
| 7 | `battlers[0].roostTypes[1]` | `"NORMAL"` | `(absent)` | R | C AllocZeroed [0,0] is the never-Roosted state; ENDTURN_ROOST reads absent as ['NORMAL','NORMAL'] (state.ts:421-425; endTurn.ts:2292). Fixed by converting the whole array to absent. |
| 8 | `battlers[0].illusion.set` | `true` | `false` | D | C GetIllusionMonPtr lazily calls SetIllusionMon, which sets illusion.set = 1 for every battler it is asked about (battle_util.c:8283-8304), and the C pre-turn sequence asks about both leads; TS sets it only inside the switch-in ability path (switchInAbility.ts:1119), which did not run for these leads. |
| 9 | `battlers[0].illusion.partyId` | `0` | `1` | B | Bridge reorder remapped ClearIllusionMon's zero (battle_util.c:8294); partyId is only meaningful when illusion.on is set (battle_util.c:8316-8319). Fixed: remap only when on. |
| 10 | `battlers[1].mon.types[1]` | `"PSYCHIC"` | `"MYSTERY"` | R | snap.py emits the C battle mon types verbatim (snap.py:155); for a mono species the C copies gBaseStats.type2 == type1 (battle_script_commands.c:5017-5021), while TS resolveTypes lists the species once and fills slot 1 with MYSTERY (buildParty.ts:41-49). Fixed by typesToTs. |
| 11 | `battlers[1].lastHitByType` | `"NORMAL"` | `null` | R | C 0 is TYPE_NORMAL and also what a zeroed field holds; gLastHitBy is BATTLER_NONE (0xFF) while no hit has landed (constants.ts:96, create.ts:394). Fixed by a contextual converter using lastHitBy. |
| 12 | `battlers[1].usedHeldItem` | `null` | `(absent)` | R | TS optional field absent means ITEM_NONE (state.ts:395-401; aiCheckViability.ts:1212-1215); C null. Fixed with nullToUndefined. |
| 13 | `battlers[1].ateBerry` | `false` | `(absent)` | R | TS optional flag absent means "has not eaten"; the only writer sets true (state.ts:402-408; moveEffects.ts:9193); C false. Fixed with falseToUndefined. |
| 14 | `battlers[1].changedItem` | `null` | `(absent)` | R | TS optional field absent means ITEM_NONE (state.ts:409-413; endTurn.ts:1049); C null. Fixed with nullToUndefined. |
| 15 | `battlers[1].roostTypes[0]` | `"NORMAL"` | `(absent)` | R | C AllocZeroed [0,0] is the never-Roosted state; ENDTURN_ROOST reads absent as ['NORMAL','NORMAL'] (state.ts:421-425; endTurn.ts:2292). Fixed by converting the whole array to absent. |
| 16 | `battlers[1].roostTypes[1]` | `"NORMAL"` | `(absent)` | R | C AllocZeroed [0,0] is the never-Roosted state; ENDTURN_ROOST reads absent as ['NORMAL','NORMAL'] (state.ts:421-425; endTurn.ts:2292). Fixed by converting the whole array to absent. |
| 17 | `battlers[1].illusion.set` | `true` | `false` | D | C GetIllusionMonPtr lazily calls SetIllusionMon, which sets illusion.set = 1 for every battler it is asked about (battle_util.c:8283-8304), and the C pre-turn sequence asks about both leads; TS sets it only inside the switch-in ability path (switchInAbility.ts:1119), which did not run for these leads. |
| 18 | `sides[0].party[0].hiddenPowerType` | `"ICE"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. Opponent side matches (trainers.json TYPE_NORMAL; buildParty.ts:138). No HP-typed move in these teams. |
| 19 | `sides[0].party[1].hiddenPowerType` | `"ICE"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. Opponent side matches (trainers.json TYPE_NORMAL; buildParty.ts:138). No HP-typed move in these teams. |
| 20 | `sides[0].party[1].gender` | `"FEMALE"` | `"MALE"` | F | C uses GetGenderFromSpeciesAndPersonality on the packed personality (pokemon.c:1297-1309; snap.py:69-77); TS resolveGender uses only the species ratio and defaults mixed-ratio species to MALE (buildParty.ts:34-39). No Attract/Rivalry; the only Cute Charm mon (f5 Blissey) is fixed-female and agrees. |
| 21 | `sides[0].party[2].hiddenPowerType` | `"GHOST"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. Opponent side matches (trainers.json TYPE_NORMAL; buildParty.ts:138). No HP-typed move in these teams. |
| 22 | `sides[0].party[3].hiddenPowerType` | `"ROCK"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. Opponent side matches (trainers.json TYPE_NORMAL; buildParty.ts:138). No HP-typed move in these teams. |
| 23 | `sides[0].party[4].hiddenPowerType` | `"FLYING"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. Opponent side matches (trainers.json TYPE_NORMAL; buildParty.ts:138). No HP-typed move in these teams. |
| 24 | `sides[0].party[4].gender` | `"FEMALE"` | `"MALE"` | F | C uses GetGenderFromSpeciesAndPersonality on the packed personality (pokemon.c:1297-1309; snap.py:69-77); TS resolveGender uses only the species ratio and defaults mixed-ratio species to MALE (buildParty.ts:34-39). No Attract/Rivalry; the only Cute Charm mon (f5 Blissey) is fixed-female and agrees. |
| 25 | `sides[0].party[5].hiddenPowerType` | `"GROUND"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. Opponent side matches (trainers.json TYPE_NORMAL; buildParty.ts:138). No HP-typed move in these teams. |
| 26 | `field.wishPartyId[0]` | `0` | `1` | B | Bridge reorder remapped the AllocZeroed 0, but wishPartyId is only meaningful while wishCounter != 0 (battle.h:338-339). Fixed: skip the remap when wishCounter == 0. |
| 27 | `field.wishPartyId[2]` | `0` | `1` | B | Bridge reorder remapped the AllocZeroed 0, but wishPartyId is only meaningful while wishCounter != 0 (battle.h:338-339). Fixed: skip the remap when wishCounter == 0. |
| 28 | `battleTypeFlags` | `12` | `8` | D | C ORs BATTLE_TYPE_IS_MASTER (1<<2) into a non-link trainer battle (battle_main.c:788; battle.h:50); TS battleTypeFlagsFor returns BATTLE_TYPE_TRAINER only (battleFormat.ts:73-81). |
| 29 | `mega.triggerSpriteId` | `255` | `0` | D | C sets mega.triggerSpriteId = 0xFF while no mega-trigger sprite exists (battle_controller_player.c:4408; battle_interface.c:1199); TS createMegaEvolutionState sets 0 and never updates it (create.ts:555). |
| 30 | `battleEventsDone` | `false` | `true` | D | C HandleBattleEvents resets battleEventDone to BATTLE_EVENTS_NOT_DONE on exit (battle_main.c:5890-5897), so it is 0 at the between-turns point; TS runBattleEvents leaves it true (battleEvents.ts:699-703) and createSession runs it at battle start (session.ts:588-595). |

## f5 - Glacia (stall) (31 initial entries)

| # | path | C value | TS value | class | reason |
|---|------|---------|----------|-------|--------|
| 1 | `battlers[0].mon.types[1]` | `"NORMAL"` | `"MYSTERY"` | R | snap.py emits the C battle mon types verbatim (snap.py:155); for a mono species the C copies gBaseStats.type2 == type1 (battle_script_commands.c:5017-5021), while TS resolveTypes lists the species once and fills slot 1 with MYSTERY (buildParty.ts:41-49). Fixed by typesToTs. |
| 2 | `battlers[0].mon.hiddenPowerType` | `"ICE"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. Opponent side matches (trainers.json TYPE_NORMAL; buildParty.ts:138). No HP-typed move in these teams. |
| 3 | `battlers[0].lastHitByType` | `"NORMAL"` | `null` | R | C 0 is TYPE_NORMAL and also what a zeroed field holds; gLastHitBy is BATTLER_NONE (0xFF) while no hit has landed (constants.ts:96, create.ts:394). Fixed by a contextual converter using lastHitBy. |
| 4 | `battlers[0].usedHeldItem` | `null` | `(absent)` | R | TS optional field absent means ITEM_NONE (state.ts:395-401; aiCheckViability.ts:1212-1215); C null. Fixed with nullToUndefined. |
| 5 | `battlers[0].ateBerry` | `false` | `(absent)` | R | TS optional flag absent means "has not eaten"; the only writer sets true (state.ts:402-408; moveEffects.ts:9193); C false. Fixed with falseToUndefined. |
| 6 | `battlers[0].changedItem` | `null` | `(absent)` | R | TS optional field absent means ITEM_NONE (state.ts:409-413; endTurn.ts:1049); C null. Fixed with nullToUndefined. |
| 7 | `battlers[0].roostTypes[0]` | `"NORMAL"` | `(absent)` | R | C AllocZeroed [0,0] is the never-Roosted state; ENDTURN_ROOST reads absent as ['NORMAL','NORMAL'] (state.ts:421-425; endTurn.ts:2292). Fixed by converting the whole array to absent. |
| 8 | `battlers[0].roostTypes[1]` | `"NORMAL"` | `(absent)` | R | C AllocZeroed [0,0] is the never-Roosted state; ENDTURN_ROOST reads absent as ['NORMAL','NORMAL'] (state.ts:421-425; endTurn.ts:2292). Fixed by converting the whole array to absent. |
| 9 | `battlers[0].illusion.set` | `true` | `false` | D | C GetIllusionMonPtr lazily calls SetIllusionMon, which sets illusion.set = 1 for every battler it is asked about (battle_util.c:8283-8304), and the C pre-turn sequence asks about both leads; TS sets it only inside the switch-in ability path (switchInAbility.ts:1119), which did not run for these leads. |
| 10 | `battlers[1].mon.gender` | `"FEMALE"` | `"MALE"` | F | C uses GetGenderFromSpeciesAndPersonality on the packed personality (pokemon.c:1297-1309; snap.py:69-77); TS resolveGender uses only the species ratio and defaults mixed-ratio species to MALE (buildParty.ts:34-39). No Attract/Rivalry; the only Cute Charm mon (f5 Blissey) is fixed-female and agrees. |
| 11 | `battlers[1].lastHitByType` | `"NORMAL"` | `null` | R | C 0 is TYPE_NORMAL and also what a zeroed field holds; gLastHitBy is BATTLER_NONE (0xFF) while no hit has landed (constants.ts:96, create.ts:394). Fixed by a contextual converter using lastHitBy. |
| 12 | `battlers[1].usedHeldItem` | `null` | `(absent)` | R | TS optional field absent means ITEM_NONE (state.ts:395-401; aiCheckViability.ts:1212-1215); C null. Fixed with nullToUndefined. |
| 13 | `battlers[1].ateBerry` | `false` | `(absent)` | R | TS optional flag absent means "has not eaten"; the only writer sets true (state.ts:402-408; moveEffects.ts:9193); C false. Fixed with falseToUndefined. |
| 14 | `battlers[1].changedItem` | `null` | `(absent)` | R | TS optional field absent means ITEM_NONE (state.ts:409-413; endTurn.ts:1049); C null. Fixed with nullToUndefined. |
| 15 | `battlers[1].roostTypes[0]` | `"NORMAL"` | `(absent)` | R | C AllocZeroed [0,0] is the never-Roosted state; ENDTURN_ROOST reads absent as ['NORMAL','NORMAL'] (state.ts:421-425; endTurn.ts:2292). Fixed by converting the whole array to absent. |
| 16 | `battlers[1].roostTypes[1]` | `"NORMAL"` | `(absent)` | R | C AllocZeroed [0,0] is the never-Roosted state; ENDTURN_ROOST reads absent as ['NORMAL','NORMAL'] (state.ts:421-425; endTurn.ts:2292). Fixed by converting the whole array to absent. |
| 17 | `battlers[1].illusion.set` | `true` | `false` | D | C GetIllusionMonPtr lazily calls SetIllusionMon, which sets illusion.set = 1 for every battler it is asked about (battle_util.c:8283-8304), and the C pre-turn sequence asks about both leads; TS sets it only inside the switch-in ability path (switchInAbility.ts:1119), which did not run for these leads. |
| 18 | `sides[0].party[0].hiddenPowerType` | `"ICE"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. Opponent side matches (trainers.json TYPE_NORMAL; buildParty.ts:138). No HP-typed move in these teams. |
| 19 | `sides[0].party[1].hiddenPowerType` | `"ICE"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. Opponent side matches (trainers.json TYPE_NORMAL; buildParty.ts:138). No HP-typed move in these teams. |
| 20 | `sides[0].party[1].gender` | `"FEMALE"` | `"MALE"` | F | C uses GetGenderFromSpeciesAndPersonality on the packed personality (pokemon.c:1297-1309; snap.py:69-77); TS resolveGender uses only the species ratio and defaults mixed-ratio species to MALE (buildParty.ts:34-39). No Attract/Rivalry; the only Cute Charm mon (f5 Blissey) is fixed-female and agrees. |
| 21 | `sides[0].party[2].hiddenPowerType` | `"GHOST"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. Opponent side matches (trainers.json TYPE_NORMAL; buildParty.ts:138). No HP-typed move in these teams. |
| 22 | `sides[0].party[3].hiddenPowerType` | `"ROCK"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. Opponent side matches (trainers.json TYPE_NORMAL; buildParty.ts:138). No HP-typed move in these teams. |
| 23 | `sides[0].party[4].hiddenPowerType` | `"FLYING"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. Opponent side matches (trainers.json TYPE_NORMAL; buildParty.ts:138). No HP-typed move in these teams. |
| 24 | `sides[0].party[4].gender` | `"FEMALE"` | `"MALE"` | F | C uses GetGenderFromSpeciesAndPersonality on the packed personality (pokemon.c:1297-1309; snap.py:69-77); TS resolveGender uses only the species ratio and defaults mixed-ratio species to MALE (buildParty.ts:34-39). No Attract/Rivalry; the only Cute Charm mon (f5 Blissey) is fixed-female and agrees. |
| 25 | `sides[0].party[5].hiddenPowerType` | `"GROUND"` | `null` | F | C harness CreateMon rolls hpType from the RNG (pokemon.c:573-578; harness_entry.patch:131); TS buildPlayerParty only copies spec.hiddenPowerType (buildParty.ts:232), which policyComparison.ts:134-142 does not pass. Opponent side matches (trainers.json TYPE_NORMAL; buildParty.ts:138). No HP-typed move in these teams. |
| 26 | `sides[1].party[0].gender` | `"FEMALE"` | `"MALE"` | F | C uses GetGenderFromSpeciesAndPersonality on the packed personality (pokemon.c:1297-1309; snap.py:69-77); TS resolveGender uses only the species ratio and defaults mixed-ratio species to MALE (buildParty.ts:34-39). No Attract/Rivalry; the only Cute Charm mon (f5 Blissey) is fixed-female and agrees. |
| 27 | `sides[1].party[2].gender` | `"FEMALE"` | `"MALE"` | F | C uses GetGenderFromSpeciesAndPersonality on the packed personality (pokemon.c:1297-1309; snap.py:69-77); TS resolveGender uses only the species ratio and defaults mixed-ratio species to MALE (buildParty.ts:34-39). No Attract/Rivalry; the only Cute Charm mon (f5 Blissey) is fixed-female and agrees. |
| 28 | `sides[1].party[3].gender` | `"FEMALE"` | `"MALE"` | F | C uses GetGenderFromSpeciesAndPersonality on the packed personality (pokemon.c:1297-1309; snap.py:69-77); TS resolveGender uses only the species ratio and defaults mixed-ratio species to MALE (buildParty.ts:34-39). No Attract/Rivalry; the only Cute Charm mon (f5 Blissey) is fixed-female and agrees. |
| 29 | `battleTypeFlags` | `12` | `8` | D | C ORs BATTLE_TYPE_IS_MASTER (1<<2) into a non-link trainer battle (battle_main.c:788; battle.h:50); TS battleTypeFlagsFor returns BATTLE_TYPE_TRAINER only (battleFormat.ts:73-81). |
| 30 | `mega.triggerSpriteId` | `255` | `0` | D | C sets mega.triggerSpriteId = 0xFF while no mega-trigger sprite exists (battle_controller_player.c:4408; battle_interface.c:1199); TS createMegaEvolutionState sets 0 and never updates it (create.ts:555). |
| 31 | `battleEventsDone` | `false` | `true` | D | C HandleBattleEvents resets battleEventDone to BATTLE_EVENTS_NOT_DONE on exit (battle_main.c:5890-5897), so it is 0 at the between-turns point; TS runBattleEvents leaves it true (battleEvents.ts:699-703) and createSession runs it at battle start (session.ts:588-595). |

## S items (for A3)

All in f0. Cause: a pre-turn MOVE_SCRATCH from battler 1 (Alakazam) resolved before turn 1 on both sides;
the damage roll differs (C 37 taken -> 190 HP, TS 33 -> 194 HP). The TS also left `battleHistory.moveHistory`
empty (no writer; create.ts:362-363), while C recorded it (battle_ai_util.c:483-487). Cannot be judged from one seed.

- `battlers[0].mon.hp`: C `190` vs TS `194`
- `battlers[0].takenDmg`: C `37` vs TS `33`
- `sides[0].party[0].hp`: C `190` vs TS `194`
- `battleHistory.moveHistory[1][1]`: C `"MOVE_SCRATCH"` vs TS `null`
- `battleHistory.moveHistoryIndex[1]`: C `1` vs TS `0`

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

- `battleTypeFlags` (all fights): C `12` vs TS `8` - C ORs BATTLE_TYPE_IS_MASTER (1<<2) into a non-link trainer battle (battle_main.c:788; battle.h:50); TS battleTypeFlagsFor returns BATTLE_TYPE_TRAINER only (battleFormat.ts:73-81).
- `mega.triggerSpriteId` (all fights): C `255` vs TS `0` - C sets mega.triggerSpriteId = 0xFF while no mega-trigger sprite exists (battle_controller_player.c:4408; battle_interface.c:1199); TS createMegaEvolutionState sets 0 and never updates it (create.ts:555).
- `battleEventsDone` (all fights): C `false` vs TS `true` - C HandleBattleEvents resets battleEventDone to BATTLE_EVENTS_NOT_DONE on exit (battle_main.c:5890-5897), so it is 0 at the between-turns point; TS runBattleEvents leaves it true (battleEvents.ts:699-703) and createSession runs it at battle start (session.ts:588-595).
- `battlers[*].illusion.set` (f1-f5, both battlers): C `true` vs TS `false` - C GetIllusionMonPtr lazily calls SetIllusionMon, which sets illusion.set = 1 for every battler it is asked about (battle_util.c:8283-8304), and the C pre-turn sequence asks about both leads; TS sets it only inside the switch-in ability path (switchInAbility.ts:1119), which did not run for these leads.

## B/R items fixed in `tools/c-engine/ts/bridge.ts`

| pattern | class | fix | test |
|---------|-------|-----|------|
| `battlers[*].usedHeldItem`, `changedItem` | R | `nullToUndefined` | `writes the optional item/berry fields ...` |
| `battlers[*].ateBerry` | R | `falseToUndefined` | same |
| `battlers[*].roostTypes[*]` | R | whole-array `roostTypesToTs` (neutral -> absent) | `keeps the neutral roostTypes field absent ...` |
| `battlers[*].mon.types[1]` | R | whole-array `typesToTs` (mono duplicate -> MYSTERY) | `collapses a mono species duplicate type ...` |
| `battlers[*].lastHitByType` | R | contextual converter using `lastHitBy` (0xFF -> null) | `reads lastHitByType as null when gLastHitBy is BATTLER_NONE ...` |
| `battlers[*].illusion.partyId` | B | remap only when `illusion.on` | `does not remap a party-index sentinel ...` / `still remaps a meaningful illusion.partyId` |
| `field.wishPartyId[*]` | B | remap only when `wishCounter != 0` | `does not remap a party-index sentinel ...` |
| `mega.*` species ids | B | resolve raw u16 via optional `speciesNames` map | `resolves raw numeric mega species ids ...` |

The `speciesNames` map is the only API addition: an optional `Map<number, string>` accepted by
`buildConverters` / `applySnapshot` / `diffSnapshot`, built in the test from `loadSimData().speciesById`
(`speciesNum` -> `id`). Without it a non-zero id is passed through unchanged (the previous behaviour).

