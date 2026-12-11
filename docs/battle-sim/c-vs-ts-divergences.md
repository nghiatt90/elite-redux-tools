# C engine vs TS sim: state-by-state divergences (B1)

- Base tree: `babe3a597367ece996b25b91693ed771bbf3aa77` (this worktree).
- TS sim (`web/src/engine/sim/`) last changed by `0016336b33ac752f32ae2f1009a5a45f9088fb01`.
- C engine: Elite Redux `eliteredux-source` at pinned `bdebcbb` + `harness_entry.patch`, mGBA harness, `ER_LEVEL=80`.
- States: 48 between-turns captures = every entry of `$ER_C_ENGINE_HOME/diff/states/manifest.json` plus `f0_t1`..`f5_t1`.
- N: sweep C 100 / TS 100 per slot (four slots); confirm C 200 / TS 200 per slot, fresh seed bases.
- Rule (copied from `diffturn_compare.py`): categorical -> two-proportion z, DIVERGE if |z|>3.5 for a category with pooled expected count >=5 in both; numeric -> categorical if <=20 distinct values, else two-sample KS, DIVERGE if p<0.001.
- Confirm procedure: a sweep DIVERGE line counts only if a rerun at N=200 with fresh seed bases flags the same `(slot, feature)` pair again. Sweep `(slot, feature)` pairs that are not re-flagged are listed under Unconfirmed.
- Result: the sweep flagged 249 DIVERGE lines (state + slot + feature) in 31 of 48 states; the confirm pass re-flagged 245 in 31 states (4 lines unconfirmed).
- Slots whose TS runs all report `legal: false` are removed from both sides before the compare; they are not counted as divergences. A state whose four slots are all illegal is listed with no comparable rows.

Feature legend (from `diffturn_compare.py:features`): `playerHp`/`foeHp` = post-turn active-mon HP; `playerDmg` = HP the player's active mon **lost** (damage taken); `foeDmg` = HP the foe's active mon **lost** (damage the player dealt); `playerKo`/`foeKo` = the pre-turn active mon fainted this turn; `first` = battler id that moved first; `foeMove` = the foe's chosen move; `playerStatus1`/`foeStatus1` = post-turn status flags; `statStages` = stage deltas pre->post; `*SpeciesAfter` = post-turn active species; `playerPpSpent`/`foePpSpent` = PP spent by the still-active battler.

The KS statistic used here steps over distinct values (a tie-safe ECDF). The one-at-a-time walk in `diffturn_compare.py` over-counts D on tied integer series; two samples differing by one observation in a 45/46 atom read D=0.54. The compare's rule line is unchanged.

The 15 per-turn features above do not include the snapshot fields classified as D items in `tools/c-engine/BRIDGE-T1.md` (`battleTypeFlags`, `mega.triggerSpriteId`, `battleEventsDone`, `battleHistory.moveHistory`, `battleHistory.moveHistoryIndex`, `battlers[*].illusion.set`); those are cited there, not re-derived here.

## Stability gate (C vs C, two seed bases, N=100)

```
STABILITY f1_t6_late_game  SUMMARY  features=60 pass=60 diverge=0 slots=[0, 1, 2, 3]
STABILITY f3_t6_ai_switch  SUMMARY  features=60 pass=60 diverge=0 slots=[0, 1, 2, 3]
STABILITY f5_t12_hazard    SUMMARY  features=60 pass=60 diverge=0 slots=[0, 1, 2, 3]
```

Damage series that vary across seeds: 5/8 (f1_t6_late_game), 4/8 (f3_t6_ai_switch), 4/8 (f5_t12_hazard), so the reseed changes outcomes on all three.

## Per-state divergence table

### `f0_t1` — fight 0, turn 1 (`turn1`)

Mechanics: _none tagged_

No confirmed divergence (sweep flagged 0; the confirm run re-flagged none of them).

### `f0_t2_mega` — fight 0, turn 2 (`mega`)

Mechanics: faint_replacement, mega

| slot | feature | C | TS | z / KS p |
|---|---|---|---|---|
| 0 | playerHp | `{"n": 200, "distinct": 45, "mean": 33.65, "min": 3, "max": 211}` | `{"n": 200, "distinct": 35, "mean": 44.78, "min": 16, "max": 211}` | numeric, KS p=1.148e-07 D=0.285 |
| 0 | foeHp | `{"226": 194, "71": 6}` | `{"325": 189, "71": 11}` | categorical, z-worst=226 +19.41 over 3 tested |
| 0 | playerDmg | `{"n": 200, "distinct": 45, "mean": 201.68, "min": 180, "max": 229}` | `{"n": 200, "distinct": 35, "mean": 195.82, "min": 179, "max": 229}` | numeric, KS p=1.882e-06 D=0.260 |
| 0 | playerStatus1 | `{"FROSTBITE": 90, "NONE": 110}` | `{"NONE": 200}` | categorical, z-worst=FROSTBITE +10.78 over 2 tested — known: secondary status import cycle |
| 0 | foeSpeciesAfter | `{"SPECIES_ALAKAZAM_MEGA_REDUX": 6, "SPECIES_DARKRAI": 194}` | `{"SPECIES_ALAKAZAM_MEGA_REDUX": 11, "SPECIES_KINGAMBIT": 189}` | categorical, z-worst=SPECIES_DARKRAI +19.41 over 3 tested |
| 1 | playerHp | `{"n": 200, "distinct": 46, "mean": 39.91, "min": 2, "max": 211}` | `{"n": 200, "distinct": 35, "mean": 44.78, "min": 16, "max": 211}` | numeric, KS p=8.909e-06 D=0.245 |
| 1 | playerDmg | `{"n": 200, "distinct": 46, "mean": 202.81, "min": 180, "max": 229}` | `{"n": 200, "distinct": 35, "mean": 195.82, "min": 179, "max": 229}` | numeric, KS p=3.192e-06 D=0.255 |
| 1 | playerStatus1 | `{"FROSTBITE": 85, "NONE": 115}` | `{"NONE": 200}` | categorical, z-worst=FROSTBITE +10.39 over 2 tested — known: secondary status import cycle |
| 2 | playerHp | `{"n": 200, "distinct": 45, "mean": 39.91, "min": 2, "max": 211}` | `{"n": 200, "distinct": 35, "mean": 44.78, "min": 16, "max": 211}` | numeric, KS p=1.466e-05 D=0.240 |
| 2 | playerDmg | `{"n": 200, "distinct": 45, "mean": 201.75, "min": 180, "max": 229}` | `{"n": 200, "distinct": 35, "mean": 195.82, "min": 179, "max": 229}` | numeric, KS p=8.909e-06 D=0.245 |
| 2 | playerStatus1 | `{"FROSTBITE": 84, "NONE": 116}` | `{"NONE": 200}` | categorical, z-worst=NONE -10.31 over 2 tested — known: secondary status import cycle |

### `f0_t4_ai_switch` — fight 0, turn 4 (`ai_switch`)

Mechanics: ai_switch, faint_replacement, mega

No confirmed divergence (sweep flagged 0; the confirm run re-flagged none of them).

### `f0_t4_status` — fight 0, turn 4 (`status`)

Mechanics: ai_switch, faint_replacement, mega, status

No confirmed divergence (sweep flagged 0; the confirm run re-flagged none of them).

### `f0_t5_late_game` — fight 0, turn 5 (`late_game`)

Mechanics: faint_replacement, late_game, mega

| slot | feature | C | TS | z / KS p |
|---|---|---|---|---|
| 3 | playerHp | `{"n": 200, "distinct": 21, "mean": 149.41, "min": 104, "max": 157}` | `{"n": 200, "distinct": 33, "mean": 170.47, "min": 99, "max": 196}` | numeric, KS p=5.36e-25 D=0.525 |

### `f0_t7_weather` — fight 0, turn 7 (`weather`)

Mechanics: faint_replacement, late_game, mega, weather

| slot | feature | C | TS | z / KS p |
|---|---|---|---|---|
| 0 | playerHp | `{"n": 200, "distinct": 2, "mean": 188.31, "min": 177, "max": 235}` | `{"n": 200, "distinct": 23, "mean": 113.24, "min": 41, "max": 126}` | numeric, KS p=1.418e-89 D=1.000 |
| 0 | playerDmg | `{"n": 200, "distinct": 2, "mean": 46.69, "min": 0, "max": 58}` | `{"n": 200, "distinct": 23, "mean": 121.76, "min": 109, "max": 194}` | numeric, KS p=1.418e-89 D=1.000 |
| 0 | foeMove | `{"MOVE_DARK_VOID": 200}` | `{"MOVE_MOONGEIST_BEAM": 200}` | categorical, z-worst=MOVE_DARK_VOID +20.00 over 2 tested |
| 0 | playerStatus1 | `{"NONE": 39, "SLEEP(2)": 50, "SLEEP(3)": 49, "SLEEP(4)": 62}` | `{"NONE": 200}` | categorical, z-worst=NONE -16.42 over 4 tested — known: secondary status import cycle |
| 1 | playerHp | `{"n": 200, "distinct": 2, "mean": 188.02, "min": 177, "max": 235}` | `{"n": 200, "distinct": 23, "mean": 113.24, "min": 41, "max": 126}` | numeric, KS p=1.418e-89 D=1.000 |
| 1 | playerDmg | `{"n": 200, "distinct": 2, "mean": 46.98, "min": 0, "max": 58}` | `{"n": 200, "distinct": 23, "mean": 121.76, "min": 109, "max": 194}` | numeric, KS p=1.418e-89 D=1.000 |
| 1 | foeMove | `{"MOVE_DARK_VOID": 200}` | `{"MOVE_MOONGEIST_BEAM": 200}` | categorical, z-worst=MOVE_DARK_VOID +20.00 over 2 tested |
| 1 | playerStatus1 | `{"NONE": 38, "SLEEP(2)": 52, "SLEEP(3)": 56, "SLEEP(4)": 54}` | `{"NONE": 200}` | categorical, z-worst=NONE -16.50 over 4 tested — known: secondary status import cycle |
| 2 | playerHp | `{"n": 200, "distinct": 2, "mean": 188.31, "min": 177, "max": 235}` | `{"n": 200, "distinct": 23, "mean": 113.24, "min": 41, "max": 126}` | numeric, KS p=1.418e-89 D=1.000 |
| 2 | foeHp | `{"1": 63, "11": 10, "13": 6, "16": 9, "18": 11, "20": 6, "23": 15, "25": 6, "275": 54, "4": 5, "6": 11, "8": 4}` | `{"1": 87, "11": 14, "13": 10, "16": 10, "18": 10, "20": 17, "23": 14, "25": 11, "4": 11, "6": 8, "8": 8}` | categorical, z-worst=275 +7.90 over 12 tested |
| 2 | playerDmg | `{"n": 200, "distinct": 2, "mean": 46.69, "min": 0, "max": 58}` | `{"n": 200, "distinct": 23, "mean": 121.76, "min": 109, "max": 194}` | numeric, KS p=1.418e-89 D=1.000 |
| 2 | foeDmg | `{"201": 6, "203": 15, "206": 6, "208": 11, "210": 9, "213": 6, "215": 10, "218": 4, "220": 11, "222": 5, "225": 63, "226": 54}` | `{"201": 11, "203": 14, "206": 17, "208": 10, "210": 10, "213": 10, "215": 14, "218": 8, "220": 8, "222": 11, "225": 87}` | categorical, z-worst=226 +7.90 over 12 tested |
| 2 | foeKo | `{"no": 146, "yes": 54}` | `{"no": 200}` | categorical, z-worst=no -7.90 over 2 tested |
| 2 | foeMove | `{"MOVE_DARK_VOID": 200}` | `{"MOVE_MOONGEIST_BEAM": 200}` | categorical, z-worst=MOVE_DARK_VOID +20.00 over 2 tested |
| 2 | playerStatus1 | `{"NONE": 39, "SLEEP(2)": 58, "SLEEP(3)": 59, "SLEEP(4)": 44}` | `{"NONE": 200}` | categorical, z-worst=NONE -16.42 over 4 tested — known: secondary status import cycle |
| 2 | foeSpeciesAfter | `{"SPECIES_DARKRAI": 146, "SPECIES_URSHIFU": 54}` | `{"SPECIES_DARKRAI": 200}` | categorical, z-worst=SPECIES_DARKRAI -7.90 over 2 tested |
| 3 | playerHp | `{"n": 200, "distinct": 2, "mean": 190.05, "min": 177, "max": 235}` | `{"n": 200, "distinct": 23, "mean": 113.64, "min": 51, "max": 126}` | numeric, KS p=1.418e-89 D=1.000 |
| 3 | playerDmg | `{"n": 200, "distinct": 2, "mean": 44.95, "min": 0, "max": 58}` | `{"n": 200, "distinct": 23, "mean": 121.36, "min": 109, "max": 184}` | numeric, KS p=1.418e-89 D=1.000 |
| 3 | foeMove | `{"MOVE_DARK_VOID": 200}` | `{"MOVE_MOONGEIST_BEAM": 200}` | categorical, z-worst=MOVE_DARK_VOID +20.00 over 2 tested |
| 3 | playerStatus1 | `{"NONE": 45, "SLEEP(2)": 54, "SLEEP(3)": 46, "SLEEP(4)": 55}` | `{"NONE": 200}` | categorical, z-worst=NONE -15.91 over 4 tested — known: secondary status import cycle |

### `f0_t8_low_hp` — fight 0, turn 8 (`low_hp`)

Mechanics: faint_replacement, late_game, low_hp, mega, weather

| slot | feature | C | TS | z / KS p |
|---|---|---|---|---|
| 0 | foeMove | `{"MOVE_DARK_VOID": 200}` | `{"MOVE_MOONGEIST_BEAM": 200}` | categorical, z-worst=MOVE_DARK_VOID +20.00 over 2 tested |
| 1 | foeMove | `{"MOVE_DARK_VOID": 200}` | `{"MOVE_MOONGEIST_BEAM": 200}` | categorical, z-worst=MOVE_DARK_VOID +20.00 over 2 tested |
| 2 | foeMove | `{"MOVE_DARK_VOID": 200}` | `{"MOVE_MOONGEIST_BEAM": 200}` | categorical, z-worst=MOVE_DARK_VOID +20.00 over 2 tested |
| 3 | playerHp | `{"n": 200, "distinct": 2, "mean": 186.28, "min": 177, "max": 235}` | `{"n": 200, "distinct": 25, "mean": 112.92, "min": 41, "max": 126}` | numeric, KS p=1.418e-89 D=1.000 |
| 3 | playerDmg | `{"n": 200, "distinct": 2, "mean": 48.72, "min": 0, "max": 58}` | `{"n": 200, "distinct": 25, "mean": 122.08, "min": 109, "max": 194}` | numeric, KS p=1.418e-89 D=1.000 |
| 3 | foeMove | `{"MOVE_DARK_VOID": 200}` | `{"MOVE_MOONGEIST_BEAM": 200}` | categorical, z-worst=MOVE_DARK_VOID +20.00 over 2 tested |
| 3 | playerStatus1 | `{"NONE": 32, "SLEEP(2)": 54, "SLEEP(3)": 55, "SLEEP(4)": 59}` | `{"NONE": 200}` | categorical, z-worst=NONE -17.02 over 4 tested — known: secondary status import cycle |

### `f0_t15_stat_stage` — fight 0, turn 15 (`stat_stage`)

Mechanics: ai_switch, faint_replacement, late_game, low_hp, mega, stat_stage

No confirmed divergence (sweep flagged 0; the confirm run re-flagged none of them).

### `f1_t1_mega` — fight 1, turn 1 (`mega`)

Mechanics: mega, weather

| slot | feature | C | TS | z / KS p |
|---|---|---|---|---|
| 2 | foeStatus1 | `{"NONE": 142, "POISON": 58}` | `{"NONE": 200}` | categorical, z-worst=NONE -8.24 over 2 tested — known: secondary status import cycle |

### `f1_t1` — fight 1, turn 1 (`turn1`)

Mechanics: mega, weather

| slot | feature | C | TS | z / KS p |
|---|---|---|---|---|
| 2 | foeStatus1 | `{"NONE": 147, "POISON": 53}` | `{"NONE": 200}` | categorical, z-worst=NONE -7.82 over 2 tested — known: secondary status import cycle |

### `f1_t2_status` — fight 1, turn 2 (`status`)

Mechanics: mega, status, weather

| slot | feature | C | TS | z / KS p |
|---|---|---|---|---|
| 0 | foeMove | `{"MOVE_OMINOUS_WIND": 99, "MOVE_SHADOW_BALL": 101}` | `{"MOVE_SHADOW_BALL": 200}` | categorical, z-worst=MOVE_OMINOUS_WIND +11.47 over 2 tested |
| 1 | foeMove | `{"MOVE_OMINOUS_WIND": 99, "MOVE_SHADOW_BALL": 101}` | `{"MOVE_SHADOW_BALL": 200}` | categorical, z-worst=MOVE_OMINOUS_WIND +11.47 over 2 tested |
| 2 | foeMove | `{"MOVE_OMINOUS_WIND": 99, "MOVE_SHADOW_BALL": 101}` | `{"MOVE_SHADOW_BALL": 200}` | categorical, z-worst=MOVE_OMINOUS_WIND +11.47 over 2 tested |
| 3 | foeMove | `{"MOVE_OMINOUS_WIND": 99, "MOVE_SHADOW_BALL": 101}` | `{"MOVE_SHADOW_BALL": 200}` | categorical, z-worst=MOVE_OMINOUS_WIND +11.47 over 2 tested |

### `f1_t3_faint_replacement` — fight 1, turn 3 (`faint_replacement`)

Mechanics: faint_replacement, mega, status, weather

| slot | feature | C | TS | z / KS p |
|---|---|---|---|---|
| 2 | playerHp | `{"211": 4, "62": 2, "64": 43, "66": 16, "68": 1, "70": 1, "71": 1, "73": 31, "75": 29, "77": 2, "79": 1, "81": 2, "82": 20, "84": 46, "86": 1}` | `{"211": 7, "60": 11, "62": 12, "64": 13, "66": 15, "68": 9, "70": 19, "71": 4, "73": 8, "75": 15, "77": 10, "79": 14, "81": 12, "82": 12, "84": 8, "86": 15, "88": 16}` | categorical, z-worst=84 +5.56 over 16 tested |
| 2 | playerDmg | `{"143": 1, "145": 46, "147": 20, "148": 2, "150": 1, "152": 2, "154": 29, "156": 31, "158": 1, "159": 1, "161": 1, "163": 16, "165": 43, "167": 2, "229": 4}` | `{"141": 16, "143": 15, "145": 8, "147": 12, "148": 12, "150": 14, "152": 10, "154": 15, "156": 8, "158": 4, "159": 19, "161": 9, "163": 15, "165": 13, "167": 12, "169": 11, "229": 7}` | categorical, z-worst=145 +5.56 over 16 tested |

### `f1_t4_stat_stage` — fight 1, turn 4 (`stat_stage`)

Mechanics: faint_replacement, mega, stat_stage, status, weather

No confirmed divergence (sweep flagged 0; the confirm run re-flagged none of them).

### `f1_t6_late_game` — fight 1, turn 6 (`late_game`)

Mechanics: faint_replacement, late_game, mega, status, weather

| slot | feature | C | TS | z / KS p |
|---|---|---|---|---|
| 3 | playerHp | `{"n": 200, "distinct": 22, "mean": 203.12, "min": 161, "max": 211}` | `{"n": 200, "distinct": 28, "mean": 221.47, "min": 166, "max": 243}` | numeric, KS p=2.865e-22 D=0.495 |

### `f1_t8_ai_switch` — fight 1, turn 8 (`ai_switch`)

Mechanics: ai_switch, faint_replacement, late_game, mega, weather

| slot | feature | C | TS | z / KS p |
|---|---|---|---|---|
| 0 | playerHp | `{"n": 200, "distinct": 24, "mean": 139.0, "min": 24, "max": 259}` | `{"n": 200, "distinct": 7, "mean": 163.04, "min": 19, "max": 235}` | numeric, KS p=1.032e-22 D=0.500 |
| 0 | playerDmg | `{"n": 200, "distinct": 24, "mean": 120.0, "min": 0, "max": 235}` | `{"n": 200, "distinct": 7, "mean": 249.88, "min": 226, "max": 259}` | numeric, KS p=6.397e-87 D=0.985 |
| 0 | playerKo | `{"no": 200}` | `{"no": 69, "yes": 131}` | categorical, z-worst=no +13.96 over 2 tested |
| 0 | foeMove | `{"MOVE_PRISMATIC_LASER": 200}` | `{"MOVE_MOONGEIST_BEAM": 200}` | categorical, z-worst=MOVE_MOONGEIST_BEAM -20.00 over 2 tested |
| 0 | playerSpeciesAfter | `{"SPECIES_KAIOSEA": 200}` | `{"SPECIES_KAIOSEA": 69, "SPECIES_SOPRANICE": 131}` | categorical, z-worst=SPECIES_KAIOSEA +13.96 over 2 tested |
| 0 | foePpSpent | `{"0": 31, "1": 169}` | `{"1": 200}` | categorical, z-worst=1 -5.80 over 2 tested |
| 1 | playerHp | `{"n": 200, "distinct": 24, "mean": 117.25, "min": 24, "max": 134}` | `{"n": 200, "distinct": 7, "mean": 163.04, "min": 19, "max": 235}` | numeric, KS p=1.132e-38 D=0.655 |
| 1 | playerDmg | `{"n": 200, "distinct": 24, "mean": 141.75, "min": 125, "max": 235}` | `{"n": 200, "distinct": 7, "mean": 249.88, "min": 226, "max": 259}` | numeric, KS p=4.807e-86 D=0.980 |
| 1 | playerKo | `{"no": 200}` | `{"no": 69, "yes": 131}` | categorical, z-worst=no +13.96 over 2 tested |
| 1 | foeMove | `{"MOVE_PRISMATIC_LASER": 200}` | `{"MOVE_MOONGEIST_BEAM": 200}` | categorical, z-worst=MOVE_MOONGEIST_BEAM -20.00 over 2 tested |
| 1 | playerSpeciesAfter | `{"SPECIES_KAIOSEA": 200}` | `{"SPECIES_KAIOSEA": 69, "SPECIES_SOPRANICE": 131}` | categorical, z-worst=SPECIES_KAIOSEA +13.96 over 2 tested |
| 2 | playerHp | `{"n": 200, "distinct": 28, "mean": 122.64, "min": 24, "max": 259}` | `{"n": 200, "distinct": 7, "mean": 163.04, "min": 19, "max": 235}` | numeric, KS p=1.344e-33 D=0.610 |
| 2 | playerDmg | `{"n": 200, "distinct": 28, "mean": 136.37, "min": 0, "max": 235}` | `{"n": 200, "distinct": 7, "mean": 249.88, "min": 226, "max": 259}` | numeric, KS p=4.807e-86 D=0.980 |
| 2 | playerKo | `{"no": 200}` | `{"no": 69, "yes": 131}` | categorical, z-worst=no +13.96 over 2 tested |
| 2 | foeMove | `{"MOVE_PRISMATIC_LASER": 200}` | `{"MOVE_MOONGEIST_BEAM": 200}` | categorical, z-worst=MOVE_MOONGEIST_BEAM -20.00 over 2 tested |
| 2 | foeStatus1 | `{"NONE": 154, "PARALYSIS": 46}` | `{"NONE": 200}` | categorical, z-worst=PARALYSIS +7.21 over 2 tested — known: secondary status import cycle |
| 2 | playerSpeciesAfter | `{"SPECIES_KAIOSEA": 200}` | `{"SPECIES_KAIOSEA": 69, "SPECIES_SOPRANICE": 131}` | categorical, z-worst=SPECIES_KAIOSEA +13.96 over 2 tested |
| 3 | playerHp | `{"n": 200, "distinct": 22, "mean": 118.14, "min": 24, "max": 134}` | `{"n": 200, "distinct": 7, "mean": 162.96, "min": 19, "max": 235}` | numeric, KS p=1.132e-38 D=0.655 |
| 3 | playerDmg | `{"n": 200, "distinct": 22, "mean": 140.85, "min": 125, "max": 235}` | `{"n": 200, "distinct": 7, "mean": 249.97, "min": 226, "max": 259}` | numeric, KS p=8.426e-88 D=0.990 |
| 3 | playerKo | `{"no": 200}` | `{"no": 69, "yes": 131}` | categorical, z-worst=no +13.96 over 2 tested |
| 3 | foeMove | `{"MOVE_PRISMATIC_LASER": 200}` | `{"MOVE_MOONGEIST_BEAM": 200}` | categorical, z-worst=MOVE_MOONGEIST_BEAM -20.00 over 2 tested |
| 3 | statStages | `{"p[2:-1,3:+1] f[-]": 200}` | `{"p[-] f[-]": 131, "p[2:-1,3:+1] f[-]": 69}` | categorical, z-worst=p[-] f[-] -13.96 over 2 tested |
| 3 | playerSpeciesAfter | `{"SPECIES_KAIOSEA": 200}` | `{"SPECIES_KAIOSEA": 69, "SPECIES_SOPRANICE": 131}` | categorical, z-worst=SPECIES_KAIOSEA +13.96 over 2 tested |

### `f1_t11_low_hp` — fight 1, turn 11 (`low_hp`)

Mechanics: faint_replacement, late_game, low_hp, mega

No confirmed divergence (sweep flagged 0; the confirm run re-flagged none of them).

### `f2_t1` — fight 2, turn 1 (`turn1`)

Mechanics: weather

| slot | feature | C | TS | z / KS p |
|---|---|---|---|---|
| 0 | playerHp | `{"n": 200, "distinct": 36, "mean": 98.31, "min": 16, "max": 211}` | `{"n": 200, "distinct": 35, "mean": 122.73, "min": 16, "max": 211}` | numeric, KS p=2.852e-09 D=0.315 |
| 0 | playerDmg | `{"n": 200, "distinct": 36, "mean": 137.75, "min": 72, "max": 235}` | `{"n": 200, "distinct": 35, "mean": 114.38, "min": 72, "max": 235}` | numeric, KS p=5.417e-09 D=0.310 |
| 2 | playerDmg | `{"n": 200, "distinct": 38, "mean": 139.58, "min": 72, "max": 235}` | `{"n": 200, "distinct": 37, "mean": 121.61, "min": 72, "max": 235}` | numeric, KS p=2.386e-05 D=0.235 |
| 3 | playerHp | `{"n": 200, "distinct": 19, "mean": 107.72, "min": 61, "max": 116}` | `{"n": 200, "distinct": 31, "mean": 131.66, "min": 55, "max": 157}` | numeric, KS p=6.628e-27 D=0.545 |

### `f2_t1_weather` — fight 2, turn 1 (`weather`)

Mechanics: weather

| slot | feature | C | TS | z / KS p |
|---|---|---|---|---|
| 2 | playerDmg | `{"n": 200, "distinct": 33, "mean": 137.84, "min": 72, "max": 235}` | `{"n": 200, "distinct": 38, "mean": 120.75, "min": 72, "max": 234}` | numeric, KS p=0.0001514 D=0.215 |
| 3 | playerHp | `{"n": 200, "distinct": 21, "mean": 107.93, "min": 58, "max": 116}` | `{"n": 200, "distinct": 31, "mean": 129.71, "min": 71, "max": 157}` | numeric, KS p=1.032e-22 D=0.500 |

### `f2_t2_mega` — fight 2, turn 2 (`mega`)

Mechanics: mega, status, weather

No confirmed divergence (sweep flagged 0; the confirm run re-flagged none of them).

### `f2_t3_faint_replacement` — fight 2, turn 3 (`faint_replacement`)

Mechanics: faint_replacement, low_hp, mega, weather

No comparable slots: every TS slot is `legal: false`. The C snapshot itself carries no move ids for the player's active mon in these states (PP is present but `moves` is all-null), so the TS has no move to pick; excluded from the compare and recorded as a run error.

### `f2_t4_ai_switch` — fight 2, turn 4 (`ai_switch`)

Mechanics: ai_switch, faint_replacement, mega, weather

No confirmed divergence (sweep flagged 0; the confirm run re-flagged none of them).

### `f2_t5_late_game` — fight 2, turn 5 (`late_game`)

Mechanics: faint_replacement, late_game, mega, weather

| slot | feature | C | TS | z / KS p |
|---|---|---|---|---|
| 0 | foeMove | `{"MOVE_DRAGON_PULSE": 200}` | `{"MOVE_BLIZZARD": 200}` | categorical, z-worst=MOVE_BLIZZARD -20.00 over 2 tested |
| 1 | foeMove | `{"MOVE_DRAGON_PULSE": 200}` | `{"MOVE_BLIZZARD": 200}` | categorical, z-worst=MOVE_BLIZZARD -20.00 over 2 tested |
| 2 | foeMove | `{"MOVE_DRAGON_PULSE": 200}` | `{"MOVE_BLIZZARD": 200}` | categorical, z-worst=MOVE_BLIZZARD -20.00 over 2 tested |
| 3 | playerHp | `{"229": 200}` | `{"2": 7, "229": 164, "235": 29}` | categorical, z-worst=229 +6.29 over 2 tested |
| 3 | foeHp | `{"75": 200}` | `{"106": 29, "75": 171}` | categorical, z-worst=106 -5.59 over 2 tested |
| 3 | playerDmg | `{"235": 200}` | `{"0": 29, "233": 7, "235": 164}` | categorical, z-worst=235 +6.29 over 2 tested |
| 3 | foeDmg | `{"31": 200}` | `{"0": 29, "31": 171}` | categorical, z-worst=0 -5.59 over 2 tested |
| 3 | playerKo | `{"yes": 200}` | `{"no": 36, "yes": 164}` | categorical, z-worst=yes +6.29 over 2 tested |
| 3 | foeMove | `{"MOVE_DRAGON_PULSE": 200}` | `{"MOVE_BLIZZARD": 200}` | categorical, z-worst=MOVE_BLIZZARD -20.00 over 2 tested |
| 3 | playerSpeciesAfter | `{"SPECIES_MR_MIME": 200}` | `{"SPECIES_KINGDRA_MEGA": 36, "SPECIES_MR_MIME": 164}` | categorical, z-worst=SPECIES_MR_MIME +6.29 over 2 tested |

### `f2_t7_stat_stage` — fight 2, turn 7 (`stat_stage`)

Mechanics: faint_replacement, late_game, low_hp, mega, stat_stage, weather

| slot | feature | C | TS | z / KS p |
|---|---|---|---|---|
| 0 | statStages | `{"p[-] f[-]": 13, "p[4:-1,5:-1] f[-]": 187}` | `{"p[-] f[-]": 200}` | categorical, z-worst=p[-] f[-] -18.74 over 2 tested |
| 1 | statStages | `{"p[2:+2] f[-]": 9, "p[4:-1,5:-1] f[-]": 191}` | `{"p[-] f[-]": 191, "p[2:+2] f[-]": 9}` | categorical, z-worst=p[-] f[-] -19.12 over 3 tested |
| 2 | statStages | `{"p[4:+1,5:+1] f[-]": 14, "p[4:-1,5:-1] f[-]": 186}` | `{"p[-] f[-]": 191, "p[4:+1,5:+1] f[-]": 9}` | categorical, z-worst=p[-] f[-] -19.12 over 3 tested |
| 3 | statStages | `{"p[-] f[-]": 9, "p[4:-1,5:-1] f[-]": 191}` | `{"p[-] f[-]": 200}` | categorical, z-worst=p[4:-1,5:-1] f[-] +19.12 over 2 tested |

### `f3_t1_mega` — fight 3, turn 1 (`mega`)

Mechanics: mega

| slot | feature | C | TS | z / KS p |
|---|---|---|---|---|
| 0 | foeHp | `{"n": 200, "distinct": 23, "mean": 237.09, "min": 185, "max": 246}` | `{"n": 200, "distinct": 21, "mean": 75.27, "min": 25, "max": 84}` | numeric, KS p=1.418e-89 D=1.000 |
| 0 | foeDmg | `{"n": 200, "distinct": 23, "mean": 87.91, "min": 79, "max": 140}` | `{"n": 200, "distinct": 21, "mean": 249.73, "min": 241, "max": 300}` | numeric, KS p=1.418e-89 D=1.000 |
| 1 | foeHp | `{"282": 8, "54": 11, "57": 21, "62": 22, "65": 10, "71": 32, "76": 11, "79": 22, "84": 23, "87": 9, "93": 31}` | `{"282": 200}` | categorical, z-worst=282 -19.22 over 10 tested |
| 1 | foeDmg | `{"232": 31, "238": 9, "241": 23, "246": 22, "249": 11, "254": 32, "260": 10, "263": 22, "268": 21, "271": 11, "325": 8}` | `{"325": 200}` | categorical, z-worst=325 -19.22 over 10 tested |
| 1 | foeKo | `{"no": 192, "yes": 8}` | `{"yes": 200}` | categorical, z-worst=no +19.22 over 2 tested |
| 1 | foeStatus1 | `{"BLEED": 99, "NONE": 101}` | `{"NONE": 200}` | categorical, z-worst=BLEED +11.47 over 2 tested — known: secondary status import cycle |
| 1 | foeSpeciesAfter | `{"SPECIES_DIALGA_ORIGIN": 192, "SPECIES_RAYQUAZA": 8}` | `{"SPECIES_RAYQUAZA": 200}` | categorical, z-worst=SPECIES_DIALGA_ORIGIN +19.22 over 2 tested |
| 2 | foeHp | `{"n": 200, "distinct": 24, "mean": 213.49, "min": 147, "max": 225}` | `{"n": 200, "distinct": 19, "mean": 57.12, "min": 3, "max": 282}` | numeric, KS p=6.397e-87 D=0.985 |
| 2 | foeDmg | `{"n": 200, "distinct": 24, "mean": 111.52, "min": 100, "max": 178}` | `{"n": 200, "distinct": 19, "mean": 272.12, "min": 262, "max": 325}` | numeric, KS p=1.418e-89 D=1.000 |
| 3 | playerHp | `{"235": 200}` | `{"235": 104, "26": 8, "29": 5, "31": 8, "33": 7, "35": 9, "37": 1, "39": 6, "43": 9, "45": 6, "47": 8, "49": 6, "51": 6, "53": 6, "55": 7, "57": 4}` | categorical, z-worst=235 +11.24 over 1 tested |
| 3 | foeHp | `{"283": 3, "286": 1, "287": 3, "290": 1, "297": 9, "298": 37, "299": 50, "300": 36, "301": 46, "302": 14}` | `{"122": 1, "123": 2, "126": 3, "135": 11, "136": 36, "137": 47, "138": 35, "139": 60, "140": 5}` | categorical, z-worst=139 -8.40 over 10 tested |
| 3 | foeDmg | `{"23": 14, "24": 46, "25": 36, "26": 50, "27": 37, "28": 9, "35": 1, "38": 3, "39": 1, "42": 3}` | `{"185": 5, "186": 60, "187": 35, "188": 47, "189": 36, "190": 11, "199": 3, "202": 2, "203": 1}` | categorical, z-worst=186 -8.40 over 10 tested |
| 3 | playerSpeciesAfter | `{"SPECIES_KINGDRA_MEGA": 200}` | `{"SPECIES_KINGDRA_MEGA": 104, "SPECIES_SCYTHER_MEGA": 96}` | categorical, z-worst=SPECIES_KINGDRA_MEGA +11.24 over 2 tested |

### `f3_t1` — fight 3, turn 1 (`turn1`)

Mechanics: mega

| slot | feature | C | TS | z / KS p |
|---|---|---|---|---|
| 0 | foeHp | `{"n": 200, "distinct": 25, "mean": 235.97, "min": 187, "max": 246}` | `{"n": 200, "distinct": 23, "mean": 74.72, "min": 25, "max": 84}` | numeric, KS p=1.418e-89 D=1.000 |
| 0 | foeDmg | `{"n": 200, "distinct": 25, "mean": 89.03, "min": 79, "max": 138}` | `{"n": 200, "distinct": 23, "mean": 250.28, "min": 241, "max": 300}` | numeric, KS p=1.418e-89 D=1.000 |
| 1 | foeHp | `{"282": 10, "51": 12, "54": 19, "60": 24, "62": 7, "68": 32, "73": 11, "76": 20, "82": 25, "84": 7, "90": 33}` | `{"282": 200}` | categorical, z-worst=282 -19.02 over 9 tested |
| 1 | foeDmg | `{"235": 33, "241": 7, "243": 25, "249": 20, "252": 11, "257": 32, "263": 7, "265": 24, "271": 19, "274": 12, "325": 10}` | `{"325": 200}` | categorical, z-worst=325 -19.02 over 9 tested |
| 1 | foeKo | `{"no": 190, "yes": 10}` | `{"yes": 200}` | categorical, z-worst=no +19.02 over 2 tested |
| 1 | foeStatus1 | `{"BLEED": 87, "NONE": 113}` | `{"NONE": 200}` | categorical, z-worst=BLEED +10.54 over 2 tested — known: secondary status import cycle |
| 1 | foeSpeciesAfter | `{"SPECIES_DIALGA_ORIGIN": 190, "SPECIES_RAYQUAZA": 10}` | `{"SPECIES_RAYQUAZA": 200}` | categorical, z-worst=SPECIES_DIALGA_ORIGIN +19.02 over 2 tested |
| 2 | foeHp | `{"n": 200, "distinct": 22, "mean": 214.31, "min": 149, "max": 225}` | `{"n": 200, "distinct": 19, "mean": 59.27, "min": 2, "max": 282}` | numeric, KS p=3.575e-85 D=0.975 |
| 2 | foeDmg | `{"n": 200, "distinct": 22, "mean": 110.69, "min": 100, "max": 176}` | `{"n": 200, "distinct": 19, "mean": 272.79, "min": 262, "max": 325}` | numeric, KS p=1.418e-89 D=1.000 |
| 3 | playerHp | `{"235": 200}` | `{"235": 97, "26": 9, "29": 7, "31": 6, "33": 5, "35": 6, "37": 7, "39": 9, "41": 4, "43": 8, "45": 7, "47": 5, "49": 5, "51": 6, "53": 6, "55": 10, "57": 3}` | categorical, z-worst=235 +11.78 over 2 tested |
| 3 | foeHp | `{"284": 5, "287": 4, "297": 9, "298": 31, "299": 54, "300": 32, "301": 49, "302": 16}` | `{"122": 1, "123": 2, "124": 2, "125": 1, "127": 1, "135": 10, "136": 38, "137": 50, "138": 41, "139": 43, "140": 11}` | categorical, z-worst=299 +7.90 over 11 tested |
| 3 | foeDmg | `{"23": 16, "24": 49, "25": 32, "26": 54, "27": 31, "28": 9, "38": 4, "41": 5}` | `{"185": 11, "186": 43, "187": 41, "188": 50, "189": 38, "190": 10, "198": 1, "200": 1, "201": 2, "202": 2, "203": 1}` | categorical, z-worst=26 +7.90 over 11 tested |
| 3 | playerSpeciesAfter | `{"SPECIES_KINGDRA_MEGA": 200}` | `{"SPECIES_KINGDRA_MEGA": 97, "SPECIES_SCYTHER_MEGA": 103}` | categorical, z-worst=SPECIES_KINGDRA_MEGA +11.78 over 2 tested |

### `f3_t2_faint_replacement` — fight 3, turn 2 (`faint_replacement`)

Mechanics: faint_replacement, mega

| slot | feature | C | TS | z / KS p |
|---|---|---|---|---|
| 0 | foeHp | `{"n": 200, "distinct": 44, "mean": 130.66, "min": 76, "max": 235}` | `{"n": 200, "distinct": 38, "mean": 194.27, "min": 73, "max": 275}` | numeric, KS p=1.058e-19 D=0.465 |
| 0 | foeDmg | `{"n": 200, "distinct": 44, "mean": 104.34, "min": 0, "max": 159}` | `{"n": 200, "distinct": 38, "mean": 168.6, "min": 0, "max": 235}` | numeric, KS p=2.865e-22 D=0.495 |
| 0 | foeKo | `{"no": 200}` | `{"no": 107, "yes": 93}` | categorical, z-worst=yes -11.01 over 2 tested |
| 0 | foeSpeciesAfter | `{"SPECIES_DIALGA_ORIGIN": 200}` | `{"SPECIES_DIALGA_ORIGIN": 107, "SPECIES_KORAIDON": 93}` | categorical, z-worst=SPECIES_KORAIDON -11.01 over 2 tested |
| 2 | foeDmg | `{"n": 200, "distinct": 29, "mean": 76.58, "min": 66, "max": 117}` | `{"n": 200, "distinct": 34, "mean": 154.87, "min": 66, "max": 235}` | numeric, KS p=1.032e-22 D=0.500 |
| 2 | foeKo | `{"no": 200}` | `{"no": 161, "yes": 39}` | categorical, z-worst=yes -6.57 over 2 tested |
| 2 | foeSpeciesAfter | `{"SPECIES_DIALGA_ORIGIN": 200}` | `{"SPECIES_DIALGA_ORIGIN": 161, "SPECIES_KORAIDON": 39}` | categorical, z-worst=SPECIES_KORAIDON -6.57 over 2 tested |
| 3 | foeHp | `{"n": 200, "distinct": 75, "mean": 101.86, "min": 54, "max": 146}` | `{"n": 200, "distinct": 52, "mean": 186.24, "min": 63, "max": 275}` | numeric, KS p=2.865e-22 D=0.495 |
| 3 | foeDmg | `{"n": 200, "distinct": 75, "mean": 133.14, "min": 89, "max": 181}` | `{"n": 200, "distinct": 52, "mean": 184.88, "min": 103, "max": 235}` | numeric, KS p=2.865e-22 D=0.495 |
| 3 | foeKo | `{"no": 200}` | `{"no": 101, "yes": 99}` | categorical, z-worst=no +11.47 over 2 tested |
| 3 | foeSpeciesAfter | `{"SPECIES_DIALGA_ORIGIN": 200}` | `{"SPECIES_DIALGA_ORIGIN": 101, "SPECIES_KORAIDON": 99}` | categorical, z-worst=SPECIES_DIALGA_ORIGIN +11.47 over 2 tested |

### `f3_t2_status` — fight 3, turn 2 (`status`)

Mechanics: faint_replacement, mega, status

No comparable slots: every TS slot is `legal: false`. The C snapshot itself carries no move ids for the player's active mon in these states (PP is present but `moves` is all-null), so the TS has no move to pick; excluded from the compare and recorded as a run error.

### `f3_t4_weather` — fight 3, turn 4 (`weather`)

Mechanics: faint_replacement, late_game, mega, weather

| slot | feature | C | TS | z / KS p |
|---|---|---|---|---|
| 0 | foeHp | `{"179": 200}` | `{"17": 200}` | categorical, z-worst=17 -20.00 over 2 tested |
| 0 | foeDmg | `{"0": 200}` | `{"162": 200}` | categorical, z-worst=0 +20.00 over 2 tested |
| 1 | foeHp | `{"179": 200}` | `{"17": 200}` | categorical, z-worst=17 -20.00 over 2 tested |
| 1 | foeDmg | `{"0": 200}` | `{"162": 200}` | categorical, z-worst=0 +20.00 over 2 tested |
| 2 | foeHp | `{"179": 200}` | `{"17": 200}` | categorical, z-worst=17 -20.00 over 2 tested |
| 2 | foeDmg | `{"0": 200}` | `{"162": 200}` | categorical, z-worst=0 +20.00 over 2 tested |
| 3 | foeHp | `{"179": 200}` | `{"17": 200}` | categorical, z-worst=17 -20.00 over 2 tested |
| 3 | foeDmg | `{"0": 200}` | `{"162": 200}` | categorical, z-worst=0 +20.00 over 2 tested |

### `f3_t6_ai_switch` — fight 3, turn 6 (`ai_switch`)

Mechanics: ai_switch, faint_replacement, late_game, mega, stat_stage, weather

No confirmed divergence (sweep flagged 0; the confirm run re-flagged none of them).

### `f3_t7_low_hp` — fight 3, turn 7 (`low_hp`)

Mechanics: faint_replacement, late_game, low_hp, mega, stat_stage

No confirmed divergence (sweep flagged 0; the confirm run re-flagged none of them).

### `f3_t11_lock` — fight 3, turn 11 (`lock`)

Mechanics: faint_replacement, late_game, lock, mega

| slot | feature | C | TS | z / KS p |
|---|---|---|---|---|
| 0 | first | `{"0": 93, "none": 107}` | `{"1": 200}` | categorical, z-worst=1 -20.00 over 3 tested |
| 0 | foeMove | `{"NONE": 200}` | `{"MOVE_FREEZE_SHOCK": 200}` | categorical, z-worst=MOVE_FREEZE_SHOCK -20.00 over 2 tested |
| 0 | playerStatus1 | `{"FROSTBITE": 8, "NONE": 169, "PARALYSIS": 23}` | `{"NONE": 200}` | categorical, z-worst=NONE -5.80 over 2 tested — known: secondary status import cycle |
| 1 | first | `{"0": 104, "none": 96}` | `{"1": 200}` | categorical, z-worst=1 -20.00 over 3 tested |
| 1 | foeMove | `{"NONE": 200}` | `{"MOVE_FREEZE_SHOCK": 200}` | categorical, z-worst=MOVE_FREEZE_SHOCK -20.00 over 2 tested |
| 2 | first | `{"0": 95, "none": 105}` | `{"1": 200}` | categorical, z-worst=1 -20.00 over 3 tested |
| 2 | foeMove | `{"NONE": 200}` | `{"MOVE_FREEZE_SHOCK": 200}` | categorical, z-worst=MOVE_FREEZE_SHOCK -20.00 over 2 tested |
| 2 | playerStatus1 | `{"FROSTBITE": 7, "NONE": 177, "PARALYSIS": 16}` | `{"NONE": 200}` | categorical, z-worst=NONE -4.94 over 2 tested — known: secondary status import cycle |
| 3 | first | `{"0": 98, "none": 102}` | `{"1": 200}` | categorical, z-worst=1 -20.00 over 3 tested |
| 3 | foeMove | `{"NONE": 200}` | `{"MOVE_FREEZE_SHOCK": 200}` | categorical, z-worst=MOVE_FREEZE_SHOCK -20.00 over 2 tested |

### `f4_t1_terrain` — fight 4, turn 1 (`terrain`)

Mechanics: terrain

| slot | feature | C | TS | z / KS p |
|---|---|---|---|---|
| 0 | foeHp | `{"262": 195, "285": 5}` | `{"285": 7, "370": 193}` | categorical, z-worst=262 +19.51 over 3 tested |
| 0 | statStages | `{"p[-] f[-]": 5, "p[-] f[1:+1]": 195}` | `{"p[-] f[-]": 200}` | categorical, z-worst=p[-] f[1:+1] +19.51 over 2 tested |
| 0 | foeSpeciesAfter | `{"SPECIES_MEWTWO_MEGA_Y": 5, "SPECIES_ZACIAN_CROWNED_SWORD": 195}` | `{"SPECIES_KARTANA_FALLEN": 193, "SPECIES_MEWTWO_MEGA_Y": 7}` | categorical, z-worst=SPECIES_ZACIAN_CROWNED_SWORD +19.51 over 3 tested |
| 1 | foeHp | `{"13": 16, "16": 17, "19": 16, "22": 17, "24": 8, "262": 15, "27": 15, "285": 2, "30": 20, "33": 14, "35": 10, "38": 12, "41": 8, "43": 9, "46": 3, "49": 1, "52": 5, "54": 12}` | `{"13": 14, "16": 16, "19": 13, "22": 9, "24": 7, "27": 8, "285": 7, "30": 13, "33": 8, "35": 20, "370": 14, "38": 12, "41": 7, "43": 13, "46": 8, "49": 11, "52": 6, "54": 14}` | categorical, z-worst=262 +3.95 over 18 tested |
| 2 | foeHp | `{"262": 198, "285": 2}` | `{"285": 7, "370": 193}` | categorical, z-worst=262 +19.80 over 2 tested |
| 2 | statStages | `{"p[-] f[-]": 2, "p[-] f[1:+1]": 11, "p[3:+1] f[1:+1]": 187}` | `{"p[-] f[-]": 17, "p[3:+1] f[-]": 183}` | categorical, z-worst=p[3:+1] f[1:+1] +18.74 over 4 tested |
| 2 | foeSpeciesAfter | `{"SPECIES_MEWTWO_MEGA_Y": 2, "SPECIES_ZACIAN_CROWNED_SWORD": 198}` | `{"SPECIES_KARTANA_FALLEN": 193, "SPECIES_MEWTWO_MEGA_Y": 7}` | categorical, z-worst=SPECIES_ZACIAN_CROWNED_SWORD +19.80 over 2 tested |
| 3 | playerHp | `{"n": 200, "distinct": 21, "mean": 71.11, "min": 1, "max": 235}` | `{"n": 200, "distinct": 18, "mean": 52.48, "min": 20, "max": 235}` | numeric, KS p=4.85e-71 D=0.890 |
| 3 | foeHp | `{"n": 200, "distinct": 1, "mean": 285.0, "min": 285, "max": 285}` | `{"n": 200, "distinct": 43, "mean": 67.98, "min": 5, "max": 370}` | numeric, KS p=3.377e-79 D=0.940 |
| 3 | playerDmg | `{"n": 200, "distinct": 21, "mean": 143.41, "min": 130, "max": 211}` | `{"n": 200, "distinct": 18, "mean": 165.56, "min": 0, "max": 211}` | numeric, KS p=1.929e-73 D=0.905 |
| 3 | foeDmg | `{"n": 200, "distinct": 1, "mean": 0.0, "min": 0, "max": 0}` | `{"n": 200, "distinct": 43, "mean": 239.22, "min": 216, "max": 285}` | numeric, KS p=1.418e-89 D=1.000 |
| 3 | statStages | `{"p[-] f[-]": 200}` | `{"p[-] f[-]": 6, "p[3:+1] f[-]": 194}` | categorical, z-worst=p[-] f[-] +19.41 over 2 tested |
| 3 | playerPpSpent | `{"0": 197}` | `{"1": 194}` | categorical, z-worst=0 +19.77 over 2 tested |

### `f4_t1` — fight 4, turn 1 (`turn1`)

Mechanics: terrain

| slot | feature | C | TS | z / KS p |
|---|---|---|---|---|
| 0 | foeHp | `{"262": 198, "285": 2}` | `{"285": 4, "370": 196}` | categorical, z-worst=262 +19.80 over 2 tested |
| 0 | statStages | `{"p[-] f[-]": 2, "p[-] f[1:+1]": 198}` | `{"p[-] f[-]": 200}` | categorical, z-worst=p[-] f[-] -19.80 over 2 tested |
| 0 | foeSpeciesAfter | `{"SPECIES_MEWTWO_MEGA_Y": 2, "SPECIES_ZACIAN_CROWNED_SWORD": 198}` | `{"SPECIES_KARTANA_FALLEN": 196, "SPECIES_MEWTWO_MEGA_Y": 4}` | categorical, z-worst=SPECIES_ZACIAN_CROWNED_SWORD +19.80 over 2 tested |
| 1 | foeHp | `{"13": 9, "16": 10, "19": 9, "22": 8, "24": 11, "262": 16, "27": 16, "285": 2, "30": 18, "33": 16, "35": 16, "38": 12, "41": 13, "43": 13, "46": 8, "49": 7, "52": 8, "54": 8}` | `{"13": 6, "16": 11, "19": 10, "22": 10, "24": 18, "27": 13, "285": 4, "30": 15, "33": 16, "35": 11, "370": 18, "38": 9, "41": 11, "43": 14, "46": 3, "49": 8, "52": 11, "54": 12}` | categorical, z-worst=370 -4.34 over 18 tested |
| 1 | foeSpeciesAfter | `{"SPECIES_MEWTWO_MEGA_Y": 184, "SPECIES_ZACIAN_CROWNED_SWORD": 16}` | `{"SPECIES_KARTANA_FALLEN": 18, "SPECIES_MEWTWO_MEGA_Y": 182}` | categorical, z-worst=SPECIES_KARTANA_FALLEN -4.34 over 3 tested |
| 2 | foeHp | `{"262": 196, "285": 4}` | `{"285": 4, "370": 196}` | categorical, z-worst=262 +19.60 over 2 tested |
| 2 | statStages | `{"p[-] f[-]": 4, "p[-] f[1:+1]": 8, "p[3:+1] f[1:+1]": 188}` | `{"p[-] f[-]": 17, "p[3:+1] f[-]": 183}` | categorical, z-worst=p[3:+1] f[1:+1] +18.83 over 3 tested |
| 2 | foeSpeciesAfter | `{"SPECIES_MEWTWO_MEGA_Y": 4, "SPECIES_ZACIAN_CROWNED_SWORD": 196}` | `{"SPECIES_KARTANA_FALLEN": 196, "SPECIES_MEWTWO_MEGA_Y": 4}` | categorical, z-worst=SPECIES_KARTANA_FALLEN -19.60 over 2 tested |
| 3 | playerHp | `{"n": 200, "distinct": 21, "mean": 72.89, "min": 1, "max": 235}` | `{"n": 200, "distinct": 18, "mean": 45.42, "min": 20, "max": 235}` | numeric, KS p=6.997e-76 D=0.920 |
| 3 | foeHp | `{"n": 200, "distinct": 1, "mean": 285.0, "min": 285, "max": 285}` | `{"n": 200, "distinct": 42, "mean": 61.3, "min": 7, "max": 370}` | numeric, KS p=1.918e-83 D=0.965 |
| 3 | playerDmg | `{"n": 200, "distinct": 21, "mean": 143.99, "min": 130, "max": 211}` | `{"n": 200, "distinct": 18, "mean": 171.45, "min": 0, "max": 211}` | numeric, KS p=6.997e-76 D=0.920 |
| 3 | foeDmg | `{"n": 200, "distinct": 1, "mean": 0.0, "min": 0, "max": 0}` | `{"n": 200, "distinct": 42, "mean": 236.66, "min": 217, "max": 285}` | numeric, KS p=1.418e-89 D=1.000 |
| 3 | statStages | `{"p[-] f[-]": 200}` | `{"p[-] f[-]": 5, "p[3:+1] f[-]": 195}` | categorical, z-worst=p[3:+1] f[-] -19.51 over 2 tested |
| 3 | playerPpSpent | `{"0": 195}` | `{"1": 195}` | categorical, z-worst=0 +19.75 over 2 tested |

### `f4_t2_mega` — fight 4, turn 2 (`mega`)

Mechanics: ai_switch, faint_replacement, mega, stat_stage, terrain

No comparable slots: every TS slot is `legal: false`. The C snapshot itself carries no move ids for the player's active mon in these states (PP is present but `moves` is all-null), so the TS has no move to pick; excluded from the compare and recorded as a run error.

### `f4_t3_late_game` — fight 4, turn 3 (`late_game`)

Mechanics: faint_replacement, late_game, mega, stat_stage, terrain

No confirmed divergence (sweep flagged 0; the confirm run re-flagged none of them).

### `f4_t4_status` — fight 4, turn 4 (`status`)

Mechanics: faint_replacement, low_hp, mega, status, terrain

| slot | feature | C | TS | z / KS p |
|---|---|---|---|---|
| 0 | foeHp | `{"262": 200}` | `{"243": 200}` | categorical, z-worst=243 -20.00 over 2 tested |
| 0 | statStages | `{"p[-] f[1:+1]": 200}` | `{"p[-] f[1:+1]": 10, "p[-] f[4:+1]": 190}` | categorical, z-worst=p[-] f[1:+1] +19.02 over 2 tested |
| 0 | foeSpeciesAfter | `{"SPECIES_ZACIAN_CROWNED_SWORD": 200}` | `{"SPECIES_METAGROSS": 200}` | categorical, z-worst=SPECIES_METAGROSS -20.00 over 2 tested |
| 1 | foeHp | `{"262": 200}` | `{"243": 200}` | categorical, z-worst=243 -20.00 over 2 tested |
| 1 | statStages | `{"p[-] f[1:+1]": 200}` | `{"p[-] f[1:+1]": 10, "p[-] f[4:+1]": 190}` | categorical, z-worst=p[-] f[1:+1] +19.02 over 2 tested |
| 1 | foeSpeciesAfter | `{"SPECIES_ZACIAN_CROWNED_SWORD": 200}` | `{"SPECIES_METAGROSS": 200}` | categorical, z-worst=SPECIES_METAGROSS -20.00 over 2 tested |
| 2 | foeHp | `{"262": 200}` | `{"243": 200}` | categorical, z-worst=243 -20.00 over 2 tested |
| 2 | statStages | `{"p[-] f[1:+1]": 200}` | `{"p[-] f[1:+1]": 10, "p[-] f[4:+1]": 190}` | categorical, z-worst=p[-] f[1:+1] +19.02 over 2 tested |
| 2 | foeSpeciesAfter | `{"SPECIES_ZACIAN_CROWNED_SWORD": 200}` | `{"SPECIES_METAGROSS": 200}` | categorical, z-worst=SPECIES_METAGROSS -20.00 over 2 tested |
| 3 | foeHp | `{"262": 200}` | `{"243": 200}` | categorical, z-worst=243 -20.00 over 2 tested |
| 3 | statStages | `{"p[-] f[1:+1]": 200}` | `{"p[-] f[1:+1]": 10, "p[-] f[4:+1]": 190}` | categorical, z-worst=p[-] f[1:+1] +19.02 over 2 tested |
| 3 | foeSpeciesAfter | `{"SPECIES_ZACIAN_CROWNED_SWORD": 200}` | `{"SPECIES_METAGROSS": 200}` | categorical, z-worst=SPECIES_METAGROSS -20.00 over 2 tested |

### `f4_t5_low_hp` — fight 4, turn 5 (`low_hp`)

Mechanics: faint_replacement, late_game, low_hp, mega, stat_stage, terrain

No confirmed divergence (sweep flagged 0; the confirm run re-flagged none of them).

### `f4_t5_weather` — fight 4, turn 5 (`weather`)

Mechanics: ai_switch, faint_replacement, late_game, low_hp, mega, stat_stage, terrain, weather

| slot | feature | C | TS | z / KS p |
|---|---|---|---|---|
| 0 | foeHp | `{"370": 200}` | `{"243": 200}` | categorical, z-worst=243 -20.00 over 2 tested |
| 0 | statStages | `{"p[-] f[1:-1]": 200}` | `{"p[-] f[1:-1,4:+1]": 200}` | categorical, z-worst=p[-] f[1:-1,4:+1] -20.00 over 2 tested |
| 0 | foeSpeciesAfter | `{"SPECIES_KARTANA_FALLEN": 200}` | `{"SPECIES_METAGROSS": 200}` | categorical, z-worst=SPECIES_KARTANA_FALLEN +20.00 over 2 tested |

### `f5_t1` — fight 5, turn 1 (`turn1`)

Mechanics: _none tagged_

No confirmed divergence (sweep flagged 0; the confirm run re-flagged none of them).

### `f5_t2_mega` — fight 5, turn 2 (`mega`)

Mechanics: mega

| slot | feature | C | TS | z / KS p |
|---|---|---|---|---|
| 0 | playerHp | `{"283": 135, "299": 65}` | `{"283": 185, "299": 15}` | categorical, z-worst=283 -6.25 over 2 tested |
| 0 | playerDmg | `{"0": 65, "299": 135}` | `{"0": 15, "299": 185}` | categorical, z-worst=0 +6.25 over 2 tested |
| 0 | playerKo | `{"no": 65, "yes": 135}` | `{"no": 15, "yes": 185}` | categorical, z-worst=no +6.25 over 2 tested |
| 0 | playerSpeciesAfter | `{"SPECIES_KANGASKHAN_MEGA": 135, "SPECIES_RHYPERIOR": 65}` | `{"SPECIES_KANGASKHAN_MEGA": 185, "SPECIES_RHYPERIOR": 15}` | categorical, z-worst=SPECIES_KANGASKHAN_MEGA -6.25 over 2 tested |
| 0 | foePpSpent | `{"0": 55, "1": 145}` | `{"1": 200}` | categorical, z-worst=1 -7.99 over 2 tested |

### `f5_t3_faint_replacement` — fight 5, turn 3 (`faint_replacement`)

Mechanics: faint_replacement, mega

| slot | feature | C | TS | z / KS p |
|---|---|---|---|---|
| 0 | playerHp | `{"283": 200}` | `{"101": 13, "103": 22, "105": 8, "107": 7, "109": 11, "111": 19, "113": 12, "82": 17, "85": 6, "87": 10, "89": 14, "91": 15, "93": 13, "95": 10, "97": 15, "99": 8}` | categorical, z-worst=283 +20.00 over 13 tested |
| 0 | playerDmg | `{"0": 200}` | `{"170": 12, "172": 19, "174": 11, "176": 7, "178": 8, "180": 22, "182": 13, "184": 8, "186": 15, "188": 10, "190": 13, "192": 15, "194": 14, "196": 10, "198": 6, "201": 17}` | categorical, z-worst=0 +20.00 over 13 tested |
| 0 | foePpSpent | `{"0": 200}` | `{"1": 200}` | categorical, z-worst=0 +20.00 over 2 tested |

### `f5_t7_stat_stage` — fight 5, turn 7 (`stat_stage`)

Mechanics: faint_replacement, low_hp, mega, stat_stage

| slot | feature | C | TS | z / KS p |
|---|---|---|---|---|
| 1 | foeHp | `{"243": 200}` | `{"314": 200}` | categorical, z-worst=243 +20.00 over 2 tested |
| 1 | foeSpeciesAfter | `{"SPECIES_CHIEN_PAO": 200}` | `{"SPECIES_KYUREM_WHITE": 200}` | categorical, z-worst=SPECIES_CHIEN_PAO +20.00 over 2 tested |

### `f5_t11_late_game` — fight 5, turn 11 (`late_game`)

Mechanics: faint_replacement, late_game, mega

| slot | feature | C | TS | z / KS p |
|---|---|---|---|---|
| 0 | playerHp | `{"n": 200, "distinct": 29, "mean": 135.25, "min": 37, "max": 573}` | `{"n": 200, "distinct": 17, "mean": 77.2, "min": 33, "max": 573}` | numeric, KS p=1.032e-22 D=0.500 |
| 0 | playerDmg | `{"n": 200, "distinct": 29, "mean": 188.67, "min": 0, "max": 301}` | `{"n": 200, "distinct": 17, "mean": 249.58, "min": 227, "max": 301}` | numeric, KS p=3.679e-23 D=0.505 |
| 0 | foeMove | `{"MOVE_BLIZZARD": 200}` | `{"MOVE_SPARKLING_ARIA": 200}` | categorical, z-worst=MOVE_BLIZZARD +20.00 over 2 tested |
| 1 | playerHp | `{"n": 200, "distinct": 30, "mean": 117.67, "min": 37, "max": 573}` | `{"n": 200, "distinct": 17, "mean": 79.94, "min": 33, "max": 573}` | numeric, KS p=4.767e-15 D=0.405 |
| 1 | playerDmg | `{"n": 200, "distinct": 30, "mean": 197.66, "min": 0, "max": 301}` | `{"n": 200, "distinct": 17, "mean": 249.72, "min": 227, "max": 301}` | numeric, KS p=6.566e-17 D=0.430 |
| 1 | foeMove | `{"MOVE_BLIZZARD": 200}` | `{"MOVE_SPARKLING_ARIA": 200}` | categorical, z-worst=MOVE_BLIZZARD +20.00 over 2 tested |
| 2 | playerHp | `{"n": 200, "distinct": 30, "mean": 138.56, "min": 37, "max": 573}` | `{"n": 200, "distinct": 17, "mean": 80.67, "min": 33, "max": 573}` | numeric, KS p=4.533e-24 D=0.515 |
| 2 | foeHp | `{"n": 200, "distinct": 32, "mean": 204.93, "min": 146, "max": 268}` | `{"n": 200, "distinct": 6, "mean": 244.9, "min": 239, "max": 268}` | numeric, KS p=9.043e-57 D=0.795 |
| 2 | playerDmg | `{"n": 200, "distinct": 30, "mean": 199.69, "min": 0, "max": 301}` | `{"n": 200, "distinct": 17, "mean": 248.99, "min": 227, "max": 301}` | numeric, KS p=1.032e-22 D=0.500 |
| 2 | foeDmg | `{"n": 200, "distinct": 32, "mean": 63.07, "min": 0, "max": 122}` | `{"n": 200, "distinct": 6, "mean": 23.1, "min": 0, "max": 29}` | numeric, KS p=9.043e-57 D=0.795 |
| 2 | foeMove | `{"MOVE_BLIZZARD": 200}` | `{"MOVE_SPARKLING_ARIA": 200}` | categorical, z-worst=MOVE_BLIZZARD +20.00 over 2 tested |
| 2 | playerStatus1 | `{"FROSTBITE": 33, "NONE": 167}` | `{"NONE": 200}` | categorical, z-worst=FROSTBITE +6.00 over 2 tested — known: secondary status import cycle |
| 2 | foeStatus1 | `{"BURN": 61, "NONE": 139}` | `{"NONE": 200}` | categorical, z-worst=NONE -8.48 over 2 tested — known: secondary status import cycle |
| 3 | foeMove | `{"MOVE_BLIZZARD": 200}` | `{"MOVE_SPARKLING_ARIA": 200}` | categorical, z-worst=MOVE_BLIZZARD +20.00 over 2 tested |

### `f5_t12_hazard` — fight 5, turn 12 (`hazard`)

Mechanics: faint_replacement, hazard, late_game, mega

| slot | feature | C | TS | z / KS p |
|---|---|---|---|---|
| 0 | playerHp | `{"n": 200, "distinct": 31, "mean": 120.72, "min": 37, "max": 573}` | `{"n": 200, "distinct": 17, "mean": 66.33, "min": 33, "max": 573}` | numeric, KS p=4.054e-20 D=0.470 |
| 0 | playerDmg | `{"n": 200, "distinct": 31, "mean": 200.34, "min": 0, "max": 301}` | `{"n": 200, "distinct": 17, "mean": 249.0, "min": 227, "max": 301}` | numeric, KS p=2.735e-19 D=0.460 |
| 0 | foeMove | `{"MOVE_BLIZZARD": 200}` | `{"MOVE_SPARKLING_ARIA": 200}` | categorical, z-worst=MOVE_BLIZZARD +20.00 over 2 tested |
| 0 | playerStatus1 | `{"FROSTBITE": 34, "NONE": 166}` | `{"NONE": 200}` | categorical, z-worst=NONE -6.10 over 2 tested — known: secondary status import cycle |
| 1 | playerHp | `{"n": 200, "distinct": 29, "mean": 115.47, "min": 37, "max": 573}` | `{"n": 200, "distinct": 17, "mean": 68.44, "min": 33, "max": 573}` | numeric, KS p=1.815e-25 D=0.530 |
| 1 | playerDmg | `{"n": 200, "distinct": 29, "mean": 202.72, "min": 0, "max": 301}` | `{"n": 200, "distinct": 17, "mean": 249.75, "min": 227, "max": 301}` | numeric, KS p=1.815e-25 D=0.530 |
| 1 | foeMove | `{"MOVE_BLIZZARD": 200}` | `{"MOVE_SPARKLING_ARIA": 200}` | categorical, z-worst=MOVE_BLIZZARD +20.00 over 2 tested |
| 1 | playerStatus1 | `{"FROSTBITE": 33, "NONE": 167}` | `{"NONE": 200}` | categorical, z-worst=FROSTBITE +6.00 over 2 tested — known: secondary status import cycle |
| 2 | playerHp | `{"n": 200, "distinct": 29, "mean": 122.42, "min": 37, "max": 573}` | `{"n": 200, "distinct": 17, "mean": 86.55, "min": 33, "max": 573}` | numeric, KS p=1.058e-19 D=0.465 |
| 2 | foeHp | `{"n": 200, "distinct": 33, "mean": 200.43, "min": 148, "max": 268}` | `{"n": 200, "distinct": 6, "mean": 245.72, "min": 239, "max": 268}` | numeric, KS p=7.772e-65 D=0.850 |
| 2 | playerDmg | `{"n": 200, "distinct": 29, "mean": 198.63, "min": 0, "max": 301}` | `{"n": 200, "distinct": 17, "mean": 248.84, "min": 227, "max": 301}` | numeric, KS p=7.875e-22 D=0.490 |
| 2 | foeDmg | `{"n": 200, "distinct": 33, "mean": 67.57, "min": 0, "max": 120}` | `{"n": 200, "distinct": 6, "mean": 22.28, "min": 0, "max": 29}` | numeric, KS p=7.772e-65 D=0.850 |
| 2 | foeMove | `{"MOVE_BLIZZARD": 200}` | `{"MOVE_SPARKLING_ARIA": 200}` | categorical, z-worst=MOVE_BLIZZARD +20.00 over 2 tested |
| 2 | playerStatus1 | `{"FROSTBITE": 36, "NONE": 164}` | `{"NONE": 200}` | categorical, z-worst=NONE -6.29 over 2 tested — known: secondary status import cycle |
| 2 | foeStatus1 | `{"BURN": 65, "NONE": 135}` | `{"NONE": 200}` | categorical, z-worst=BURN +8.81 over 2 tested — known: secondary status import cycle |
| 3 | foeMove | `{"MOVE_BLIZZARD": 200}` | `{"MOVE_SPARKLING_ARIA": 200}` | categorical, z-worst=MOVE_BLIZZARD +20.00 over 2 tested |

### `f5_t13_status` — fight 5, turn 13 (`status`)

Mechanics: faint_replacement, hazard, late_game, low_hp, mega, status

| slot | feature | C | TS | z / KS p |
|---|---|---|---|---|
| 2 | foeHp | `{"100": 1, "101": 1, "102": 1, "103": 2, "105": 1, "112": 2, "113": 4, "114": 8, "115": 29, "116": 30, "117": 29, "118": 33, "119": 25, "120": 4, "152": 29, "97": 1}` | `{"138": 18, "139": 93, "140": 59, "152": 30}` | categorical, z-worst=139 -11.01 over 9 tested |
| 2 | foeDmg | `{"23": 29, "55": 4, "56": 25, "57": 33, "58": 29, "59": 30, "60": 29, "61": 8, "62": 4, "63": 2, "70": 1, "72": 2, "73": 1, "74": 1, "75": 1, "78": 1}` | `{"23": 30, "35": 59, "36": 93, "37": 18}` | categorical, z-worst=36 -11.01 over 9 tested |

### `f5_t15_lock` — fight 5, turn 15 (`lock`)

Mechanics: faint_replacement, hazard, late_game, lock, mega, status

| slot | feature | C | TS | z / KS p |
|---|---|---|---|---|
| 0 | playerHp | `{"559": 8, "562": 10, "566": 11, "569": 10, "573": 161}` | `{"573": 200}` | categorical, z-worst=573 -6.57 over 4 tested |
| 0 | foeHp | `{"243": 128, "3": 72}` | `{"26": 200}` | categorical, z-worst=26 -20.00 over 3 tested |
| 0 | playerDmg | `{"0": 161, "11": 10, "14": 8, "4": 10, "7": 11}` | `{"0": 200}` | categorical, z-worst=0 -6.57 over 4 tested |
| 0 | foeDmg | `{"126": 72, "129": 128}` | `{"103": 200}` | categorical, z-worst=103 -20.00 over 3 tested |
| 0 | foeKo | `{"no": 72, "yes": 128}` | `{"no": 200}` | categorical, z-worst=no -13.72 over 2 tested |
| 0 | foeMove | `{"MOVE_BLIZZARD": 200}` | `{"MOVE_SPARKLING_ARIA": 200}` | categorical, z-worst=MOVE_BLIZZARD +20.00 over 2 tested |
| 0 | foeStatus1 | `{"BURN": 72, "POISON": 128}` | `{"BURN": 200}` | categorical, z-worst=BURN -13.72 over 2 tested — known: secondary status import cycle |
| 0 | foeSpeciesAfter | `{"SPECIES_CHIEN_PAO": 128, "SPECIES_LAPRAS_MEGA": 72}` | `{"SPECIES_LAPRAS_MEGA": 200}` | categorical, z-worst=SPECIES_CHIEN_PAO +13.72 over 2 tested |
| 0 | playerPpSpent | `{"1": 200}` | `{"0": 200}` | categorical, z-worst=0 -20.00 over 2 tested |
| 0 | foePpSpent | `{"1": 72}` | `{"0": 200}` | categorical, z-worst=0 -16.49 over 2 tested |

### `f5_t17_ai_switch` — fight 5, turn 17 (`ai_switch`)

Mechanics: ai_switch, faint_replacement, hazard, late_game, lock, mega, status

No confirmed divergence (sweep flagged 0; the confirm run re-flagged none of them).

### `f5_t19_weather` — fight 5, turn 19 (`weather`)

Mechanics: faint_replacement, hazard, late_game, mega, status, weather

| slot | feature | C | TS | z / KS p |
|---|---|---|---|---|
| 0 | playerHp | `{"n": 200, "distinct": 23, "mean": 441.61, "min": 231, "max": 473}` | `{"n": 200, "distinct": 22, "mean": 376.0, "min": 218, "max": 403}` | numeric, KS p=1.23e-72 D=0.900 |
| 0 | foeHp | `{"195": 14, "58": 186}` | `{"195": 200}` | categorical, z-worst=195 -18.65 over 2 tested |
| 0 | playerDmg | `{"n": 200, "distinct": 23, "mean": 131.4, "min": 100, "max": 342}` | `{"n": 200, "distinct": 22, "mean": 197.0, "min": 170, "max": 355}` | numeric, KS p=1.23e-72 D=0.900 |
| 0 | foeDmg | `{"206": 186, "69": 14}` | `{"69": 200}` | categorical, z-worst=206 +18.65 over 2 tested |
| 0 | foeStatus1 | `{"TOXIC_POISON\|TOXIC_TURN(2)": 14, "TOXIC_POISON\|TOXIC_TURN(3)": 186}` | `{"TOXIC_POISON\|TOXIC_TURN(2)": 200}` | categorical, z-worst=TOXIC_POISON\|TOXIC_TURN(2) -18.65 over 2 tested — known: secondary status import cycle |

## Unconfirmed (flagged once at N=100, not re-flagged at N=200)

- `f2_t1_weather` slot 2 `playerHp` — sweep: numeric, KS p=2.446e-05 D=0.330
- `f4_t1_terrain` slot 1 `foeDmg` — sweep: categorical, z-worst=244 +3.62 over 12 tested
- `f4_t1` slot 2 `playerDmg` — sweep: categorical, z-worst=142 -3.88 over 10 tested
- `f4_t1` slot 2 `playerHp` — sweep: categorical, z-worst=69 -3.88 over 10 tested

## Whole-battle comparison (random-move policy, C vs TS)

Policy identical to the speed bench: seeded uniform random over usable moves, no voluntary switches, first-alive forced replacement, the game's own AI for the foe, turn cap 100. C: `bench_c.py` `play_random` through `bench_c.job`, N=100 per fight, 4 processes, seed base 7,000,000 + fight*10,000. TS: `ts/speed.test.ts`, N=200 per fight, NDEC=0, seed base 8,000,000 + fight*10,000. Win = the player's side wins; foe = mean foe mons still alive at the end.

| Fight | C n | C win (Wilson 95%) | C cap | C turns mean / med | C foe | TS n | TS win (Wilson 95%) | TS cap | TS turns mean / med | TS foe | turn KS p | win CI overlap | PASS |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0 | 100 | 0.000 [0.000, 0.037] | 0.000 | 10.71 / 11 | 3.83 | 200 | 0.000 [0.000, 0.019] | 0.000 | 11.76 / 12 | 3.68 | 0.001875 | yes | PASS |
| 1 | 100 | 0.040 [0.016, 0.098] | 0.000 | 11.83 / 12 | 3.75 | 200 | 0.005 [0.001, 0.028] | 0.000 | 12.61 / 13 | 3.65 | 0.008099 | yes | PASS |
| 2 | 100 | 0.000 [0.000, 0.037] | 0.000 | 10.82 / 11 | 4.02 | 200 | 0.005 [0.001, 0.028] | 0.000 | 11.25 / 11 | 3.92 | 0.01386 | yes | PASS |
| 3 | 100 | 0.000 [0.000, 0.037] | 0.000 | 10.84 / 11 | 4.16 | 200 | 0.000 [0.000, 0.019] | 0.000 | 11.38 / 11 | 3.37 | 0.3753 | yes | PASS |
| 4 | 100 | 0.000 [0.000, 0.037] | 0.000 | 8.24 / 8 | 4.97 | 200 | 0.000 [0.000, 0.019] | 0.000 | 9.62 / 9 | 3.96 | 7.755e-09 | yes | FAIL |
| 5 | 100 | 0.000 [0.000, 0.037] | 0.000 | 17.91 / 17 | 4.70 | 200 | 0.000 [0.000, 0.019] | 0.000 | 25.68 / 19 | 4.68 | 0.00137 | yes | PASS |

PASS = win-rate Wilson intervals overlap and turn-count KS p >= 0.001. Fight 4 fails on the turn KS (p=7.8e-09); the other five pass. C loses every fight except fight 1 (4/100); TS wins 1/200 on fights 1 and 2 and loses the rest.

## Glacia stall trace (fight 5)

The speed report (`docs/battle-sim/c-vs-ts-engine-speed.md`) recorded TS reaching the 100-turn cap in 84/200 games (mean 51.5 turns) and C in 0/40 (mean 18-19). That cap result does not reproduce on this tree: `ts/speed.test.ts` at SEEDBASE=90000 and N=200 now gives 0/200 caps, mean 25.59 turns (all LOST), and SEEDBASE=8,050,000 gives 0/200 caps, mean 25.68 turns. C at this run's base is 0/100 caps, mean 17.91 turns. The sim is newer than the one measured in the speed report (last sim commit `0016336b33ac752f32ae2f1009a5a45f9088fb01` vs `5d5ff37`). The turn-count difference is still present (TS mean 25.68 / median 19 vs C mean 17.91 / median 17); the whole-battle turn KS is p=0.00137.

Fight-5 states by turn (confirmed divergences from the sweep):

| turn | state | confirmed | mechanics |
|---|---|---|---|
| 1 | `f5_t1` | 0 | _none_ |
| 2 | `f5_t2_mega` | 5 | mega |
| 3 | `f5_t3_faint_replacement` | 3 | faint_replacement, mega |
| 7 | `f5_t7_stat_stage` | 2 | faint_replacement, low_hp, mega, stat_stage |
| 11 | `f5_t11_late_game` | 14 | faint_replacement, late_game, mega |
| 12 | `f5_t12_hazard` | 16 | faint_replacement, hazard, late_game, mega |
| 13 | `f5_t13_status` | 2 | faint_replacement, hazard, late_game, low_hp, mega, status |
| 15 | `f5_t15_lock` | 10 | faint_replacement, hazard, late_game, lock, mega, status |
| 17 | `f5_t17_ai_switch` | 0 | ai_switch, faint_replacement, hazard, late_game, lock, mega, status |
| 19 | `f5_t19_weather` | 5 | faint_replacement, hazard, late_game, mega, status, weather |

The earliest fight-5 state with any confirmed divergence is `f5_t2_mega` (turn 2).

`f5_t2_mega` (turn 2):

| slot | feature | C | TS | z / KS p |
|---|---|---|---|---|
| 0 | playerHp | `{"283": 135, "299": 65}` | `{"283": 185, "299": 15}` | categorical, z-worst=283 -6.25 over 2 tested |
| 0 | playerDmg | `{"0": 65, "299": 135}` | `{"0": 15, "299": 185}` | categorical, z-worst=0 +6.25 over 2 tested |
| 0 | playerKo | `{"no": 65, "yes": 135}` | `{"no": 15, "yes": 185}` | categorical, z-worst=no +6.25 over 2 tested |
| 0 | playerSpeciesAfter | `{"SPECIES_KANGASKHAN_MEGA": 135, "SPECIES_RHYPERIOR": 65}` | `{"SPECIES_KANGASKHAN_MEGA": 185, "SPECIES_RHYPERIOR": 15}` | categorical, z-worst=SPECIES_KANGASKHAN_MEGA -6.25 over 2 tested |
| 0 | foePpSpent | `{"0": 55, "1": 145}` | `{"1": 200}` | categorical, z-worst=1 -7.99 over 2 tested |

Those divergences run opposite to the observed longer TS battles: the TS player faints on 185/200 runs vs 135/200 on C (`playerDmg` is the damage the player takes), which would shorten TS battles rather than lengthen them.

The earliest fight-5 state whose confirmed divergences could **lengthen** battles is `f5_t7_stat_stage` (turn 7): the post-turn active foe differs deterministically (C `SPECIES_CHIEN_PAO` at 243 HP; TS `SPECIES_KYUREM_WHITE` at 314 HP), i.e. the two engines end the turn with a different foe replacement.

`f5_t7_stat_stage` (turn 7):

| slot | feature | C | TS | z / KS p |
|---|---|---|---|---|
| 1 | foeHp | `{"243": 200}` | `{"314": 200}` | categorical, z-worst=243 +20.00 over 2 tested |
| 1 | foeSpeciesAfter | `{"SPECIES_CHIEN_PAO": 200}` | `{"SPECIES_KYUREM_WHITE": 200}` | categorical, z-worst=SPECIES_CHIEN_PAO +20.00 over 2 tested |

`f5_t11_late_game` (turn 11) adds the duration-relevant mechanics: the foe's chosen move differs for every slot (C `MOVE_BLIZZARD`, TS `MOVE_SPARKLING_ARIA`), the damage the player deals to the foe drops in TS (`foeDmg` mean 23.1 vs 63.1 at slot 2), the damage the player takes rises (`playerDmg` mean 249.0 vs 199.7), and status differs (`playerStatus1` FROSTBITE 33/200 on C vs 0/200 on TS; `foeStatus1` BURN 61/200 on C vs 0/200 on TS).

`f5_t11_late_game` (turn 11):

| slot | feature | C | TS | z / KS p |
|---|---|---|---|---|
| 0 | playerDmg | `{"n": 200, "distinct": 29, "mean": 188.67, "min": 0, "max": 301}` | `{"n": 200, "distinct": 17, "mean": 249.58, "min": 227, "max": 301}` | numeric, KS p=3.679e-23 D=0.505 |
| 0 | foeMove | `{"MOVE_BLIZZARD": 200}` | `{"MOVE_SPARKLING_ARIA": 200}` | categorical, z-worst=MOVE_BLIZZARD +20.00 over 2 tested |
| 1 | playerDmg | `{"n": 200, "distinct": 30, "mean": 197.66, "min": 0, "max": 301}` | `{"n": 200, "distinct": 17, "mean": 249.72, "min": 227, "max": 301}` | numeric, KS p=6.566e-17 D=0.430 |
| 1 | foeMove | `{"MOVE_BLIZZARD": 200}` | `{"MOVE_SPARKLING_ARIA": 200}` | categorical, z-worst=MOVE_BLIZZARD +20.00 over 2 tested |
| 2 | playerDmg | `{"n": 200, "distinct": 30, "mean": 199.69, "min": 0, "max": 301}` | `{"n": 200, "distinct": 17, "mean": 248.99, "min": 227, "max": 301}` | numeric, KS p=1.032e-22 D=0.500 |
| 2 | foeDmg | `{"n": 200, "distinct": 32, "mean": 63.07, "min": 0, "max": 122}` | `{"n": 200, "distinct": 6, "mean": 23.1, "min": 0, "max": 29}` | numeric, KS p=9.043e-57 D=0.795 |
| 2 | foeMove | `{"MOVE_BLIZZARD": 200}` | `{"MOVE_SPARKLING_ARIA": 200}` | categorical, z-worst=MOVE_BLIZZARD +20.00 over 2 tested |
| 2 | playerStatus1 | `{"FROSTBITE": 33, "NONE": 167}` | `{"NONE": 200}` | categorical, z-worst=FROSTBITE +6.00 over 2 tested — known: secondary status import cycle |
| 2 | foeStatus1 | `{"BURN": 61, "NONE": 139}` | `{"NONE": 200}` | categorical, z-worst=NONE -8.48 over 2 tested — known: secondary status import cycle |
| 3 | foeMove | `{"MOVE_BLIZZARD": 200}` | `{"MOVE_SPARKLING_ARIA": 200}` | categorical, z-worst=MOVE_BLIZZARD +20.00 over 2 tested |

Later fight-5 states repeat and compound this: `f5_t12_hazard` (same move/status/damage splits), `f5_t15_lock` (foe species/HP, foe status POISON vs BURN, PP spent 1 vs 0), and `f5_t19_weather` (`foeStatus1` toxic turn counter, foe HP/damage). Full rows are in the per-state table above.

## Twelve-hour trial fights (2026-12-12, mirror at 11f334b)

This is the deliverable of trial plan T5 step 5 (Vikunja 609). It is outside the 90-minute clock and is not a bar.

- **Fixture differs from the sections above.** Indices 0-4 hold the trial's solved attack team (written by `ccheck.py`), and indices 5-9 hold the user's TRAINER_GLACIA-stall team against Glacia, Sidney, Phoebe, Drake and Steven. An index here is not the same fight-and-team as the same index above.
- **Where the states come from.** `capture_mid.py` played its own battles with the harness lookahead policy on those teams: 8 battles, 20 turns and 4 procs per fight. That gave 63 states, and 3 per fight were picked, favouring early turns and distinct mechanics. The states do not come from the C-check games.
- **Diff settings.** Each state ran N=100 per slot, slots 0-3, seedbase 100000 on both sides.
- **Run files.** The C side ran `diffturn_c.py`, and the TS side ran `diffturn.test.ts` with `REPO_ROOT=<mirror>`. The two were compared with `diffturn_compare.py`. Raw output is in `~/er-c-engine/trial/divergence/` (`states/`, `c/`, `ts/`, `cmp/`, `SUMMARY.md`).
- **Reading the z values.** z = ±14.14 means one engine gave a single outcome in all 100 runs and the other engine gave a different one.

**First diverging state per fight**

| Idx | Fight (team) | First divergent state | Features |
|---|---|---|---|
| 0 | Sidney (attack) | t4 `ai_switch` | first, foePpSpent, playerDmg/Hp/Ko, playerSpeciesAfter |
| 1 | Phoebe (attack) | t2 `status` | first, foePpSpent, playerDmg, playerHp |
| 2 | Glacia (attack) | t2 `low_hp` | first, foeDmg/Hp, foePpSpent, playerDmg/Hp/Ko, playerSpeciesAfter; also t2 `stat_stage` (playerDmg/Hp KS p ≈ 1e-44) |
| 3 | Drake (attack) | t9 `lock` | first, foeMove (FREEZE_SHOCK), playerDmg/Hp/Ko, playerStatus1 |
| 4 | Steven (attack) | t2 `mega` | first, foeDmg/Hp (slot 2 KS p = 8e-26), foePpSpent, playerDmg/Hp/Ko, playerSpeciesAfter |
| 5 | Glacia (stall) | t15 `lock` | first, foeDmg/Hp/Ko, foePpSpent, foeStatus1 (BURN), foeSpeciesAfter, playerDmg/Hp, playerPpSpent, playerSpeciesAfter |
| 6 | Sidney (stall) | t2 `mega` | foeMove (AURA_SPHERE) only |
| 7 | Phoebe (stall) | t1 `mega` | foeDmg, foeHp (slot 0); t7 `hazard` and t15 `substitute` also diverge, with foeMove OMINOUS_WIND in both |
| 8 | Drake (stall) | none | all 3 states pass |
| 9 | Steven (stall) | none | all 3 states pass |

**Features ranked by fights / states diverging**

| Rank | Feature | Fights / states |
|---|---|---|
| 1 | playerHp | 7 / 9 |
| 2 | playerDmg | 7 / 9 |
| 3 | first (turn order) | 7 / 8 |
| 4 | playerKo | 5 / 6 |
| 5 | playerSpeciesAfter | 5 / 6 |
| 6 | foePpSpent | 5 / 6 |
| 7 | foeHp | 4 / 6 |
| 8 | foeDmg | 4 / 6 |
| 9 | foeMove | 3 / 4 |
| 10 | statStages | 2 / 3 |
| 11 | foeStatus1 | 2 / 2 |
| 12 | playerPpSpent | 2 / 2 |
| 13 | playerStatus1, foeKo, foeSpeciesAfter | 1 / 1 each |

**Reading.** In every state with a ±14.14 split except `f7_t1_mega`, `f7_t15_substitute` and `f5_t15_lock`, `first` diverged as well. The leading cluster (first, playerHp/Dmg/Ko, foePpSpent) therefore looks like a turn-order or foe-action difference (for example, the AI switching against attacking) more than a damage-roll difference. This is not diagnosed. Each item has to be confirmed at N=200 and triaged per `.omc/c-engine-diff/b2-brief.md` before it becomes a driver task.

