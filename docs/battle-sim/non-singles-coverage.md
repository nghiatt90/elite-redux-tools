# Non-singles and skipped fights: what scoring them needs

_Measured 2026-12-16 against this worktree (`web/src/engine/sim`, `tools/c-engine`,
`pipeline/.upstream/eliteredux-source`). No code was changed; this document is the
inventory only._

## 1. How `buildRunFixture` decides whether a fight is scored

`buildRunFixture` is explicitly single-fight, single-format fixture generation: its file
header says "placed singles fights" (`web/src/engine/sim/driver/runFixture.ts:1-3`), and it
emits one `PolicyComparisonFight` per `FIGHTS` row using only `row.fightId`
(`runFixture.ts:40-41, 79, 88-101`). The fixture record itself has fields for only
`trainer`, `kind`, `lead` and `team` (`web/src/engine/sim/driver/policyComparison.ts:72-77`)
— no format, second opponent, partner, or chain.

The skip guards, in the order they run, are:

| Guard | Code | `RunFixtureSkip.reason` |
|---|---|---|
| Unknown row | `runFixture.ts:59-62` | `unknown FIGHTS row <id>` |
| Row status | `runFixture.ts:64-67` | `row.status`: `deferred` / `excluded` / `awaitingRoute` (mapping in `web/src/engine/sim/driver/runTeam.ts:100-108`) |
| Format | `runFixture.ts:68-71` | `` `format ${figRow.format}` `` (`format double`, `format tag`, `format multi_2_vs_2`) |
| Team branch warning | `runFixture.ts:72-75` | `row.warnings.join(';')` |
| `buildUnitSets` error | `runFixture.ts:77-86` | the thrown error message |

`FIGHTS` has 43 rows (`web/src/engine/sim/driver/fights.ts:30-614`). One id,
`TRAINER_WALLY_MAUVILLE` (`fights.ts:492-502`), is a route-only single and is not named in
`docs/battle-sim/boss-fight-coverage.md` (search: `TRAINER_WALLY_MAUVILLE` in that file
finds nothing); every other `fightId` in `FIGHTS` does appear in that document. For a base team with no evolution-branch warning (the warning guard at
`runFixture.ts:72-75` is team-dependent), the guards above build **30** of the 43 rows and
skip **13**.

`runFixture` also never reads `chainId`: searching `chainId`, `scoreChain`, `carryParty`
and `buildChains` in `runFixture.ts` and `runFixtureCli.ts` finds nothing (those names are
absent from both files). Two consequences:

- The Museum chain rows (`TRAINER_GRUNT_MUSEUM_1`, `_2`, `TRAINER_ARCHIE_SLATEPORT`;
  `fights.ts:248-285`, `chainId` at `:251, :264, :277`) are **not** skipped: each is built
  as an independent full-heal single battle for its own `fightId`, losing the no-heal
  carry (`chainId: 'oceanic-museum-2f'`).
- The Space Center row `TRAINER_GRUNT_SPACE_CENTER_5` names all three trainers in
  `trainerIds` (`fights.ts:368-383`, `trainerIds` at `:369-373`, `chainId` at `:375`), but
  `runFixture.ts:79` passes only `row.fightId` (`TRAINER_GRUNT_SPACE_CENTER_5`) to
  `buildUnitSets`, and `runFixture.ts:101` emits only that one trainer. **Only `_5` is
  scored today**, as one fresh single fight; `_6` and `_7` never appear in the fixture and
  there is no HP/status carry-over.

### Every FIGHTS row `buildRunFixture` skips (exact reasons from the code)

The reason strings below are the literals produced by `runFixture.ts:64-71` and the status
mapping in `runTeam.ts:100-108`.

| Fight (`fightId`) | `FIGHTS` lines | Row state | Exact `buildRunFixture` reason |
|---|---|---|---|
| `TRAINER_MAY_ROUTE_103_TORCHIC` | `fights.ts:33-45` (`deferred:38`) | deferred | `deferred` |
| `TRAINER_TATE_AND_LIZA_1` | `fights.ts:164-175` (`format:166` = `double`) | placed | `format double` |
| `TRAINER_JUAN_1` | `fights.ts:177-194` (`format:184` = `tag`, `chainId:185`) | placed | `format tag` |
| `TRAINER_COURTNEY_METEOR_FALLS` | `fights.ts:313-326` (`format:318` = `multi_2_vs_2`) | placed | `format multi_2_vs_2` |
| `TRAINER_GRUNT_SUNHOLLOW_1` | `fights.ts:328-340` (`deferred:333`) | deferred | `deferred` |
| `TRAINER_GRUNT_SPACE_CENTER_2` | `fights.ts:354-366` (`deferred:359`) | deferred | `deferred` |
| `TRAINER_MAXIE_MOSSDEEP` | `fights.ts:411-424` (`format:416` = `multi_2_vs_2`) | placed | `format multi_2_vs_2` |
| `TRAINER_WALLY_VR_1` | `fights.ts:466-477` (`excluded:471`) | excluded | `excluded` |
| `TRAINER_WALLY_VR_2` | `fights.ts:479-490` (`excluded:484`) | excluded | `excluded` |
| `TRAINER_TIFFANY` | `fights.ts:506-518` (`deferred:511`) | deferred | `deferred` |
| `TRAINER_BRIDGET` | `fights.ts:520-533` (`deferred:526`, `chainId:523`) | deferred | `deferred` |
| `TRAINER_DAPHNE` | `fights.ts:535-548` (`deferred:541`, `chainId:538`) | deferred | `deferred` |
| `TRAINER_OLIVIA` | `fights.ts:550-563` (`deferred:556`, `chainId:553`) | deferred | `deferred` |

The seven `deferred` rows are v1 scope choices (`deferredReason` in `fights.ts:39, 334,
360, 512, 527, 542, 557`). The three Gym 8 trainer-group rows (`TRAINER_BRIDGET`,
`TRAINER_DAPHNE`, `TRAINER_OLIVIA`) are single-format rows whose real script has optional
two-on-one `starttagbattle` branches (`SootopolisCity_Gym_1F/scripts.pory:553,557,561`
for the bottom group; `:611,615,619` middle; `:660,664,668` top); if their `deferred`
flag were removed, `buildRunFixture` would still score only the full-heal single shape and
ignore `chainId`. `TRAINER_TIFFANY` is a plain single (`fights.ts:506-518`).

## 2. Plan status: `doubles-plan.md` and `chains-plan.md`

### 2.1 `docs/battle-sim/doubles-plan.md` — what is built

- **Step 0 (verify inputs): implemented in code.** Partner party is built from the
  partner trainer's `ace` tier at the highest player level (`web/src/engine/sim/driver/session.ts:466-485`);
  the two multi fights carry their opponent/partner ids in `MULTI_FIGHTS`
  (`web/src/engine/sim/driver/fightSpec.ts:37-59`); forced double flows through the
  trainer's `forcedDouble` (`loadSimData.ts:51`, `battleFormat.ts:71,80`).
- **Step 1 (double-only damage terms): built.** The damage bridge sets
  `isDoubleBattle` from `BATTLE_TYPE_DOUBLE` (`web/src/engine/sim/bridge.ts:607`);
  spread `GetMoveTargetCount` is fed from the dynamic target flags
  (`web/src/engine/sim/damageResolver.ts:90-105`); the final-damage stages apply the
  0.75x spread term (`web/src/engine/finalDamage.ts:106`), 0.66 screens when
  `isDoubleBattle` (`:126`), and the 0.5x ally reducers (`:131-133`).
- **Step 2 (state, format, roster): built.** `BattleFormat`,
  `battleTypeFlagsFor`, per-battler trainer lookup, six-slot roster layout,
  `startingPartyIndexes` for single/two-opponent/partner formats, and
  `buildBattleState` are in `web/src/engine/sim/driver/battleFormat.ts:26-34,68-82,
  96-120,158-181,203-236,299-366`; slot ranges are `web/src/engine/sim/partySlots.ts:32-49,80`;
  the partner-only player loss rule is `web/src/engine/sim/outcome.ts:73-111`;
  replacement scans are `session.ts:139-154`; partner innate gating is applied to
  `playerParty` only (`session.ts:438`, helper `battleFormat.ts:285-289`).
- **Step 3 (doubles turn loop): built.** `executeTurn` processes all
  `state.battlersCount` battlers (`web/src/engine/sim/turn.ts:6145-6205`);
  `executeAction` runs the BOTH / FOES_AND_ALLY second-target loop
  (`turn.ts:5359-5410,5444-5470`); per-slot action selection and partner-aware target
  selection are in `session.ts:272-337,685-755`; Follow Me/Rage Powder redirection is
  in `turn.ts:692,813`; the raw-opposite audit is
  `docs/battle-sim/doubles-opposite-audit.md`.
  *Open nuance:* the plan's Step 3.4 known gaps (`doubles-plan.md:110-112`): Focus Punch
  reads the round damage source (`damageResolver.ts:211-216`) and Future Sight has a
  countdown loop (`turn.ts:5947-5980`), but `moveEnd.ts:5302-5305,5733-5736` still calls
  its `ShouldApplyOnHitEffect(x)` check an "approximation", so I would not treat 3.4 as
  exhaustively closed without a dedicated audit.
- **Step 4 (doubles AI): built.** `ChooseMoveOrAction_Doubles` is
  `web/src/engine/sim/ai/aiPipeline.ts:366` and is selected by `chooseAiAction` when
  `BATTLE_TYPE_DOUBLE` is set (`ai/chooseAiAction.ts:277-279`); `AI_DoubleBattle` is
  `ai/aiDoubleBattle.ts:111`; `isValidDoubleBattle` is
  `ai/aiCheckBadMove.ts:259-275`; `battleAiSetupFlags` implements the TWO_OPPONENTS
  override and DOUBLE_BATTLE bit (`ai/aiFlags.ts:105-113`); `GetAIPartyIndexes` and the
  partner replacement are `ai/aiSwitching.ts:81,291,437-456`.
- **Step 5 (driver, fight specs, M1 end-to-end): built except the role-policy path.**
  `loadSimData` loads `tagBattles`, `fieldEffects` and `inverseBattles`
  (`web/src/engine/sim/driver/loadSimData.ts:111-114,143-146`) and
  `isInverseBattleTrainer` reads the inverse list (`:336-340`). `fightSpecFor` resolves
  the two multi fights (`fightSpec.ts:92-108`), Juan's tag rows (`:110-148`), inverse
  (`:150-151`), start field effects (`:153-162`) and battle events (`:164-213`). The
  doubles driver is `runBattle.ts:214-248` (`stepTurn` with slot actions at `:245-248`),
  and the solver scores doubles with joint expectimax choices
  (`expectimax.ts:1412-1472,1485-1525,1733-1740`; `solver.ts:451-465`).
  *Not built:* the role-policy battle driver throws for any state with more than two
  battlers: `web/src/engine/sim/driver/policyBattle.ts:83-85` ("doubles are not
  supported"). `policyComparison.ts` goes through `playPolicyBattle`
  (`policyComparison.ts:792`), so the role/team-layer policy gate and its fixture runner
  cannot play these fights today. Also, the C bridge server's `turn()` asks
  `chooseExpectimaxAction` for one battler (`cEngineBridge.ts:323-327,352`), not the
  joint chooser.
- **Step 6 (Juan / M2 and the multi fights / M3): built in the TS sim.** The tag
  stage pairing is `fightSpec.ts:110-148`; the two-opponent and partner roster rules are
  `battleFormat.ts:74-81,166-179,184-186,203-236`; partner party and 3-mon player cap
  are `session.ts:421-423,466-485`; partner AI actions are
  `session.ts:714-726`, `ai/chooseAiAction.ts:224-236`, `runBattle.ts:228-236`; partner
  replacement is `ai/aiSwitching.ts:437-456`; partner-only loss is
  `outcome.ts:73-111`. The Juan chain definition exists (`chains.ts:88-95`) and
  `scoreChain` passes the double format through (`solver.ts:550-565`).
  *Gap in the solver path:* `playExpectimaxBattle` calls
  `chooseExpectimaxJointAction` for **every** four-battler state
  (`expectimax.ts:1733-1740`) without checking `BATTLE_TYPE_INGAME_PARTNER`, so for
  Meteor/Maxie it optimises battler 2 as a second player choice instead of driving the
  partner with the AI. `runBattle.ts:228-236` and `session.ts:714-726` do use the partner
  AI, and the partner-controller tests are `web/src/engine/sim/cycle7PartnerController.test.ts`;
  the expectimax solver path for multi fights still needs the INGAME_PARTNER branch.
- **Step 7 (docs and inventory): not done.** The plan still starts "Not yet committed or
  executed" (`docs/battle-sim/doubles-plan.md:3`) and
  `web/src/engine/sim/driver/environmentInventory.ts:1318-1329` still marks
  `BATTLE_TYPE_DOUBLE` unported with "the doubles player policy and driver loop are still
  missing", and `:1361-1363` does likewise for `BATTLE_TYPE_INGAME_PARTNER`.

### 2.2 `docs/battle-sim/chains-plan.md` — what is built

- **Step 0 (verify inputs): recorded; code comments carry the C lines.** The C carry rules
  are documented at `web/src/engine/sim/driver/carryParty.ts:51-68` and the item/PP
  restore handling is implemented there.
- **Step 1 (expose end state and lead): built.** `playExpectimaxBattle`/`runBattle` return
  `finalParty` (`expectimax.ts:1688-1699,1760-1764`; `runBattle.ts:66-73,280`) and
  `finalActives`/`finalActive` (`expectimax.ts:1698-1699,1750-1752`);
  `createSession` accepts `leadIndex` (`session.ts:45-47,425-435`), and `firstLiveSlot`
  is `carryParty.ts:19-25`.
- **Step 2 (`carryParty` and tests): built.** The pure function is
  `carryParty.ts:36-119` (HP/status from the live battler at `:80-85`, revert/HP rule at
  `:91-109`, status carry `:112-115`); tests include
  `web/src/engine/sim/cycled3-2CarryParty.test.ts` and the second-battler carry in
  `cycle5hChainDoubles.test.ts:184-227`. `partyCarried` prevents the Hell PP clamp from
  re-applying on carried stages (`session.ts:68-72,449-459`).
- **Step 3 (chain definitions from data): built.** `buildChains` filters `healFree` rows
  and builds the derived singles chains plus the script-cited Juan hand pair
  (`chains.ts:66-98`, hand table `:31-32,88-95`); data has the Space Center and Museum
  `trainerChains` entries and Juan `tagBattles` rows (`data/v2.65beta/encounters.json`
  read by `loadSimData.ts:111-114`, chain/tag types at `:69-90`); tests are
  `cycled3-3Chains.test.ts` and `cycle6a2JuanChain.test.ts:51-80`. The v1 id set drops
  deferred rows (`solverCli.ts:104-109`), leaving the Museum and Space Center derived
  chains plus Juan.
- **Step 4 (evaluator and driver): built.** `chainStageSpecs`, `chainStageEvents`,
  `scoreChain` and `playChainOnce` are in `solver.ts:486-649`; `createChainEvaluator`
  follows at `:652-661`; `solverCli.ts:97-121,184` wires `--chain` into worker data and
  `solverWorker.ts:23-33` dispatches to `scoreChain`. Double chain stages are passed
  through `scoreChain`'s `isDouble` branch (`solver.ts:550-565`; the branch uses the
  stage spec's own `battleEvents`, while the singles branch uses `stageEvents`
  `:566-578`). `cycle5hChainDoubles.test.ts` covers a doubles chain.
- **Step 5 (docs): not done.** `chains-plan.md:3` still describes the plan as "Not yet
  committed or executed", and the solver unit count wording in
  `docs/battle-sim/solver-v2-plan.md:540` still says the three chains are skipped.

**Bottom line for the TS simulator:** the engine has a working four-battler turn loop,
double-only damage terms and doubles AI, partner party/roster and partner AI controller,
tag/two-opponent/multi party layouts, and `carryParty`/`scoreChain`; these are reachable
through `runBattle` and the expectimax solver path. What is not built on the TS side for
these fights is: (a) doubles in `playPolicyBattle` (`policyBattle.ts:83-85`), (b) the
solver's joint expectimax respecting the partner's AI control in `INGAME_PARTNER`
(`expectimax.ts:1733-1740`), and (c) any format/partner/chain fields in the
`PolicyComparisonFight` fixture (`policyComparison.ts:72-77`). The C-bridge fixture
pipeline does not use any of the non-single TS paths (next section).

## 3. What the C bridge (`tools/c-engine`) supports

**It only starts single-trainer battles.** The harness entry writes exactly one trainer
id and one flag value before calling `CB2_InitBattle`:

- `struct Harness` holds one `u16 trainer`, a difficulty byte, `nmons` and six
  `HarnessMon` records — no second opponent, no partner, no battle-type word
  (`tools/c-engine/harness_entry.patch:58-66`).
- `HarnessPoll` builds the player party from `gHarness.mons` (`harness_entry.patch:126-152`)
  and then executes:

  ```c
  gTrainerBattleOpponent_A = gHarness.trainer;
  gBattleTypeFlags = BATTLE_TYPE_TRAINER;
  gMain.savedCallback = CB2_ReturnToField;
  ...
  SetMainCallback2(CB2_InitBattle);
  ```

  (`harness_entry.patch:154-159`). There is no `gTrainerBattleOpponent_B`, no
  `gPartnerTrainerId`, no `BATTLE_TYPE_DOUBLE`/`TWO_OPPONENTS`/`MULTI`/`INGAME_PARTNER`,
  no `FillPartnerParty` call, and no `FLAG_SYS_DISABLE_AUTOHEAL` set.

Searches confirming the absence (terms searched across `tools/c-engine/`, excluding
fixtures):

- `gTrainerBattleOpponent_B`, `gPartnerTrainerId`: only symbol-table entries
  `tools/c-engine/syms_map.json:89443` and `:83462`; no source code reference.
- `FillPartnerParty`: only `tools/c-engine/syms_map.json:16426`; no source code
  reference.
- `TRAINER_STEVEN_MOSSDEEP`, `MAY_TORCHIC_METEOR_FALLS`, `FLAG_SYS_DISABLE_AUTOHEAL`:
  no hits outside fixtures.
- `gBattleTypeFlags`: the only write is `harness_entry.patch:155`;
  `tools/c-engine/snap.py:185,287` only reads it into the snapshot and
  `tools/c-engine/BRIDGE-T1.md:36` documents the field.

The snapshot reader is already four-battler-capable: `snap.py` decodes four
`BattlePokemon` records (`snap.py:146-148`), all four `gBattlerPartyIndexes`
(`snap.py:171`), both six-slot party arrays (`:172-174`) and emits `battlers` for
`0..gBattlersCount-1` and two six-slot `sides` (`:226-262`). The start path, not the
snapshot, is the blocker.

The driver and bridge above it are also single-battle/single-player-action shaped:

- `cbridge.py` starts one battle per `play()` by loading `boot.state` (`cbridge.py:201`),
  packs one trainer id with `TRAINER_ID[fight["trainer"]]` (`:204`), asks the bridge for
  one turn choice (`:234`) and enters one menu choice (`do_choice`, `:175-191`, called at
  `:247`). Its result records one `ours`/`foe` pair (`:267-275`). There is no chain loop
  and no carry state between fights.
- `cEngineBridge.ts` builds its policy answer from battler 0 only: `turn()` copies
  `session.state.battlers[0]` (`cEngineBridge.ts:340-345`), reads battler 0's moves
  (`:363`) and returns one `slot`/`move`; `replace()` calls the replacement with battler
  id 0 (`:374-384`). The server's `start` reply contains a single `lead`, `cOrder` and
  `team` (`cEngineBridgeServer.ts:83-101`) and its `turn`/`replace` requests carry one
  snapshot, not a battler choice.
- `snap.py`'s per-frame `poll()` exposes only `gBattlerControllerFuncs[0]` as `ctrl0`
  (`snap.py:309-331`), and the `run_frames` loop in `cbridge.py:90-173` stops on that
  single controller (the action/move prompt tests at `:107-112`).

Consequently, for all the non-single fights below the C-bridge verdict is **not
supported**, with the same root cause (single-trainer, `BATTLE_TYPE_TRAINER`-only start)
plus, for chains, the lack of multi-battle carry in `cbridge.py`.

## 4. Per-fight inventory

### 4.1 Gym 7 — Tate & Liza (`TRAINER_TATE_AND_LIZA_1`, forced double)

1. **Why `runFixture` skips it today.** `fights.ts:164-175` declares `format: 'double'`
   at `:166`; `runFixture.ts:68-71` rejects it with reason `format double`. The script is
   a `trainerbattle_double*` fight with `forcedDouble` and the script sets Trick Room,
   inverse battle and a battle event:
   `MossdeepCity_Gym/scripts.pory:993-996` (`setvar(VAR_BATTLE_FIELD_EFFECT_TYPE,
   BATTLE_FIELD_EFFECT_ROOM)`, `setvar(VAR_BATTLE_FIELD_ID, STATUS_FIELD_TRICK_ROOM)`,
   `setflag(FLAG_SYS_INVERSE_BATTLE)`, `registerbattleevent(BATTLE_EVENT_TENSE_BATTLE)`),
   with the three `trainerbattle_double*` calls at `:1009,1012,1015`.
2. **TS simulator support today.** Complete for a double: `battleTypeFlagsFor` makes a
   forced-double trainer `TRAINER | DOUBLE` (`battleFormat.ts:71,74-81`), the roster and
   starting party indexes are `battleFormat.ts:158-181,203-236`, the four-battler turn
   loop and spread loop are `turn.ts:6145-6205,5359-5410,5444-5470` and
   `session.ts:685-755`, doubles AI is `aiPipeline.ts:366`/`aiDoubleBattle.ts:111`, and
   the fight spec already resolves inverse battle, the Trick Room start field effect and
   the Tense Battle event (`fightSpec.ts:150-162,164-213`). The expectimax solver path
   supports a joint double choice (`expectimax.ts:1412-1472,1733-1740`) and used by
   `scoreTeam` for double specs (`solver.ts:451-465`). Not supported on the TS side:
   `playPolicyBattle` throws on `battlersCount !== 2` (`policyBattle.ts:83-85`), so the
   role/team-layer policy gate (`policyComparison.ts:792`) cannot run it. Plan status:
   doubles-plan Steps 1-6 built, Step 7 docs/inventory not done, Step 3.4 approximation
   still noted in `moveEnd.ts:5302-5305`.
3. **C bridge support.** **Not supported** for the reasons in §3, with one nuance: the
   harness writes only `gBattleTypeFlags = BATTLE_TYPE_TRAINER` (`harness_entry.patch:155`),
   but `CreateNPCTrainerParty` reads `gTrainers[trainerNum].doubleBattle` and ORs
   `BATTLE_TYPE_DOUBLE` (`battle_main.c:1757-1762,1910-1913`), so Tate's `forcedDouble`
   record can make the C state four-battler even without a harness flag. What is missing
   is every other part: the harness has no field for battle-type/script state, cannot set
   the inverse flag, the `VAR_BATTLE_FIELD_*` Trick Room variables (`TryToSetFieldEffect`,
   `battle_util.c:4162-4164`, invoked through `ABILITYEFFECT_SWITCH_IN_TERRAIN` at
   `battle_util.c:4346-4347`) or register the battle event (`RegisterBattleEvent`,
   `battle_events.c:27`); and `cbridge.py`/`cEngineBridge.ts` answer only battler 0's
   single action prompt (`cbridge.py:107,175-191,247`; `cEngineBridge.ts:340-371`;
   `snap.py:331` only exposes `ctrl0`), so a four-battler turn cannot be driven.
4. **Smallest next change.**
   - Fixture/schema: add the format/opponent fields to `PolicyComparisonFight`
     (`policyComparison.ts:72-77`) and let `runFixture.ts:68-71` emit a double fight
     (player team stays the six fixture mons; `fightSpecFor` already supplies
     `inverseBattle`, `startFieldEffects`, `battleEvents`) — roughly **30-50 lines** in
     `web/src/engine/sim/driver/runFixture.ts` and `policyComparison.ts`, plus tests.
   - C harness: add a script-state word to `struct Harness` and, in `HarnessPoll`, set
     `gBattleTypeFlags` (explicit `BATTLE_TYPE_TRAINER | BATTLE_TYPE_DOUBLE`, or rely on
     `CreateNPCTrainerParty`'s forcedDouble OR), `FlagSet(FLAG_SYS_INVERSE_BATTLE)`, the
     two `VarSet(VAR_BATTLE_FIELD_*, ...)` writes and
     `RegisterBattleEvent(BATTLE_EVENT_TENSE_BATTLE, 0, 0)` before `CB2_InitBattle` —
     roughly **20-35 lines** in `tools/c-engine/harness_entry.patch` (`src/harness.c`),
     followed by the ROM/`boot.state` rebuild.
   - C bridge for a four-battler double: expose battler 2's controller/prompt in
     `snap.py:313-339` and `cbridge.py:107,175-191,230-266` (two player action entries
     per turn and per-battler replacements), and return a paired answer from
     `cEngineBridge.ts:337-372` / `cEngineBridgeServer.ts:103-107` using the existing
     joint chooser (`expectimax.ts:1412`) — roughly **150-250 lines** across
     `cbridge.py`, `cEngineBridge.ts`, `cEngineBridgeServer.ts` (and possibly the
     snapshot converter). **Total roughly 200-330 lines + a ROM rebuild**; this is the
     first change that also gives the machinery Juan needs.

### 4.2 Gym 8 — Juan stage 1 (`TRAINER_JUAN_1` + `TRAINER_WALLACE`) and stage 2 (`TRAINER_JUAN_5` + `TRAINER_WALLACE_5`)

1. **Why `runFixture` skips it today.** One `FIGHTS` row `TRAINER_JUAN_1`
   (`fights.ts:177-194`) has `format: 'tag'` (`:184`), `chainId:
   'sootopolis-gym-juan-wallace'` (`:185`) and four trainer ids (`:178-183`);
   `runFixture.ts:68-71` rejects it with reason `format tag`. The script is two
   back-to-back `starttagbattle` fights with `FLAG_SYS_DISABLE_AUTOHEAL`:
   `SootopolisCity_Gym_1F/scripts.pory:275-279` (heal `:275`, set flag `:276`, stage-1
   `starttagbattle` `:278`, clear `:279`) and `:288` (stage 2).
2. **TS simulator support today.** The tag stages resolve to two-opponent formats in
   `fightSpecFor` (`fightSpec.ts:110-148`, selecting `Juan_Battle_2` via `juanStage`
   `:111-120`), and `battleTypeFlagsFor` produces `TRAINER | DOUBLE | TWO_OPPONENTS`
   (`battleFormat.ts:77-79`), with trainer A in slots 0-2 and B in 3-5 (`:174-186`) and
   forced starting indexes `[0,0,3,3]` (`:231-234`). The player controls both battlers:
   the four-battler step loop is `session.ts:685-755`; the expectimax path uses a joint
   choice (`expectimax.ts:1412-1472,1733-1740`); doubles AI is
   `aiPipeline.ts:366`. The heal-free chain is fully defined in TS: the hand table
   `chains.ts:88-95`, `carryParty.ts:36-119`, and `scoreChain`'s double branch
   `solver.ts:528-592`; `web/src/engine/sim/cycle6a2JuanChain.test.ts:51-80` covers it. Not supported:
   `playPolicyBattle` throws for doubles (`policyBattle.ts:83-85`). Plan status: the
   doubles steps are built (Step 7 docs/inventory not done), and the chains-plan Steps
   1-4 are built (Step 5 docs not done).
3. **C bridge support.** **Not supported** — same single-trainer start as §3, plus no
   second opponent and no chain carry. `harness_entry.patch:58-66` has one `trainer`
   field; `:154-155` writes only `gTrainerBattleOpponent_A` and
   `BATTLE_TYPE_TRAINER`; `gTrainerBattleOpponent_B` is only a symbol
   (`syms_map.json:89443`); `FLAG_SYS_DISABLE_AUTOHEAL` has no hit in `tools/c-engine/`;
   and `cbridge.py:201` reloads `boot.state` for every `play()` call, so there is no
   way to carry HP/status from stage 1 to stage 2.
4. **Smallest next change.** Build on 4.1 + 4.3 (the double bridge and the HP/status
   carry-over):
   - add an opponent-B id and `BATTLE_TYPE_DOUBLE | BATTLE_TYPE_TWO_OPPONENTS` (the C
     creates trainer B at `gEnemyParty[3]` and caps each side's party at 3 under
     TWO_OPPONENTS: `battle_main.c:614-615,1778-1782`) — **10-20 lines** in the harness
     plus a rebuild;
   - make `HarnessChooseMon` skip every active player party slot in a double, not only
     `gBattlerPartyIndexes[gActiveBattler]` (`harness_entry.patch:97-111`) — **5-10
     lines** C, and per-battler replacement in the bridge — **20-40 lines**;
   - carry stage 1's final HP/status into stage 2 and set
     `FLAG_SYS_DISABLE_AUTOHEAL` so `battle_main.c:844`'s `HealPlayerParty()` is skipped
     (same mechanism as 4.4) — **~0 extra** if the chain carry from 4.4 is done.
   **Total roughly 40-80 lines beyond 4.1/4.4 (about 250-400 lines including the
   shared double + chain work)**; it unlocks two battles and four trainer ids behind one
   chain.

### 4.3 Meteor Falls (`TRAINER_COURTNEY_METEOR_FALLS` + `TRAINER_GRUNT_METEOR_FALLS`, partner `MAY_*_METEOR_FALLS`)

1. **Why `runFixture` skips it today.** `fights.ts:313-326` has `format:
   'multi_2_vs_2'` (`:318`); `runFixture.ts:68-71` rejects it with reason
   `format multi_2_vs_2`. The script has six `multi_2_vs_2` calls (one per player
   gender/starter) at `MeteorFalls_1F_1R/scripts.pory:193,202,211,220,229,238`; the
   default partner used by the sim is `MAY_TORCHIC_METEOR_FALLS` (`fightSpec.ts:49`,
   following `boss-fight-coverage.md:198-213`).
2. **TS simulator support today.** The `MULTI_FIGHTS` config lists the two opponents and
   all six partner ids (`fightSpec.ts:37-51`), and `battleTypeFlagsFor` yields
   `TRAINER | DOUBLE | TWO_OPPONENTS | MULTI | INGAME_PARTNER`
   (`battleFormat.ts:74-76`). The partner party is built from the partner trainer's
   `ace` tier at the highest player level (`session.ts:466-485`), the player is capped
   to three mons (`session.ts:421-423`), the roster puts player 0-2 and partner 3-5
   (`battleFormat.ts:166-172`, two opponents 3-5 `:184-186`), and partner actions use
   `chooseAiAction`/`stepTurn` (`session.ts:714-726`, `runBattle.ts:228-236`);
   partner replacement is `aiSwitching.ts:437-456` and the partner-only loss rule is
   `outcome.ts:73-111`. `playExpectimaxBattle`, however, drives battler 2 as a joint
   player choice even when `BATTLE_TYPE_INGAME_PARTNER` is set
   (`expectimax.ts:1733-1740`), so the solver path currently models the partner as
   player-controlled; `runBattle` does use the partner AI. `playPolicyBattle` rejects
   doubles (`policyBattle.ts:83-85`). Plan status: doubles-plan Steps 1-6 built except
   that expectimax partner gap; Step 7 docs not done.
3. **C bridge support.** **Not supported**: harness writes one trainer and
   `BATTLE_TYPE_TRAINER` (`harness_entry.patch:58-66,154-155`); no `gTrainerBattleOpponent_B`
   or `gPartnerTrainerId` code (`syms_map.json:89443,83462` only); `FillPartnerParty`
   is never called from the harness (`syms_map.json:16426` only) and its C definition is
   `static` in `battle_tower.c:2363`; and `cbridge.py` has no four-battler flow
   (single `ch` choice at `:234,247`, `snap.py:331` only `ctrl0`). The game path for a
   custom partner is `SPECIAL_BATTLE_MULTI` in `battle_tower.c:1645-1652` (flags, then
   `gPartnerTrainerId = VarGet(Var) + TRAINER_CUSTOM_PARTNER`, `FillPartnerParty`), and
   `CB2_InitBattle` routes `MULTI | INGAME_PARTNER` to
   `CB2_HandleStartMultiPartnerBattle` (`battle_main.c:601-605`).
4. **Smallest next change.** Reuse the double bridge (4.1) and the opponent-B/harness
   changes (4.2), then add:
   - a partner trainer id and the `MULTI | INGAME_PARTNER` flags + `gPartnerTrainerId`,
     and fill `gPlayerParty[3..5]` either by exposing `FillPartnerParty`
     (`battle_tower.c:2363`, currently static) in the harness patch or by packing the
     partner's three ace mons from the fixture — **20-35 lines** C/harness plus rebuild;
     the C side builds the partner's party at the player's highest level with IV 31
     (`battle_tower.c:2394-2402`);
   - restrict the fixture/player team to the chosen three mons (`session.ts:421-423`
     already caps the TS side; the script's `choose_mons` is
     `MeteorFalls_1F_1R/scripts.pory:164`, and the C cap is `MULTI_PARTY_SIZE` 3,
     `party_menu.c:5954-5963`) — **15-30 lines** TS fixture;
   - restrict `HarnessChooseMon` to the player's own slots 0-2 in partner fights
     (`harness_entry.patch:98-106` currently scans all six `gPlayerParty` slots) —
     **5-10 lines** C;
   - in the C bridge, either answer battler 0 only (the partner is AI-controlled in C:
     `PlayerPartnerHandleChooseMove` reads `aiMoveOrAction`/`aiChosenTarget`, and
     `PlayerPartnerHandleChoosePokemon` falls back to its own slots 3-5,
     `battle_controller_player_partner.c:1528-1550,1557-1590`) and fix the TS snapshot bridge
     to build the four-battler partner format (`sessionFromSnapshot` uses
     `setup.fightSpec.format`, `cEngineBridge.ts:90-103`) — **40-90 lines**
     `cbridge.py`/`cEngineBridge.ts`; and fix the solver's expectimax partner handling
     above (**10-20 lines**).
   **Total roughly 80-150 lines on top of 4.1/4.2's shared work**; it unlocks one fight.

### 4.4 Space Center 2F chain (`TRAINER_GRUNT_SPACE_CENTER_5/6/7`, 3 + 3 + 3, no heal)

1. **Why `runFixture` skips it today (and what it actually scores).** The row is **not
   skipped** by the format/status guards: `fights.ts:368-383` has `format: 'single'`
   (`:374`) and status `placed`; `runFixture` never reads `chainId` (`:375`) (search:
   `chainId` in `runFixture.ts`/`runFixtureCli.ts` finds nothing). It therefore scores
   **only `TRAINER_GRUNT_SPACE_CENTER_5`** as a standalone full-heal single:
   `runFixture.ts:79` passes `[row.fightId]`, `:101` emits that trainer; `_6` and `_7`
   never appear. The script is three `trainerbattle_no_intro` calls under
   `FLAG_SYS_DISABLE_AUTOHEAL` with one `HealPlayerParty` before the first:
   `MossdeepCity_SpaceCenter_2F/scripts.pory:69-87` (flag `:69`, heal `:70`, `_5` `:72`,
   `_6` `:78`, `_7` `:84`, clear `:87`). `encounters.json` records the `healFree: true`
   chain (`MossdeepCity_SpaceCenter_2F_EventScript_BattleThreeMagmaGrunts`).
2. **TS simulator support today.** Fully handled as a chain in TS: `buildChains` derives
   the chain from `trainerChains` (`chains.ts:78-86`), `scoreChain`/`playChainOnce` run
   the stages with `carryParty` (`solver.ts:528-649`), and `carryParty` carries HP and
   `status1` while restoring PP/items per the C rules (`carryParty.ts:51-115`);
   `solverCli.ts:97-121` selects it by `--chain
   MossdeepCity_SpaceCenter_2F_EventScript_BattleThreeMagmaGrunts` when the v1 id set is
   used. `runBattle`/`playExpectimaxBattle` return `finalParty`/`finalActives` for the
   carry (`expectimax.ts:1750-1764`, `runBattle.ts:66-73,280`). What the TS **fixture**
   path lacks is any chain field (`policyComparison.ts:72-77`), and `runFixture` emits
   only `_5` as described above. Plan status: chains-plan Steps 1-4 are built; Step 5
   docs are not.
3. **C bridge support.** **Not supported** as a chain. The engine can run each individual
   single fight (`harness_entry.patch:154-159` starts one `BATTLE_TYPE_TRAINER` battle),
   but `cbridge.py` loads `boot.state` fresh per `play()` (`cbridge.py:201`) and has no
   loop over stages; `HarnessPoll` always rebuilds a full-HP party (`harness_entry.patch:126-150`),
   and `FLAG_SYS_DISABLE_AUTOHEAL` has no hit in `tools/c-engine/`, while
   `battle_main.c:844` heals at battle start unless that flag is set. The result record
   reports only the final party's species/HP/maxHP (`cbridge.py:269-275`), and no chain
   metadata exists in the fixture (`policyComparison.ts:72-77`).
4. **Smallest next change.** This is the cheapest fight: all three stages are ordinary
   singles; only the carry and the three-stage fixture/loop are missing.
   - TS fixture: let `PolicyComparisonFight` carry optional chain stages (either a
     `chainId`/`stages` list or three linked entries) and update `runFixture.ts:68-79`
     to emit the three trainer ids from `fights.ts:369-373` (or `buildChains`), reusing
     the same team/cap — **25-45 lines** in `runFixture.ts`/`policyComparison.ts`.
   - C harness: add `hp`/`status` to `HarnessMon` (`harness_entry.patch:47-56`), apply
     them after `CalculateMonStats`/the full-HP `SetMonData` (`:126-150`) and call
     `FlagSet(FLAG_SYS_DISABLE_AUTOHEAL)` before `CB2_InitBattle` so
     `battle_main.c:844` does not heal away the carried damage — **20-30 lines** in
     `tools/c-engine/harness_entry.patch` plus the ROM/`boot.state` rebuild.
   - C driver: pack each mon's `hp`/`status` in `pack_team` (`tools/c-engine/eng.py:124-133`),
     read them back from `decode_party` (needs `status1` at `policy.py:10-18`), and loop
     the three stages in `cbridge.py` (carry HP/status, aggregate a chain win only if all
     three win) — **60-100 lines** in `cbridge.py`/`eng.py`/`policy.py`; fake-heal is
     avoided by the flag above and PP/items are rebuilt at full by the harness, which
     matches the C chain rules (`chains-plan.md:39-54`).
   **Total roughly 110-175 lines + a ROM rebuild.** It unlocks `_6` and `_7` (scored
   properly instead of only `_5`), fixes the already-built Museum chain rows if desired,
   and establishes the carry mechanism needed by Juan.

### 4.5 Maxie + Courtney, Space Center 2F (`TRAINER_MAXIE_MOSSDEEP` + `TRAINER_COURTNEY_MOSSDEEP`, partner `TRAINER_STEVEN_MOSSDEEP`)

1. **Why `runFixture` skips it today.** `fights.ts:411-424` has `format:
   'multi_2_vs_2'` (`:416`); `runFixture.ts:68-71` rejects it with reason
   `format multi_2_vs_2`. The script is one `multi_2_vs_2` at
   `MossdeepCity_SpaceCenter_2F/scripts.pory:274` with `choose_mons` at `:268` and a
   heal at `:264`; the partner is always `TRAINER_STEVEN_MOSSDEEP` (`fightSpec.ts:53-58`).
2. **TS simulator support today.** Identical to 4.3: `MULTI_FIGHTS` config
   (`fightSpec.ts:53-58`), flags/layout/partner cap and partner AI
   (`battleFormat.ts:74-76,166-186`; `session.ts:421-423,466-485,714-726`;
   `runBattle.ts:228-236`; `aiSwitching.ts:437-456`), with the same expectimax
   partner-as-joint-choice gap (`expectimax.ts:1733-1740`) and the same
   `policyBattle.ts:83-85` doubles rejection. Plan status is the same as 4.3.
3. **C bridge support.** **Not supported**, same reasons as 4.3 and §3 (single trainer
   and `BATTLE_TYPE_TRAINER` at `harness_entry.patch:58-66,154-155`; no
   `gPartnerTrainerId`/`FillPartnerParty` code; single turn action at `cbridge.py:234,247`).
4. **Smallest next change.** Same shared multi work as 4.3 (partner fill, 3-mon cap,
   `HarnessChooseMon` slot restriction, four-battler bridge, expectimax partner fix):
   **roughly 80-150 lines on top of the shared double/opponent work**. It is slightly
   cheaper than Meteor Falls because there is one fixed partner id
   (`TRAINER_STEVEN_MOSSDEEP`, `fightSpec.ts:56`) instead of six gender/starter partner
   ids (`fightSpec.ts:41-48`) and the script has no variant partner call; **it unlocks
   one fight**.

### 4.6 Other fights the fixture skips or scores in the wrong shape

These are the remaining rows from the table in §1:

- **Deferred singles:** `TRAINER_MAY_ROUTE_103_TORCHIC`, `TRAINER_GRUNT_SUNHOLLOW_1`,
  `TRAINER_GRUNT_SPACE_CENTER_2`, `TRAINER_TIFFANY` — skipped with reason `deferred`
  because of the v1 scope flags (`fights.ts:38,333,359,511`). They are ordinary singles;
  no new mechanics are needed to score them (removing `deferred` and the
  `allowedTrainerIds` filter in `solverCli.ts:104-109` would re-enable them).
- **Deferred Gym 8 trainer groups:** `TRAINER_BRIDGET`, `TRAINER_DAPHNE`,
  `TRAINER_OLIVIA` — reason `deferred` (`fights.ts:526,541,556`). Their rows already use
  `format: 'single'` and a `chainId` (`fights.ts:523,538,553`); if re-enabled,
  `buildRunFixture` would ignore the chain and the optional two-on-one `starttagbattle`
  branches (`SootopolisCity_Gym_1F/scripts.pory:553,557,561,611,615,619,660,664,668`).
  Scoring the tag branch would need the 4.2 tag-battle work; scoring the chain branch
  would need the 4.4 carry work.
- **Excluded Wally fights:** `TRAINER_WALLY_VR_1`, `TRAINER_WALLY_VR_2` — reason
  `excluded` (`fights.ts:471,484`; `excluded: 'buggy in pinned version
  (player-observed)'`). No code change would score them; they are deliberately excluded
  pending the Wally discrepancy documented in `boss-fight-coverage.md:232-250`.
- **Chain-shaped rows that are not skipped:** `TRAINER_GRUNT_MUSEUM_1`,
  `TRAINER_GRUNT_MUSEUM_2`, `TRAINER_ARCHIE_SLATEPORT` (`fights.ts:248-285`) and
  `TRAINER_GRUNT_SPACE_CENTER_5` (`fights.ts:368-383`) are built as full-heal singles;
  see §1 and 4.4. `TRAINER_WALLY_MAUVILLE` (`fights.ts:492-502`) is built as a single and
  is not in `boss-fight-coverage.md`.

## 5. Recommended order

1. **Space Center 2F chain (`GRUNT_SPACE_CENTER_5/6/7`) first.** It is the cheapest:
   it needs only HP/status carry-over between three **singles** fights (no double turn
   loop, no partner, no opponent B; §4.4), roughly 110-175 lines plus a harness rebuild.
   It unlocks the two unscored trainer ids `_6` and `_7` and makes the already-scored
   `_5` a correct no-heal chain, and it builds the carry mechanism that Juan stage 1->2
   needs. It also fixes the Museum chain rows for free.
2. **Tate & Liza second.** One forced-double fight, no second opponent/partner. The TS
   engine is already done; the work is the C-bridge double start (flags + script state)
   and the four-battler action/replacement bridge (§4.1). That machinery is the base for
   Juan and the multi fights. It unlocks one fight and proves inverse/Trick Room/Tense
   Battle on the C engine.
3. **Juan stage 1 + stage 2 third.** Reuses the double bridge from Tate and the carry
   from the Space Center chain, adding only opponent B / `TWO_OPPONENTS` and
   per-battler replacements (§4.2). It unlocks two battles / four trainer ids behind one
   chain row.
4. **Maxie + Courtney fourth.** Reuses the double bridge and opponent-B work from Juan;
   adds the partner-party fill and 3-mon player cap (§4.5). It has one fixed partner id
   (`TRAINER_STEVEN_MOSSDEEP`) and unlocks one fight.
5. **Meteor Falls fifth.** Same multi machinery as Maxie, plus the six-way partner id
   choice/gender-starter assumption and its `MAY_TORCHIC_METEOR_FALLS` default
   (§4.3); unlocks one fight.
6. **Deferred/excluded rows last (scope decision, not new mechanics):** the seven
   `deferred` singles/groups need no new simulator feature; the Gym 8 tag branches need
   the 4.2 tag work; the Wally VR rows remain excluded.

## 6. Search terms used for "not found" claims

- `chainId`, `scoreChain`, `carryParty`, `buildChains` in
  `web/src/engine/sim/driver/runFixture.ts` and `runFixtureCli.ts`: **not found**.
- `gTrainerBattleOpponent_B`, `gPartnerTrainerId` in `tools/c-engine/`: only
  `tools/c-engine/syms_map.json:89443` and `:83462`, no code.
- `FillPartnerParty` in `tools/c-engine/`: only `tools/c-engine/syms_map.json:16426`, no
  code.
- `TRAINER_STEVEN_MOSSDEEP`, `MAY_TORCHIC_METEOR_FALLS`, `FLAG_SYS_DISABLE_AUTOHEAL` in
  `tools/c-engine/` (excluding fixtures): **no hits**.
- `gBattleTypeFlags` in `tools/c-engine/`: write only `harness_entry.patch:155`; read
  only `snap.py:185,287`; doc `BRIDGE-T1.md:36`.
- `ctrl0`/`ctrl1`/`ctrl2` in `tools/c-engine/snap.py`: only `ctrl0` exists
  (`snap.py:331`); **no `ctrl1`/`ctrl2`**.
- `TRAINER_WALLY_MAUVILLE` in `docs/battle-sim/boss-fight-coverage.md`: **not found**.
- `format`, `double`, `partner` in `runFixture.ts`/`runFixtureCli.ts`: only the
  `figRow.format !== 'single'` check (`runFixture.ts:68-69`); no double/partner concept.
