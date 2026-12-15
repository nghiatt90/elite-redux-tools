# Trial-Attack Chip Fixtures

- **Source:** C replays of the `trial/followup3-attack` games, mirror at 305449f. Each snapshot is the state at the start of turn T of fight F (2 Glacia, 3 Drake, 4 Steven), game NNN, config `ga`. Each snapshot's `meta` block holds its seed. Every replay matched its record (seed, result, turns, full turnLog), and the round trip `sessionFromSnapshot` + `diffSnapshot` gives `[]`.
- **Use:** these are the chip-plan positions (`.omc/plans/chip-plan.md`, step 0):

| File                 | Role                                                                                   |
|----------------------|----------------------------------------------------------------------------------------|
| `f4_ga_g003_t3.json` | P1, Steven: Starmie-Mega vs Zacian-Crowned, no passing counter                         |
| `f3_ga_g004_t2.json` | P2, Drake: Sopranice vs Rayquaza (it Mega Evolves this turn), Scyther-Mega good-unsafe |
| `f3_ga_g001_t3.json` | P2b, Drake: Kingdra-Mega vs Rayquaza                                                   |
| `f2_ga_g001_t7.json` | P3, Glacia: Starmie-Mega vs Articuno EX, four good-unsafe counters (a won game)        |
| `f3_ga_g004_t3.json` | Not a chip position: the foe was already sacrificed on T2. Kept for reference.         |

- **Slot order:** in the C records, the trace text `team:sacrifice -> N` uses fixture slot order, while `ours`, `sends` and `switchTo` use C party order (lead first).
