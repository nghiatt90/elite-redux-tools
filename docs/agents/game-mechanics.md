# Elite Redux game facts that trip agents up

Elite Redux data (species/move/ability changes) is not vanilla Pokemon data — source from
`er-config`/`eliteredux-source` (pinned SHAs in `sources.lock.json`), never from memory of
vanilla Pokemon.

## IVs are not a variable

`CalculateMonStatsMaster` forces every IV to 31 on every stat recalculation, for both the
player and the AI (`src/pokemon.c:988-994` at the pinned SHA). Two exceptions: Hell mode
with `HELL_MODE_0_IVS_FLAG` zeroes all six, and the `speedDown` "iron pill" flag zeroes
Speed IV alone. EVs exist only when `gSaveBlock2Ptr->enableEvs` is set. Any tool offering
IV inputs is modelling something the game does not do.

## Trainer Pokemon level = the player's highest party level

`battle_main.c:1819-1827` computes `GetHighestLevelInPlayerParty() + partyData[i].lvl +
extraLevels`, and the Kotlin codegen emits no `.lvl`, so the per-mon offset is always zero;
`extraLevels` is nonzero only under `HELL_MODE_EXTRA_LEVELS_FLAG`. Levels are therefore
**derived, not parsed** — `TrainerList.textproto` has no level field at all. The codegen
also emits no `.items`, so `gTrainers[].items[]` is empty and the AI never uses healing
items.

## Trainer parties are emitted

`data/v2.65beta/trainers.json` (932 trainers, since `a97bc64`): parties with natures, EVs,
abilities and movesets across the three difficulty tiers (`ace` / `elite` / `hell`), plus
the per-trainer AI toggles `risky`, `preferStall`, `preferStatus`, `noSwitching` and
`forcedDouble`. `TrainerPartyGenerator.kt:180-194` turns those toggles into
`gTrainers[].aiFlags` on top of an always-on base set. An earlier revision of CLAUDE.md said
nothing wrote a `trainers.json`; an agent later trusted it and called real AI flags
underivable.

**`.ability` in the textproto is a real ability id, not a slot index** —
`TrainerList.proto:248` declares it `AbilityEnum ability = 5`, so parse it the same way as
every other `AbilityEnum` field. The slot index exists only downstream, in the generated C:
`TrainerPartyGenerator.kt:147-156` converts the id with
`SPECIES_MAP[species]!!.abilityList.indexOf(ability)` when emitting `gTrainers[]`, and
**omits `.ability` entirely** when that returns -1 (the mon does not have the ability the
textproto names, which the codegen reports as a validation error rather than fixing). An
earlier revision of CLAUDE.md had these two backwards.
