# B3 -- what `CanTargetFaintAi`'s out-of-bounds read actually returns

Vikunja 511, group G3 of `docs/battle-sim/c-vs-ts-triage.md`. Scope: static analysis,
measurement on the real C engine (`tools/c-engine/oob_cantargetfaint.py`), and a port spec
for the TS sim. No changes to `web/` or `pipeline/`.

## Answer in one paragraph

`CanTargetFaintAi` indexes the per-move-slot dimension of `s32 simulatedDmg[4][4][4]` with a
**move id** instead of a slot index. The read is not garbage: it is deterministic and
explainable. For the two battler pairs singles ever passes, every real move id (up to 1031)
that reaches the out-of-bounds region lands in memory that the battle code allocated
immediately after `AiLogicData` -- first the 16-byte allocator header and payload of
`BattleHistory`, then the header and 4 KiB payload of `gLinkBattleSendBuffer`. Those bytes
are stable across the whole run: the two headers were byte-identical in all 50 measured
states, and `gLinkBattleSendBuffer` was all zero in all 50. Move ids below that region read
neighbouring `AiLogicData` fields (the AI's own cached damage/effectiveness, or
`moveLimitations`). The exact model below reproduces all **400** measured slot reads and both
C return values in **50/50** states. In these 50 states the buggy call returns TRUE 7 times
for `CanTargetFaintAi(player, ai)` and **0** times for `CanTargetFaintAi(ai, player)` -- the
latter is a real behavioural loss, because the evidently-intended slot-index read would have
returned TRUE in 31/50 states.

## 1. The function and the bug

`pipeline/.upstream/eliteredux-source/src/battle_ai_util.c:955-968`:

```c
bool32 CanTargetFaintAi(u8 battlerDef, u8 battlerAtk) {
    s32 i;
    u32 unusable = AI_DATA->moveLimitations[battlerDef];        // :957
    u16* moves = GetMovesArray(battlerDef);                     // :958

    for (i = 0; i < MAX_MON_MOVES; i++) {
        if (moves[i] != MOVE_NONE && moves[i] != 0xFFFF && !(unusable & gBitTable[i]) &&
            AI_DATA->simulatedDmg[battlerDef][battlerAtk][moves[i]] >= gBattleMons[battlerAtk].hp)  // :962
            return TRUE;
    }
    return FALSE;
}
```

Parameter names are inverted relative to their meaning: the **first** parameter is the owner of
the move array and the attacker in the simulated-damage cache; the **second** is the target whose
HP is tested. Call sites pass either `(player, ai)` or `(ai, player)` (see §2).

`moves[i]` is a `MoveEnum` id (1..1031; `MAX_MON_MOVES` is 4, `include/constants/global.h:67`),
not the loop's slot index `i`. `CanIndexMoveFaintTarget` (`battle_ai_util.c:1340-1347`) and
`CanTargetFaintAiWithMod` (`:1005-1021`, which uses `i`) read the same array correctly -- this
function is the outlier.

`AI_DATA` is `gBattleResources->aiData` (`include/battle.h:433`), a heap pointer, not a struct
embedded in another object.

### `GetMovesArray`

`battle_ai_util.c:1349-1357`:

```c
u16* GetMovesArray(u32 battler) {
    if (IsBattlerAIControlled(battler) || IsBattlerAIControlled(BATTLE_PARTNER(battler)) ||
        (AI_THINKING_STRUCT->aiFlags & AI_FLAG_CHECK_FOE))
        return gBattleMons[battler].moves;
    else
        return gBattleResources->battleHistory->usedMoves[battler];
}
```

Every trainer in these fights sets `AI_FLAG_CHECK_FOE` (`TrainerPartyGenerator.kt:190`, the
fixed base flag list; measured `aiFlags = 0x00018507` in all 50 states), so the first branch is
taken and the real, current moveset is read -- not the reveal history. `AI_FLAG_CHECK_FOE` is
`1 << 16` (`include/constants/battle_ai.h:60`).

## 2. Callers

`grep -rn CanTargetFaintAi src/ include/`:

- `src/battle_ai_main.c`: `1551`, `1710` (`AI_CheckBadMove`); `2203` (`AI_TryToFaint`);
  `2539`, `2581`, `2584`, `2598`, `3076`, `3192`, `3279` (`AI_CheckViability` and its
  callers); `4193-4194` (doubles partner calls).
- `src/battle_ai_util.c`: `1903`, `1924` (`ShouldPivot`); `2123` (`ShouldTrap`);
  `2220`, `2222`, `2226`, `2239`, `2241` (`ShouldAbsorb`); `2386`
  (`ShouldUseWishAromatherapy`); `2593` (`IncreaseStatUpScore`); `2694`
  (`IncreaseBurnScore`); `2753` (`IncreaseFrostbiteScore`).
- Header: `include/battle_ai_util.h:31`.

The one the triage note calls out is `battle_ai_main.c:2581` (`score -= 20` on status moves):

```c
if (gBattleMoves[move].split == SPLIT_STATUS && CanTargetFaintAi(battlerDef, battlerAtk)) score -= 20;
```

In `AI_CheckViability(battlerAtk, battlerDef, ...)` (definition `battle_ai_main.c:2515`) the
AI's own battler is `battlerAtk` and the player is `battlerDef`, so this call is
`CanTargetFaintAi(player, ai)`. The only swapped call in that function is `:2539`,
`CanTargetFaintAi(battlerAtk, battlerDef)` = `(ai, player)`.

In singles there are exactly two argument orders. With `B_POSITION_PLAYER_LEFT = 0` and
`B_POSITION_OPPONENT_LEFT = 1`, and the AI always on the opponent side, the measured states
have `gBattlersCount = 2`, player = battler 0, AI = battler 1 (all 50 states).

## 3. `AiLogicData` and the address formula

`struct AiLogicData` (`include/battle.h:353-364`); offsets/size from `ptype /o` on the built ELF
(`tools/c-engine/c_layout.json` does not carry this struct, so they were read directly):

| offset | size | field |
|---|---|---|
| 0 | 8 | `AbilityEnum abilities[4]` (2 bytes each) |
| 8 | 8 | `u16 items[4]` |
| 16 | 8 | `u16 holdEffects[4]` |
| 24 | 4 | `u8 holdEffectParams[4]` |
| 28 | 8 | `u16 predictedMoves[4]` |
| 36 | 4 | `u8 hpPercents[4]` |
| 40 | 2 | `u16 partnerMove` |
| 44 | 256 | **`s32 simulatedDmg[4][4][4]`** |
| 300 | 64 | `u8 effectiveness[4][4][4]` |
| 364 | 4 | `u8 moveLimitations[4]` |
| **368** | | total size |

The third subscript is the move id, so for `CanTargetFaintAi(po, pt)` (`po` = move owner /
attacker, `pt` = HP target):

```
off    = 44 + 4 * (po*16 + pt*4 + moveId)          // bytes past AI_DATA
addr   = AI_DATA + off
value  = *(s32*)addr
```

For singles:

- call A, `CanTargetFaintAi(player=0, ai=1)`: `off = 60 + 4*moveId`
- call B, `CanTargetFaintAi(ai=1, player=0)`: `off = 108 + 4*moveId`

A move id of 1031 (the largest in `data/v2.65beta/moves.json`; `team.py`'s `MOVE_*` table has
ids 0..1031) gives offsets 4184 / 4232, still inside `gLinkBattleSendBuffer`.

## 4. The allocation chain and the allocator header

`src/battle_util2.c:15-36` allocates, in this order (all zeroed):

```c
gBattleStruct              = AllocZeroed(...);
gBattleResources           = AllocZeroed(sizeof(*gBattleResources));
gBattleResources->...      ...
gBattleResources->ai       = AllocZeroed(sizeof(*gBattleResources->ai));       // AI_ThinkingStruct, 104 B
gBattleResources->aiData   = AllocZeroed(sizeof(*gBattleResources->aiData));   // :29 AiLogicData, 368 B
gBattleResources->battleHistory = AllocZeroed(...);                            // :30 BattleHistory, 76 B
gLinkBattleSendBuffer      = AllocZeroed(BATTLE_BUFFER_LINK_SIZE);             // :32 0x1000
gLinkBattleRecvBuffer      = AllocZeroed(BATTLE_BUFFER_LINK_SIZE);             // :33 0x1000
gUnknown_0202305C          = AllocZeroed(0x2000);                              // :35
gBattleAnimBgTilemapBuffer = AllocZeroed(0x1000);                              // :36
```

`BATTLE_BUFFER_LINK_SIZE` is `0x1000` (`include/battle.h:62`). `battleHistory` is allocated
immediately after `aiData`; nothing else sits between them.

The allocator is not in the sparse `eliteredux-source` checkout. It is in the built ROM:
`AllocInternal` at `0x08258898`, `FreeInternal` at `0x08258900`. Disassembly shows the header
(`objdump` of `built_patched/pokeemerald_modern.elf`):

- the requested size is rounded up to a multiple of 4 (`0x0825889a-0x082588a2`);
- the returned payload is `header + 16` (`adds r4,#16` at `0x082588ce`, `adds r3,#16` at
  `0x082588f4`; `FreeInternal` does `subs r1,#16` at `0x08258908`);
- word `+0` is the magic `0xa3a30000` (`0x082588fc`) with the low halfword's allocated flag
  set to 1 (`strh r6,[r3,#0]`, `0x082588cc`) -- so an allocated block's word 0 reads
  `0xa3a30001`;
- word `+4` is the payload size (`str r1,[r3,#4]`, `0x082588d8`; `str r2,[r5,#4]`,
  `0x082588e0`);
- word `+8` / `+12` are prev/next header pointers (`str r3,[r5,#8]` at `0x082588da`,
  `str r6,[r5,#12]` at `0x082588dc`).

Measured layout (identical in all 50 states, EWRAM):

| address | contents |
|---|---|
| `0x02001688` | `AI_ThinkingStruct` payload (104 B) |
| `0x020016f0` | allocator header of `AiLogicData`: `a3a30001 00000170 02001678 02001870` |
| `0x02001700` | `AiLogicData` payload (368 B) |
| `0x02001870` | allocator header of `battleHistory`: `a3a30001 0000004c 020016f0 020018cc` |
| `0x02001880` | `BattleHistory` payload (76 B) |
| `0x020018cc` | allocator header of `gLinkBattleSendBuffer`: `a3a30001 00001000 02001870 020028dc` |
| `0x020018dc` | `gLinkBattleSendBuffer` payload (4096 B, all zero) |
| `0x020028dc` | allocator header of `gLinkBattleRecvBuffer` |
| `0x020028ec` | `gLinkBattleRecvBuffer` payload (4096 B, all zero) |

`BattleHistory` layout (`ptype /o`): `itemEffects[4]` @0, `usedMoves[4][4]` @4,
`moveHistory[4][3]` @36, `moveHistoryIndex[4]` @60, `trainerItems[4]` @64, `itemsNo` @72,
3-byte pad, size 76.

## 5. Region and value as a function of move id

`off` is the address formula of §3; "sim/dmg" offsets are absolute past `AI_DATA`.

### Call A -- `CanTargetFaintAi(player=0, ai=1)` (`off = 60 + 4*moveId`)

| move id | off | region | value | predicate |
|---|---|---|---|---|
| 0-11 | 60-104 | `simulatedDmg[0][1..3][*]` | 0 (row `[0][*]` is never filled) | FALSE |
| **12-15** | 108-120 | `simulatedDmg[1][0][0..3]` | **AI damage to player, slot `moveId-12`** | `>= AI hp` |
| 16-59 | 124-296 | other `simulatedDmg` entries | 0 (not filled in singles) | FALSE |
| 60-63 | 300-312 | `effectiveness[0][0][0..3]` bytes 0-15 | 0 | FALSE |
| **64** | 316 | `effectiveness[1][0][0..3]` | packed LE of the AI's 4 effectiveness enums | `>= AI hp` (usually TRUE) |
| 65-75 | 320-360 | other `effectiveness` bytes | 0 | FALSE |
| **76** | 364 | `moveLimitations[0..3]` | packed `lim[0] \| lim[1]<<8 \| lim[2]<<16 \| lim[3]<<24` | `>= AI hp` |
| 77 | 368 | `battleHistory` header word 0 | `0xA3A30001` = **-1549598719** | FALSE |
| **78** | 372 | header word 1 | **76** | TRUE iff `AI hp <= 76` |
| **79** | 376 | header word 2 (prev) | `0x020016f0` = +33560304 | TRUE |
| **80** | 380 | header word 3 (next) | `0x020018cc` = +33560780 | TRUE |
| 81 | 384 | `BattleHistory.itemEffects[0..3]` | packed u8s | depends |
| 82-89 | 388-416 | `BattleHistory.usedMoves[0..3][*]` | two u16 move ids, LE | depends |
| 90-95 | 420-440 | `BattleHistory.moveHistory[*]` (unaligned 4-byte reads) | packed u16 move ids | depends |
| 96 | 444 | `BattleHistory.moveHistoryIndex[0..3]` | packed u8s | `>= AI hp` |
| 97-98 | 448-452 | `trainerItems[0..3]` | 0 (codegen emits no items) | FALSE |
| 99 | 456 | `itemsNo` + pad | 0 | FALSE |
| 100 | 460 | `gLinkBattleSendBuffer` header word 0 (magic) | `0xA3A30001` | FALSE |
| **101** | 464 | header word 1 (size) | **4096** | TRUE |
| **102** | 468 | header word 2 (prev) | `0x02001870` = +33560688 | TRUE |
| **103** | 472 | header word 3 (next) | `0x020028dc` = +33564892 | TRUE |
| 104-1031 | 476-4184 | `gLinkBattleSendBuffer` payload | **all zero** | FALSE (except target hp 0) |

### Call B -- `CanTargetFaintAi(ai=1, player=0)` (`off = 108 + 4*moveId`)

| move id | off | region | value | predicate |
|---|---|---|---|---|
| **0-3** | 108-120 | `simulatedDmg[1][0][0..3]` | **AI damage to player, slot `moveId`** | `>= player hp` |
| 4-47 | 124-296 | other `simulatedDmg` entries | 0 | FALSE |
| 48-51 | 300-312 | `effectiveness` bytes 0-15 | 0 | FALSE |
| **52** | 316 | `effectiveness[1][0][0..3]` | packed LE of the AI's 4 effectiveness enums | `>= player hp` |
| 53-63 | 320-360 | other `effectiveness` bytes | 0 | FALSE |
| **64** | 364 | `moveLimitations[0..3]` packed | packed `lim[*]` | `>= player hp` |
| 65 | 368 | `battleHistory` header word 0 | -1549598719 | FALSE |
| **66** | 372 | header word 1 | 76 | TRUE iff `player hp <= 76` |
| **67** | 376 | header word 2 | +33560304 | TRUE |
| **68** | 380 | header word 3 | +33560780 | TRUE |
| 69 | 384 | `BattleHistory.itemEffects[0..3]` | packed u8s | depends |
| 70-77 | 388-416 | `BattleHistory.usedMoves[0..3][*]` | two u16 move ids, LE | depends |
| 78-83 | 420-440 | `BattleHistory.moveHistory[*]` (unaligned) | packed u16 move ids | depends |
| 84 | 444 | `BattleHistory.moveHistoryIndex[0..3]` | packed u8s | `>= player hp` |
| 85-86 | 448-452 | `trainerItems` | 0 | FALSE |
| 87 | 456 | `itemsNo` + pad | 0 | FALSE |
| 88 | 460 | `gLinkBattleSendBuffer` header word 0 | -1549598719 | FALSE |
| **89** | 464 | header word 1 | 4096 | TRUE |
| **90** | 468 | header word 2 | +33560688 | TRUE |
| **91** | 472 | header word 3 | +33564892 | TRUE |
| 92-1031 | 476-4232 | `gLinkBattleSendBuffer` payload | **all zero** | FALSE (except target hp 0) |

Note the aliasing is *sideways*, not just forward: the `simulatedDmg` region is a 4x4x4 cube,
and a move id of 12..15 (call A) / 0..3 (call B) lands on the one row that
`GetAiLogicData` fills -- the AI attacking the player. A move id of 64 / 52 lands on the one
filled effectiveness row. Everything else in the cube is zero.

## 6. Is the raw between-turns snapshot the AI scoring state?

Mostly yes, with two state-shape caveats that the measurement handles by advancing first.

`BattleTurnPassed` (`src/battle_main.c:3465`) calls `GetAiLogicData()` at `:3526` and only then
sets `gBattleMainFunc = HandleBattleEvents` at `:3527`; `snap.polled_advance` stops at
`HandleBattleEvents`. So the saved between-turns state already has `AI_DATA` filled for the
upcoming turn. `GetAiLogicData` (`src/battle_ai_main.c:223-268`):

- `memset(AI_DATA, 0, sizeof(struct AiLogicData))` (`:228`);
- `SetBattlerAiData` for each alive battler (`:233-237`, fields `:214-220`);
- for each **AI-controlled** alive attacker and each other target and each slot:
  `RecordKnownMove`, then `AI_CalcDamage` into `simulatedDmg[attacker][target][slot]` and its
  effectiveness (`:248-264`). The player is not AI-controlled, so the player-attacker rows stay
  zero.

Then `ComputeBattleAiScores` (`battle_ai_main.c:208-211`) runs during
`HandleTurnActionSelectionState` (`battle_main.c:3638`). It calls `BattleAI_SetupAIData`
(`battle_ai_main.c:158-188`), which clears only `AI_ThinkingStruct` (and resets scores and the
random target); it does not touch `AI_DATA` or `BattleHistory`. So the scoring loop reads the
same bytes the saved state has.

The measurement verifies this per state. It snapshots the loaded state, advances to the player
action prompt (which runs the scoring), and re-reads. Across the 50 states:

- bytes at offsets >= 44 past `AI_DATA` were identical in **49/50**; the single difference
  (`f5_t15_lock`) is at offset 424, inside `BattleHistory` (the lock state's history advanced),
  and its C result was FALSE both before and after;
- `gBattleMons` changed in 4/50 (forced-switch states: `f2_t3_faint_replacement`,
  `f3_t2_status`, `f4_t2_mega`, `f5_t15_lock`). This matters: at the raw snapshot of
  `f2_t3_faint_replacement` the player's active mon still has `moves = [0,0,0,0]`, because the
  saved state sits in front of the send-out; after `advance` it is `[210,15,2,154]` and the
  C call flips FALSE -> TRUE. The measurement therefore uses the post-advance state, which is
  the real scoring state.

## 7. Measurement method

`tools/c-engine/oob_cantargetfaint.py` (this cycle's commit). It imports `eng.py`/`snap.py`
(`Eng`, `A`, `start_to_turn1`) and `syms_map.json`, runs mGBA via `harness3`, and for each state:

1. loads the `.state`;
2. reads `gBattleResources`, `aiData`, `battleHistory`, `gBattlersCount`, `AI_ThinkingStruct
   ->aiFlags`, both `gBattleMons` (species/hp/maxHp/moves), the full 368-byte `AiLogicData`
   plus 4.6 KiB past it, `gLinkBattleSendBuffer` and both allocator headers;
3. advances to the player action prompt with `advance(6000)` (all 50 stopped with code 0);
4. re-reads the same state and calls the real `CanTargetFaintAi(0,1)` and
   `CanTargetFaintAi(1,0)` through the harness `call` command;
5. computes the predicate from the bytes and checks it against the real return.

Run (48 manifest states + 2 fresh turn-1 fights, 4 emulator processes):

```
LD_LIBRARY_PATH=$ER_C_ENGINE_HOME/lib ER_LEVEL=80 \
  python3 -I tools/c-engine/oob_cantargetfaint.py --procs 4 --fresh 0,1
```

Raw output: `$ER_C_ENGINE_HOME/diff/b3/oob_cantargetfaint.jsonl` (one record per state) and
`.../oob_cantargetfaint_table.txt` (one line per slot read). Neither is in the repo.

### Results

- 50 states (48 from `diff/states/manifest.json` + fresh fights 0 and 1 from turn 1, seed
  7000), level 80, singles, `gBattlersCount = 2`.
- 400 slot reads (200 per call direction; every measured mon had 4 non-zero moves).
- The §5 model predicts all **400/400** slot values (signed), 0 mismatches
  (`diff/b3/validate_model.py`, not committed).
- The predicate built from those reads equals the real C return in **50/50** states for both
  directions.
- Calling the function twice in a row gave the same value 50/50 (no side effects / no RNG).
- Heap stability: `battleHistory` header = `{0xA3A30001, 76, 0x020016f0, 0x020018cc}` and
  `gLinkBattleSendBuffer` header = `{0xA3A30001, 4096, 0x02001870, 0x020028dc}` in **50/50**
  states; `gLinkBattleSendBuffer` payload all zero in **50/50**. `battleHistory`'s payload
  itself had 38 distinct values (it tracks the battle), as expected.

### C return values

| call | TRUE | FALSE |
|---|---|---|
| A `CanTargetFaintAi(player, ai)` | **7** | 43 |
| B `CanTargetFaintAi(ai, player)` | **0** | 50 |

The 7 call-A TRUEs come from exactly two move ids:

| move id | move | land in | reason |
|---|---|---|---|
| 15 | `MOVE_CUT` | `simulatedDmg[1][0][3]` | reads the AI's own 4th-move damage vs the player; values 226/248/536/536 >= AI hp in 4 states. One further state reads 549 but `moveLimitations[0] = 14` disables slot 1, so the C skips it; one reads 41 (below hp). |
| 92 | `MOVE_TOXIC` | `BattleHistory.moveHistory[1][1..2]` | two packed move ids make a huge positive s32 (3 867 251 / 41 091 699) |

Call B was FALSE in all 50 states even though the intended slot-index cache row
`simulatedDmg[1][0][0..3]` would have been >= player hp in **31/50**. In other words, the bug is
not only "reads the wrong word"; on this call path it turns a working danger check into a
constant FALSE for every ordinary AI move id.

### Simple-rule hit rates (matching the real C return)

| rule | call A | call B |
|---|---|---|
| always FALSE | 43/50 | **50/50** |
| C's literal subscript replaced by the slot (read `simulatedDmg[po][pt][i]`) | 43/50 | 19/50 |
| exact model of §5 | **50/50** | **50/50** |

The "slot-index cache" row for call A is always 0 because `GetAiLogicData` never fills
player-attacker rows; replacing the subscript with `i` there still returns FALSE, losing the 7
OOB TRUEs. For call B it would return TRUE 31 times, losing 31 of the 50 correct FALSEs.

## 8. Port spec for the TS sim

The TS entry point is `web/src/engine/sim/ai/aiScorers.ts:143-155`:

```ts
export function canTargetFaintAi(state, battlerDef, battlerAtk, deps) {
  const potentialAttacker = state.battlers[battlerDef]
  const aiMon = state.battlers[battlerAtk]?.mon
  ...
  for (const moveId of potentialAttacker.mon.moves) {
    if (!moveId) continue
    const { dmg } = aiCalcDamage(state, moveId, battlerDef, battlerAtk, deps)
    if (dmg >= aiMon.hp) return { canFaint: true, ... }
  }
  return { canFaint: false, ... }
}
```

It uses the slot order but recomputes the damage on demand and never models the cache's
fill rules or the OOB. To reproduce the C exactly, replace the body with the model below.

### What the TS already has

| need | TS source |
|---|---|
| move ids + slots | `state.battlers[b].mon.moves` (`string[]`, `MOVE_UNSET`/null for empty) |
| target HP | `state.battlers[t].mon.hp` |
| `moveLimitations[po]` | `computeMoveLimitations(state, po, deps).mask` (`ai/aiMoveLimitations.ts`) |
| `simulatedDmg[d][a][m]` for AI-controlled `d` | recompute `aiCalcDamage(state, move of d slot m, d, a, deps)`, gated by `move != 0/0xFFFF` and `!(lim[d] & (1<<m))`; otherwise 0 |
| `effectiveness[d][a][m]` for AI-controlled `d` | `aiGetMoveEffectiveness(state, move of d slot m, d, a, deps).effectiveness` (returns 0..7 enum, `aiScorers.ts:79-106`); otherwise 0 |
| `BattleHistory` | `state.battleHistory.{usedMoves, moveHistory, moveHistoryIndex, itemEffects, trainerItems, itemsNo}` (`state.ts:648-668`) |

### What is **not** in the TS state

1. **Numeric `MoveEnum` ids.** `MoveData.id` is a string (`web/src/engine/calculate.ts:75-76`,
   `moveData.ts:16-17`). The model needs `moveId` as a number because it is the address
   multiplier and it is packed into `BattleHistory` words. A static `MOVE_* -> number` table is
   required; the ids already exist in the pipeline (`pipeline`'s generated
   `constants/moves.h`, which `tools/c-engine/team.py` parses). Emitting that map next to the
   move data is the one new piece of data the port needs.
2. **The C heap.** The allocator header bytes and the link buffers are not state. They are
   deterministic constants here (§4/§5) and can be hardcoded. On this build/harness they are
   stable; a different allocator/build would invalidate them.
3. **Whether the battler is AI-controlled.** In singles it is always battler 1 (opponent), so
   fixed rows `[1][0][*]` are enough. Doubles (not built) would need the real
   `IsBattlerAIControlled` test and up to four filled rows.

### Exact algorithm (singles)

```ts
// po = C's first parameter (move owner / attacker), pt = C's second (HP target)
function canTargetFaintAiC(state, po, pt, deps): boolean {
  const hp = state.battlers[pt].mon.hp
  const owner = state.battlers[po]
  if (!owner) return false
  const lim = computeMoveLimitations(state, po, deps).mask
  for (let i = 0; i < 4; i++) {
    const mid = numMoveId(owner.mon.moves[i])            // static MoveEnum map
    if (mid === 0 || mid === 0xFFFF || (lim & (1 << i))) continue
    if (oobValue(state, po, pt, mid, deps) >= hp) return true
  }
  return false
}

function oobValue(state, po, pt, mid, deps): number {
  const off = 44 + 4 * (po * 16 + pt * 4 + mid)

  // inside AiLogicData
  if (off < 44 + 256) {                                   // simulatedDmg cube, s32 elements
    const idx = (off - 44) / 4, d = idx >> 4, a = (idx >> 2) & 3, m = idx & 3
    return cachedDmg(state, d, a, m, deps)                 // 0 unless d is the AI
  }
  if (off < 300 + 64) {                                   // effectiveness cube, u8 elements
    let v = 0
    for (let j = 0; j < 4; j++) v |= (effByte(state, off - 300 + j, deps) & 0xff) << (8 * j)
    return v | 0                                           // interpret as s32
  }
  if (off < 368) {                                        // moveLimitations[4], u8 elements
    let v = 0
    for (let j = 0; j < 4; j++) v |= (limByte(state, off - 364 + j, deps) & 0xff) << (8 * j)
    return v | 0
  }

  // past AiLogicData: allocator headers + BattleHistory + zeroed link buffers
  if (off === 368 || off === 460) return -1549598719      // 0xA3A30001 header magic
  if (off === 372) return 76                              // battleHistory header size
  if (off === 376) return 33560304                        // BH header prev
  if (off === 380) return 33560780                        // BH header next
  if (off === 464) return 4096                            // linkSend header size
  if (off === 468) return 33560688                        // linkSend header prev
  if (off === 472) return 33564892                        // linkSend header next
  if (off >= 384 && off < 460) return s32le(battleHistoryBytes(state), off - 384)
  if (off >= 476) return 0                                // gLinkBattleSendBuffer (and beyond)
  return 0
}
```

Concretely, the two call directions are:

- `canTargetFaintAiC(state, 0, 1)` for `battle_ai_main.c:2581` and the
  `(battlerDef, battlerAtk)` calls;
- `canTargetFaintAiC(state, 1, 0)` for the `battle_ai_main.c:2539` call.

`cachedDmg(d, a, m)` must mirror `GetAiLogicData`: return 0 unless `d` is an alive
AI-controlled battler, `a != d`, the move at `d` slot `m` is non-zero/non-0xFFFF, and
`!(moveLimitations[d] & (1<<m))`; otherwise `aiCalcDamage(...)`. `effByte(k)` does the
same for the flat `effectiveness` byte `k` using `aiGetMoveEffectiveness`; `limByte(k)` is
`moveLimitations` byte `k` (of `computeMoveLimitations`), zero for k >= 4.

`battleHistoryBytes(state)` is the 76-byte payload in the C layout (§4): pack
`itemEffects[4]` as u8s; `usedMoves[4][4]`, `moveHistory[4][3]`, `trainerItems[4]` as little-endian
u16s; `moveHistoryIndex[4]` as u8s; `itemsNo` as u8. `state.battleHistory` holds exactly these
fields as move-id strings/nulls, so with the numeric map the bytes are reconstructable.
(`usedMoves`/`moveHistory` in the C hold MoveEnum ids; TS stores the strings.)

### Best rule if the static numeric map is not added

- `canTargetFaintAi(ai, player)` -> **always false**. Measured: 50/50 correct (0 TRUE in 50
  states).
- `canTargetFaintAi(player, ai)` -> **always false**, except when the player's moveset
  contains `MOVE_CUT` (id 15, reads the AI's slot-3 cached damage) or the read lands in the
  `BattleHistory` region: `MOVE_TOXIC` (92) did in 3/3 measured states. A pure
  "always false" rule scores 43/50 on call A and 50/50 on call B (93/100 overall).

Given the risk of missing the other header/effectiveness moves (e.g. `MOVE_PECK` id 64,
`MOVE_SLEEP_POWDER` 79, `MOVE_PETAL_DANCE` 80, `MOVE_MEDITATE` 96, `MOVE_NIGHT_SHADE` 101,
`MOVE_MIMIC` 102, `MOVE_SCREECH` 103 for call A; `MOVE_LOW_KICK` 67, `MOVE_COUNTER` 68,
`MOVE_EMBER` 52, `MOVE_THUNDER_SHOCK` 84 for call B, all of which the f0_t1 sweep shows
returning TRUE via headers/effectiveness/index), the static numeric map plus the §5 model is
the only rule that reproduces the C in every case.

## 9. Caveats

- Singles only. The sim is singles-only; doubles adds battler pairs 2/3 and the
  `BATTLE_PARTNER` callers at `battle_ai_main.c:4193-4194`, which this measurement does not
  cover.
- `gSaveBlock2Ptr->playerAI` is 0 in these states, so `IsBattlerAIControlled(0)` is false and
  the player's `simulatedDmg` rows are never filled. If a fight ever set `playerAI`, the
  filled rows and the `GetMovesArray` branch would change.
- `hp == 0` would make a zero read satisfy `0 >= 0`; living battlers only in these states.
- The header constants and address (`AI_DATA = 0x02001700`) are properties of this build and
  this allocation sequence. They were identical in all 50 states, but a rebuild or a different
  allocation order could move them. The *formula* is stable; the constants are the part that
  would need re-measuring.

## 10. Reproduction

```
# full run (48 saved states + 2 fresh turn-1 fights), 4 processes, level 80
LD_LIBRARY_PATH=$ER_C_ENGINE_HOME/lib ER_LEVEL=80 \
  python3 -I tools/c-engine/oob_cantargetfaint.py --procs 4 --fresh 0,1

# one state only
LD_LIBRARY_PATH=$ER_C_ENGINE_HOME/lib ER_LEVEL=80 \
  python3 -I tools/c-engine/oob_cantargetfaint.py --only f0_t1 --fresh '' --procs 1
```

Outputs land in `$ER_C_ENGINE_HOME/diff/b3/`, not in the repo.

### Per-state C return values

| state | f/t | player hp | AI hp | player move ids | C result A (0,1) | C result B (1,0) | TRUE driver (A) |
|---|---|---|---|---|---|---|---|
| f0_t1 | 0/1 | 190 | 203 | 210, 15, 2, 154 | TRUE | FALSE | MOVE_CUT(id 15)=536 |
| fresh_f0_t1 | 0/1 | 190 | 203 | 210, 15, 2, 154 | TRUE | FALSE | MOVE_CUT(id 15)=536 |
| f0_t2_mega | 0/2 | 229 | 71 | 585, 334, 347, 226 | FALSE | FALSE | -- |
| f0_t4_ai_switch | 0/4 | 211 | 226 | 758, 838, 850, 453 | FALSE | FALSE | -- |
| f0_t4_status | 0/4 | 95 | 226 | 758, 838, 850, 453 | FALSE | FALSE | -- |
| f0_t5_late_game | 0/5 | 235 | 226 | 485, 586, 855, 848 | FALSE | FALSE | -- |
| f0_t7_weather | 0/7 | 235 | 226 | 691, 406, 188, 240 | FALSE | FALSE | -- |
| f0_t8_low_hp | 0/8 | 235 | 20 | 691, 406, 188, 240 | FALSE | FALSE | -- |
| f0_t15_stat_stage | 0/15 | 43 | 352 | 793, 65, 781, 727 | FALSE | FALSE | -- |
| f1_t1 | 1/1 | 235 | 392 | 691, 406, 188, 240 | FALSE | FALSE | -- |
| f1_t1_mega | 1/1 | 235 | 392 | 691, 406, 188, 240 | FALSE | FALSE | -- |
| fresh_f1_t1 | 1/1 | 235 | 392 | 691, 406, 188, 240 | FALSE | FALSE | -- |
| f1_t2_status | 1/2 | 77 | 320 | 691, 406, 188, 240 | FALSE | FALSE | -- |
| f1_t3_faint_replacement | 1/3 | 229 | 343 | 585, 334, 347, 226 | FALSE | FALSE | -- |
| f1_t4_stat_stage | 1/4 | 77 | 294 | 585, 334, 347, 226 | FALSE | FALSE | -- |
| f1_t6_late_game | 1/6 | 235 | 291 | 485, 586, 855, 848 | FALSE | FALSE | -- |
| f1_t8_ai_switch | 1/8 | 259 | 320 | 793, 65, 781, 727 | FALSE | FALSE | -- |
| f1_t11_low_hp | 1/11 | 227 | 36 | 210, 15, 2, 154 | TRUE | FALSE | MOVE_CUT(id 15)=226 |
| f2_t1 | 2/1 | 235 | 373 | 485, 586, 855, 848 | FALSE | FALSE | -- |
| f2_t1_weather | 2/1 | 235 | 373 | 485, 586, 855, 848 | FALSE | FALSE | -- |
| f2_t2_mega | 2/2 | 87 | 301 | 485, 586, 855, 848 | FALSE | FALSE | -- |
| f2_t3_faint_replacement | 2/3 | 227 | 84 | 210, 15, 2, 154 | TRUE | FALSE | MOVE_CUT(id 15)=248 |
| f2_t4_ai_switch | 2/4 | 213 | 314 | 210, 15, 2, 154 | FALSE | FALSE | -- |
| f2_t5_late_game | 2/5 | 235 | 106 | 691, 406, 188, 240 | FALSE | FALSE | -- |
| f2_t7_stat_stage | 2/7 | 24 | 90 | 585, 334, 347, 226 | FALSE | FALSE | -- |
| f3_t1 | 3/1 | 235 | 325 | 485, 586, 855, 848 | FALSE | FALSE | -- |
| f3_t1_mega | 3/1 | 235 | 325 | 485, 586, 855, 848 | FALSE | FALSE | -- |
| f3_t2_faint_replacement | 3/2 | 227 | 235 | 210, 15, 2, 154 | FALSE | FALSE | -- |
| f3_t2_status | 3/2 | 235 | 302 | 691, 406, 188, 240 | FALSE | FALSE | -- |
| f3_t4_weather | 3/4 | 229 | 179 | 585, 334, 347, 226 | FALSE | FALSE | -- |
| f3_t6_ai_switch | 3/6 | 211 | 314 | 758, 838, 850, 453 | FALSE | FALSE | -- |
| f3_t7_low_hp | 3/7 | 36 | 176 | 758, 838, 850, 453 | FALSE | FALSE | -- |
| f3_t11_lock | 3/11 | 229 | 257 | 585, 334, 347, 226 | FALSE | FALSE | -- |
| f4_t1 | 4/1 | 211 | 285 | 758, 838, 850, 453 | FALSE | FALSE | -- |
| f4_t1_terrain | 4/1 | 211 | 285 | 758, 838, 850, 453 | FALSE | FALSE | -- |
| f4_t2_mega | 4/2 | 235 | 262 | 485, 586, 855, 848 | FALSE | FALSE | -- |
| f4_t3_late_game | 4/3 | 235 | 262 | 691, 406, 188, 240 | FALSE | FALSE | -- |
| f4_t4_status | 4/4 | 235 | 6 | 691, 406, 188, 240 | FALSE | FALSE | -- |
| f4_t5_low_hp | 4/5 | 56 | 178 | 793, 65, 781, 727 | FALSE | FALSE | -- |
| f4_t5_weather | 4/5 | 49 | 262 | 691, 406, 188, 240 | FALSE | FALSE | -- |
| f5_t1 | 5/1 | 405 | 373 | 378, 273, 979, 182 | FALSE | FALSE | -- |
| f5_t2_mega | 5/2 | 299 | 373 | 774, 792, 804, 14 | FALSE | FALSE | -- |
| f5_t3_faint_replacement | 5/3 | 283 | 294 | 252, 38, 612, 182 | FALSE | FALSE | -- |
| f5_t7_stat_stage | 5/7 | 37 | 282 | 252, 38, 612, 182 | FALSE | FALSE | -- |
| f5_t11_late_game | 5/11 | 301 | 268 | 92, 390, 126, 182 | TRUE | FALSE | MOVE_TOXIC(id 92)=41091699 |
| f5_t12_hazard | 5/12 | 301 | 268 | 92, 390, 126, 182 | TRUE | FALSE | MOVE_TOXIC(id 92)=3867251 |
| f5_t13_status | 5/13 | 47 | 175 | 92, 390, 126, 182 | TRUE | FALSE | MOVE_TOXIC(id 92)=3867251 |
| f5_t15_lock | 5/15 | 573 | 26 | 69, 273, 979, 182 | FALSE | FALSE | -- |
| f5_t17_ai_switch | 5/17 | 573 | 243 | 69, 273, 979, 182 | FALSE | FALSE | -- |
| f5_t19_weather | 5/19 | 573 | 264 | 69, 273, 979, 182 | FALSE | FALSE | -- |

## Appendix -- measurement tables

### Call A -- `CanTargetFaintAi(player=0, ai=1)`: player's moves vs AI hp

| state | f/t | battlers (atk->tgt) | moveId (name) | address | value | hp(target) | result | region |
|---|---|---|---|---|---|---|---|---|
| f0_t1 | 0/1 | 0->1 | 210 (MOVE_FURY_CUTTER) | 0x02001a84 | 0 | 203 | FALSE | gLinkBattleSendBuffer @+424 |
| f0_t1 | 0/1 | 0->1 | 15 (MOVE_CUT) | 0x02001778 | 536 | 203 | TRUE | simulatedDmg[1][0][3] |
| f0_t1 | 0/1 | 0->1 | 2 (MOVE_KARATE_CHOP) | 0x02001744 | 0 | 203 | FALSE | simulatedDmg[0][1][2] |
| f0_t1 | 0/1 | 0->1 | 154 (MOVE_FURY_SWIPES) | 0x020019a4 | 0 | 203 | FALSE | gLinkBattleSendBuffer @+200 |
| fresh_f0_t1 | 0/1 | 0->1 | 210 (MOVE_FURY_CUTTER) | 0x02001a84 | 0 | 203 | FALSE | gLinkBattleSendBuffer @+424 |
| fresh_f0_t1 | 0/1 | 0->1 | 15 (MOVE_CUT) | 0x02001778 | 536 | 203 | TRUE | simulatedDmg[1][0][3] |
| fresh_f0_t1 | 0/1 | 0->1 | 2 (MOVE_KARATE_CHOP) | 0x02001744 | 0 | 203 | FALSE | simulatedDmg[0][1][2] |
| fresh_f0_t1 | 0/1 | 0->1 | 154 (MOVE_FURY_SWIPES) | 0x020019a4 | 0 | 203 | FALSE | gLinkBattleSendBuffer @+200 |
| f0_t2_mega | 0/2 | 0->1 | 585 (MOVE_MOONBLAST) | 0x02002060 | 0 | 71 | FALSE | gLinkBattleSendBuffer @+1924 |
| f0_t2_mega | 0/2 | 0->1 | 334 (MOVE_IRON_DEFENSE) | 0x02001c74 | 0 | 71 | FALSE | gLinkBattleSendBuffer @+920 |
| f0_t2_mega | 0/2 | 0->1 | 347 (MOVE_CALM_MIND) | 0x02001ca8 | 0 | 71 | FALSE | gLinkBattleSendBuffer @+972 |
| f0_t2_mega | 0/2 | 0->1 | 226 (MOVE_BATON_PASS) | 0x02001ac4 | 0 | 71 | FALSE | gLinkBattleSendBuffer @+488 |
| f0_t4_ai_switch | 0/4 | 0->1 | 758 (MOVE_WAVE_CRASH) | 0x02002314 | 0 | 226 | FALSE | gLinkBattleSendBuffer @+2616 |
| f0_t4_ai_switch | 0/4 | 0->1 | 838 (MOVE_PSYCHOKINETIC_SLAM) | 0x02002454 | 0 | 226 | FALSE | gLinkBattleSendBuffer @+2936 |
| f0_t4_ai_switch | 0/4 | 0->1 | 850 (MOVE_ICE_SPINNER) | 0x02002484 | 0 | 226 | FALSE | gLinkBattleSendBuffer @+2984 |
| f0_t4_ai_switch | 0/4 | 0->1 | 453 (MOVE_AQUA_JET) | 0x02001e50 | 0 | 226 | FALSE | gLinkBattleSendBuffer @+1396 |
| f0_t4_status | 0/4 | 0->1 | 758 (MOVE_WAVE_CRASH) | 0x02002314 | 0 | 226 | FALSE | gLinkBattleSendBuffer @+2616 |
| f0_t4_status | 0/4 | 0->1 | 838 (MOVE_PSYCHOKINETIC_SLAM) | 0x02002454 | 0 | 226 | FALSE | gLinkBattleSendBuffer @+2936 |
| f0_t4_status | 0/4 | 0->1 | 850 (MOVE_ICE_SPINNER) | 0x02002484 | 0 | 226 | FALSE | gLinkBattleSendBuffer @+2984 |
| f0_t4_status | 0/4 | 0->1 | 453 (MOVE_AQUA_JET) | 0x02001e50 | 0 | 226 | FALSE | gLinkBattleSendBuffer @+1396 |
| f0_t5_late_game | 0/5 | 0->1 | 485 (MOVE_SYNCHRONOISE) | 0x02001ed0 | 0 | 226 | FALSE | gLinkBattleSendBuffer @+1524 |
| f0_t5_late_game | 0/5 | 0->1 | 586 (MOVE_BOOMBURST) | 0x02002064 | 0 | 226 | FALSE | gLinkBattleSendBuffer @+1928 |
| f0_t5_late_game | 0/5 | 0->1 | 855 (MOVE_REQUIEM) | 0x02002498 | 0 | 226 | FALSE | gLinkBattleSendBuffer @+3004 |
| f0_t5_late_game | 0/5 | 0->1 | 848 (MOVE_GHASTLY_ECHO) | 0x0200247c | 0 | 226 | FALSE | gLinkBattleSendBuffer @+2976 |
| f0_t7_weather | 0/7 | 0->1 | 691 (MOVE_SNIPE_SHOT) | 0x02002208 | 0 | 226 | FALSE | gLinkBattleSendBuffer @+2348 |
| f0_t7_weather | 0/7 | 0->1 | 406 (MOVE_DRAGON_PULSE) | 0x02001d94 | 0 | 226 | FALSE | gLinkBattleSendBuffer @+1208 |
| f0_t7_weather | 0/7 | 0->1 | 188 (MOVE_SLUDGE_BOMB) | 0x02001a2c | 0 | 226 | FALSE | gLinkBattleSendBuffer @+336 |
| f0_t7_weather | 0/7 | 0->1 | 240 (MOVE_RAIN_DANCE) | 0x02001afc | 0 | 226 | FALSE | gLinkBattleSendBuffer @+544 |
| f0_t8_low_hp | 0/8 | 0->1 | 691 (MOVE_SNIPE_SHOT) | 0x02002208 | 0 | 20 | FALSE | gLinkBattleSendBuffer @+2348 |
| f0_t8_low_hp | 0/8 | 0->1 | 406 (MOVE_DRAGON_PULSE) | 0x02001d94 | 0 | 20 | FALSE | gLinkBattleSendBuffer @+1208 |
| f0_t8_low_hp | 0/8 | 0->1 | 188 (MOVE_SLUDGE_BOMB) | 0x02001a2c | 0 | 20 | FALSE | gLinkBattleSendBuffer @+336 |
| f0_t8_low_hp | 0/8 | 0->1 | 240 (MOVE_RAIN_DANCE) | 0x02001afc | 0 | 20 | FALSE | gLinkBattleSendBuffer @+544 |
| f0_t15_stat_stage | 0/15 | 0->1 | 793 (MOVE_AQUA_BASH) | 0x020023a0 | 0 | 352 | FALSE | gLinkBattleSendBuffer @+2756 |
| f0_t15_stat_stage | 0/15 | 0->1 | 65 (MOVE_DRILL_PECK) | 0x02001840 | 0 | 352 | FALSE | effectiveness 20..23 |
| f0_t15_stat_stage | 0/15 | 0->1 | 781 (MOVE_SHOCKING_JAB) | 0x02002370 | 0 | 352 | FALSE | gLinkBattleSendBuffer @+2708 |
| f0_t15_stat_stage | 0/15 | 0->1 | 727 (MOVE_SCALE_SHOT) | 0x02002298 | 0 | 352 | FALSE | gLinkBattleSendBuffer @+2492 |
| f1_t1 | 1/1 | 0->1 | 691 (MOVE_SNIPE_SHOT) | 0x02002208 | 0 | 392 | FALSE | gLinkBattleSendBuffer @+2348 |
| f1_t1 | 1/1 | 0->1 | 406 (MOVE_DRAGON_PULSE) | 0x02001d94 | 0 | 392 | FALSE | gLinkBattleSendBuffer @+1208 |
| f1_t1 | 1/1 | 0->1 | 188 (MOVE_SLUDGE_BOMB) | 0x02001a2c | 0 | 392 | FALSE | gLinkBattleSendBuffer @+336 |
| f1_t1 | 1/1 | 0->1 | 240 (MOVE_RAIN_DANCE) | 0x02001afc | 0 | 392 | FALSE | gLinkBattleSendBuffer @+544 |
| f1_t1_mega | 1/1 | 0->1 | 691 (MOVE_SNIPE_SHOT) | 0x02002208 | 0 | 392 | FALSE | gLinkBattleSendBuffer @+2348 |
| f1_t1_mega | 1/1 | 0->1 | 406 (MOVE_DRAGON_PULSE) | 0x02001d94 | 0 | 392 | FALSE | gLinkBattleSendBuffer @+1208 |
| f1_t1_mega | 1/1 | 0->1 | 188 (MOVE_SLUDGE_BOMB) | 0x02001a2c | 0 | 392 | FALSE | gLinkBattleSendBuffer @+336 |
| f1_t1_mega | 1/1 | 0->1 | 240 (MOVE_RAIN_DANCE) | 0x02001afc | 0 | 392 | FALSE | gLinkBattleSendBuffer @+544 |
| fresh_f1_t1 | 1/1 | 0->1 | 691 (MOVE_SNIPE_SHOT) | 0x02002208 | 0 | 392 | FALSE | gLinkBattleSendBuffer @+2348 |
| fresh_f1_t1 | 1/1 | 0->1 | 406 (MOVE_DRAGON_PULSE) | 0x02001d94 | 0 | 392 | FALSE | gLinkBattleSendBuffer @+1208 |
| fresh_f1_t1 | 1/1 | 0->1 | 188 (MOVE_SLUDGE_BOMB) | 0x02001a2c | 0 | 392 | FALSE | gLinkBattleSendBuffer @+336 |
| fresh_f1_t1 | 1/1 | 0->1 | 240 (MOVE_RAIN_DANCE) | 0x02001afc | 0 | 392 | FALSE | gLinkBattleSendBuffer @+544 |
| f1_t2_status | 1/2 | 0->1 | 691 (MOVE_SNIPE_SHOT) | 0x02002208 | 0 | 320 | FALSE | gLinkBattleSendBuffer @+2348 |
| f1_t2_status | 1/2 | 0->1 | 406 (MOVE_DRAGON_PULSE) | 0x02001d94 | 0 | 320 | FALSE | gLinkBattleSendBuffer @+1208 |
| f1_t2_status | 1/2 | 0->1 | 188 (MOVE_SLUDGE_BOMB) | 0x02001a2c | 0 | 320 | FALSE | gLinkBattleSendBuffer @+336 |
| f1_t2_status | 1/2 | 0->1 | 240 (MOVE_RAIN_DANCE) | 0x02001afc | 0 | 320 | FALSE | gLinkBattleSendBuffer @+544 |
| f1_t3_faint_replacement | 1/3 | 0->1 | 585 (MOVE_MOONBLAST) | 0x02002060 | 0 | 343 | FALSE | gLinkBattleSendBuffer @+1924 |
| f1_t3_faint_replacement | 1/3 | 0->1 | 334 (MOVE_IRON_DEFENSE) | 0x02001c74 | 0 | 343 | FALSE | gLinkBattleSendBuffer @+920 |
| f1_t3_faint_replacement | 1/3 | 0->1 | 347 (MOVE_CALM_MIND) | 0x02001ca8 | 0 | 343 | FALSE | gLinkBattleSendBuffer @+972 |
| f1_t3_faint_replacement | 1/3 | 0->1 | 226 (MOVE_BATON_PASS) | 0x02001ac4 | 0 | 343 | FALSE | gLinkBattleSendBuffer @+488 |
| f1_t4_stat_stage | 1/4 | 0->1 | 585 (MOVE_MOONBLAST) | 0x02002060 | 0 | 294 | FALSE | gLinkBattleSendBuffer @+1924 |
| f1_t4_stat_stage | 1/4 | 0->1 | 334 (MOVE_IRON_DEFENSE) | 0x02001c74 | 0 | 294 | FALSE | gLinkBattleSendBuffer @+920 |
| f1_t4_stat_stage | 1/4 | 0->1 | 347 (MOVE_CALM_MIND) | 0x02001ca8 | 0 | 294 | FALSE | gLinkBattleSendBuffer @+972 |
| f1_t4_stat_stage | 1/4 | 0->1 | 226 (MOVE_BATON_PASS) | 0x02001ac4 | 0 | 294 | FALSE | gLinkBattleSendBuffer @+488 |
| f1_t6_late_game | 1/6 | 0->1 | 485 (MOVE_SYNCHRONOISE) | 0x02001ed0 | 0 | 291 | FALSE | gLinkBattleSendBuffer @+1524 |
| f1_t6_late_game | 1/6 | 0->1 | 586 (MOVE_BOOMBURST) | 0x02002064 | 0 | 291 | FALSE | gLinkBattleSendBuffer @+1928 |
| f1_t6_late_game | 1/6 | 0->1 | 855 (MOVE_REQUIEM) | 0x02002498 | 0 | 291 | FALSE | gLinkBattleSendBuffer @+3004 |
| f1_t6_late_game | 1/6 | 0->1 | 848 (MOVE_GHASTLY_ECHO) | 0x0200247c | 0 | 291 | FALSE | gLinkBattleSendBuffer @+2976 |
| f1_t8_ai_switch | 1/8 | 0->1 | 793 (MOVE_AQUA_BASH) | 0x020023a0 | 0 | 320 | FALSE | gLinkBattleSendBuffer @+2756 |
| f1_t8_ai_switch | 1/8 | 0->1 | 65 (MOVE_DRILL_PECK) | 0x02001840 | 0 | 320 | FALSE | effectiveness 20..23 |
| f1_t8_ai_switch | 1/8 | 0->1 | 781 (MOVE_SHOCKING_JAB) | 0x02002370 | 0 | 320 | FALSE | gLinkBattleSendBuffer @+2708 |
| f1_t8_ai_switch | 1/8 | 0->1 | 727 (MOVE_SCALE_SHOT) | 0x02002298 | 0 | 320 | FALSE | gLinkBattleSendBuffer @+2492 |
| f1_t11_low_hp | 1/11 | 0->1 | 210 (MOVE_FURY_CUTTER) | 0x02001a84 | 0 | 36 | FALSE | gLinkBattleSendBuffer @+424 |
| f1_t11_low_hp | 1/11 | 0->1 | 15 (MOVE_CUT) | 0x02001778 | 226 | 36 | TRUE | simulatedDmg[1][0][3] |
| f1_t11_low_hp | 1/11 | 0->1 | 2 (MOVE_KARATE_CHOP) | 0x02001744 | 0 | 36 | FALSE | simulatedDmg[0][1][2] |
| f1_t11_low_hp | 1/11 | 0->1 | 154 (MOVE_FURY_SWIPES) | 0x020019a4 | 0 | 36 | FALSE | gLinkBattleSendBuffer @+200 |
| f2_t1 | 2/1 | 0->1 | 485 (MOVE_SYNCHRONOISE) | 0x02001ed0 | 0 | 373 | FALSE | gLinkBattleSendBuffer @+1524 |
| f2_t1 | 2/1 | 0->1 | 586 (MOVE_BOOMBURST) | 0x02002064 | 0 | 373 | FALSE | gLinkBattleSendBuffer @+1928 |
| f2_t1 | 2/1 | 0->1 | 855 (MOVE_REQUIEM) | 0x02002498 | 0 | 373 | FALSE | gLinkBattleSendBuffer @+3004 |
| f2_t1 | 2/1 | 0->1 | 848 (MOVE_GHASTLY_ECHO) | 0x0200247c | 0 | 373 | FALSE | gLinkBattleSendBuffer @+2976 |
| f2_t1_weather | 2/1 | 0->1 | 485 (MOVE_SYNCHRONOISE) | 0x02001ed0 | 0 | 373 | FALSE | gLinkBattleSendBuffer @+1524 |
| f2_t1_weather | 2/1 | 0->1 | 586 (MOVE_BOOMBURST) | 0x02002064 | 0 | 373 | FALSE | gLinkBattleSendBuffer @+1928 |
| f2_t1_weather | 2/1 | 0->1 | 855 (MOVE_REQUIEM) | 0x02002498 | 0 | 373 | FALSE | gLinkBattleSendBuffer @+3004 |
| f2_t1_weather | 2/1 | 0->1 | 848 (MOVE_GHASTLY_ECHO) | 0x0200247c | 0 | 373 | FALSE | gLinkBattleSendBuffer @+2976 |
| f2_t2_mega | 2/2 | 0->1 | 485 (MOVE_SYNCHRONOISE) | 0x02001ed0 | 0 | 301 | FALSE | gLinkBattleSendBuffer @+1524 |
| f2_t2_mega | 2/2 | 0->1 | 586 (MOVE_BOOMBURST) | 0x02002064 | 0 | 301 | FALSE | gLinkBattleSendBuffer @+1928 |
| f2_t2_mega | 2/2 | 0->1 | 855 (MOVE_REQUIEM) | 0x02002498 | 0 | 301 | FALSE | gLinkBattleSendBuffer @+3004 |
| f2_t2_mega | 2/2 | 0->1 | 848 (MOVE_GHASTLY_ECHO) | 0x0200247c | 0 | 301 | FALSE | gLinkBattleSendBuffer @+2976 |
| f2_t3_faint_replacement | 2/3 | 0->1 | 210 (MOVE_FURY_CUTTER) | 0x02001a84 | 0 | 84 | FALSE | gLinkBattleSendBuffer @+424 |
| f2_t3_faint_replacement | 2/3 | 0->1 | 15 (MOVE_CUT) | 0x02001778 | 248 | 84 | TRUE | simulatedDmg[1][0][3] |
| f2_t3_faint_replacement | 2/3 | 0->1 | 2 (MOVE_KARATE_CHOP) | 0x02001744 | 0 | 84 | FALSE | simulatedDmg[0][1][2] |
| f2_t3_faint_replacement | 2/3 | 0->1 | 154 (MOVE_FURY_SWIPES) | 0x020019a4 | 0 | 84 | FALSE | gLinkBattleSendBuffer @+200 |
| f2_t4_ai_switch | 2/4 | 0->1 | 210 (MOVE_FURY_CUTTER) | 0x02001a84 | 0 | 314 | FALSE | gLinkBattleSendBuffer @+424 |
| f2_t4_ai_switch | 2/4 | 0->1 | 15 (MOVE_CUT) | 0x02001778 | 549 | 314 | FALSE | simulatedDmg[1][0][3] |
| f2_t4_ai_switch | 2/4 | 0->1 | 2 (MOVE_KARATE_CHOP) | 0x02001744 | 0 | 314 | FALSE | simulatedDmg[0][1][2] |
| f2_t4_ai_switch | 2/4 | 0->1 | 154 (MOVE_FURY_SWIPES) | 0x020019a4 | 0 | 314 | FALSE | gLinkBattleSendBuffer @+200 |
| f2_t5_late_game | 2/5 | 0->1 | 691 (MOVE_SNIPE_SHOT) | 0x02002208 | 0 | 106 | FALSE | gLinkBattleSendBuffer @+2348 |
| f2_t5_late_game | 2/5 | 0->1 | 406 (MOVE_DRAGON_PULSE) | 0x02001d94 | 0 | 106 | FALSE | gLinkBattleSendBuffer @+1208 |
| f2_t5_late_game | 2/5 | 0->1 | 188 (MOVE_SLUDGE_BOMB) | 0x02001a2c | 0 | 106 | FALSE | gLinkBattleSendBuffer @+336 |
| f2_t5_late_game | 2/5 | 0->1 | 240 (MOVE_RAIN_DANCE) | 0x02001afc | 0 | 106 | FALSE | gLinkBattleSendBuffer @+544 |
| f2_t7_stat_stage | 2/7 | 0->1 | 585 (MOVE_MOONBLAST) | 0x02002060 | 0 | 90 | FALSE | gLinkBattleSendBuffer @+1924 |
| f2_t7_stat_stage | 2/7 | 0->1 | 334 (MOVE_IRON_DEFENSE) | 0x02001c74 | 0 | 90 | FALSE | gLinkBattleSendBuffer @+920 |
| f2_t7_stat_stage | 2/7 | 0->1 | 347 (MOVE_CALM_MIND) | 0x02001ca8 | 0 | 90 | FALSE | gLinkBattleSendBuffer @+972 |
| f2_t7_stat_stage | 2/7 | 0->1 | 226 (MOVE_BATON_PASS) | 0x02001ac4 | 0 | 90 | FALSE | gLinkBattleSendBuffer @+488 |
| f3_t1 | 3/1 | 0->1 | 485 (MOVE_SYNCHRONOISE) | 0x02001ed0 | 0 | 325 | FALSE | gLinkBattleSendBuffer @+1524 |
| f3_t1 | 3/1 | 0->1 | 586 (MOVE_BOOMBURST) | 0x02002064 | 0 | 325 | FALSE | gLinkBattleSendBuffer @+1928 |
| f3_t1 | 3/1 | 0->1 | 855 (MOVE_REQUIEM) | 0x02002498 | 0 | 325 | FALSE | gLinkBattleSendBuffer @+3004 |
| f3_t1 | 3/1 | 0->1 | 848 (MOVE_GHASTLY_ECHO) | 0x0200247c | 0 | 325 | FALSE | gLinkBattleSendBuffer @+2976 |
| f3_t1_mega | 3/1 | 0->1 | 485 (MOVE_SYNCHRONOISE) | 0x02001ed0 | 0 | 325 | FALSE | gLinkBattleSendBuffer @+1524 |
| f3_t1_mega | 3/1 | 0->1 | 586 (MOVE_BOOMBURST) | 0x02002064 | 0 | 325 | FALSE | gLinkBattleSendBuffer @+1928 |
| f3_t1_mega | 3/1 | 0->1 | 855 (MOVE_REQUIEM) | 0x02002498 | 0 | 325 | FALSE | gLinkBattleSendBuffer @+3004 |
| f3_t1_mega | 3/1 | 0->1 | 848 (MOVE_GHASTLY_ECHO) | 0x0200247c | 0 | 325 | FALSE | gLinkBattleSendBuffer @+2976 |
| f3_t2_faint_replacement | 3/2 | 0->1 | 210 (MOVE_FURY_CUTTER) | 0x02001a84 | 0 | 235 | FALSE | gLinkBattleSendBuffer @+424 |
| f3_t2_faint_replacement | 3/2 | 0->1 | 15 (MOVE_CUT) | 0x02001778 | 41 | 235 | FALSE | simulatedDmg[1][0][3] |
| f3_t2_faint_replacement | 3/2 | 0->1 | 2 (MOVE_KARATE_CHOP) | 0x02001744 | 0 | 235 | FALSE | simulatedDmg[0][1][2] |
| f3_t2_faint_replacement | 3/2 | 0->1 | 154 (MOVE_FURY_SWIPES) | 0x020019a4 | 0 | 235 | FALSE | gLinkBattleSendBuffer @+200 |
| f3_t2_status | 3/2 | 0->1 | 691 (MOVE_SNIPE_SHOT) | 0x02002208 | 0 | 302 | FALSE | gLinkBattleSendBuffer @+2348 |
| f3_t2_status | 3/2 | 0->1 | 406 (MOVE_DRAGON_PULSE) | 0x02001d94 | 0 | 302 | FALSE | gLinkBattleSendBuffer @+1208 |
| f3_t2_status | 3/2 | 0->1 | 188 (MOVE_SLUDGE_BOMB) | 0x02001a2c | 0 | 302 | FALSE | gLinkBattleSendBuffer @+336 |
| f3_t2_status | 3/2 | 0->1 | 240 (MOVE_RAIN_DANCE) | 0x02001afc | 0 | 302 | FALSE | gLinkBattleSendBuffer @+544 |
| f3_t4_weather | 3/4 | 0->1 | 585 (MOVE_MOONBLAST) | 0x02002060 | 0 | 179 | FALSE | gLinkBattleSendBuffer @+1924 |
| f3_t4_weather | 3/4 | 0->1 | 334 (MOVE_IRON_DEFENSE) | 0x02001c74 | 0 | 179 | FALSE | gLinkBattleSendBuffer @+920 |
| f3_t4_weather | 3/4 | 0->1 | 347 (MOVE_CALM_MIND) | 0x02001ca8 | 0 | 179 | FALSE | gLinkBattleSendBuffer @+972 |
| f3_t4_weather | 3/4 | 0->1 | 226 (MOVE_BATON_PASS) | 0x02001ac4 | 0 | 179 | FALSE | gLinkBattleSendBuffer @+488 |
| f3_t6_ai_switch | 3/6 | 0->1 | 758 (MOVE_WAVE_CRASH) | 0x02002314 | 0 | 314 | FALSE | gLinkBattleSendBuffer @+2616 |
| f3_t6_ai_switch | 3/6 | 0->1 | 838 (MOVE_PSYCHOKINETIC_SLAM) | 0x02002454 | 0 | 314 | FALSE | gLinkBattleSendBuffer @+2936 |
| f3_t6_ai_switch | 3/6 | 0->1 | 850 (MOVE_ICE_SPINNER) | 0x02002484 | 0 | 314 | FALSE | gLinkBattleSendBuffer @+2984 |
| f3_t6_ai_switch | 3/6 | 0->1 | 453 (MOVE_AQUA_JET) | 0x02001e50 | 0 | 314 | FALSE | gLinkBattleSendBuffer @+1396 |
| f3_t7_low_hp | 3/7 | 0->1 | 758 (MOVE_WAVE_CRASH) | 0x02002314 | 0 | 176 | FALSE | gLinkBattleSendBuffer @+2616 |
| f3_t7_low_hp | 3/7 | 0->1 | 838 (MOVE_PSYCHOKINETIC_SLAM) | 0x02002454 | 0 | 176 | FALSE | gLinkBattleSendBuffer @+2936 |
| f3_t7_low_hp | 3/7 | 0->1 | 850 (MOVE_ICE_SPINNER) | 0x02002484 | 0 | 176 | FALSE | gLinkBattleSendBuffer @+2984 |
| f3_t7_low_hp | 3/7 | 0->1 | 453 (MOVE_AQUA_JET) | 0x02001e50 | 0 | 176 | FALSE | gLinkBattleSendBuffer @+1396 |
| f3_t11_lock | 3/11 | 0->1 | 585 (MOVE_MOONBLAST) | 0x02002060 | 0 | 257 | FALSE | gLinkBattleSendBuffer @+1924 |
| f3_t11_lock | 3/11 | 0->1 | 334 (MOVE_IRON_DEFENSE) | 0x02001c74 | 0 | 257 | FALSE | gLinkBattleSendBuffer @+920 |
| f3_t11_lock | 3/11 | 0->1 | 347 (MOVE_CALM_MIND) | 0x02001ca8 | 0 | 257 | FALSE | gLinkBattleSendBuffer @+972 |
| f3_t11_lock | 3/11 | 0->1 | 226 (MOVE_BATON_PASS) | 0x02001ac4 | 0 | 257 | FALSE | gLinkBattleSendBuffer @+488 |
| f4_t1 | 4/1 | 0->1 | 758 (MOVE_WAVE_CRASH) | 0x02002314 | 0 | 285 | FALSE | gLinkBattleSendBuffer @+2616 |
| f4_t1 | 4/1 | 0->1 | 838 (MOVE_PSYCHOKINETIC_SLAM) | 0x02002454 | 0 | 285 | FALSE | gLinkBattleSendBuffer @+2936 |
| f4_t1 | 4/1 | 0->1 | 850 (MOVE_ICE_SPINNER) | 0x02002484 | 0 | 285 | FALSE | gLinkBattleSendBuffer @+2984 |
| f4_t1 | 4/1 | 0->1 | 453 (MOVE_AQUA_JET) | 0x02001e50 | 0 | 285 | FALSE | gLinkBattleSendBuffer @+1396 |
| f4_t1_terrain | 4/1 | 0->1 | 758 (MOVE_WAVE_CRASH) | 0x02002314 | 0 | 285 | FALSE | gLinkBattleSendBuffer @+2616 |
| f4_t1_terrain | 4/1 | 0->1 | 838 (MOVE_PSYCHOKINETIC_SLAM) | 0x02002454 | 0 | 285 | FALSE | gLinkBattleSendBuffer @+2936 |
| f4_t1_terrain | 4/1 | 0->1 | 850 (MOVE_ICE_SPINNER) | 0x02002484 | 0 | 285 | FALSE | gLinkBattleSendBuffer @+2984 |
| f4_t1_terrain | 4/1 | 0->1 | 453 (MOVE_AQUA_JET) | 0x02001e50 | 0 | 285 | FALSE | gLinkBattleSendBuffer @+1396 |
| f4_t2_mega | 4/2 | 0->1 | 485 (MOVE_SYNCHRONOISE) | 0x02001ed0 | 0 | 262 | FALSE | gLinkBattleSendBuffer @+1524 |
| f4_t2_mega | 4/2 | 0->1 | 586 (MOVE_BOOMBURST) | 0x02002064 | 0 | 262 | FALSE | gLinkBattleSendBuffer @+1928 |
| f4_t2_mega | 4/2 | 0->1 | 855 (MOVE_REQUIEM) | 0x02002498 | 0 | 262 | FALSE | gLinkBattleSendBuffer @+3004 |
| f4_t2_mega | 4/2 | 0->1 | 848 (MOVE_GHASTLY_ECHO) | 0x0200247c | 0 | 262 | FALSE | gLinkBattleSendBuffer @+2976 |
| f4_t3_late_game | 4/3 | 0->1 | 691 (MOVE_SNIPE_SHOT) | 0x02002208 | 0 | 262 | FALSE | gLinkBattleSendBuffer @+2348 |
| f4_t3_late_game | 4/3 | 0->1 | 406 (MOVE_DRAGON_PULSE) | 0x02001d94 | 0 | 262 | FALSE | gLinkBattleSendBuffer @+1208 |
| f4_t3_late_game | 4/3 | 0->1 | 188 (MOVE_SLUDGE_BOMB) | 0x02001a2c | 0 | 262 | FALSE | gLinkBattleSendBuffer @+336 |
| f4_t3_late_game | 4/3 | 0->1 | 240 (MOVE_RAIN_DANCE) | 0x02001afc | 0 | 262 | FALSE | gLinkBattleSendBuffer @+544 |
| f4_t4_status | 4/4 | 0->1 | 691 (MOVE_SNIPE_SHOT) | 0x02002208 | 0 | 6 | FALSE | gLinkBattleSendBuffer @+2348 |
| f4_t4_status | 4/4 | 0->1 | 406 (MOVE_DRAGON_PULSE) | 0x02001d94 | 0 | 6 | FALSE | gLinkBattleSendBuffer @+1208 |
| f4_t4_status | 4/4 | 0->1 | 188 (MOVE_SLUDGE_BOMB) | 0x02001a2c | 0 | 6 | FALSE | gLinkBattleSendBuffer @+336 |
| f4_t4_status | 4/4 | 0->1 | 240 (MOVE_RAIN_DANCE) | 0x02001afc | 0 | 6 | FALSE | gLinkBattleSendBuffer @+544 |
| f4_t5_low_hp | 4/5 | 0->1 | 793 (MOVE_AQUA_BASH) | 0x020023a0 | 0 | 178 | FALSE | gLinkBattleSendBuffer @+2756 |
| f4_t5_low_hp | 4/5 | 0->1 | 65 (MOVE_DRILL_PECK) | 0x02001840 | 0 | 178 | FALSE | effectiveness 20..23 |
| f4_t5_low_hp | 4/5 | 0->1 | 781 (MOVE_SHOCKING_JAB) | 0x02002370 | 0 | 178 | FALSE | gLinkBattleSendBuffer @+2708 |
| f4_t5_low_hp | 4/5 | 0->1 | 727 (MOVE_SCALE_SHOT) | 0x02002298 | 0 | 178 | FALSE | gLinkBattleSendBuffer @+2492 |
| f4_t5_weather | 4/5 | 0->1 | 691 (MOVE_SNIPE_SHOT) | 0x02002208 | 0 | 262 | FALSE | gLinkBattleSendBuffer @+2348 |
| f4_t5_weather | 4/5 | 0->1 | 406 (MOVE_DRAGON_PULSE) | 0x02001d94 | 0 | 262 | FALSE | gLinkBattleSendBuffer @+1208 |
| f4_t5_weather | 4/5 | 0->1 | 188 (MOVE_SLUDGE_BOMB) | 0x02001a2c | 0 | 262 | FALSE | gLinkBattleSendBuffer @+336 |
| f4_t5_weather | 4/5 | 0->1 | 240 (MOVE_RAIN_DANCE) | 0x02001afc | 0 | 262 | FALSE | gLinkBattleSendBuffer @+544 |
| f5_t1 | 5/1 | 0->1 | 378 (MOVE_WRING_OUT) | 0x02001d24 | 0 | 373 | FALSE | gLinkBattleSendBuffer @+1096 |
| f5_t1 | 5/1 | 0->1 | 273 (MOVE_WISH) | 0x02001b80 | 0 | 373 | FALSE | gLinkBattleSendBuffer @+676 |
| f5_t1 | 5/1 | 0->1 | 979 (MOVE_SAFE_PASSAGE) | 0x02002688 | 0 | 373 | FALSE | gLinkBattleSendBuffer @+3500 |
| f5_t1 | 5/1 | 0->1 | 182 (MOVE_PROTECT) | 0x02001a14 | 0 | 373 | FALSE | gLinkBattleSendBuffer @+312 |
| f5_t2_mega | 5/2 | 0->1 | 774 (MOVE_MOUNTAIN_CHUNK) | 0x02002354 | 0 | 373 | FALSE | gLinkBattleSendBuffer @+2680 |
| f5_t2_mega | 5/2 | 0->1 | 792 (MOVE_ASTEROID_DOWNFALL) | 0x0200239c | 0 | 373 | FALSE | gLinkBattleSendBuffer @+2752 |
| f5_t2_mega | 5/2 | 0->1 | 804 (MOVE_ROCKET_PUNCH) | 0x020023cc | 0 | 373 | FALSE | gLinkBattleSendBuffer @+2800 |
| f5_t2_mega | 5/2 | 0->1 | 14 (MOVE_SWORDS_DANCE) | 0x02001774 | 0 | 373 | FALSE | simulatedDmg[1][0][2] |
| f5_t3_faint_replacement | 5/3 | 0->1 | 252 (MOVE_FAKE_OUT) | 0x02001b2c | 0 | 294 | FALSE | gLinkBattleSendBuffer @+592 |
| f5_t3_faint_replacement | 5/3 | 0->1 | 38 (MOVE_DOUBLE_EDGE) | 0x020017d4 | 0 | 294 | FALSE | simulatedDmg[2][2][2] |
| f5_t3_faint_replacement | 5/3 | 0->1 | 612 (MOVE_POWER_UP_PUNCH) | 0x020020cc | 0 | 294 | FALSE | gLinkBattleSendBuffer @+2032 |
| f5_t3_faint_replacement | 5/3 | 0->1 | 182 (MOVE_PROTECT) | 0x02001a14 | 0 | 294 | FALSE | gLinkBattleSendBuffer @+312 |
| f5_t7_stat_stage | 5/7 | 0->1 | 252 (MOVE_FAKE_OUT) | 0x02001b2c | 0 | 282 | FALSE | gLinkBattleSendBuffer @+592 |
| f5_t7_stat_stage | 5/7 | 0->1 | 38 (MOVE_DOUBLE_EDGE) | 0x020017d4 | 0 | 282 | FALSE | simulatedDmg[2][2][2] |
| f5_t7_stat_stage | 5/7 | 0->1 | 612 (MOVE_POWER_UP_PUNCH) | 0x020020cc | 0 | 282 | FALSE | gLinkBattleSendBuffer @+2032 |
| f5_t7_stat_stage | 5/7 | 0->1 | 182 (MOVE_PROTECT) | 0x02001a14 | 0 | 282 | FALSE | gLinkBattleSendBuffer @+312 |
| f5_t11_late_game | 5/11 | 0->1 | 92 (MOVE_TOXIC) | 0x020018ac | 41091699 | 268 | TRUE | battleHistory payload @+44 |
| f5_t11_late_game | 5/11 | 0->1 | 390 (MOVE_TOXIC_SPIKES) | 0x02001d54 | 0 | 268 | FALSE | gLinkBattleSendBuffer @+1144 |
| f5_t11_late_game | 5/11 | 0->1 | 126 (MOVE_FIRE_BLAST) | 0x02001934 | 0 | 268 | FALSE | gLinkBattleSendBuffer @+88 |
| f5_t11_late_game | 5/11 | 0->1 | 182 (MOVE_PROTECT) | 0x02001a14 | 0 | 268 | FALSE | gLinkBattleSendBuffer @+312 |
| f5_t12_hazard | 5/12 | 0->1 | 92 (MOVE_TOXIC) | 0x020018ac | 3867251 | 268 | TRUE | battleHistory payload @+44 |
| f5_t12_hazard | 5/12 | 0->1 | 390 (MOVE_TOXIC_SPIKES) | 0x02001d54 | 0 | 268 | FALSE | gLinkBattleSendBuffer @+1144 |
| f5_t12_hazard | 5/12 | 0->1 | 126 (MOVE_FIRE_BLAST) | 0x02001934 | 0 | 268 | FALSE | gLinkBattleSendBuffer @+88 |
| f5_t12_hazard | 5/12 | 0->1 | 182 (MOVE_PROTECT) | 0x02001a14 | 0 | 268 | FALSE | gLinkBattleSendBuffer @+312 |
| f5_t13_status | 5/13 | 0->1 | 92 (MOVE_TOXIC) | 0x020018ac | 3867251 | 175 | TRUE | battleHistory payload @+44 |
| f5_t13_status | 5/13 | 0->1 | 390 (MOVE_TOXIC_SPIKES) | 0x02001d54 | 0 | 175 | FALSE | gLinkBattleSendBuffer @+1144 |
| f5_t13_status | 5/13 | 0->1 | 126 (MOVE_FIRE_BLAST) | 0x02001934 | 0 | 175 | FALSE | gLinkBattleSendBuffer @+88 |
| f5_t13_status | 5/13 | 0->1 | 182 (MOVE_PROTECT) | 0x02001a14 | 0 | 175 | FALSE | gLinkBattleSendBuffer @+312 |
| f5_t15_lock | 5/15 | 0->1 | 69 (MOVE_SEISMIC_TOSS) | 0x02001850 | 0 | 26 | FALSE | effectiveness 36..39 |
| f5_t15_lock | 5/15 | 0->1 | 273 (MOVE_WISH) | 0x02001b80 | 0 | 26 | FALSE | gLinkBattleSendBuffer @+676 |
| f5_t15_lock | 5/15 | 0->1 | 979 (MOVE_SAFE_PASSAGE) | 0x02002688 | 0 | 26 | FALSE | gLinkBattleSendBuffer @+3500 |
| f5_t15_lock | 5/15 | 0->1 | 182 (MOVE_PROTECT) | 0x02001a14 | 0 | 26 | FALSE | gLinkBattleSendBuffer @+312 |
| f5_t17_ai_switch | 5/17 | 0->1 | 69 (MOVE_SEISMIC_TOSS) | 0x02001850 | 0 | 243 | FALSE | effectiveness 36..39 |
| f5_t17_ai_switch | 5/17 | 0->1 | 273 (MOVE_WISH) | 0x02001b80 | 0 | 243 | FALSE | gLinkBattleSendBuffer @+676 |
| f5_t17_ai_switch | 5/17 | 0->1 | 979 (MOVE_SAFE_PASSAGE) | 0x02002688 | 0 | 243 | FALSE | gLinkBattleSendBuffer @+3500 |
| f5_t17_ai_switch | 5/17 | 0->1 | 182 (MOVE_PROTECT) | 0x02001a14 | 0 | 243 | FALSE | gLinkBattleSendBuffer @+312 |
| f5_t19_weather | 5/19 | 0->1 | 69 (MOVE_SEISMIC_TOSS) | 0x02001850 | 0 | 264 | FALSE | effectiveness 36..39 |
| f5_t19_weather | 5/19 | 0->1 | 273 (MOVE_WISH) | 0x02001b80 | 0 | 264 | FALSE | gLinkBattleSendBuffer @+676 |
| f5_t19_weather | 5/19 | 0->1 | 979 (MOVE_SAFE_PASSAGE) | 0x02002688 | 0 | 264 | FALSE | gLinkBattleSendBuffer @+3500 |
| f5_t19_weather | 5/19 | 0->1 | 182 (MOVE_PROTECT) | 0x02001a14 | 0 | 264 | FALSE | gLinkBattleSendBuffer @+312 |

### Call B -- `CanTargetFaintAi(ai=1, player=0)`: AI's moves vs player hp

| state | f/t | battlers (atk->tgt) | moveId (name) | address | value | hp(target) | result | region |
|---|---|---|---|---|---|---|---|---|
| f0_t1 | 0/1 | 1->0 | 399 (MOVE_DARK_PULSE) | 0x02001da8 | 0 | 190 | FALSE | gLinkBattleSendBuffer @+1228 |
| f0_t1 | 0/1 | 1->0 | 396 (MOVE_AURA_SPHERE) | 0x02001d9c | 0 | 190 | FALSE | gLinkBattleSendBuffer @+1216 |
| f0_t1 | 0/1 | 1->0 | 749 (MOVE_FREEZING_GLARE) | 0x02002320 | 0 | 190 | FALSE | gLinkBattleSendBuffer @+2628 |
| f0_t1 | 0/1 | 1->0 | 58 (MOVE_ICE_BEAM) | 0x02001854 | 0 | 190 | FALSE | effectiveness 40..43 |
| fresh_f0_t1 | 0/1 | 1->0 | 399 (MOVE_DARK_PULSE) | 0x02001da8 | 0 | 190 | FALSE | gLinkBattleSendBuffer @+1228 |
| fresh_f0_t1 | 0/1 | 1->0 | 396 (MOVE_AURA_SPHERE) | 0x02001d9c | 0 | 190 | FALSE | gLinkBattleSendBuffer @+1216 |
| fresh_f0_t1 | 0/1 | 1->0 | 749 (MOVE_FREEZING_GLARE) | 0x02002320 | 0 | 190 | FALSE | gLinkBattleSendBuffer @+2628 |
| fresh_f0_t1 | 0/1 | 1->0 | 58 (MOVE_ICE_BEAM) | 0x02001854 | 0 | 190 | FALSE | effectiveness 40..43 |
| f0_t2_mega | 0/2 | 1->0 | 399 (MOVE_DARK_PULSE) | 0x02001da8 | 0 | 229 | FALSE | gLinkBattleSendBuffer @+1228 |
| f0_t2_mega | 0/2 | 1->0 | 396 (MOVE_AURA_SPHERE) | 0x02001d9c | 0 | 229 | FALSE | gLinkBattleSendBuffer @+1216 |
| f0_t2_mega | 0/2 | 1->0 | 749 (MOVE_FREEZING_GLARE) | 0x02002320 | 0 | 229 | FALSE | gLinkBattleSendBuffer @+2628 |
| f0_t2_mega | 0/2 | 1->0 | 58 (MOVE_ICE_BEAM) | 0x02001854 | 0 | 229 | FALSE | effectiveness 40..43 |
| f0_t4_ai_switch | 0/4 | 1->0 | 464 (MOVE_DARK_VOID) | 0x02001eac | 0 | 211 | FALSE | gLinkBattleSendBuffer @+1488 |
| f0_t4_ai_switch | 0/4 | 1->0 | 399 (MOVE_DARK_PULSE) | 0x02001da8 | 0 | 211 | FALSE | gLinkBattleSendBuffer @+1228 |
| f0_t4_ai_switch | 0/4 | 1->0 | 668 (MOVE_MOONGEIST_BEAM) | 0x020021dc | 0 | 211 | FALSE | gLinkBattleSendBuffer @+2304 |
| f0_t4_ai_switch | 0/4 | 1->0 | 396 (MOVE_AURA_SPHERE) | 0x02001d9c | 0 | 211 | FALSE | gLinkBattleSendBuffer @+1216 |
| f0_t4_status | 0/4 | 1->0 | 464 (MOVE_DARK_VOID) | 0x02001eac | 0 | 95 | FALSE | gLinkBattleSendBuffer @+1488 |
| f0_t4_status | 0/4 | 1->0 | 399 (MOVE_DARK_PULSE) | 0x02001da8 | 0 | 95 | FALSE | gLinkBattleSendBuffer @+1228 |
| f0_t4_status | 0/4 | 1->0 | 668 (MOVE_MOONGEIST_BEAM) | 0x020021dc | 0 | 95 | FALSE | gLinkBattleSendBuffer @+2304 |
| f0_t4_status | 0/4 | 1->0 | 396 (MOVE_AURA_SPHERE) | 0x02001d9c | 0 | 95 | FALSE | gLinkBattleSendBuffer @+1216 |
| f0_t5_late_game | 0/5 | 1->0 | 464 (MOVE_DARK_VOID) | 0x02001eac | 0 | 235 | FALSE | gLinkBattleSendBuffer @+1488 |
| f0_t5_late_game | 0/5 | 1->0 | 399 (MOVE_DARK_PULSE) | 0x02001da8 | 0 | 235 | FALSE | gLinkBattleSendBuffer @+1228 |
| f0_t5_late_game | 0/5 | 1->0 | 668 (MOVE_MOONGEIST_BEAM) | 0x020021dc | 0 | 235 | FALSE | gLinkBattleSendBuffer @+2304 |
| f0_t5_late_game | 0/5 | 1->0 | 396 (MOVE_AURA_SPHERE) | 0x02001d9c | 0 | 235 | FALSE | gLinkBattleSendBuffer @+1216 |
| f0_t7_weather | 0/7 | 1->0 | 464 (MOVE_DARK_VOID) | 0x02001eac | 0 | 235 | FALSE | gLinkBattleSendBuffer @+1488 |
| f0_t7_weather | 0/7 | 1->0 | 399 (MOVE_DARK_PULSE) | 0x02001da8 | 0 | 235 | FALSE | gLinkBattleSendBuffer @+1228 |
| f0_t7_weather | 0/7 | 1->0 | 668 (MOVE_MOONGEIST_BEAM) | 0x020021dc | 0 | 235 | FALSE | gLinkBattleSendBuffer @+2304 |
| f0_t7_weather | 0/7 | 1->0 | 396 (MOVE_AURA_SPHERE) | 0x02001d9c | 0 | 235 | FALSE | gLinkBattleSendBuffer @+1216 |
| f0_t8_low_hp | 0/8 | 1->0 | 464 (MOVE_DARK_VOID) | 0x02001eac | 0 | 235 | FALSE | gLinkBattleSendBuffer @+1488 |
| f0_t8_low_hp | 0/8 | 1->0 | 399 (MOVE_DARK_PULSE) | 0x02001da8 | 0 | 235 | FALSE | gLinkBattleSendBuffer @+1228 |
| f0_t8_low_hp | 0/8 | 1->0 | 668 (MOVE_MOONGEIST_BEAM) | 0x020021dc | 0 | 235 | FALSE | gLinkBattleSendBuffer @+2304 |
| f0_t8_low_hp | 0/8 | 1->0 | 396 (MOVE_AURA_SPHERE) | 0x02001d9c | 0 | 235 | FALSE | gLinkBattleSendBuffer @+1216 |
| f0_t15_stat_stage | 0/15 | 1->0 | 257 (MOVE_HEAT_WAVE) | 0x02001b70 | 0 | 43 | FALSE | gLinkBattleSendBuffer @+660 |
| f0_t15_stat_stage | 0/15 | 1->0 | 613 (MOVE_OBLIVION_WING) | 0x02002100 | 0 | 43 | FALSE | gLinkBattleSendBuffer @+2084 |
| f0_t15_stat_stage | 0/15 | 1->0 | 684 (MOVE_BADDY_BAD) | 0x0200221c | 0 | 43 | FALSE | gLinkBattleSendBuffer @+2368 |
| f0_t15_stat_stage | 0/15 | 1->0 | 396 (MOVE_AURA_SPHERE) | 0x02001d9c | 0 | 43 | FALSE | gLinkBattleSendBuffer @+1216 |
| f1_t1 | 1/1 | 1->0 | 466 (MOVE_OMINOUS_WIND) | 0x02001eb4 | 0 | 235 | FALSE | gLinkBattleSendBuffer @+1496 |
| f1_t1 | 1/1 | 1->0 | 406 (MOVE_DRAGON_PULSE) | 0x02001dc4 | 0 | 235 | FALSE | gLinkBattleSendBuffer @+1256 |
| f1_t1 | 1/1 | 1->0 | 396 (MOVE_AURA_SPHERE) | 0x02001d9c | 0 | 235 | FALSE | gLinkBattleSendBuffer @+1216 |
| f1_t1 | 1/1 | 1->0 | 247 (MOVE_SHADOW_BALL) | 0x02001b48 | 0 | 235 | FALSE | gLinkBattleSendBuffer @+620 |
| f1_t1_mega | 1/1 | 1->0 | 466 (MOVE_OMINOUS_WIND) | 0x02001eb4 | 0 | 235 | FALSE | gLinkBattleSendBuffer @+1496 |
| f1_t1_mega | 1/1 | 1->0 | 406 (MOVE_DRAGON_PULSE) | 0x02001dc4 | 0 | 235 | FALSE | gLinkBattleSendBuffer @+1256 |
| f1_t1_mega | 1/1 | 1->0 | 396 (MOVE_AURA_SPHERE) | 0x02001d9c | 0 | 235 | FALSE | gLinkBattleSendBuffer @+1216 |
| f1_t1_mega | 1/1 | 1->0 | 247 (MOVE_SHADOW_BALL) | 0x02001b48 | 0 | 235 | FALSE | gLinkBattleSendBuffer @+620 |
| fresh_f1_t1 | 1/1 | 1->0 | 466 (MOVE_OMINOUS_WIND) | 0x02001eb4 | 0 | 235 | FALSE | gLinkBattleSendBuffer @+1496 |
| fresh_f1_t1 | 1/1 | 1->0 | 406 (MOVE_DRAGON_PULSE) | 0x02001dc4 | 0 | 235 | FALSE | gLinkBattleSendBuffer @+1256 |
| fresh_f1_t1 | 1/1 | 1->0 | 396 (MOVE_AURA_SPHERE) | 0x02001d9c | 0 | 235 | FALSE | gLinkBattleSendBuffer @+1216 |
| fresh_f1_t1 | 1/1 | 1->0 | 247 (MOVE_SHADOW_BALL) | 0x02001b48 | 0 | 235 | FALSE | gLinkBattleSendBuffer @+620 |
| f1_t2_status | 1/2 | 1->0 | 466 (MOVE_OMINOUS_WIND) | 0x02001eb4 | 0 | 77 | FALSE | gLinkBattleSendBuffer @+1496 |
| f1_t2_status | 1/2 | 1->0 | 406 (MOVE_DRAGON_PULSE) | 0x02001dc4 | 0 | 77 | FALSE | gLinkBattleSendBuffer @+1256 |
| f1_t2_status | 1/2 | 1->0 | 396 (MOVE_AURA_SPHERE) | 0x02001d9c | 0 | 77 | FALSE | gLinkBattleSendBuffer @+1216 |
| f1_t2_status | 1/2 | 1->0 | 247 (MOVE_SHADOW_BALL) | 0x02001b48 | 0 | 77 | FALSE | gLinkBattleSendBuffer @+620 |
| f1_t3_faint_replacement | 1/3 | 1->0 | 466 (MOVE_OMINOUS_WIND) | 0x02001eb4 | 0 | 229 | FALSE | gLinkBattleSendBuffer @+1496 |
| f1_t3_faint_replacement | 1/3 | 1->0 | 406 (MOVE_DRAGON_PULSE) | 0x02001dc4 | 0 | 229 | FALSE | gLinkBattleSendBuffer @+1256 |
| f1_t3_faint_replacement | 1/3 | 1->0 | 396 (MOVE_AURA_SPHERE) | 0x02001d9c | 0 | 229 | FALSE | gLinkBattleSendBuffer @+1216 |
| f1_t3_faint_replacement | 1/3 | 1->0 | 247 (MOVE_SHADOW_BALL) | 0x02001b48 | 0 | 229 | FALSE | gLinkBattleSendBuffer @+620 |
| f1_t4_stat_stage | 1/4 | 1->0 | 466 (MOVE_OMINOUS_WIND) | 0x02001eb4 | 0 | 77 | FALSE | gLinkBattleSendBuffer @+1496 |
| f1_t4_stat_stage | 1/4 | 1->0 | 406 (MOVE_DRAGON_PULSE) | 0x02001dc4 | 0 | 77 | FALSE | gLinkBattleSendBuffer @+1256 |
| f1_t4_stat_stage | 1/4 | 1->0 | 396 (MOVE_AURA_SPHERE) | 0x02001d9c | 0 | 77 | FALSE | gLinkBattleSendBuffer @+1216 |
| f1_t4_stat_stage | 1/4 | 1->0 | 247 (MOVE_SHADOW_BALL) | 0x02001b48 | 0 | 77 | FALSE | gLinkBattleSendBuffer @+620 |
| f1_t6_late_game | 1/6 | 1->0 | 466 (MOVE_OMINOUS_WIND) | 0x02001eb4 | 0 | 235 | FALSE | gLinkBattleSendBuffer @+1496 |
| f1_t6_late_game | 1/6 | 1->0 | 406 (MOVE_DRAGON_PULSE) | 0x02001dc4 | 0 | 235 | FALSE | gLinkBattleSendBuffer @+1256 |
| f1_t6_late_game | 1/6 | 1->0 | 396 (MOVE_AURA_SPHERE) | 0x02001d9c | 0 | 235 | FALSE | gLinkBattleSendBuffer @+1216 |
| f1_t6_late_game | 1/6 | 1->0 | 247 (MOVE_SHADOW_BALL) | 0x02001b48 | 0 | 235 | FALSE | gLinkBattleSendBuffer @+620 |
| f1_t8_ai_switch | 1/8 | 1->0 | 668 (MOVE_MOONGEIST_BEAM) | 0x020021dc | 0 | 259 | FALSE | gLinkBattleSendBuffer @+2304 |
| f1_t8_ai_switch | 1/8 | 1->0 | 665 (MOVE_PRISMATIC_LASER) | 0x020021d0 | 0 | 259 | FALSE | gLinkBattleSendBuffer @+2292 |
| f1_t8_ai_switch | 1/8 | 1->0 | 399 (MOVE_DARK_PULSE) | 0x02001da8 | 0 | 259 | FALSE | gLinkBattleSendBuffer @+1228 |
| f1_t8_ai_switch | 1/8 | 1->0 | 893 (MOVE_BLOOD_MOON) | 0x02002560 | 0 | 259 | FALSE | gLinkBattleSendBuffer @+3204 |
| f1_t11_low_hp | 1/11 | 1->0 | 668 (MOVE_MOONGEIST_BEAM) | 0x020021dc | 0 | 227 | FALSE | gLinkBattleSendBuffer @+2304 |
| f1_t11_low_hp | 1/11 | 1->0 | 665 (MOVE_PRISMATIC_LASER) | 0x020021d0 | 0 | 227 | FALSE | gLinkBattleSendBuffer @+2292 |
| f1_t11_low_hp | 1/11 | 1->0 | 399 (MOVE_DARK_PULSE) | 0x02001da8 | 0 | 227 | FALSE | gLinkBattleSendBuffer @+1228 |
| f1_t11_low_hp | 1/11 | 1->0 | 893 (MOVE_BLOOD_MOON) | 0x02002560 | 0 | 227 | FALSE | gLinkBattleSendBuffer @+3204 |
| f2_t1 | 2/1 | 1->0 | 59 (MOVE_BLIZZARD) | 0x02001858 | 0 | 235 | FALSE | effectiveness 44..47 |
| f2_t1 | 2/1 | 1->0 | 573 (MOVE_FREEZE_DRY) | 0x02002060 | 0 | 235 | FALSE | gLinkBattleSendBuffer @+1924 |
| f2_t1 | 2/1 | 1->0 | 85 (MOVE_THUNDERBOLT) | 0x020018c0 | 0 | 235 | FALSE | battleHistory payload @+64 |
| f2_t1 | 2/1 | 1->0 | 627 (MOVE_SPARKLING_ARIA) | 0x02002138 | 0 | 235 | FALSE | gLinkBattleSendBuffer @+2140 |
| f2_t1_weather | 2/1 | 1->0 | 59 (MOVE_BLIZZARD) | 0x02001858 | 0 | 235 | FALSE | effectiveness 44..47 |
| f2_t1_weather | 2/1 | 1->0 | 573 (MOVE_FREEZE_DRY) | 0x02002060 | 0 | 235 | FALSE | gLinkBattleSendBuffer @+1924 |
| f2_t1_weather | 2/1 | 1->0 | 85 (MOVE_THUNDERBOLT) | 0x020018c0 | 0 | 235 | FALSE | battleHistory payload @+64 |
| f2_t1_weather | 2/1 | 1->0 | 627 (MOVE_SPARKLING_ARIA) | 0x02002138 | 0 | 235 | FALSE | gLinkBattleSendBuffer @+2140 |
| f2_t2_mega | 2/2 | 1->0 | 59 (MOVE_BLIZZARD) | 0x02001858 | 0 | 87 | FALSE | effectiveness 44..47 |
| f2_t2_mega | 2/2 | 1->0 | 573 (MOVE_FREEZE_DRY) | 0x02002060 | 0 | 87 | FALSE | gLinkBattleSendBuffer @+1924 |
| f2_t2_mega | 2/2 | 1->0 | 85 (MOVE_THUNDERBOLT) | 0x020018c0 | 0 | 87 | FALSE | battleHistory payload @+64 |
| f2_t2_mega | 2/2 | 1->0 | 627 (MOVE_SPARKLING_ARIA) | 0x02002138 | 0 | 87 | FALSE | gLinkBattleSendBuffer @+2140 |
| f2_t3_faint_replacement | 2/3 | 1->0 | 59 (MOVE_BLIZZARD) | 0x02001858 | 0 | 227 | FALSE | effectiveness 44..47 |
| f2_t3_faint_replacement | 2/3 | 1->0 | 573 (MOVE_FREEZE_DRY) | 0x02002060 | 0 | 227 | FALSE | gLinkBattleSendBuffer @+1924 |
| f2_t3_faint_replacement | 2/3 | 1->0 | 85 (MOVE_THUNDERBOLT) | 0x020018c0 | 0 | 227 | FALSE | battleHistory payload @+64 |
| f2_t3_faint_replacement | 2/3 | 1->0 | 627 (MOVE_SPARKLING_ARIA) | 0x02002138 | 0 | 227 | FALSE | gLinkBattleSendBuffer @+2140 |
| f2_t4_ai_switch | 2/4 | 1->0 | 59 (MOVE_BLIZZARD) | 0x02001858 | 0 | 213 | FALSE | effectiveness 44..47 |
| f2_t4_ai_switch | 2/4 | 1->0 | 551 (MOVE_BLUE_FLARE) | 0x02002008 | 0 | 213 | FALSE | gLinkBattleSendBuffer @+1836 |
| f2_t4_ai_switch | 2/4 | 1->0 | 406 (MOVE_DRAGON_PULSE) | 0x02001dc4 | 0 | 213 | FALSE | gLinkBattleSendBuffer @+1256 |
| f2_t4_ai_switch | 2/4 | 1->0 | 85 (MOVE_THUNDERBOLT) | 0x020018c0 | 0 | 213 | FALSE | battleHistory payload @+64 |
| f2_t5_late_game | 2/5 | 1->0 | 59 (MOVE_BLIZZARD) | 0x02001858 | 0 | 235 | FALSE | effectiveness 44..47 |
| f2_t5_late_game | 2/5 | 1->0 | 551 (MOVE_BLUE_FLARE) | 0x02002008 | 0 | 235 | FALSE | gLinkBattleSendBuffer @+1836 |
| f2_t5_late_game | 2/5 | 1->0 | 406 (MOVE_DRAGON_PULSE) | 0x02001dc4 | 0 | 235 | FALSE | gLinkBattleSendBuffer @+1256 |
| f2_t5_late_game | 2/5 | 1->0 | 85 (MOVE_THUNDERBOLT) | 0x020018c0 | 0 | 235 | FALSE | battleHistory payload @+64 |
| f2_t7_stat_stage | 2/7 | 1->0 | 59 (MOVE_BLIZZARD) | 0x02001858 | 0 | 24 | FALSE | effectiveness 44..47 |
| f2_t7_stat_stage | 2/7 | 1->0 | 551 (MOVE_BLUE_FLARE) | 0x02002008 | 0 | 24 | FALSE | gLinkBattleSendBuffer @+1836 |
| f2_t7_stat_stage | 2/7 | 1->0 | 406 (MOVE_DRAGON_PULSE) | 0x02001dc4 | 0 | 24 | FALSE | gLinkBattleSendBuffer @+1256 |
| f2_t7_stat_stage | 2/7 | 1->0 | 85 (MOVE_THUNDERBOLT) | 0x020018c0 | 0 | 24 | FALSE | battleHistory payload @+64 |
| f3_t1 | 3/1 | 1->0 | 724 (MOVE_STEEL_BEAM) | 0x020022bc | 0 | 235 | FALSE | gLinkBattleSendBuffer @+2528 |
| f3_t1 | 3/1 | 1->0 | 459 (MOVE_ROAR_OF_TIME) | 0x02001e98 | 0 | 235 | FALSE | gLinkBattleSendBuffer @+1468 |
| f3_t1 | 3/1 | 1->0 | 446 (MOVE_STEALTH_ROCK) | 0x02001e64 | 0 | 235 | FALSE | gLinkBattleSendBuffer @+1416 |
| f3_t1 | 3/1 | 1->0 | 396 (MOVE_AURA_SPHERE) | 0x02001d9c | 0 | 235 | FALSE | gLinkBattleSendBuffer @+1216 |
| f3_t1_mega | 3/1 | 1->0 | 724 (MOVE_STEEL_BEAM) | 0x020022bc | 0 | 235 | FALSE | gLinkBattleSendBuffer @+2528 |
| f3_t1_mega | 3/1 | 1->0 | 459 (MOVE_ROAR_OF_TIME) | 0x02001e98 | 0 | 235 | FALSE | gLinkBattleSendBuffer @+1468 |
| f3_t1_mega | 3/1 | 1->0 | 446 (MOVE_STEALTH_ROCK) | 0x02001e64 | 0 | 235 | FALSE | gLinkBattleSendBuffer @+1416 |
| f3_t1_mega | 3/1 | 1->0 | 396 (MOVE_AURA_SPHERE) | 0x02001d9c | 0 | 235 | FALSE | gLinkBattleSendBuffer @+1216 |
| f3_t2_faint_replacement | 3/2 | 1->0 | 724 (MOVE_STEEL_BEAM) | 0x020022bc | 0 | 227 | FALSE | gLinkBattleSendBuffer @+2528 |
| f3_t2_faint_replacement | 3/2 | 1->0 | 459 (MOVE_ROAR_OF_TIME) | 0x02001e98 | 0 | 227 | FALSE | gLinkBattleSendBuffer @+1468 |
| f3_t2_faint_replacement | 3/2 | 1->0 | 446 (MOVE_STEALTH_ROCK) | 0x02001e64 | 0 | 227 | FALSE | gLinkBattleSendBuffer @+1416 |
| f3_t2_faint_replacement | 3/2 | 1->0 | 396 (MOVE_AURA_SPHERE) | 0x02001d9c | 0 | 227 | FALSE | gLinkBattleSendBuffer @+1216 |
| f3_t2_status | 3/2 | 1->0 | 724 (MOVE_STEEL_BEAM) | 0x020022bc | 0 | 235 | FALSE | gLinkBattleSendBuffer @+2528 |
| f3_t2_status | 3/2 | 1->0 | 459 (MOVE_ROAR_OF_TIME) | 0x02001e98 | 0 | 235 | FALSE | gLinkBattleSendBuffer @+1468 |
| f3_t2_status | 3/2 | 1->0 | 446 (MOVE_STEALTH_ROCK) | 0x02001e64 | 0 | 235 | FALSE | gLinkBattleSendBuffer @+1416 |
| f3_t2_status | 3/2 | 1->0 | 396 (MOVE_AURA_SPHERE) | 0x02001d9c | 0 | 235 | FALSE | gLinkBattleSendBuffer @+1216 |
| f3_t4_weather | 3/4 | 1->0 | 724 (MOVE_STEEL_BEAM) | 0x020022bc | 0 | 229 | FALSE | gLinkBattleSendBuffer @+2528 |
| f3_t4_weather | 3/4 | 1->0 | 459 (MOVE_ROAR_OF_TIME) | 0x02001e98 | 0 | 229 | FALSE | gLinkBattleSendBuffer @+1468 |
| f3_t4_weather | 3/4 | 1->0 | 446 (MOVE_STEALTH_ROCK) | 0x02001e64 | 0 | 229 | FALSE | gLinkBattleSendBuffer @+1416 |
| f3_t4_weather | 3/4 | 1->0 | 396 (MOVE_AURA_SPHERE) | 0x02001d9c | 0 | 229 | FALSE | gLinkBattleSendBuffer @+1216 |
| f3_t6_ai_switch | 3/6 | 1->0 | 553 (MOVE_FREEZE_SHOCK) | 0x02002010 | 0 | 211 | FALSE | gLinkBattleSendBuffer @+1844 |
| f3_t6_ai_switch | 3/6 | 1->0 | 550 (MOVE_BOLT_STRIKE) | 0x02002004 | 0 | 211 | FALSE | gLinkBattleSendBuffer @+1832 |
| f3_t6_ai_switch | 3/6 | 1->0 | 727 (MOVE_SCALE_SHOT) | 0x020022c8 | 0 | 211 | FALSE | gLinkBattleSendBuffer @+2540 |
| f3_t6_ai_switch | 3/6 | 1->0 | 245 (MOVE_EXTREME_SPEED) | 0x02001b40 | 0 | 211 | FALSE | gLinkBattleSendBuffer @+612 |
| f3_t7_low_hp | 3/7 | 1->0 | 553 (MOVE_FREEZE_SHOCK) | 0x02002010 | 0 | 36 | FALSE | gLinkBattleSendBuffer @+1844 |
| f3_t7_low_hp | 3/7 | 1->0 | 550 (MOVE_BOLT_STRIKE) | 0x02002004 | 0 | 36 | FALSE | gLinkBattleSendBuffer @+1832 |
| f3_t7_low_hp | 3/7 | 1->0 | 727 (MOVE_SCALE_SHOT) | 0x020022c8 | 0 | 36 | FALSE | gLinkBattleSendBuffer @+2540 |
| f3_t7_low_hp | 3/7 | 1->0 | 245 (MOVE_EXTREME_SPEED) | 0x02001b40 | 0 | 36 | FALSE | gLinkBattleSendBuffer @+612 |
| f3_t11_lock | 3/11 | 1->0 | 553 (MOVE_FREEZE_SHOCK) | 0x02002010 | 0 | 229 | FALSE | gLinkBattleSendBuffer @+1844 |
| f3_t11_lock | 3/11 | 1->0 | 550 (MOVE_BOLT_STRIKE) | 0x02002004 | 0 | 229 | FALSE | gLinkBattleSendBuffer @+1832 |
| f3_t11_lock | 3/11 | 1->0 | 727 (MOVE_SCALE_SHOT) | 0x020022c8 | 0 | 229 | FALSE | gLinkBattleSendBuffer @+2540 |
| f3_t11_lock | 3/11 | 1->0 | 245 (MOVE_EXTREME_SPEED) | 0x02001b40 | 0 | 229 | FALSE | gLinkBattleSendBuffer @+612 |
| f4_t1 | 4/1 | 1->0 | 540 (MOVE_PSYSTRIKE) | 0x02001fdc | 0 | 211 | FALSE | gLinkBattleSendBuffer @+1792 |
| f4_t1 | 4/1 | 1->0 | 53 (MOVE_FLAMETHROWER) | 0x02001840 | 0 | 211 | FALSE | effectiveness 20..23 |
| f4_t1 | 4/1 | 1->0 | 411 (MOVE_FOCUS_BLAST) | 0x02001dd8 | 0 | 211 | FALSE | gLinkBattleSendBuffer @+1276 |
| f4_t1 | 4/1 | 1->0 | 58 (MOVE_ICE_BEAM) | 0x02001854 | 0 | 211 | FALSE | effectiveness 40..43 |
| f4_t1_terrain | 4/1 | 1->0 | 540 (MOVE_PSYSTRIKE) | 0x02001fdc | 0 | 211 | FALSE | gLinkBattleSendBuffer @+1792 |
| f4_t1_terrain | 4/1 | 1->0 | 53 (MOVE_FLAMETHROWER) | 0x02001840 | 0 | 211 | FALSE | effectiveness 20..23 |
| f4_t1_terrain | 4/1 | 1->0 | 411 (MOVE_FOCUS_BLAST) | 0x02001dd8 | 0 | 211 | FALSE | gLinkBattleSendBuffer @+1276 |
| f4_t1_terrain | 4/1 | 1->0 | 58 (MOVE_ICE_BEAM) | 0x02001854 | 0 | 211 | FALSE | effectiveness 40..43 |
| f4_t2_mega | 4/2 | 1->0 | 709 (MOVE_BEHEMOTH_BLADE) | 0x02002280 | 0 | 235 | FALSE | gLinkBattleSendBuffer @+2468 |
| f4_t2_mega | 4/2 | 1->0 | 772 (MOVE_PIXIE_SLASH) | 0x0200237c | 0 | 235 | FALSE | gLinkBattleSendBuffer @+2720 |
| f4_t2_mega | 4/2 | 1->0 | 835 (MOVE_LEECH_BLADE) | 0x02002478 | 0 | 235 | FALSE | gLinkBattleSendBuffer @+2972 |
| f4_t2_mega | 4/2 | 1->0 | 798 (MOVE_DIAMOND_BLADE) | 0x020023e4 | 0 | 235 | FALSE | gLinkBattleSendBuffer @+2824 |
| f4_t3_late_game | 4/3 | 1->0 | 709 (MOVE_BEHEMOTH_BLADE) | 0x02002280 | 0 | 235 | FALSE | gLinkBattleSendBuffer @+2468 |
| f4_t3_late_game | 4/3 | 1->0 | 772 (MOVE_PIXIE_SLASH) | 0x0200237c | 0 | 235 | FALSE | gLinkBattleSendBuffer @+2720 |
| f4_t3_late_game | 4/3 | 1->0 | 835 (MOVE_LEECH_BLADE) | 0x02002478 | 0 | 235 | FALSE | gLinkBattleSendBuffer @+2972 |
| f4_t3_late_game | 4/3 | 1->0 | 798 (MOVE_DIAMOND_BLADE) | 0x020023e4 | 0 | 235 | FALSE | gLinkBattleSendBuffer @+2824 |
| f4_t4_status | 4/4 | 1->0 | 540 (MOVE_PSYSTRIKE) | 0x02001fdc | 0 | 235 | FALSE | gLinkBattleSendBuffer @+1792 |
| f4_t4_status | 4/4 | 1->0 | 53 (MOVE_FLAMETHROWER) | 0x02001840 | 0 | 235 | FALSE | effectiveness 20..23 |
| f4_t4_status | 4/4 | 1->0 | 411 (MOVE_FOCUS_BLAST) | 0x02001dd8 | 0 | 235 | FALSE | gLinkBattleSendBuffer @+1276 |
| f4_t4_status | 4/4 | 1->0 | 58 (MOVE_ICE_BEAM) | 0x02001854 | 0 | 235 | FALSE | effectiveness 40..43 |
| f4_t5_low_hp | 4/5 | 1->0 | 709 (MOVE_BEHEMOTH_BLADE) | 0x02002280 | 0 | 56 | FALSE | gLinkBattleSendBuffer @+2468 |
| f4_t5_low_hp | 4/5 | 1->0 | 772 (MOVE_PIXIE_SLASH) | 0x0200237c | 0 | 56 | FALSE | gLinkBattleSendBuffer @+2720 |
| f4_t5_low_hp | 4/5 | 1->0 | 835 (MOVE_LEECH_BLADE) | 0x02002478 | 0 | 56 | FALSE | gLinkBattleSendBuffer @+2972 |
| f4_t5_low_hp | 4/5 | 1->0 | 798 (MOVE_DIAMOND_BLADE) | 0x020023e4 | 0 | 56 | FALSE | gLinkBattleSendBuffer @+2824 |
| f4_t5_weather | 4/5 | 1->0 | 709 (MOVE_BEHEMOTH_BLADE) | 0x02002280 | 0 | 49 | FALSE | gLinkBattleSendBuffer @+2468 |
| f4_t5_weather | 4/5 | 1->0 | 772 (MOVE_PIXIE_SLASH) | 0x0200237c | 0 | 49 | FALSE | gLinkBattleSendBuffer @+2720 |
| f4_t5_weather | 4/5 | 1->0 | 835 (MOVE_LEECH_BLADE) | 0x02002478 | 0 | 49 | FALSE | gLinkBattleSendBuffer @+2972 |
| f4_t5_weather | 4/5 | 1->0 | 798 (MOVE_DIAMOND_BLADE) | 0x020023e4 | 0 | 49 | FALSE | gLinkBattleSendBuffer @+2824 |
| f5_t1 | 5/1 | 1->0 | 59 (MOVE_BLIZZARD) | 0x02001858 | 0 | 405 | FALSE | effectiveness 44..47 |
| f5_t1 | 5/1 | 1->0 | 573 (MOVE_FREEZE_DRY) | 0x02002060 | 0 | 405 | FALSE | gLinkBattleSendBuffer @+1924 |
| f5_t1 | 5/1 | 1->0 | 85 (MOVE_THUNDERBOLT) | 0x020018c0 | 0 | 405 | FALSE | battleHistory payload @+64 |
| f5_t1 | 5/1 | 1->0 | 627 (MOVE_SPARKLING_ARIA) | 0x02002138 | 0 | 405 | FALSE | gLinkBattleSendBuffer @+2140 |
| f5_t2_mega | 5/2 | 1->0 | 59 (MOVE_BLIZZARD) | 0x02001858 | 0 | 299 | FALSE | effectiveness 44..47 |
| f5_t2_mega | 5/2 | 1->0 | 573 (MOVE_FREEZE_DRY) | 0x02002060 | 0 | 299 | FALSE | gLinkBattleSendBuffer @+1924 |
| f5_t2_mega | 5/2 | 1->0 | 85 (MOVE_THUNDERBOLT) | 0x020018c0 | 0 | 299 | FALSE | battleHistory payload @+64 |
| f5_t2_mega | 5/2 | 1->0 | 627 (MOVE_SPARKLING_ARIA) | 0x02002138 | 0 | 299 | FALSE | gLinkBattleSendBuffer @+2140 |
| f5_t3_faint_replacement | 5/3 | 1->0 | 59 (MOVE_BLIZZARD) | 0x02001858 | 0 | 283 | FALSE | effectiveness 44..47 |
| f5_t3_faint_replacement | 5/3 | 1->0 | 573 (MOVE_FREEZE_DRY) | 0x02002060 | 0 | 283 | FALSE | gLinkBattleSendBuffer @+1924 |
| f5_t3_faint_replacement | 5/3 | 1->0 | 85 (MOVE_THUNDERBOLT) | 0x020018c0 | 0 | 283 | FALSE | battleHistory payload @+64 |
| f5_t3_faint_replacement | 5/3 | 1->0 | 627 (MOVE_SPARKLING_ARIA) | 0x02002138 | 0 | 283 | FALSE | gLinkBattleSendBuffer @+2140 |
| f5_t7_stat_stage | 5/7 | 1->0 | 59 (MOVE_BLIZZARD) | 0x02001858 | 0 | 37 | FALSE | effectiveness 44..47 |
| f5_t7_stat_stage | 5/7 | 1->0 | 573 (MOVE_FREEZE_DRY) | 0x02002060 | 0 | 37 | FALSE | gLinkBattleSendBuffer @+1924 |
| f5_t7_stat_stage | 5/7 | 1->0 | 85 (MOVE_THUNDERBOLT) | 0x020018c0 | 0 | 37 | FALSE | battleHistory payload @+64 |
| f5_t7_stat_stage | 5/7 | 1->0 | 627 (MOVE_SPARKLING_ARIA) | 0x02002138 | 0 | 37 | FALSE | gLinkBattleSendBuffer @+2140 |
| f5_t11_late_game | 5/11 | 1->0 | 59 (MOVE_BLIZZARD) | 0x02001858 | 0 | 301 | FALSE | effectiveness 44..47 |
| f5_t11_late_game | 5/11 | 1->0 | 573 (MOVE_FREEZE_DRY) | 0x02002060 | 0 | 301 | FALSE | gLinkBattleSendBuffer @+1924 |
| f5_t11_late_game | 5/11 | 1->0 | 85 (MOVE_THUNDERBOLT) | 0x020018c0 | 0 | 301 | FALSE | battleHistory payload @+64 |
| f5_t11_late_game | 5/11 | 1->0 | 627 (MOVE_SPARKLING_ARIA) | 0x02002138 | 0 | 301 | FALSE | gLinkBattleSendBuffer @+2140 |
| f5_t12_hazard | 5/12 | 1->0 | 59 (MOVE_BLIZZARD) | 0x02001858 | 0 | 301 | FALSE | effectiveness 44..47 |
| f5_t12_hazard | 5/12 | 1->0 | 573 (MOVE_FREEZE_DRY) | 0x02002060 | 0 | 301 | FALSE | gLinkBattleSendBuffer @+1924 |
| f5_t12_hazard | 5/12 | 1->0 | 85 (MOVE_THUNDERBOLT) | 0x020018c0 | 0 | 301 | FALSE | battleHistory payload @+64 |
| f5_t12_hazard | 5/12 | 1->0 | 627 (MOVE_SPARKLING_ARIA) | 0x02002138 | 0 | 301 | FALSE | gLinkBattleSendBuffer @+2140 |
| f5_t13_status | 5/13 | 1->0 | 59 (MOVE_BLIZZARD) | 0x02001858 | 0 | 47 | FALSE | effectiveness 44..47 |
| f5_t13_status | 5/13 | 1->0 | 573 (MOVE_FREEZE_DRY) | 0x02002060 | 0 | 47 | FALSE | gLinkBattleSendBuffer @+1924 |
| f5_t13_status | 5/13 | 1->0 | 85 (MOVE_THUNDERBOLT) | 0x020018c0 | 0 | 47 | FALSE | battleHistory payload @+64 |
| f5_t13_status | 5/13 | 1->0 | 627 (MOVE_SPARKLING_ARIA) | 0x02002138 | 0 | 47 | FALSE | gLinkBattleSendBuffer @+2140 |
| f5_t15_lock | 5/15 | 1->0 | 59 (MOVE_BLIZZARD) | 0x02001858 | 0 | 573 | FALSE | effectiveness 44..47 |
| f5_t15_lock | 5/15 | 1->0 | 573 (MOVE_FREEZE_DRY) | 0x02002060 | 0 | 573 | FALSE | gLinkBattleSendBuffer @+1924 |
| f5_t15_lock | 5/15 | 1->0 | 85 (MOVE_THUNDERBOLT) | 0x020018c0 | 0 | 573 | FALSE | battleHistory payload @+64 |
| f5_t15_lock | 5/15 | 1->0 | 627 (MOVE_SPARKLING_ARIA) | 0x02002138 | 0 | 573 | FALSE | gLinkBattleSendBuffer @+2140 |
| f5_t17_ai_switch | 5/17 | 1->0 | 242 (MOVE_CRUNCH) | 0x02001b34 | 0 | 573 | FALSE | gLinkBattleSendBuffer @+600 |
| f5_t17_ai_switch | 5/17 | 1->0 | 920 (MOVE_BLEAKWIND_STORM) | 0x020025cc | 0 | 573 | FALSE | gLinkBattleSendBuffer @+3312 |
| f5_t17_ai_switch | 5/17 | 1->0 | 423 (MOVE_ICE_FANG) | 0x02001e08 | 0 | 573 | FALSE | gLinkBattleSendBuffer @+1324 |
| f5_t17_ai_switch | 5/17 | 1->0 | 533 (MOVE_SACRED_SWORD) | 0x02001fc0 | 0 | 573 | FALSE | gLinkBattleSendBuffer @+1764 |
| f5_t19_weather | 5/19 | 1->0 | 59 (MOVE_BLIZZARD) | 0x02001858 | 0 | 573 | FALSE | effectiveness 44..47 |
| f5_t19_weather | 5/19 | 1->0 | 551 (MOVE_BLUE_FLARE) | 0x02002008 | 0 | 573 | FALSE | gLinkBattleSendBuffer @+1836 |
| f5_t19_weather | 5/19 | 1->0 | 406 (MOVE_DRAGON_PULSE) | 0x02001dc4 | 0 | 573 | FALSE | gLinkBattleSendBuffer @+1256 |
| f5_t19_weather | 5/19 | 1->0 | 85 (MOVE_THUNDERBOLT) | 0x020018c0 | 0 | 573 | FALSE | battleHistory payload @+64 |

