---
name: statewithreserve-keeps-opening-field
description: stateWithReserve swaps battlers only; createSession's battle-start weather/terrain (E4 leads) stays in state.field for every table entry. Fixed for the set builder in f1ccf8f, NOT for trialSolve.
metadata:
  type: project
---

`stateWithReserve` (rolePolicy.ts) returns `{ ...state, battlers }`: it resets the battler (stat stages etc.) but keeps `state.field`. `createSession` runs `applyBattleStartPass`, so a foe lead's entry ability is already on the field. Verified 2026-12-10 against the elite parties:
- Phoebe lead Giratina, Low Visibility -> fog
- Glacia lead Lapras, Snow Warning -> hail
- Steven lead Mewtwo, Psychic Surge -> psychic terrain

f1ccf8f added `createSession({ skipBattleStartPass })`; setBuilder's `buildVariantTable` and `anyWeatherSpeedGain` pass true. But `scoreFoesForSpec` defaults to false, and `trialSolve.ts` `getFoeTable` calls it without the option, so the runner's lead and preserve picks (`topLeadsForFight`, `top2HkoMembersForFight`) still score on the leaked field. Skipping the pass also drops the PLAYER's own entry field effects (Sopranice Psychic Surge).

**Why:** T3 setBuilder (7a4739c) scored every foe of those fights under the lead's field effect, even though the spec says "no entry effect from the session's opening is carried in".

**How to apply:** for any "fresh battlers" table or scoring code built on a live session, check whether field weather, terrain and side conditions need resetting, and grep every caller of an exported scorer for the option, not just the file the spec named.
