# Role policy gate report

Written by `web/src/engine/sim/driver/policyComparison.test.ts` from the measured results. Nothing here is typed by hand.

- Games per policy: 80
- Turn cap: 200
- Seeds: `seedOffset + g * 1000` for game g, seedOffset 0 (game 1 = 1000); both policies use the same seed per game.
- Wilson z: 1.96
- Fixture: `docs/battle-sim/role-policy-test-fights.json`

## Definitions

- A game counts as won only on `WON`; a capped game (`MAX_TURNS`) counts as not won.
- Boosting move: a move `boostStatsOf` recognises as a self-boost, or a STATUS move targeting the user whose effect matches `^EFFECT_(DEFENSE|SPECIAL_DEFENSE)_UP(_2|_3)?$` (Iron Defense is `EFFECT_DEFENSE_UP_2`).
- `available`: turns where our active mon is alive and a legal USE_MOVE choice is a boosting move.
- `used`: turns where the chosen move is a boosting move.
- `boosted`: turns where our active mon at decision time has any of stat stages 1..5 above neutral and has itself used a boosting move since its current switch-in.
- `attacked while boosted`: boosted turns where the chosen move's split is not STATUS.
- `any positive stage`: turns where our active mon at decision time has any of stat stages 1..5 above neutral, whatever raised them (passive raises and Baton-Passed stages included).
- `baton boost step fired`: turns where the role policy's own trace slice holds a `support`/`setup` decision -- the Baton Pass own-boost step chose the move, even if the move was then cancelled. It is read from the role policy's trace, so the expectimax row is always `-`.
- `boost passes`: turns where the chosen move's effect is `EFFECT_BATON_PASS`, the active mon is boosted at decision time and has itself boosted since its current switch-in. Team-layer and role-layer pivots both count.
- `boost received`: of those passes, the ones that executed and where, at our next decision, a different party slot is active, alive, and still above neutral in at least one stat the passer was above neutral in. A receiver that faints before the next decision, or a battle that ends first, is not counted.
- AI voluntary switches: turns where the AI's selection-time action is `SWITCH`, broken down by what our policy did that turn (a move id, `SWITCH`, or `NONE`). Replacements after a faint and pivot moves are not counted.
- `team` voluntary switch: a turn whose own trace slice holds a `team`-tagged decision with that purpose, and whose chosen action is a switch -- a `SWITCH` action or a pivot move carrying `switchTo`. The chosen switch counts even if a pivot then misses or is cancelled. Faint replacements and role-layer pivots carry no `team` tag and are not counted.
- `team` turns without switch: a `team`-tagged decision whose chosen action is not a switch (for example `sacrifice` leaving the active mon in as fodder). Kept apart so the switch columns stay honest.
- `stay-test turns`: turns where a read-only probe of the same stay test the team layer runs (`stayTest(session, readPredictions(session, DEFAULT_SAFETY_PCT))`, before the policy runs, role policy only) returned `stay`. `stay with outspeeding KO` also returned `outspeedsWithKo`, so every purpose is skipped. `preserve fired on a stay turn` is a stay turn without an outspeeding KO whose trace shows `team`/`preserve`.
- Stay-test limit: these count turns where the stay test closed the purposes. They do not say a purpose would have switched on that turn, so they are an upper bound on "switches blocked by the stay test"; the exact counterfactual cannot be measured without changing `teamLayer.ts`, which is out of scope.
- `ms/game` is wall time per game. It was measured with six fights running in parallel on 8 cores, so it is contested. For role games the stay-probe wall time is subtracted; the probe adds time to role games only.
- Turn 1 action: the role policy's choice on the first turn -- `SWITCH` for a hard switch, `NONE` for a null choice, otherwise the chosen move id (a pivot move is reported by its move id).
- Classification: `uninformative` when both win rates are strictly under 20%; otherwise `role>=expectimax` or `role<expectimax` from the raw win rates.

## Results

| Fight | Policy | Wins | Games | Rate | Wilson low | Wilson high | ms/game | Capped | Available | Used | Boosted | Attacked boosted | Any positive stage |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| TRAINER_SIDNEY-attack | role | 1 | 80 | 1.3% | 0.002 | 0.067 | 926.3 | 0 | 102 | 0 | 0 | 0 | 0 |
| TRAINER_SIDNEY-attack | expectimax | 75 | 80 | 93.8% | 0.862 | 0.973 | 1913.2 | 0 | 219 | 21 | 24 | 12 | 55 |
| TRAINER_PHOEBE-attack | role | 65 | 80 | 81.3% | 0.713 | 0.883 | 1122.6 | 0 | 65 | 0 | 0 | 0 | 0 |
| TRAINER_PHOEBE-attack | expectimax | 67 | 80 | 83.8% | 0.742 | 0.903 | 1737.9 | 0 | 220 | 4 | 7 | 5 | 7 |
| TRAINER_GLACIA-attack | role | 0 | 80 | 0.0% | 0.000 | 0.046 | 1121.7 | 0 | 173 | 0 | 0 | 0 | 13 |
| TRAINER_GLACIA-attack | expectimax | 0 | 80 | 0.0% | 0.000 | 0.046 | 1854.5 | 0 | 391 | 47 | 69 | 42 | 123 |
| TRAINER_DRAKE-attack | role | 1 | 80 | 1.3% | 0.002 | 0.067 | 834.0 | 0 | 83 | 0 | 0 | 0 | 0 |
| TRAINER_DRAKE-attack | expectimax | 31 | 80 | 38.8% | 0.288 | 0.497 | 2451.4 | 0 | 521 | 30 | 34 | 29 | 73 |
| TRAINER_STEVEN-attack | role | 0 | 80 | 0.0% | 0.000 | 0.046 | 583.2 | 0 | 76 | 0 | 0 | 0 | 0 |
| TRAINER_STEVEN-attack | expectimax | 9 | 80 | 11.3% | 0.060 | 0.200 | 1855.1 | 0 | 364 | 5 | 12 | 8 | 89 |
| TRAINER_GLACIA-stall | role | 0 | 80 | 0.0% | 0.000 | 0.046 | 1320.3 | 0 | 221 | 0 | 0 | 0 | 139 |
| TRAINER_GLACIA-stall | expectimax | 4 | 80 | 5.0% | 0.020 | 0.122 | 5671.0 | 0 | 229 | 3 | 4 | 2 | 128 |

## AI voluntary switches

| Fight | Policy | AI switches | Our action on those turns |
| --- | --- | --- | --- |
| TRAINER_SIDNEY-attack | role | 0 | none |
| TRAINER_SIDNEY-attack | expectimax | 1 | MOVE_SNIPE_SHOT=1 |
| TRAINER_PHOEBE-attack | role | 0 | none |
| TRAINER_PHOEBE-attack | expectimax | 0 | none |
| TRAINER_GLACIA-attack | role | 10 | MOVE_BATON_PASS=4, MOVE_SNIPE_SHOT=3, SWITCH=3 |
| TRAINER_GLACIA-attack | expectimax | 1 | MOVE_SYNCHRONOISE=1 |
| TRAINER_DRAKE-attack | role | 2 | MOVE_BATON_PASS=2 |
| TRAINER_DRAKE-attack | expectimax | 143 | MOVE_MOONBLAST=113, SWITCH=30 |
| TRAINER_STEVEN-attack | role | 2 | MOVE_BATON_PASS=2 |
| TRAINER_STEVEN-attack | expectimax | 1 | MOVE_MOONBLAST=1 |
| TRAINER_GLACIA-stall | role | 1 | MOVE_SEISMIC_TOSS=1 |
| TRAINER_GLACIA-stall | expectimax | 12 | MOVE_SEISMIC_TOSS=12 |

## Baton Pass own boosts

| Fight | Policy | Own-boost step fired | Boost passes | Boost received |
| --- | --- | --- | --- | --- |
| TRAINER_SIDNEY-attack | role | 0 | 0 | 0 |
| TRAINER_SIDNEY-attack | expectimax | - | 1 | 1 |
| TRAINER_PHOEBE-attack | role | 0 | 0 | 0 |
| TRAINER_PHOEBE-attack | expectimax | - | 0 | 0 |
| TRAINER_GLACIA-attack | role | 0 | 0 | 0 |
| TRAINER_GLACIA-attack | expectimax | - | 11 | 11 |
| TRAINER_DRAKE-attack | role | 0 | 0 | 0 |
| TRAINER_DRAKE-attack | expectimax | - | 0 | 0 |
| TRAINER_STEVEN-attack | role | 0 | 0 | 0 |
| TRAINER_STEVEN-attack | expectimax | - | 1 | 1 |
| TRAINER_GLACIA-stall | role | 0 | 0 | 0 |
| TRAINER_GLACIA-stall | expectimax | - | 0 | 0 |

## Team layer (role policy)

| Fight | preserve | sacrifice | counter | doubleSwitch | entryAbility | support | ppLoop | Team turns without switch | Stay-test turns | Stay with outspeeding KO | Preserve fired on a stay turn |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| TRAINER_SIDNEY-attack | 0 | 82 | 0 | 0 | 0 | 0 | 0 | sacrifice=346 | 546 | 405 | 0 |
| TRAINER_PHOEBE-attack | 0 | 48 | 0 | 0 | 0 | 0 | 0 | sacrifice=323 | 515 | 498 | 0 |
| TRAINER_GLACIA-attack | 0 | 263 | 64 | 0 | 0 | 11 | 0 | sacrifice=463 | 157 | 154 | 0 |
| TRAINER_DRAKE-attack | 0 | 75 | 0 | 0 | 0 | 0 | 0 | sacrifice=224 | 297 | 297 | 0 |
| TRAINER_STEVEN-attack | 0 | 240 | 0 | 0 | 0 | 2 | 0 | sacrifice=220 | 102 | 21 | 0 |
| TRAINER_GLACIA-stall | 0 | 329 | 3 | 0 | 0 | 0 | 0 | sacrifice=598 | 286 | 184 | 0 |

## Turn 1 actions (role policy)

| Fight | Turn 1 action counts |
| --- | --- |
| TRAINER_SIDNEY-attack | MOVE_FURY_SWIPES=80 |
| TRAINER_PHOEBE-attack | MOVE_RAIN_DANCE=80 |
| TRAINER_GLACIA-attack | SWITCH=80 |
| TRAINER_DRAKE-attack | MOVE_BOOMBURST=80 |
| TRAINER_STEVEN-attack | MOVE_WAVE_CRASH=80 |
| TRAINER_GLACIA-stall | MOVE_SAFE_PASSAGE=80 |

## Classification

| Fight | Role rate | Expectimax rate | Classification |
| --- | --- | --- | --- |
| TRAINER_SIDNEY-attack | 1.3% | 93.8% | role<expectimax |
| TRAINER_PHOEBE-attack | 81.3% | 83.8% | role<expectimax |
| TRAINER_GLACIA-attack | 0.0% | 0.0% | uninformative |
| TRAINER_DRAKE-attack | 1.3% | 38.8% | role<expectimax |
| TRAINER_STEVEN-attack | 0.0% | 11.3% | uninformative |
| TRAINER_GLACIA-stall | 0.0% | 5.0% | uninformative |

## Informative fights where the role policy wins less often

Informative fights (classification other than `uninformative`): 3.

- TRAINER_SIDNEY-attack: role 1/80, Wilson [0.002, 0.067]; expectimax 75/80, Wilson [0.862, 0.973]; intervals do not overlap.
- TRAINER_PHOEBE-attack: role 65/80, Wilson [0.713, 0.883]; expectimax 67/80, Wilson [0.742, 0.903]; intervals overlap.
- TRAINER_DRAKE-attack: role 1/80, Wilson [0.002, 0.067]; expectimax 31/80, Wilson [0.288, 0.497]; intervals do not overlap.

This checks only the "at least as often as expectimax on every informative fight" part of Step 2.0b. "Clearly more" on the stall fight and where Mr. Mime's boosts decide, and the reading of the battle logs, are not evaluated here; no overall verdict is given.

## Battle logs

- TRAINER_SIDNEY-attack: `docs/battle-sim/role-policy-logs/role-TRAINER_SIDNEY-attack.log`
- TRAINER_PHOEBE-attack: `docs/battle-sim/role-policy-logs/role-TRAINER_PHOEBE-attack.log`
- TRAINER_GLACIA-attack: `docs/battle-sim/role-policy-logs/role-TRAINER_GLACIA-attack.log`
- TRAINER_DRAKE-attack: `docs/battle-sim/role-policy-logs/role-TRAINER_DRAKE-attack.log`
- TRAINER_STEVEN-attack: `docs/battle-sim/role-policy-logs/role-TRAINER_STEVEN-attack.log`
- TRAINER_GLACIA-stall: `docs/battle-sim/role-policy-logs/role-TRAINER_GLACIA-stall.log`
