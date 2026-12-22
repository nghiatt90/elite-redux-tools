---
name: strong-winds-has-effect-census
description: Settled census for the calc strong-winds rule (a5b147a) and its missing WEATHER_HAS_EFFECT gate; who can set winds, who suppresses, and why the trial fights are unaffected.
metadata:
  type: project
---

Calc strong-winds rule (dispatchCalc.ts resolveTypeEffectivenessComponent, battle_util.c:7881-7884) reads
`field.weather === 'STRONG_WINDS'` with no WEATHER_HAS_EFFECT gate (battle_util.h:45-46). The whole calc
has the same gap for sun/rain/hail/sand/fog (multiHit.ts doc), so it is consistent, not new.

Census at v2.65beta (measured 2026-12-12):
- Only winds setter: ABILITY_DELTA_STREAM, innate[0] of SPECIES_RAYQUAZA_MEGA (mega via Dragon Ascent; `megas` list
  is empty in species.json, so a forms walk over `megas` misses it). Also C battle_main.c:5852 Flying monochamp
  permanent winds, but TS has no driver feed for monochamp (environmentInventory lists it).
- Suppressors: 21 species. Base Rayquaza has Air Lock innate (gone once it megas). Our Glacia-stall Lickilicky has
  Cloud Nine innate, but its only damaging move is Wring Out (Normal), so no SE-vs-Flying hit changes.
- Net: zero impact on the trial fights; aiScorers.test.ts Air Lock case now asserts the non-C value (101 vs C 103).

**Why:** a5b147a review asked whether the gap matters in practice.
**How to apply:** re-run the census if set builder (task 600) adds a Cloud Nine/Air Lock/Clueless mon with
Rock/Ice/Electric moves, or if monochamp Flying gets fed. Cheap gate: compute it in bridge.ts buildFieldBattleState
(already has state + deps.grounding; bridge imports statBuffs which imports fieldEndTurn, so no new cycle).
