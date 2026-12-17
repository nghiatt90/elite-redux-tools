import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { memoString, tokenAppears } from './inventoryMemo'
import { stripComments } from './moveInventory'

export { tokenAppears } from './inventoryMemo'

/**
 * Static completeness inventory for held items in `data/v2.65beta/items.json`.
 *
 * Unit kinds:
 *   1. `hold-trigger` -- one unit per (resolved hold effect, C trigger site) in
 *      `battle_util.c`, `battle_script_commands.c`, `battle_main.c`, `pokemon.c`,
 *      `abilities.cc`, `script_conditions.cc`, plus
 *      `jumpifholdeffect` / `jumpifnoholdeffect` and `twoturnmoveacceleratecheck`
 *      (Power Herb) lines in the battle script `data/battle_scripts_1.s` (site =
 *      enclosing script label), plus the synthetic C sites `EatTargetBerry`,
 *      `BattleScript_MoveEffectBugBite`, `EFFECT_CHANGE_TYPE_ON_ITEM`, and the
 *      Enigma Berry `ITEM_ENIGMA_BERRY` sites (the item resolves to
 *      `HOLD_EFFECT_NONE`, so the token scan cannot see them).
 *   2. `ai-trigger`  -- one unit per (resolved hold effect, C trigger site) in the
 *      AI files `battle_ai_util.c`, `battle_ai_main.c`, `battle_controller_opponent.c`,
 *      `battle_ai_switch_items.c` and `battle_ai_ability.c`.
 *   3. `item-data`   -- one unit per item whose hold effect has NO `hold-trigger`
 *      unit (data-only effects such as mega stones read through other tables).
 *   4. `natural-gift`-- one unit per berry carrying a `naturalGift` block.
 *   5. `fling`       -- one unit per item read by `VARIOUS_TRY_FLING`.
 *
 * A unit is `ported` only when its token (the `HOLD_EFFECT_*` name for trigger
 * units, the item id for item-keyed units) appears in BOTH non-test engine source
 * and an engine test. `registeredUntested` is a sub-count of `unported`: the
 * production token exists but no test names it. Comments are stripped before the
 * token search, because a mention in prose is not proof of a port.
 *
 * Nothing here changes simulator behaviour or imports engine code for its side
 * effects; `stripComments` is the move inventory's pure helper.
 */

export type ItemUnitKind = 'hold-trigger' | 'ai-trigger' | 'item-data' | 'natural-gift' | 'fling' | 'mega-stone'
export type ItemUnitStatus = 'ported' | 'unported' | 'unclassified' | 'allowlisted'

export interface NaturalGiftRecord {
  type?: string
  power?: number
  effect?: string
}

export interface ItemRecord {
  id: string
  name: string
  grouping: string
  holdEffect: string
  resolvedHoldEffect: string
  holdEffectAlias?: string | null
  holdEffectStrength?: number | null
  naturalGift?: NaturalGiftRecord | null
}

export interface SourceFile {
  file: string
  source: string
}

export interface ItemAllowlistEntry {
  /** Unit key: `<HOLD_EFFECT>@<file>:<site>` for trigger units, the item id otherwise. */
  key: string
  reason: string
  /** Exact `file:line` from the pinned C. */
  cite: string
}

export interface KnownPartialEntry {
  key: string
  whatDiffers: string
  cite: string
}

export interface SitePortTarget {
  files: string[]
  functionName?: string
}

export interface ItemUnit {
  kind: ItemUnitKind
  /** Deterministic key: `<effect>@<file>:<site>` or the item id. */
  key: string
  /** The token used for classification: the effect name or the item id. */
  unit: string
  /** The hold effect (or the natural-gift / fling marker) the unit belongs to. */
  effect: string
  /** Enclosing C function, `ITEMEFFECT_*` case, macro or table name. */
  site: string
  /** Upstream file (repo-relative) holding the citation, or the data file. */
  file: string
  citation: string
  status: ItemUnitStatus
  /** True when production handles the unit but no qualifying test names it (sub-count of unported). */
  registeredUntested: boolean
  /** Engine test file with the strongest evidence, or null. */
  testFile: string | null
  /** Items carrying the effect (trigger units) or the single item (item-keyed units). */
  itemIds: string[]
  /** True when the site has no entry in C_SITE_SIM_MAP. */
  unmappedSite?: boolean
  /** Reason why a known partial port is kept unported. */
  partialReason?: string
}

export interface ItemUnitKindSummary {
  kind: ItemUnitKind
  defined: number
  ported: number
  registeredUntested: number
  /** Includes `registeredUntested`. */
  unported: number
  unclassified: number
  allowlisted: number
}

export interface UnportedTriggerKind {
  kind: ItemUnitKind
  triggerKind: string
  unported: number
}

export interface ItemInventoryResult {
  units: ItemUnit[]
  summaries: ItemUnitKindSummary[]
  totalDefined: number
  totalPorted: number
  totalUnported: number
  totalRegisteredUntested: number
  totalUnclassified: number
  totalAllowlisted: number
  unportedByTriggerKind: UnportedTriggerKind[]
  itemCount: number
  distinctHoldEffectCount: number
}

/**
 * Pinned in the test. Cycle 152d2 allowlists six non-battle item effects whose hold
 * effects no battle code reads. Each cite is the exact pinned C line that proves the
 * effect is field/use-time only, or (Dragon Scale / Upgrade / Gracidea) the debug text
 * table that is the sole mention of the hold-effect enum member.
 *
 * `ITEM_Z_RING` is deliberately NOT here: `HOLD_EFFECT_Z_RING` and `ITEM_Z_RING` have
 * no occurrence anywhere in the pinned C tree (`src/`, `include/`, `data/`), so no
 * exact `file:line` cite exists. It stays an unported item-data unit.
 */
export const DEFAULT_ALLOWLIST: ReadonlyArray<ItemAllowlistEntry> = [
  {
    key: 'ITEM_CLEANSE_TAG',
    reason:
      'resolved hold effect HOLD_EFFECT_REPEL is read by no battle code (its only C mention is the debug text table at battle_debug.c:2055); the item works through a field encounter-rate check on the item id, not the hold effect',
    cite: 'pipeline/.upstream/eliteredux-source/src/wild_encounter.c:1166',
  },
  {
    key: 'ITEM_PURE_INCENSE',
    reason:
      'resolved hold effect HOLD_EFFECT_REPEL is read by no battle code (its only C mention is the debug text table at battle_debug.c:2055); the item works through a daycare breeding check on the item id, not the hold effect',
    cite: 'pipeline/.upstream/eliteredux-source/src/daycare.c:724',
  },
  {
    key: 'ITEM_DRAGON_SCALE',
    reason:
      'HOLD_EFFECT_DRAGON_SCALE is read by no battle code; the only C mention is the debug text table (the item itself is an evolution stone at item_effects.h:571)',
    cite: 'pipeline/.upstream/eliteredux-source/src/battle_debug.c:2066',
  },
  {
    key: 'ITEM_UPGRADE',
    reason:
      'HOLD_EFFECT_UPGRADE is read by no battle code; the only C mention is the debug text table (the item itself is an evolution stone at item_effects.h:574)',
    cite: 'pipeline/.upstream/eliteredux-source/src/battle_debug.c:2068',
  },
  {
    key: 'ITEM_GRACIDEA',
    reason:
      'HOLD_EFFECT_GRACIDEA is read by no battle code; the only C mention is the debug text table (the item itself is a form-change item at form_change_tables.h:43)',
    cite: 'pipeline/.upstream/eliteredux-source/src/battle_debug.c:2101',
  },
  // Cycle 152d3: Enigma Berry. Under FREE_ENIGMA_BERRY the runtime holdEffect and
  // holdEffectParam are zero (battle_main.c:721-735), so these reads are inert.
  // The battle sites with no sim code have no run command / no experience gain;
  // the pokemon.c sites run outside a battle turn.
  {
    key: 'ITEM_ENIGMA_BERRY@battle_util.c:TryRunFromBattle',
    reason:
      'the simulated battle has no run command (no runFromBattle/TryRunFromBattle code in web/src/engine/sim), so TryRunFromBattle never runs; its holdEffect read resolves to 0 under FREE_ENIGMA_BERRY',
    cite: 'pipeline/.upstream/eliteredux-source/src/battle_util.c:504',
  },
  {
    key: 'ITEM_ENIGMA_BERRY@battle_main.c:IsRunningFromBattleImpossible',
    reason:
      'the simulated battle has no run command (no runFromBattle code in web/src/engine/sim), so IsRunningFromBattleImpossible never runs; its holdEffect read resolves to 0 under FREE_ENIGMA_BERRY',
    cite: 'pipeline/.upstream/eliteredux-source/src/battle_main.c:3546',
  },
  {
    key: 'ITEM_ENIGMA_BERRY@battle_script_commands.c:Cmd_getexp:3465',
    reason:
      'the simulated battle has no experience gain (no getexp/expShare code in web/src/engine/sim), so Cmd_getexp never runs; under FREE_ENIGMA_BERRY the #else sets holdEffect = 0',
    cite: 'pipeline/.upstream/eliteredux-source/src/battle_script_commands.c:3465',
  },
  {
    key: 'ITEM_ENIGMA_BERRY@battle_script_commands.c:Cmd_getexp:3497',
    reason:
      'the simulated battle has no experience gain (no getexp/expShare code in web/src/engine/sim), so Cmd_getexp never runs; under FREE_ENIGMA_BERRY the #else sets holdEffect = 0',
    cite: 'pipeline/.upstream/eliteredux-source/src/battle_script_commands.c:3497',
  },
  {
    key: 'ITEM_ENIGMA_BERRY@battle_ai_switch_items.c:ShouldUseItem:1127',
    reason:
      'the simulated trainer party has no gTrainers[].items (the codegen emits no .items), so the trainer-item loop in ShouldUseItem never runs; under FREE_ENIGMA_BERRY that branch sets itemEffects = 0',
    cite: 'pipeline/.upstream/eliteredux-source/src/battle_ai_switch_items.c:1127',
  },
  {
    key: 'ITEM_ENIGMA_BERRY@pokemon.c:ConvertPokemonToBattleTowerPokemon:837',
    reason: 'party menu / field / summary screen, not a battle turn (battle tower conversion clears the item)',
    cite: 'pipeline/.upstream/eliteredux-source/src/pokemon.c:837',
  },
  {
    key: 'ITEM_ENIGMA_BERRY@pokemon.c:PokemonUseItemEffects:2371',
    reason: 'party menu / field / summary screen, not a battle turn (party item use)',
    cite: 'pipeline/.upstream/eliteredux-source/src/pokemon.c:2371',
  },
  {
    key: 'ITEM_ENIGMA_BERRY@pokemon.c:PokemonUseItemEffects:2404',
    reason: 'party menu / field / summary screen, not a battle turn (party item effect table)',
    cite: 'pipeline/.upstream/eliteredux-source/src/pokemon.c:2404',
  },
  {
    key: 'ITEM_ENIGMA_BERRY@pokemon.c:GetItemEffectParamOffset:2963',
    reason: 'party menu / field / summary screen, not a battle turn (item effect parameter read)',
    cite: 'pipeline/.upstream/eliteredux-source/src/pokemon.c:2963',
  },
  {
    key: 'ITEM_ENIGMA_BERRY@pokemon.c:UseStatIncreaseItem:3058',
    reason: 'party menu / field / summary screen, not a battle turn (stat-increase item use)',
    cite: 'pipeline/.upstream/eliteredux-source/src/pokemon.c:3058',
  },
  {
    key: 'ITEM_ENIGMA_BERRY@pokemon.c:GetEvolutionTargetSpecies:3145',
    reason: 'party menu / field / summary screen, not a battle turn (evolution item check)',
    cite: 'pipeline/.upstream/eliteredux-source/src/pokemon.c:3145',
  },
  {
    key: 'ITEM_ENIGMA_BERRY@pokemon.c:AdjustFriendship:3523',
    reason: 'party menu / field / summary screen, not a battle turn (friendship item use)',
    cite: 'pipeline/.upstream/eliteredux-source/src/pokemon.c:3523',
  },
  // Cycle 152d4: Mega stones with no species.json megaList entry.
  // EvolutionsGenerator.kt:111-124 emits no gFormChangeTable row, so GetMegaEvolutionSpecies
  // (battle_util.c:8092-8100) returns SPECIES_NONE: the stone does nothing.
  {
    key: 'ITEM_BRUXISHITE',
    reason:
      'HOLD_EFFECT_MEGA_STONE but no species megaList entry, so EvolutionsGenerator.kt:111-124 emits no gFormChangeTable row and GetMegaEvolutionSpecies (battle_util.c:8092-8100) returns SPECIES_NONE: the stone does nothing',
    cite: 'pipeline/.upstream/eliteredux-source/tools/codegen/src/er/data/EvolutionsGenerator.kt:111-124',
  },
  {
    key: 'ITEM_EXCADRILLITE_R',
    reason:
      'HOLD_EFFECT_MEGA_STONE but no species megaList entry, so EvolutionsGenerator.kt:111-124 emits no gFormChangeTable row and GetMegaEvolutionSpecies (battle_util.c:8092-8100) returns SPECIES_NONE: the stone does nothing',
    cite: 'pipeline/.upstream/eliteredux-source/tools/codegen/src/er/data/EvolutionsGenerator.kt:111-124',
  },
  {
    key: 'ITEM_EYE_OF_ENDER',
    reason:
      'HOLD_EFFECT_MEGA_STONE but no species megaList entry, so EvolutionsGenerator.kt:111-124 emits no gFormChangeTable row and GetMegaEvolutionSpecies (battle_util.c:8092-8100) returns SPECIES_NONE: the stone does nothing',
    cite: 'pipeline/.upstream/eliteredux-source/tools/codegen/src/er/data/EvolutionsGenerator.kt:111-124',
  },
  {
    key: 'ITEM_JELLICENTITE',
    reason:
      'HOLD_EFFECT_MEGA_STONE but no species megaList entry, so EvolutionsGenerator.kt:111-124 emits no gFormChangeTable row and GetMegaEvolutionSpecies (battle_util.c:8092-8100) returns SPECIES_NONE: the stone does nothing',
    cite: 'pipeline/.upstream/eliteredux-source/tools/codegen/src/er/data/EvolutionsGenerator.kt:111-124',
  },
]

export const KNOWN_PARTIAL_PORTS: ReadonlyArray<KnownPartialEntry> = [
  {
    key: 'HOLD_EFFECT_LIFE_ORB@battle_util.c:ITEMEFFECT_LIFEORB_SHELLBELL',
    whatDiffers:
      'no canProc / gQueuedAttackCount gate and targetDamage > 0 instead of damagedMons check',
    cite: 'pipeline/.upstream/eliteredux-source/src/battle_util.c:6085',
  },
]

export const C_SITE_SIM_MAP: Record<string, SitePortTarget> = {
  ITEMEFFECT_ON_SWITCH_IN: {
    files: ['web/src/engine/sim/switchIn.ts'],
    functionName: 'switchIn',
  },
  // ItemBattleEffects `case 1:`: the nine simple hold effects are ported in
  // endTurnItems.ts and the rest of the switch (Leftovers, Black Sludge, Cure
  // Status) stays in endTurn.ts's runEndTurnEffects. No single function holds
  // both, so scan both files whole.
  'ENDTURN_ITEMS1/2': {
    files: ['web/src/engine/sim/endTurn.ts', 'web/src/engine/sim/endTurnItems.ts'],
  },
  ENDTURN_ITEMS1: {
    files: ['web/src/engine/sim/endTurn.ts', 'web/src/engine/sim/endTurnItems.ts'],
  },
  ENDTURN_ITEMS2: {
    files: ['web/src/engine/sim/endTurn.ts', 'web/src/engine/sim/endTurnItems.ts'],
  },
  ITEMEFFECT_TARGET: {
    files: ['web/src/engine/sim/moveEnd.ts'],
    functionName: 'runMoveEnd',
  },
  ITEMEFFECT_MOVE_END: {
    files: ['web/src/engine/sim/moveEnd.ts'],
    functionName: 'applyMoveEndItemEffectsAll',
  },
  // ITEMEFFECT_KINGSROCK's switch has two branches: HOLD_EFFECT_FLINCH (applyKingsRock)
  // and HOLD_EFFECT_BLUNDER_POLICY (applyBlunderPolicy), so no single sim function holds
  // both: map the file only.
  ITEMEFFECT_KINGSROCK: {
    files: ['web/src/engine/sim/moveEnd.ts'],
  },
  ITEMEFFECT_LIFEORB_SHELLBELL: {
    files: ['web/src/engine/sim/moveEnd.ts'],
    functionName: 'runMoveEnd',
  },
  ITEMEFFECT_ORBS: {
    files: ['web/src/engine/sim/endTurn.ts'],
    functionName: 'runEndTurnEffects',
  },
  GetBattlerTotalSpeedStat: {
    files: ['web/src/engine/sim/turnOrder.ts'],
    functionName: 'getBattlerTotalSpeedStat',
  },
  // ChangeStatBuffs (battle_script_commands.c:9712). Clear Amulet (:9827) is
  // `hasClearAmulet` (:334-338) and Eject Pack (:9885) is inside `changeStatBuffs`
  // (:603 onward), so no single sim function holds both: map the file only.
  ChangeStatBuffs: {
    files: ['web/src/engine/sim/statBuffs.ts'],
  },
  // GetMoveTypeInternal's EFFECT_FLING branch (battle_main.c:5133-5135).
  GetMoveTypeInternal: {
    files: ['web/src/engine/calculate.ts'],
    functionName: 'flingGemType',
  },
  // Impl<ABILITY_MERCILESS>.onCrit (abilities.cc:2669-2677) is an inline lambda in
  // the CRIT_BATTLE_A table, not a top-level function: map the file only.
  'Impl<ABILITY_MERCILESS>.onCrit': {
    files: ['web/src/engine/abilities/impl/04-crit-a.ts'],
  },
  // Impl<ABILITY_NORTH_WIND>.onEntry (abilities.cc:4482-4495).
  'Impl<ABILITY_NORTH_WIND>.onEntry': {
    files: ['web/src/engine/sim/switchInAbility.ts'],
    functionName: 'trySetAuroraVeil',
  },
  // Impl<ABILITY_ZEN_GARDEN>.onEntry (abilities.cc:11319-11341).
  'Impl<ABILITY_ZEN_GARDEN>.onEntry': {
    files: ['web/src/engine/sim/switchInAbility.ts'],
    functionName: 'applySwitchInAbilities',
  },
  CanBattlerGetOrLoseItem: {
    files: ['web/src/engine/sim/moveEffects.ts', 'web/src/engine/sim/moveEnd.ts'],
    functionName: 'canBattlerGetOrLoseItem',
  },
  // GetBattlerHoldEffect (:6533) and GetBattlerHoldEffectParam (:6548) read Enigma
  // Berry's runtime holdEffect/holdEffectParam. With FREE_ENIGMA_BERRY those are
  // zero (battle_main.c:721-735), so the sim's equivalent is bridge.ts's item-data
  // resolution: `condition.resolvedHoldEffect` and
  // `condition.itemResolvedHoldEffectStrength` (both HOLD_EFFECT_NONE / null for
  // Enigma). Evidence is the field those builder functions derive, not the item id.
  GetBattlerHoldEffect: {
    files: ['web/src/engine/sim/bridge.ts'],
    functionName: 'buildBattlerBattleState',
  },
  GetBattlerHoldEffectParam: {
    files: ['web/src/engine/sim/bridge.ts'],
    functionName: 'buildBattlerBattleState',
  },
  TryPrimalReversion: {
    files: ['web/src/engine/sim/formChange.ts'],
    functionName: 'tryPrimalReversion',
  },
  CanMegaEvolve: {
    files: ['web/src/engine/sim/formChange.ts'],
    functionName: 'canMegaEvolve',
  },
  GetMegaEvolutionSpecies: {
    files: ['web/src/engine/sim/formChange.ts'],
    functionName: 'megaEvolveBattler',
  },
  // Battle-script labels (data/battle_scripts_1.s). The C caller of the target
  // path is BattleScript_CuteCharmActivates (:10578); no sim function infatuates
  // the Cute Charm holder from the attacker's knot, so the target site is a real gap.
  BattleScript_TryDestinyKnotTarget: { files: [] },
  BattleScript_TryDestinyKnotAttacker: {
    files: ['web/src/engine/sim/moveEffects.ts'],
    functionName: 'handleAttract',
  },
  BattleScript_GulpMissileGulping: {
    files: ['web/src/engine/sim/moveEnd.ts'],
    functionName: 'handleDefenderMoveEndAbility',
  },
  BattleScript_TryAdrenalineOrb: { files: [] },
  BattleScript_HangedOnMsg: {
    files: ['web/src/engine/sim/hangOnAbility.ts'],
  },
  // Power Herb: one unit per battle-script label that runs `twoturnmoveacceleratecheck`.
  // Most labels' charge-turn path funnels through executeAction's shared acceleration
  // block (turn.ts, HOLD_EFFECT_POWER_HERB at :3185). Geomancy is the exception:
  // EFFECT_GEOMANCY is not in TWO_TURN_EFFECTS, so the charge turn is handleGeomancy's
  // own and that label maps there.
  BattleScript_EffectTwoTurnSecondary_AfterSetString: {
    files: ['web/src/engine/sim/turn.ts'],
    functionName: 'executeAction',
  },
  BattleScript_EffectTwoTurnRetaliation_AfterSetString: {
    files: ['web/src/engine/sim/turn.ts'],
    functionName: 'executeAction',
  },
  BattleScript_EffectTwoTurnsAttackCheckSkipCharge: {
    files: ['web/src/engine/sim/turn.ts'],
    functionName: 'executeAction',
  },
  BattleScript_EffectGeomancy: {
    files: ['web/src/engine/sim/moveEffects.ts'],
    functionName: 'handleGeomancy',
  },
  BattleScript_EffectElectroShot: {
    files: ['web/src/engine/sim/turn.ts'],
    functionName: 'executeAction',
  },
  BattleScript_EffectSkyDrop: {
    files: ['web/src/engine/sim/turn.ts'],
    functionName: 'executeAction',
  },
  BattleScript_FirstTurnSemiInvulnerable: {
    files: ['web/src/engine/sim/turn.ts'],
    functionName: 'executeAction',
  },
  // Synthetic sites (the C site does not name a HOLD_EFFECT_* token). See
  // SYNTHETIC_TRIGGER_SITES in runInventory.
  // EatTargetBerry (battle_script_commands.c:13221) and BattleScript_MoveEffectBugBite
  // (data/battle_scripts_1.s:1006) are both moved to applyBugBite, which ports the target's
  // berry loss, the attacker's temporary item swap and the consumeberry call.
  EatTargetBerry: {
    files: ['web/src/engine/sim/moveEnd.ts'],
    functionName: 'applyBugBite',
  },
  BattleScript_MoveEffectBugBite: {
    files: ['web/src/engine/sim/moveEnd.ts'],
    functionName: 'applyBugBite',
  },
  // EFFECT_CHANGE_TYPE_ON_ITEM compares `holdEffect == gBattleMoves[move].argument`,
  // so the HOLD_EFFECT_* scan cannot see it. Keyed by the C switch case and line.
  'CHANGE_TYPE_ON_ITEM:5036': {
    files: ['web/src/engine/calculate.ts'],
    functionName: 'resolveMoveType',
  },
  'CHANGE_TYPE_ON_ITEM:5137': {
    files: ['web/src/engine/calculate.ts'],
    functionName: 'resolveMoveType',
  },
  // Unscanned C sites added in cycle 152d.
  OpponentHandleChooseMove: {
    files: ['web/src/engine/sim/ai/chooseAiAction.ts'],
    functionName: 'chooseAiAction',
  },
  CalculateHazardDamage: {
    files: ['web/src/engine/sim/ai/aiShouldSwitch.ts'],
    functionName: 'isMonHealthyEnoughToSwitch',
  },
  'ScoreSwitchInAbility:1070': { files: [] },
  'ScoreSwitchInAbility:1076': { files: [] },
  'CustomMoveCondition<EFFECT_ACROBATICS>': {
    files: ['web/src/engine/basePower.ts'],
    functionName: 'evaluateCustomCondition',
  },
  Cmd_various: {
    files: [],
  },
  BENEFITS_FROM_LEEK: {
    files: ['web/src/engine/crit.ts'],
  },
  CalcAttackStat: {
    files: ['web/src/engine/calculate.ts', 'web/src/engine/battleStat.ts'],
  },
  CalcDefenseStat: {
    files: ['web/src/engine/calculate.ts', 'web/src/engine/battleStat.ts'],
  },
  CalcFinalDmg: {
    files: ['web/src/engine/finalDamage.ts', 'web/src/engine/calculate.ts'],
  },
  CalcMoveBasePowerAfterModifiers: {
    files: ['web/src/engine/basePower.ts'],
  },
  CalcMoveBasePower: {
    files: ['web/src/engine/basePower.ts'],
    functionName: 'applyPreModifierBasePower',
  },
  GetMoveType: {
    files: ['web/src/engine/calculate.ts'],
    functionName: 'resolveMoveType',
  },
  EffectNaturalGift: {
    files: ['web/src/engine/sim/turn.ts'],
    functionName: 'executeAction',
  },
  BattleScript_EffectNaturalGift: {
    files: ['web/src/engine/sim/turn.ts'],
    functionName: 'executeAction',
  },
  GetMovePriority: {
    files: ['web/src/engine/sim/turnOrder.ts'],
    functionName: 'getMovePriority',
  },
  VARIOUS_TRY_FLING: {
    files: ['web/src/engine/sim/moveEffects.ts'],
  },
  CanFling: {
    files: ['web/src/engine/sim/hitScripts.ts'],
  },
  CalcCritChanceStage: {
    files: ['web/src/engine/crit.ts'],
  },
  CheckGroundingEffects: {
    files: ['web/src/engine/sim/grounding.ts', 'web/src/engine/calculate.ts'],
  },
  CheckLevitatingEffects: {
    files: ['web/src/engine/sim/grounding.ts', 'web/src/engine/calculate.ts'],
  },
  CanBattlerEscape: {
    files: ['web/src/engine/sim/escape.ts'],
  },
  IsAbilityPreventingEscape: {
    files: ['web/src/engine/sim/escape.ts'],
  },
  IsBattlerAffectedByHazards: {
    files: ['web/src/engine/sim/hazards.ts'],
  },
  SetActionsAndBattlersTurnOrder: {
    // The C function both rolls Quick Draw / Quick Claw / Custap (battle_main.c:4400-4414,
    // ported in turn.ts's executeTurn since cycle s20l) and sorts the actions
    // (turnOrder.ts's setActionsAndBattlersTurnOrder).
    files: ['web/src/engine/sim/turnOrder.ts', 'web/src/engine/sim/turn.ts'],
  },
  CheckQuickClaw_CustapBerryActivation: {
    // The item half of battle_main.c:4601-4632 -- Custap Berry consumption before the
    // first action (cycle s20lb). The Quick Claw / Quick Draw messages are cosmetic.
    files: ['web/src/engine/sim/turn.ts'],
    functionName: 'checkCustapBerryActivation',
  },
  GetMoveSpeed: {
    files: ['web/src/engine/sim/turnOrder.ts'],
  },
  MulByTypeEffectiveness: {
    files: ['web/src/engine/typeEffectiveness.ts', 'web/src/engine/calculate.ts'],
  },
  DoBattlerEndTurnEffects: {
    files: ['web/src/engine/sim/endTurn.ts'],
  },
  DoesBattlerHaveAbilityShield: {
    files: ['web/src/engine/sim/turnOrder.ts'],
  },
  GetDrainedBigRootHp: {
    files: ['web/src/engine/sim/moveEnd.ts'],
  },
  GetMultihitType: {
    files: ['web/src/engine/multiHit.ts', 'web/src/engine/calculate.ts'],
  },
  GetTotalAccuracy: {
    files: ['web/src/engine/sim/accuracy.ts'],
  },
  IsMoveMakingContact: {
    files: ['web/src/engine/sim/moveEnd.ts'],
  },
  IsPowderImmune: {
    files: ['web/src/engine/sim/statusEffects.ts'],
  },
  SetMoveEffect: {
    files: ['web/src/engine/sim/moveEffects.ts'],
  },
  SetSwapDamageCategory: {
    files: ['web/src/engine/calculate.ts'],
  },
  SetTypeBeforeUsingMove: {
    files: ['web/src/engine/calculate.ts'],
  },
  WrapDuration: {
    files: ['web/src/engine/sim/moveEffects.ts'],
  },
  sWeatherFlagsInfo: {
    files: ['web/src/engine/sim/switchInAbility.ts'],
  },
  CheckMoveLimitations: {
    files: ['web/src/engine/sim/attackCanceller.ts'],
  },
  Cmd_removeitem: {
    files: ['web/src/engine/sim/moveEffects.ts', 'web/src/engine/sim/moveEnd.ts'],
  },
  Cmd_setlightscreen: {
    files: ['web/src/engine/sim/moveEffects.ts', 'web/src/engine/sim/hitScripts.ts'],
  },
  Cmd_setreflect: {
    files: ['web/src/engine/sim/moveEffects.ts', 'web/src/engine/sim/hitScripts.ts'],
  },
  Cmd_accuracycheck: {
    files: ['web/src/engine/sim/accuracy.ts', 'web/src/engine/sim/accuracyBridge.ts'],
  },
  Cmd_adjustdamage: {
    files: ['web/src/engine/sim/turn.ts', 'web/src/engine/sim/hangOnAbility.ts'],
  },
  HandleTerrainMove: {
    files: ['web/src/engine/sim/moveEffects.ts'],
  },
  IsBattlerWeatherAffected: {
    files: ['web/src/engine/sim/turn.ts', 'web/src/engine/sim/moveEffects.ts'],
  },
  IsHailImmune: {
    files: ['web/src/engine/sim/fieldEndTurn.ts'],
  },
  IsSandImmune: {
    files: ['web/src/engine/sim/fieldEndTurn.ts'],
  },
  ProtosynthesisHandler: {
    files: ['web/src/engine/sim/onWeather.ts'],
  },
  QuarkDriveHandler: {
    files: ['web/src/engine/sim/onWeather.ts'],
  },
  StrikeoutClearFlags: {
    files: ['web/src/engine/sim/endTurn.ts'],
  },
  TryChangeBattleTerrain: {
    files: ['web/src/engine/sim/moveEffects.ts'],
  },
  TrySetCantSelectMoveBattleScript: {
    files: ['web/src/engine/sim/state.ts'],
  },
  GetBattlerWeight: {
    files: ['web/src/engine/sim/moveEffects.ts'],
  },
  ApplyTypeOverrideInformation: {
    files: ['web/src/engine/basePower.ts'],
  },
  AbilityBattleEffects: {
    files: ['web/src/engine/sim/moveEnd.ts', 'web/src/engine/sim/endTurn.ts'],
  },
  CanBattlerBeForceSwitched: {
    files: ['web/src/engine/sim/moveEnd.ts'],
  },
  HandleMimicry: {
    files: ['web/src/engine/sim/switchInAbility.ts', 'web/src/engine/sim/onWeather.ts'],
  },
  // Unported sites (functions absent from sim)
  AdjustFriendship: { files: [] },
  // Enigma Berry's non-battle pokemon.c reads. The line-suffixed site keys exist
  // because ENIGMA_BERRY_SITES keys each read separately; the functions are absent
  // from sim (party menu / field / summary screen), so these map to no file.
  'AdjustFriendship:3523': { files: [] },
  'ConvertPokemonToBattleTowerPokemon:837': { files: [] },
  'GetEvolutionTargetSpecies:3145': { files: [] },
  'GetItemEffectParamOffset:2963': { files: [] },
  'PokemonUseItemEffects:2371': { files: [] },
  'PokemonUseItemEffects:2404': { files: [] },
  'UseStatIncreaseItem:3058': { files: [] },
  Cmd_getexp: { files: [] },
  // The two Enigma reads inside Cmd_getexp's party Exp Share scan (:3465, :3497).
  'Cmd_getexp:3465': { files: [] },
  'Cmd_getexp:3497': { files: [] },
  // The Enigma read in ShouldUseItem's trainer-item loop (:1127); no sim function
  // reads a trainer item list.
  'ShouldUseItem:1127': { files: [] },
  Cmd_setmultihitcounter: { files: [] },
  GetEvolutionTargetSpecies: { files: [] },
  GetMonMoveType: { files: [] },
  IsRunningFromBattleImpossible: { files: [] },
  PlayStatChangeAnimation: { files: [] },
  TryRunFromBattle: { files: [] },
  UPDATE_FRIENDSHIP_FROM_ITEM: { files: [] },
  // AI sites
  AI_CheckBadMove: {
    files: ['web/src/engine/sim/ai/aiCheckBadMove.ts'],
    functionName: 'aiCheckBadMove',
  },
  AI_CheckViability: {
    files: ['web/src/engine/sim/ai/aiCheckViability.ts'],
    functionName: 'aiCheckViability',
  },
  AI_MoveMakesContact: {
    files: ['web/src/engine/sim/ai/aiCheckViability.ts'],
    functionName: 'aiMoveMakesContact',
  },
  WhichMoveBetter: {
    files: ['web/src/engine/sim/ai/aiCheckViability.ts'],
  },
  ShouldPivot: {
    files: ['web/src/engine/sim/ai/aiSwitching.ts'],
  },
  ShouldFakeOut: {
    files: ['web/src/engine/sim/ai/aiCheckViability.ts'],
  },
  IsBattlerTrapped: {
    files: ['web/src/engine/sim/ai/aiSwitching.ts'],
  },
  HasHealingItem: {
    files: ['web/src/engine/sim/ai/aiCheckViability.ts'],
  },
  IncreaseConfusionScore: {
    files: ['web/src/engine/sim/ai/aiCheckViability.ts'],
  },
  GetTrapDamage: {
    files: ['web/src/engine/sim/ai/aiCheckViability.ts'],
  },
  PartyBattlerShouldAvoidHazards: {
    files: ['web/src/engine/sim/ai/aiSwitching.ts'],
  },
  AI_DoubleBattle: {
    files: [], // Doubles AI not built
  },
}

export const UNIT_KIND_ORDER: ReadonlyArray<ItemUnitKind> = [
  'hold-trigger',
  'ai-trigger',
  'item-data',
  'natural-gift',
  'fling',
  'mega-stone',
]

const ENGINE_DIR = fileURLToPath(new URL('../../', import.meta.url))
const REPO_ROOT = fileURLToPath(new URL('../../../../../', import.meta.url))
const ITEMS_PATH = join(REPO_ROOT, 'data/v2.65beta/items.json')
const SPECIES_PATH = join(REPO_ROOT, 'data/v2.65beta/species.json')
const HOLD_EFFECT_IDS_PATH = join(REPO_ROOT, 'data/v2.65beta/holdEffectIds.json')
const SOURCES_LOCK_PATH = join(REPO_ROOT, 'sources.lock.json')
const UPSTREAM_SRC = 'pipeline/.upstream/eliteredux-source/src'
const UPSTREAM_DATA = 'pipeline/.upstream/eliteredux-source/data'
const ITEMS_REPO_REL = 'data/v2.65beta/items.json'

export const HOLD_TRIGGER_FILES = [
  'battle_util.c',
  'battle_script_commands.c',
  'battle_main.c',
  'pokemon.c',
  'abilities.cc',
  'script_conditions.cc',
] as const

/** Battle-script sources, read from `data/` rather than `src/`. */
export const HOLD_TRIGGER_SCRIPT_FILES = ['battle_scripts_1.s'] as const

export const AI_TRIGGER_FILES = [
  'battle_ai_util.c',
  'battle_ai_main.c',
  'battle_controller_opponent.c',
  'battle_ai_switch_items.c',
  'battle_ai_ability.c',
] as const

export const FLING_FILE = 'battle_script_commands.c'

/** `gNaturalGiftTable` read sites. */
export const NATURAL_GIFT_CITATIONS = [
  `${UPSTREAM_SRC}/battle_util.c:6840`,
  `${UPSTREAM_SRC}/battle_main.c:5072`,
  `${UPSTREAM_SRC}/battle_script_commands.c:3023`,
  'pipeline/.upstream/eliteredux-source/data/battle_scripts_1.s:3068',
  `${UPSTREAM_SRC}/battle_main.c:4272`,
] as const

export const ITEM_INVENTORY_DOC_PATH = join(REPO_ROOT, 'docs/battle-sim/item-inventory.md')

const HOLD_EFFECT_TOKEN_RE = /HOLD_EFFECT_[A-Z0-9_]+/g
const ITEM_CASE_RE = /^\s*case (ITEM_[A-Z0-9_]+):/
const TOP_LEVEL_FUNCTION_RE = /^[A-Za-z_][A-Za-z0-9_ \t*]*?\b([A-Za-z_][A-Za-z0-9_]*)\s*\(/
const TOP_LEVEL_VARIABLE_RE = /^[A-Za-z_][A-Za-z0-9_ \t*]*?\b([A-Za-z_][A-Za-z0-9_]*)\s*(\[|=)/
const TEMPLATE_IMPL_RE = /^constexpr\s+Ability\s+(Impl<[A-Za-z0-9_]+>)\s*=/
const HOOK_MEMBER_RE = /^\s*\.([A-Za-z0-9_]+)\s*=/
const MACRO_RE = /^\s*#\s*define\s+([A-Za-z_][A-Za-z0-9_]*)/
const SCRIPT_LABEL_RE = /^[A-Za-z_][A-Za-z0-9_]*::?$/
const SCRIPT_HOLD_JUMP_RE = /^\s*(?:jumpifholdeffect|jumpifnoholdeffect)\b/
/**
 * `twoturnmoveacceleratecheck` is Power Herb's trigger. The macro expands to a
 * hold-effect check (the `asm/macros` definition is not in `sparse_paths`), so the
 * macro name stands in for `HOLD_EFFECT_POWER_HERB` here.
 */
const SCRIPT_TWO_TURN_ACCEL_RE = /^\s*twoturnmoveacceleratecheck\b/

/**
 * `<file>:<line>` -> site. `nearestEnclosingDefinition` cannot name a C++ template
 * specialisation (`int CustomMoveCondition<EFFECT_ACROBATICS>(...)` has no `(` after
 * its identifier), and the two Booster Energy lines share `ScoreSwitchInAbility`, so
 * their keys would collapse. The line number keeps both visible.
 */
export const C_SITE_OVERRIDES: Record<string, string> = {
  'battle_ai_ability.c:1070': 'ScoreSwitchInAbility:1070',
  'battle_ai_ability.c:1076': 'ScoreSwitchInAbility:1076',
  'script_conditions.cc:150': 'CustomMoveCondition<EFFECT_ACROBATICS>',
}

/** True for battle-script sources, which live under `data/` instead of `src/`. */
export function isScriptTriggerFile(file: string): boolean {
  return (HOLD_TRIGGER_SCRIPT_FILES as readonly string[]).includes(file)
}

/** Repo-relative upstream directory holding `file` (`src/` or `data/`). */
export function upstreamDirFor(file: string): string {
  return isScriptTriggerFile(file) ? UPSTREAM_DATA : UPSTREAM_SRC
}

/** Removes data-only note blocks that intentionally list identifiers without handling them. */
export function stripNoteOnlyBlocks(repoRelative: string, source: string): string {
  let out = source
  if (!repoRelative || repoRelative === 'web/src/engine/basePower.ts') {
    const start = out.indexOf('export const UNMODELLED_BASE_POWER_EFFECTS')
    if (start >= 0) {
      const end = out.indexOf('])', start)
      if (end >= 0) out = out.slice(0, start) + out.slice(end + 2)
    }
  }
  if (!repoRelative || repoRelative === 'web/src/engine/sim/switchIn.ts') {
    const start = out.indexOf('const SWITCH_IN_HOLD_EFFECTS')
    if (start >= 0) {
      const end = out.indexOf('])', start)
      if (end >= 0) out = out.slice(0, start) + out.slice(end + 2)
    }
  }
  if (!repoRelative || repoRelative === 'web/src/engine/sim/endTurn.ts') {
    const start = out.indexOf('const ITEMS_1_2_HOLD_EFFECTS')
    if (start >= 0) {
      const end = out.indexOf('])', start)
      if (end >= 0) out = out.slice(0, start) + out.slice(end + 2)
    }
  }
  if (!repoRelative || repoRelative === 'web/src/engine/sim/moveEnd.ts') {
    const start = out.indexOf('const TARGET_ITEM_EFFECTS')
    if (start >= 0) {
      const end = out.indexOf('])', start)
      if (end >= 0) out = out.slice(0, start) + out.slice(end + 2)
    }
  }
  if (!repoRelative || repoRelative === 'web/src/engine/sim/moveEffects.ts') {
    const token = "deps.grounding.holdEffectOf(i) === 'HOLD_EFFECT_ROOM_SERVICE'"
    const start = out.indexOf(token)
    if (start >= 0) {
      const ifStart = out.lastIndexOf('if', start)
      const end = out.indexOf('}', start)
      if (ifStart >= 0 && end >= 0) out = out.slice(0, ifStart) + out.slice(end + 1)
    }
  }
  return out
}

/** Drops skipped or todo test blocks: it.skip, describe.skip, test.skip, it.todo, test.todo, describe.todo. */
export function stripSkippedTests(source: string): string {
  let out = source
  const pattern = /\b(?:it|test|describe)\.(?:skip|todo)\s*\(/
  while (true) {
    const match = pattern.exec(out)
    if (!match) break
    const start = match.index
    let i = start + match[0].length
    let depth = 1
    while (i < out.length && depth > 0) {
      const ch = out[i]
      if (ch === "'" || ch === '"' || ch === '`') {
        const quote = ch
        i += 1
        while (i < out.length) {
          if (out[i] === '\\') {
            i += 2
          } else if (out[i] === quote) {
            i += 1
            break
          } else {
            i += 1
          }
        }
      } else if (ch === '(') {
        depth += 1
        i += 1
      } else if (ch === ')') {
        depth -= 1
        i += 1
      } else {
        i += 1
      }
    }
    out = out.slice(0, start) + ' '.repeat(i - start) + out.slice(i)
  }
  return out
}

/** Removes the string literal argument that is the test/describe title from it/test/describe calls. */
export function stripTestTitles(source: string): string {
  const pattern = /\b(?:it|test|describe)(?:\.[A-Za-z0-9_]+)*\s*\(\s*(['"`])/g
  let out = ''
  let lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = pattern.exec(source)) !== null) {
    const quote = match[1]
    const quoteIndex = match.index + match[0].length - 1
    out += source.slice(lastIndex, quoteIndex + 1)
    let i = quoteIndex + 1
    while (i < source.length) {
      if (source[i] === '\\') {
        i += 2
      } else if (source[i] === quote) {
        break
      } else {
        i += 1
      }
    }
    out += ' '.repeat(Math.max(0, i - (quoteIndex + 1)))
    lastIndex = i
    pattern.lastIndex = i
  }
  out += source.slice(lastIndex)
  return out
}

/** Prepares test source by stripping comments, skipped test blocks, and title strings. */
function cleanTestSourceUncached(source: string): string {
  return stripTestTitles(stripSkippedTests(stripComments(source)))
}

export const cleanTestSource = memoString(cleanTestSourceUncached)

/** Extracts the body of a top-level function or exported function from source code. */
export function extractFunctionBody(source: string, functionName: string): string | null {
  const pattern = new RegExp(
    `(?:\\b(?:export\\s+)?(?:async\\s+)?function\\s+${functionName}\\b|\\b(?:export\\s+)?const\\s+${functionName}\\s*=\\s*(?:async\\s+)?(?:function\\b)?)`,
    'g',
  )
  let match: RegExpExecArray | null
  while ((match = pattern.exec(source)) !== null) {
    let pos = match.index + match[0].length

    // Skip whitespace and optional type parameters before '('
    while (pos < source.length && source[pos] !== '(' && /\s/.test(source[pos])) {
      pos += 1
    }
    if (source[pos] === '<') {
      let angleDepth = 1
      pos += 1
      while (pos < source.length && angleDepth > 0) {
        if (source[pos] === '<') angleDepth += 1
        else if (source[pos] === '>') angleDepth -= 1
        pos += 1
      }
      while (pos < source.length && source[pos] !== '(' && /\s/.test(source[pos])) {
        pos += 1
      }
    }
    if (source[pos] !== '(') continue

    // 1. Skip parameter list by balanced-paren scan from the first '('
    let parenDepth = 1
    let i = pos + 1
    while (i < source.length && parenDepth > 0) {
      const ch = source[i]
      if (ch === "'" || ch === '"' || ch === '`') {
        const q = ch
        i += 1
        while (i < source.length) {
          if (source[i] === '\\') {
            i += 2
          } else if (source[i] === q) {
            i += 1
            break
          } else {
            i += 1
          }
        }
      } else if (ch === '(') {
        parenDepth += 1
        i += 1
      } else if (ch === ')') {
        parenDepth -= 1
        i += 1
      } else {
        i += 1
      }
    }
    if (parenDepth > 0) continue

    // 2. Skip optional return annotation by scanning forward at depth 0
    let braceStart = -1
    let seenColon = false
    let lastToken = ''
    let parenDepthAfter = 0
    let bracketDepth = 0
    let angleDepth = 0
    let braceDepth = 0

    while (i < source.length) {
      const ch = source[i]
      if (ch === "'" || ch === '"' || ch === '`') {
        const q = ch
        i += 1
        while (i < source.length) {
          if (source[i] === '\\') {
            i += 2
          } else if (source[i] === q) {
            i += 1
            break
          } else {
            i += 1
          }
        }
        continue
      }

      const atDepth0 = parenDepthAfter === 0 && bracketDepth === 0 && angleDepth === 0 && braceDepth === 0

      if (source.startsWith('=>', i)) {
        if (atDepth0) lastToken = '=>'
        i += 2
        continue
      }

      if (ch === '(') {
        parenDepthAfter += 1
        i += 1
      } else if (ch === ')') {
        parenDepthAfter = Math.max(0, parenDepthAfter - 1)
        i += 1
      } else if (ch === '[') {
        bracketDepth += 1
        i += 1
      } else if (ch === ']') {
        bracketDepth = Math.max(0, bracketDepth - 1)
        i += 1
      } else if (ch === '<') {
        angleDepth += 1
        i += 1
      } else if (ch === '>') {
        angleDepth = Math.max(0, angleDepth - 1)
        i += 1
      } else if (ch === '{') {
        if (atDepth0) {
          if (seenColon && (lastToken === ':' || lastToken === '|' || lastToken === '&')) {
            braceDepth += 1
            lastToken = '{'
            i += 1
          } else {
            braceStart = i
            break
          }
        } else {
          braceDepth += 1
          i += 1
        }
      } else if (ch === '}') {
        braceDepth = Math.max(0, braceDepth - 1)
        if (parenDepthAfter === 0 && bracketDepth === 0 && angleDepth === 0 && braceDepth === 0) {
          lastToken = '}'
        }
        i += 1
      } else {
        if (atDepth0 && !/\s/.test(ch)) {
          if (ch === ':') {
            seenColon = true
            lastToken = ':'
          } else if (ch === '|' || ch === '&') {
            lastToken = ch
          } else {
            lastToken = ch
          }
        }
        i += 1
      }
    }

    if (braceStart === -1) continue

    // 3. Scan the function body until matching '}'
    let depth = 1
    let bodyIdx = braceStart + 1
    while (bodyIdx < source.length && depth > 0) {
      const ch = source[bodyIdx]
      if (ch === "'" || ch === '"' || ch === '`') {
        const q = ch
        bodyIdx += 1
        while (bodyIdx < source.length) {
          if (source[bodyIdx] === '\\') bodyIdx += 2
          else if (source[bodyIdx] === q) {
            bodyIdx += 1
            break
          } else {
            bodyIdx += 1
          }
        }
      } else if (ch === '{') {
        depth += 1
        bodyIdx += 1
      } else if (ch === '}') {
        depth -= 1
        bodyIdx += 1
      } else {
        bodyIdx += 1
      }
    }
    return source.slice(braceStart + 1, bodyIdx - 1)
  }
  return null
}

// ---------------------------------------------------------------------------
// Data loaders
// ---------------------------------------------------------------------------

export function loadItems(path: string = ITEMS_PATH): ItemRecord[] {
  return JSON.parse(readFileSync(path, 'utf-8')) as ItemRecord[]
}

export interface MegaRow {
  from: string
  to: string
}

export function loadMegaRows(path: string = SPECIES_PATH): Map<string, MegaRow[]> {
  const speciesList = JSON.parse(readFileSync(path, 'utf-8')) as Array<{
    id: string
    megas?: Array<{ from?: string; item?: string }>
  }>
  const map = new Map<string, MegaRow[]>()
  for (const sp of speciesList) {
    if (!sp.megas) continue
    for (const mega of sp.megas) {
      if (!mega.item) continue
      const from = mega.from ?? sp.id
      const to = sp.id
      const list = map.get(mega.item) ?? []
      list.push({ from, to })
      map.set(mega.item, list)
    }
  }
  return map
}

export function loadHoldEffectIds(path: string = HOLD_EFFECT_IDS_PATH): Record<string, number> {
  return JSON.parse(readFileSync(path, 'utf-8')) as Record<string, number>
}

/** Sorted distinct non-`HOLD_EFFECT_NONE` resolved hold effects. */
export function distinctResolvedHoldEffects(items: ItemRecord[]): string[] {
  const effects = new Set<string>()
  for (const item of items) {
    if (item.resolvedHoldEffect && item.resolvedHoldEffect !== 'HOLD_EFFECT_NONE') {
      effects.add(item.resolvedHoldEffect)
    }
  }
  return [...effects].sort()
}

/** Every hold-trigger source (C/C++ under `src/` and battle scripts under `data/`). */
export function loadHoldTriggerSources(): Record<string, string> {
  const sources: Record<string, string> = {}
  for (const file of [...HOLD_TRIGGER_FILES, ...HOLD_TRIGGER_SCRIPT_FILES]) {
    sources[file] = readFileSync(join(REPO_ROOT, upstreamDirFor(file), file), 'utf-8')
  }
  return sources
}

/** Battle-script hold-trigger sources only. */
export function loadHoldTriggerScriptSources(): Record<string, string> {
  const sources: Record<string, string> = {}
  for (const file of HOLD_TRIGGER_SCRIPT_FILES) {
    sources[file] = readFileSync(join(REPO_ROOT, UPSTREAM_DATA, file), 'utf-8')
  }
  return sources
}

export function loadAiTriggerSources(): Record<string, string> {
  const sources: Record<string, string> = {}
  for (const file of AI_TRIGGER_FILES) {
    sources[file] = readFileSync(join(REPO_ROOT, UPSTREAM_SRC, file), 'utf-8')
  }
  return sources
}

export function loadFlingSource(): string {
  return readFileSync(join(REPO_ROOT, UPSTREAM_SRC, FLING_FILE), 'utf-8')
}

function collectEngineFiles(predicate: (repoRel: string, isTest: boolean) => boolean): SourceFile[] {
  const files: SourceFile[] = []
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full)
        continue
      }
      if (!entry.name.endsWith('.ts')) continue
      const repoRel = relative(REPO_ROOT, full).replace(/\\/g, '/')
      const isTest = entry.name.endsWith('.test.ts')
      if (predicate(repoRel, isTest)) {
        files.push({ file: repoRel, source: readFileSync(full, 'utf-8') })
      }
    }
  }
  walk(ENGINE_DIR)
  return files
}

/** Non-test, non-AI engine sources outside `sim/driver/`, comment-stripped and note-only-stripped. */
export function loadEngineProductionFiles(): SourceFile[] {
  return collectEngineFiles(
    (repoRel, isTest) =>
      !isTest &&
      !repoRel.startsWith('web/src/engine/sim/driver/') &&
      !repoRel.startsWith('web/src/engine/sim/ai/'),
  ).map((file) => ({
    file: file.file,
    source: stripNoteOnlyBlocks(file.file, stripComments(file.source)),
  }))
}

/** Non-test engine sources under `sim/ai/`, comment-stripped. */
export function loadEngineAiProductionFiles(): SourceFile[] {
  return collectEngineFiles(
    (repoRel, isTest) => !isTest && repoRel.startsWith('web/src/engine/sim/ai/'),
  ).map((file) => ({ file: file.file, source: stripComments(file.source) }))
}

/** Engine test sources outside `sim/driver/` and `sim/ai/`, excluding this inventory's own test file. */
export function loadEngineTestFiles(): SourceFile[] {
  return collectEngineFiles(
    (repoRel, isTest) =>
      isTest &&
      !repoRel.endsWith('Inventory.test.ts') &&
      !repoRel.startsWith('web/src/engine/sim/driver/') &&
      !repoRel.startsWith('web/src/engine/sim/ai/'),
  ).map((file) => ({
    file: file.file,
    source: cleanTestSource(file.source),
  }))
}

/** Engine test sources under `sim/ai/`, cleaned. */
export function loadEngineAiTestFiles(): SourceFile[] {
  return collectEngineFiles(
    (repoRel, isTest) => isTest && repoRel.startsWith('web/src/engine/sim/ai/'),
  ).map((file) => ({
    file: file.file,
    source: cleanTestSource(file.source),
  }))
}

// ---------------------------------------------------------------------------
// C scanning
// ---------------------------------------------------------------------------

export interface HoldEffectHit {
  effect: string
  file: string
  site: string
  line: number
}

/** Line number -> macro name, covering every continuation line of a `#define`. */
export function buildMacroRegions(lines: string[]): Map<number, string> {
  const regions = new Map<number, string>()
  let i = 0
  while (i < lines.length) {
    const match = lines[i].match(MACRO_RE)
    if (!match) {
      i += 1
      continue
    }
    let end = i
    while (end < lines.length - 1 && lines[end].replace(/\s+$/, '').endsWith('\\')) end += 1
    for (let line = i; line <= end; line += 1) regions.set(line + 1, match[1])
    i = end + 1
  }
  return regions
}

/**
 * Name of the nearest column-0 declaration above `lineNumber`: a macro, a file-scope
 * table/variable, or a function definition. Preprocessor lines are skipped, and a
 * function prototype (line ending in `;`) is not a definition. This is how a hit
 * outside `ItemBattleEffects` gets its trigger kind.
 */
export function nearestEnclosingDefinition(lines: string[], lineNumber: number): string {
  let hookMember: string | null = null
  for (let index = lineNumber - 2; index >= 0; index -= 1) {
    const text = lines[index]
    if (text.startsWith(' ') || text.startsWith('\t')) {
      if (!hookMember) {
        const hookMatch = text.match(HOOK_MEMBER_RE)
        if (hookMatch) hookMember = hookMatch[1]
      }
      continue
    }
    if (text.trimStart().startsWith('#')) continue
    const implMatch = text.match(TEMPLATE_IMPL_RE)
    if (implMatch) {
      return hookMember ? `${implMatch[1]}.${hookMember}` : implMatch[1]
    }
    const variable = text.match(TOP_LEVEL_VARIABLE_RE)
    if (variable) return variable[1]
    const fn = text.match(TOP_LEVEL_FUNCTION_RE)
    if (fn && !text.replace(/\s+$/, '').endsWith(';')) return fn[1]
  }
  return '?'
}

export interface ItemBattleEffectsRange {
  start: number
  end: number
  cases: Array<{ line: number; name: string }>
}

/** Locates `ItemBattleEffects` and its `switch (caseID)` branches (1-indexed lines). */
export function findItemBattleEffectsRange(lines: string[]): ItemBattleEffectsRange | null {
  let start = -1
  for (let index = 0; index < lines.length; index += 1) {
    if (/^u8 ItemBattleEffects\s*\(/.test(lines[index])) {
      start = index + 1
      break
    }
  }
  if (start < 0) return null
  let end = lines.length
  for (let index = start; index < lines.length; index += 1) {
    const text = lines[index]
    if (text.startsWith(' ') || text.startsWith('\t') || text.trimStart().startsWith('#')) continue
    const fn = text.match(TOP_LEVEL_FUNCTION_RE)
    if (fn && !text.replace(/\s+$/, '').endsWith(';')) {
      end = index
      break
    }
  }
  const cases: Array<{ line: number; name: string }> = []
  let insideSwitch = false
  let depth = 0
  for (let index = start - 1; index < end; index += 1) {
    const line = index + 1
    const text = lines[index]
    if (!insideSwitch) {
      if (/switch\s*\(\s*caseID\s*\)/.test(text)) {
        insideSwitch = true
        depth = (text.match(/\{/g) || []).length - (text.match(/\}/g) || []).length
      }
    } else {
      if (depth === 1) {
        const match = text.match(/^\s*case\s+([^:]+):/)
        if (match) {
          const raw = match[1].trim()
          let name: string | null = null
          if (raw === '1') {
            name = 'ENDTURN_ITEMS1/2'
          } else if (raw === '0') {
            name = 'ITEMEFFECT_ON_SWITCH_IN'
          } else if (/^ITEMEFFECT_[A-Z_]+$/.test(raw)) {
            name = raw
          }
          if (name) cases.push({ line, name })
        }
      }
      depth += (text.match(/\{/g) || []).length - (text.match(/\}/g) || []).length
      if (depth <= 0) insideSwitch = false
    }
  }
  return { start, end, cases }
}

/**
 * Scans one C file for `HOLD_EFFECT_*` tokens that belong to a resolved effect and
 * attributes each hit to its trigger site. Several hits of one effect in one
 * site collapse later in `runInventory`; the first line is the citation.
 */
export function scanHoldEffectHits(
  file: string,
  source: string,
  effects: ReadonlySet<string>,
  options: { itemBattleEffects?: boolean } = {},
): HoldEffectHit[] {
  const lines = source.split('\n')
  const macros = buildMacroRegions(lines)
  const range = options.itemBattleEffects ? findItemBattleEffectsRange(lines) : null
  const hits: HoldEffectHit[] = []
  const ppStack: boolean[] = []

  for (let index = 0; index < lines.length; index += 1) {
    const line = index + 1
    const text = lines[index]
    const trimmed = text.trimStart()

    // Preprocessor #ifdef awareness: skip enum members inside #ifdef
    if (trimmed.startsWith('#')) {
      if (/^#\s*if(?:def|ndef)?\b/.test(trimmed)) {
        const parentActive = ppStack.length === 0 || ppStack[ppStack.length - 1]
        let active = true
        const m = trimmed.match(/^\s*#\s*(?:ifdef\s+([A-Za-z0-9_]+)|if\s+defined\s*\(\s*([A-Za-z0-9_]+)\s*\))/)
        if (m) {
          const sym = m[1] || m[2]
          if (sym.startsWith('HOLD_EFFECT_') || (sym.startsWith('ITEM_') && sym !== 'ITEM_EXPANSION')) {
            active = false
          }
        }
        ppStack.push(parentActive && active)
        continue
      } else if (/^#\s*else\b/.test(trimmed)) {
        if (ppStack.length > 0) {
          const parentActive = ppStack.length <= 1 || ppStack[ppStack.length - 2]
          ppStack[ppStack.length - 1] = parentActive && !ppStack[ppStack.length - 1]
        }
        continue
      } else if (/^#\s*elif\b/.test(trimmed)) {
        if (ppStack.length > 0) {
          const parentActive = ppStack.length <= 1 || ppStack[ppStack.length - 2]
          ppStack[ppStack.length - 1] = parentActive
        }
        continue
      } else if (/^#\s*endif\b/.test(trimmed)) {
        ppStack.pop()
        continue
      }
    }

    if (ppStack.length > 0 && !ppStack[ppStack.length - 1]) {
      continue
    }

    const tokens = text.match(HOLD_EFFECT_TOKEN_RE)
    if (!tokens) continue
    const unique = [...new Set(tokens)].filter((token) => effects.has(token))
    if (unique.length === 0) continue
    let site: string
    const macro = macros.get(line)
    if (macro) {
      site = macro
    } else if (range && line >= range.start && line <= range.end) {
      let name = ''
      for (const candidate of range.cases) {
        if (candidate.line <= line) name = candidate.name
      }
      site = name || nearestEnclosingDefinition(lines, line)
    } else {
      site = nearestEnclosingDefinition(lines, line)
    }
    site = C_SITE_OVERRIDES[`${file}:${line}`] ?? site
    for (const effect of unique) hits.push({ effect, file, site, line })
  }
  return hits
}

/** Nearest column-0 `.s` label above `lineNumber`: a line ending in `:` or `::`. */
export function nearestScriptLabel(lines: string[], lineNumber: number): string {
  for (let index = lineNumber - 2; index >= 0; index -= 1) {
    const text = lines[index].replace(/\s+$/, '')
    if (SCRIPT_LABEL_RE.test(text)) return text.replace(/:+$/, '')
  }
  return '?'
}

/**
 * Scans a battle script for hold-effect triggers. Only `jumpifholdeffect` /
 * `jumpifnoholdeffect` instructions count: a bare `HOLD_EFFECT_*` mention (even on
 * a label or in a `;` / `@` comment) is not a trigger. The site is the enclosing
 * script label, e.g. `BattleScript_TryDestinyKnotTarget`.
 */
export function scanBattleScriptHoldHits(
  file: string,
  source: string,
  effects: ReadonlySet<string>,
): HoldEffectHit[] {
  const lines = source.split('\n')
  const hits: HoldEffectHit[] = []
  for (let index = 0; index < lines.length; index += 1) {
    const text = lines[index]
    const trimmed = text.trimStart()
    // `;` and `@` both start a comment in this assembler.
    if (trimmed.startsWith(';') || trimmed.startsWith('@')) continue
    if (SCRIPT_TWO_TURN_ACCEL_RE.test(text)) {
      // Power Herb's macro. Only a labelled script can own a trigger site; a bare
      // mention before any label is not a site and produces no unit.
      if (!effects.has('HOLD_EFFECT_POWER_HERB')) continue
      const site = nearestScriptLabel(lines, index + 1)
      if (site === '?') continue
      hits.push({ effect: 'HOLD_EFFECT_POWER_HERB', file, site, line: index + 1 })
      continue
    }
    if (!SCRIPT_HOLD_JUMP_RE.test(text)) continue
    // Drop a trailing comment before looking for effect names.
    const code = text.replace(/[;@].*$/, '')
    const tokens = code.match(HOLD_EFFECT_TOKEN_RE)
    if (!tokens) continue
    const unique = [...new Set(tokens)].filter((token) => effects.has(token))
    if (unique.length === 0) continue
    const site = nearestScriptLabel(lines, index + 1)
    for (const effect of unique) hits.push({ effect, file, site, line: index + 1 })
  }
  return hits
}

/** Item ids read by the `VARIOUS_TRY_FLING` switch (the only on-disk fling table consumer). */
export function parseFlingItems(source: string): Array<{ itemId: string; line: number }> {
  const lines = source.split('\n')
  const items: Array<{ itemId: string; line: number }> = []
  let inside = false
  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index].includes('case VARIOUS_TRY_FLING:')) {
      inside = true
      continue
    }
    if (!inside) continue
    const match = lines[index].match(ITEM_CASE_RE)
    if (match) items.push({ itemId: match[1], line: index + 1 })
    if (lines[index].trim() === 'return;') break
  }
  return items
}

// ---------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------

export interface TokenClassification {
  status: ItemUnitStatus
  registeredUntested: boolean
  testFile: string | null
}

export function classifyToken(
  token: string,
  productionSource: string | boolean,
  testSources: ReadonlyArray<SourceFile>,
  itemIds: ReadonlyArray<string> = [],
  testPredicate?: (cleanSource: string, file: string) => boolean,
): TokenClassification {
  const production =
    typeof productionSource === 'boolean'
      ? productionSource
      : tokenAppears(productionSource, token)
  const matchingFiles = testSources
    .filter((file) => {
      const clean = cleanTestSource(file.source)
      if (testPredicate && !testPredicate(clean, file.file)) return false
      if (tokenAppears(clean, token)) return true
      for (const id of itemIds) {
        if (tokenAppears(clean, id)) return true
      }
      return false
    })
    .map((file) => file.file)
    .sort()
  const tested = matchingFiles.length > 0
  if (production && tested) return { status: 'ported', registeredUntested: false, testFile: matchingFiles[0] }
  if (production) return { status: 'unported', registeredUntested: true, testFile: null }
  return { status: 'unported', registeredUntested: false, testFile: matchingFiles[0] ?? null }
}

/** Checks production evidence for a given C site in the mapped function/file. */
export function checkProductionEvidenceForSite(
  site: string,
  token: string,
  productionFiles: ReadonlyArray<SourceFile>,
  fallbackProductionSource: string,
  functionNameOverride?: string,
): { hasEvidence: boolean; unmappedSite: boolean } {
  const target = C_SITE_SIM_MAP[site]
  const fnName = functionNameOverride ?? target?.functionName
  if (!target) {
    if (fnName) {
      const body = extractFunctionBody(fallbackProductionSource, fnName)
      return {
        hasEvidence: body !== null && tokenAppears(body, token),
        unmappedSite: true,
      }
    }
    return {
      hasEvidence: tokenAppears(fallbackProductionSource, token),
      unmappedSite: true,
    }
  }

  if (target.files.length === 0) {
    return { hasEvidence: false, unmappedSite: false }
  }

  const matchedFiles = productionFiles.filter((f) => target.files.includes(f.file))
  if (matchedFiles.length === 0) {
    if (fnName) {
      const body = extractFunctionBody(fallbackProductionSource, fnName)
      return {
        hasEvidence: body !== null && tokenAppears(body, token),
        unmappedSite: false,
      }
    }
    return {
      hasEvidence: tokenAppears(fallbackProductionSource, token),
      unmappedSite: false,
    }
  }

  for (const f of matchedFiles) {
    if (fnName) {
      const body = extractFunctionBody(f.source, fnName)
      if (body && tokenAppears(body, token)) {
        return { hasEvidence: true, unmappedSite: false }
      }
    } else {
      if (tokenAppears(f.source, token)) {
        return { hasEvidence: true, unmappedSite: false }
      }
    }
  }

  return { hasEvidence: false, unmappedSite: false }
}

/** A citation must be an exact `pinned C file:line` (or Kotlin codegen line range for allowlist). */
export function isValidAllowlistCitation(cite: string): boolean {
  return /\.(?:c|cc|h|kt):\d+(?:-\d+)?$/.test(cite)
}

/** Finds the qualifying sweep test file for mega stone units. */
export function findMegaStoneTestFile(
  hasRows: boolean,
  testSources: ReadonlyArray<SourceFile>,
): string | null {
  if (!hasRows) return null
  const sweepFile = testSources.find((file) => {
    if (
      file.file.startsWith('web/src/engine/sim/ai/') ||
      file.file.startsWith('web/src/engine/sim/driver/') ||
      !file.file.endsWith('cycle152d4MegaStones.test.ts')
    ) {
      return false
    }
    const clean = cleanTestSource(file.source)
    return (
      tokenAppears(clean, 'MEGA_STONE_SWEEP') &&
      tokenAppears(clean, 'megaEvolveBattler')
    )
  })
  return sweepFile ? sweepFile.file : null
}

/** Returns human-readable problems; empty means every entry is well formed. */
export function validateAllowlist(allowlist: ReadonlyArray<ItemAllowlistEntry>): string[] {
  const problems: string[] = []
  for (const entry of allowlist) {
    if (!entry.key) problems.push(`allowlist entry has no key: ${JSON.stringify(entry)}`)
    if (!entry.reason) problems.push(`allowlist entry ${entry.key} has no reason`)
    if (!isValidAllowlistCitation(entry.cite)) {
      problems.push(`allowlist entry ${entry.key} has no exact file:line cite: ${entry.cite}`)
    }
  }
  return problems
}

function allowlistEntryFor(
  key: string,
  allowlist: ReadonlyArray<ItemAllowlistEntry>,
): ItemAllowlistEntry | undefined {
  return allowlist.find((entry) => entry.key === key)
}

function unitKey(effect: string, file: string, site: string): string {
  return `${effect}@${file.split('/').pop()}:${site}`
}

/**
 * A `hold-trigger` unit whose C site does not name a `HOLD_EFFECT_*` token, so the
 * literal-token scan cannot see it. The natural-gift builder uses the same shape.
 */
interface SyntheticTriggerSite {
  site: string
  /** Production-evidence token (appears in the mapped sim function). */
  token: string
  /**
   * Classification token shown as the unit's own token. Defaults to `token`.
   * Enigma Berry needs this: production evidence is the sim field that resolves
   * the item (`resolvedHoldEffect` / `itemResolvedHoldEffectStrength`), but the
   * unit is the item id.
   */
  unitToken?: string
  /** Unit key prefix: the hold effect, or a marker such as `eatTargetBerry`. */
  effect: string
  file: string
  citation: string
  functionName?: string
  itemIds: string[]
  testTokens: string[]
  testPredicate?: (cleanSource: string) => boolean
}

export interface EnigmaBerrySite {
  site: string
  /** Production-evidence token in the mapped sim function (or the item id). */
  token: string
  file: string
  line: number
  functionName?: string
  /** Restricts which test files qualify: the test must name the item and the site. */
  testPredicate?: (clean: string) => boolean
}

/**
 * Every C site that reads `ITEM_ENIGMA_BERRY` in a battle path, plus the `pokemon.c`
 * party item-effect reads. The item's resolved hold effect is `HOLD_EFFECT_NONE`
 * (battle_main.c:721-735 zeroes the e-Reader data under `FREE_ENIGMA_BERRY`,
 * include/global.h:96), so none of these appears in the `HOLD_EFFECT_*` scan; each
 * becomes a synthetic `hold-trigger` unit keyed by the item id. The three battle
 * sites with a sim port carry the field that resolves the item data; the rest are
 * allowlisted with their exact C line.
 *
 * Excluded because they compare the item id for UI, field or text behaviour and
 * never resolve a hold effect (so they cannot fire in a battle turn):
 * battle_message.c:3770/:4135 (link/recorded-link berry name text),
 * party_menu.c:4142/:4578/:5660, item_menu.c:1293/:1302/:1311,
 * item_menu_icons.c:411/:634, menu_helpers.c:386, item_use.c:109,
 * berry_blender.c:1540/:2288, berry.c:926/:1420/:1479,
 * script_pokemon_util.c:126/:127. battle_main.c:690/:722 are the e-Reader
 * battle-berry data setup: they copy the item data (zeroed by the same
 * FREE_ENIGMA_BERRY blocks cited above), not a per-turn read.
 */
export const ENIGMA_BERRY_SITES: ReadonlyArray<EnigmaBerrySite> = [
  // Battle sites with a sim port.
  {
    site: 'GetBattlerHoldEffect',
    token: 'resolvedHoldEffect',
    file: `${UPSTREAM_SRC}/battle_util.c`,
    line: 6533,
    functionName: 'buildBattlerBattleState',
    testPredicate: (clean) =>
      tokenAppears(clean, 'ITEM_ENIGMA_BERRY') && tokenAppears(clean, 'resolvedHoldEffect'),
  },
  {
    site: 'GetBattlerHoldEffectParam',
    token: 'itemResolvedHoldEffectStrength',
    file: `${UPSTREAM_SRC}/battle_util.c`,
    line: 6548,
    functionName: 'buildBattlerBattleState',
    testPredicate: (clean) =>
      tokenAppears(clean, 'ITEM_ENIGMA_BERRY') && tokenAppears(clean, 'itemResolvedHoldEffectStrength'),
  },
  {
    site: 'CanBattlerGetOrLoseItem',
    token: 'ITEM_ENIGMA_BERRY',
    file: `${UPSTREAM_SRC}/battle_util.c`,
    line: 8255,
    testPredicate: (clean) =>
      tokenAppears(clean, 'ITEM_ENIGMA_BERRY') && tokenAppears(clean, 'CanBattlerGetOrLoseItem'),
  },
  // Battle sites the sim never runs: no run command / no experience gain / no
  // trainer item list (the codegen emits no gTrainers[].items, so ShouldUseItem
  // never runs; under FREE_ENIGMA_BERRY that branch sets itemEffects = 0).
  { site: 'TryRunFromBattle', token: 'ITEM_ENIGMA_BERRY', file: `${UPSTREAM_SRC}/battle_util.c`, line: 504 },
  { site: 'ShouldUseItem:1127', token: 'ITEM_ENIGMA_BERRY', file: `${UPSTREAM_SRC}/battle_ai_switch_items.c`, line: 1127 },
  { site: 'IsRunningFromBattleImpossible', token: 'ITEM_ENIGMA_BERRY', file: `${UPSTREAM_SRC}/battle_main.c`, line: 3546 },
  { site: 'Cmd_getexp:3465', token: 'ITEM_ENIGMA_BERRY', file: `${UPSTREAM_SRC}/battle_script_commands.c`, line: 3465 },
  { site: 'Cmd_getexp:3497', token: 'ITEM_ENIGMA_BERRY', file: `${UPSTREAM_SRC}/battle_script_commands.c`, line: 3497 },
  // Non-battle pokemon.c reads: party menu / field / summary screen.
  { site: 'ConvertPokemonToBattleTowerPokemon:837', token: 'ITEM_ENIGMA_BERRY', file: `${UPSTREAM_SRC}/pokemon.c`, line: 837 },
  { site: 'PokemonUseItemEffects:2371', token: 'ITEM_ENIGMA_BERRY', file: `${UPSTREAM_SRC}/pokemon.c`, line: 2371 },
  { site: 'PokemonUseItemEffects:2404', token: 'ITEM_ENIGMA_BERRY', file: `${UPSTREAM_SRC}/pokemon.c`, line: 2404 },
  { site: 'GetItemEffectParamOffset:2963', token: 'ITEM_ENIGMA_BERRY', file: `${UPSTREAM_SRC}/pokemon.c`, line: 2963 },
  { site: 'UseStatIncreaseItem:3058', token: 'ITEM_ENIGMA_BERRY', file: `${UPSTREAM_SRC}/pokemon.c`, line: 3058 },
  { site: 'GetEvolutionTargetSpecies:3145', token: 'ITEM_ENIGMA_BERRY', file: `${UPSTREAM_SRC}/pokemon.c`, line: 3145 },
  { site: 'AdjustFriendship:3523', token: 'ITEM_ENIGMA_BERRY', file: `${UPSTREAM_SRC}/pokemon.c`, line: 3523 },
]

/** Builds the synthetic (non-`HOLD_EFFECT_*`-token) trigger sites for one run. */
export function syntheticTriggerSites(itemsByEffect: ReadonlyMap<string, string[]>): SyntheticTriggerSite[] {
  const sites: SyntheticTriggerSite[] = [
    {
      // EatTargetBerry, battle_script_commands.c:13221-13235, called from the
      // MOVEEND_MOVE_EFFECTS2_ON_EACH switch at :4595-4597. applyBugBite ports the
      // pocket check, Sticky Hold and berry removal.
      site: 'EatTargetBerry',
      token: 'POCKET_BERRIES',
      effect: 'eatTargetBerry',
      file: `${UPSTREAM_SRC}/battle_script_commands.c`,
      citation: `${UPSTREAM_SRC}/battle_script_commands.c:4595`,
      functionName: 'applyBugBite',
      itemIds: [],
      testTokens: ['MOVE_BUG_BITE', 'MOVE_PLUCK', 'ABILITY_STICKY_HOLD'],
      testPredicate: (clean) =>
        (tokenAppears(clean, 'MOVE_BUG_BITE') || tokenAppears(clean, 'MOVE_PLUCK')) &&
        tokenAppears(clean, 'ABILITY_STICKY_HOLD'),
    },
    {
      // BattleScript_MoveEffectBugBite (data/battle_scripts_1.s:1006-1014) runs
      // consumeberry BS_ATTACKER, TRUE; applyBugBite drives consumeBerryWithOverride on the
      // attacker. The evidence is the berry's own move-end effect firing on the attacker
      // (Sitrus heal, Liechi Attack raise), which only the cycle 152h test names.
      site: 'BattleScript_MoveEffectBugBite',
      // The script label is not a sim identifier: production evidence is the VARIOUS_CONSUME_BERRY port it
      // runs, and the unit keeps the script name.
      token: 'consumeBerryWithOverride',
      unitToken: 'BattleScript_MoveEffectBugBite',
      effect: 'eatTargetBerry',
      file: `${UPSTREAM_DATA}/battle_scripts_1.s`,
      citation: `${UPSTREAM_DATA}/battle_scripts_1.s:1006`,
      functionName: 'applyBugBite',
      itemIds: [],
      testTokens: ['MOVE_BUG_BITE', 'ITEM_SITRUS_BERRY', 'ITEM_LIECHI_BERRY'],
      testPredicate: (clean) =>
        tokenAppears(clean, 'MOVE_BUG_BITE') &&
        tokenAppears(clean, 'ITEM_SITRUS_BERRY') &&
        tokenAppears(clean, 'ITEM_LIECHI_BERRY'),
    },
  ]
  // BattleScript_EffectGeomancy (data/battle_scripts_1.s:4455-4460). The script scan
  // sees the label through `twoturnmoveacceleratecheck`, but a script-label unit takes
  // its evidence from any test that names the effect token or an item id, so Power
  // Herb's Solar Beam positive control would stand in for Geomancy. Listing the label
  // here (same key, so it replaces the scan hit) lets the existing `testPredicate`
  // channel pin the evidence to a test that actually drives Geomancy with a Power
  // Herb holder. Production evidence is handleGeomancy's charge-turn branch.
  sites.push({
    site: 'BattleScript_EffectGeomancy',
    token: 'HOLD_EFFECT_POWER_HERB',
    effect: 'HOLD_EFFECT_POWER_HERB',
    file: `${UPSTREAM_DATA}/battle_scripts_1.s`,
    citation: `${UPSTREAM_DATA}/battle_scripts_1.s:4460`,
    functionName: 'handleGeomancy',
    itemIds: itemsByEffect.get('HOLD_EFFECT_POWER_HERB') ?? [],
    testTokens: ['ITEM_POWER_HERB'],
    testPredicate: (clean) =>
      tokenAppears(clean, 'MOVE_GEOMANCY') && tokenAppears(clean, 'ITEM_POWER_HERB'),
  })
  // EFFECT_CHANGE_TYPE_ON_ITEM: Judgment/Plate at battle_main.c:5036 (GetMonMoveType)
  // and Multi-Attack/Memory at :5137 (GetMoveTypeInternal). The C compares
  // `holdEffect == gBattleMoves[move].argument`, so the literal-token scan cannot see
  // these; the token is the sim field that carries the branch.
  const changeTypeSites = [
    { site: 'CHANGE_TYPE_ON_ITEM:5036', line: 5036 },
    { site: 'CHANGE_TYPE_ON_ITEM:5137', line: 5137 },
  ]
  for (const holdEffect of ['HOLD_EFFECT_PLATE', 'HOLD_EFFECT_MEMORY']) {
    for (const changeType of changeTypeSites) {
      sites.push({
        site: changeType.site,
        token: 'changeTypeHoldEffect',
        effect: holdEffect,
        file: `${UPSTREAM_SRC}/battle_main.c`,
        citation: `${UPSTREAM_SRC}/battle_main.c:${changeType.line}`,
        functionName: 'resolveMoveType',
        itemIds: itemsByEffect.get(holdEffect) ?? [],
        testTokens: ['MOVE_JUDGMENT', 'MOVE_MULTI_ATTACK'],
        testPredicate: (clean) =>
          (tokenAppears(clean, 'MOVE_JUDGMENT') || tokenAppears(clean, 'MOVE_MULTI_ATTACK')) &&
          tokenAppears(clean, holdEffect),
      })
    }
  }
  // Enigma Berry: the item's data hold effect is HOLD_EFFECT_NONE and the runtime
  // value is zeroed (battle_main.c:721-735 under FREE_ENIGMA_BERRY,
  // include/global.h:96), so the HOLD_EFFECT_* scan never sees it. One synthetic
  // unit per C site, keyed by the item id. The production token is the sim field
  // that carries the read for the ported battle sites (bridge.ts resolves the item
  // data to `resolvedHoldEffect` / `itemResolvedHoldEffectStrength`), or the item
  // id itself for CanBattlerGetOrLoseItem, which reads the item id directly.
  for (const enigma of ENIGMA_BERRY_SITES) {
    sites.push({
      site: enigma.site,
      token: enigma.token,
      unitToken: 'ITEM_ENIGMA_BERRY',
      effect: 'ITEM_ENIGMA_BERRY',
      file: enigma.file,
      citation: `${enigma.file}:${enigma.line}`,
      functionName: enigma.functionName,
      itemIds: ['ITEM_ENIGMA_BERRY'],
      testTokens: ['ITEM_ENIGMA_BERRY'],
      testPredicate: enigma.testPredicate,
    })
  }
  return sites
}

// ---------------------------------------------------------------------------
// Inventory
// ---------------------------------------------------------------------------

export interface ItemInventoryOptions {
  holdTriggerSources?: Record<string, string>
  /** Battle-script sources; overrides `HOLD_TRIGGER_SCRIPT_FILES` entries only. */
  holdTriggerScriptSources?: Record<string, string>
  aiTriggerSources?: Record<string, string>
  flingSource?: string
  megaRows?: Map<string, Array<{ from: string; to: string }>>
  productionFiles?: ReadonlyArray<SourceFile>
  productionSource?: string
  aiProductionFiles?: ReadonlyArray<SourceFile>
  aiProductionSource?: string
  testSources?: ReadonlyArray<SourceFile>
  allowlist?: ReadonlyArray<ItemAllowlistEntry>
}

export function runInventory(items: ItemRecord[], options: ItemInventoryOptions = {}): ItemInventoryResult {
  const allowlist = options.allowlist ?? DEFAULT_ALLOWLIST
  const allowlistProblems = validateAllowlist(allowlist)
  if (allowlistProblems.length > 0) throw new Error(allowlistProblems.join('\n'))

  const holdSources = options.holdTriggerSources ?? loadHoldTriggerSources()
  // A synthetic `holdTriggerSources` is a fully synthetic C scan; only load the
  // real battle scripts when the caller did not replace the C sources, unless the
  // caller supplies script sources explicitly.
  const scriptSources = options.holdTriggerScriptSources
    ?? (options.holdTriggerSources ? {} : loadHoldTriggerScriptSources())
  const aiSources = options.aiTriggerSources ?? loadAiTriggerSources()
  const flingSource = options.flingSource ?? loadFlingSource()

  const rawProductionFiles = options.productionFiles ?? (options.productionSource !== undefined
    ? [{ file: 'synthetic.ts', source: options.productionSource }]
    : loadEngineProductionFiles())

  const productionFiles = rawProductionFiles.map((f) => ({
    file: f.file,
    source: stripNoteOnlyBlocks(f.file, stripComments(f.source)),
  }))

  const fallbackProductionSource = options.productionSource !== undefined
    ? stripNoteOnlyBlocks('', stripComments(options.productionSource))
    : productionFiles.map((f) => f.source).join('\n')

  const aiProductionFiles = options.aiProductionFiles ?? (options.aiProductionSource !== undefined
    ? [{ file: 'synthetic-ai.ts', source: stripComments(options.aiProductionSource) }]
    : loadEngineAiProductionFiles())

  const fallbackAiProductionSource = options.aiProductionSource !== undefined
    ? stripComments(options.aiProductionSource)
    : aiProductionFiles.map((f) => f.source).join('\n')

  const rawTestSources = options.testSources ?? collectEngineFiles(
    (repoRel, isTest) => isTest && !repoRel.endsWith('Inventory.test.ts'),
  )

  const nonAiTestSources = rawTestSources.filter(
    (f) => !f.file.startsWith('web/src/engine/sim/ai/') && !f.file.startsWith('web/src/engine/sim/driver/'),
  )

  const allTestSources = rawTestSources.filter(
    (f) => !f.file.startsWith('web/src/engine/sim/driver/'),
  )

  const effects = new Set(distinctResolvedHoldEffects(items))

  const itemsByEffect = new Map<string, string[]>()
  for (const item of items) {
    if (!item.resolvedHoldEffect || item.resolvedHoldEffect === 'HOLD_EFFECT_NONE') continue
    const list = itemsByEffect.get(item.resolvedHoldEffect) ?? []
    list.push(item.id)
    itemsByEffect.set(item.resolvedHoldEffect, list)
  }
  for (const list of itemsByEffect.values()) list.sort()

  // Trigger units: first hit of (effect, file, site) wins, giving the lowest line.
  const holdHits = new Map<string, HoldEffectHit>()
  for (const file of HOLD_TRIGGER_FILES) {
    const source = holdSources[file]
    if (source === undefined) continue
    for (const hit of scanHoldEffectHits(file, source, effects, { itemBattleEffects: file === 'battle_util.c' })) {
      const key = unitKey(hit.effect, hit.file, hit.site)
      if (!holdHits.has(key)) holdHits.set(key, hit)
    }
  }
  for (const file of HOLD_TRIGGER_SCRIPT_FILES) {
    const source = scriptSources[file]
    if (source === undefined) continue
    for (const hit of scanBattleScriptHoldHits(file, source, effects)) {
      const key = unitKey(hit.effect, hit.file, hit.site)
      if (!holdHits.has(key)) holdHits.set(key, hit)
    }
  }
  const aiHits = new Map<string, HoldEffectHit>()
  for (const file of AI_TRIGGER_FILES) {
    const source = aiSources[file]
    if (source === undefined) continue
    for (const hit of scanHoldEffectHits(file, source, effects)) {
      const key = unitKey(hit.effect, hit.file, hit.site)
      if (!aiHits.has(key)) aiHits.set(key, hit)
    }
  }

  const syntheticSites = syntheticTriggerSites(itemsByEffect)
  // A synthetic site wins over a script-scan hit with the same key: it is the entry
  // that carries the narrower test predicate (BattleScript_EffectGeomancy).
  for (const site of syntheticSites) holdHits.delete(unitKey(site.effect, site.file, site.site))

  const units: ItemUnit[] = []

  for (const [key, hit] of holdHits) {
    const itemIds = itemsByEffect.get(hit.effect) ?? []
    const prodCheck = checkProductionEvidenceForSite(
      hit.site,
      hit.effect,
      productionFiles,
      fallbackProductionSource,
    )
    const matchingTests = nonAiTestSources
      .filter((file) => {
        const clean = cleanTestSource(file.source)
        if (tokenAppears(clean, hit.effect)) return true
        for (const id of itemIds) {
          if (tokenAppears(clean, id)) return true
        }
        return false
      })
      .map((f) => f.file)
      .sort()

    const hasTest = matchingTests.length > 0
    const allow = allowlistEntryFor(key, allowlist)
    const knownPartial = KNOWN_PARTIAL_PORTS.find((p) => p.key === key)
    const site = hit.site

    let status: ItemUnitStatus
    let registeredUntested = false

    if (site === '?') {
      status = 'unclassified'
    } else if (allow) {
      status = 'allowlisted'
    } else if (knownPartial) {
      status = 'unported'
      registeredUntested = false
    } else if (prodCheck.hasEvidence && hasTest) {
      status = 'ported'
    } else if (prodCheck.hasEvidence) {
      status = 'unported'
      registeredUntested = true
    } else {
      status = 'unported'
      registeredUntested = false
    }

    units.push({
      kind: 'hold-trigger',
      key,
      unit: hit.effect,
      effect: hit.effect,
      site,
      file: `${upstreamDirFor(hit.file)}/${hit.file}`,
      citation: allow?.cite ?? `${upstreamDirFor(hit.file)}/${hit.file}:${hit.line}`,
      status,
      registeredUntested,
      testFile: matchingTests[0] ?? null,
      itemIds,
      unmappedSite: prodCheck.unmappedSite,
      partialReason: knownPartial?.whatDiffers,
    })
  }

  for (const [key, hit] of aiHits) {
    const itemIds = itemsByEffect.get(hit.effect) ?? []
    const prodCheck = checkProductionEvidenceForSite(
      hit.site,
      hit.effect,
      aiProductionFiles,
      fallbackAiProductionSource,
    )
    const matchingTests = allTestSources
      .filter((file) => {
        const clean = cleanTestSource(file.source)
        if (tokenAppears(clean, hit.effect)) return true
        for (const id of itemIds) {
          if (tokenAppears(clean, id)) return true
        }
        return false
      })
      .map((f) => f.file)
      .sort()

    const hasTest = matchingTests.length > 0
    const allow = allowlistEntryFor(key, allowlist)
    const knownPartial = KNOWN_PARTIAL_PORTS.find((p) => p.key === key)
    const site = hit.site

    let status: ItemUnitStatus
    let registeredUntested = false

    if (site === '?') {
      status = 'unclassified'
    } else if (allow) {
      status = 'allowlisted'
    } else if (knownPartial) {
      status = 'unported'
      registeredUntested = false
    } else if (prodCheck.hasEvidence && hasTest) {
      status = 'ported'
    } else if (prodCheck.hasEvidence) {
      status = 'unported'
      registeredUntested = true
    } else {
      status = 'unported'
      registeredUntested = false
    }

    units.push({
      kind: 'ai-trigger',
      key,
      unit: hit.effect,
      effect: hit.effect,
      site,
      file: `${UPSTREAM_SRC}/${hit.file}`,
      citation: allow?.cite ?? `${UPSTREAM_SRC}/${hit.file}:${hit.line}`,
      status,
      registeredUntested,
      testFile: matchingTests[0] ?? null,
      itemIds,
      unmappedSite: prodCheck.unmappedSite,
      partialReason: knownPartial?.whatDiffers,
    })
  }

  for (const s of syntheticSites) {
    const key = unitKey(s.effect, s.file, s.site)
    const prodCheck = checkProductionEvidenceForSite(
      s.site,
      s.token,
      productionFiles,
      fallbackProductionSource,
      s.functionName,
    )
    const classification = classifyToken(
      s.token,
      prodCheck.hasEvidence,
      nonAiTestSources,
      [...s.testTokens, ...s.itemIds],
      s.testPredicate ? (clean) => s.testPredicate!(clean) : undefined,
    )
    const allow = allowlistEntryFor(key, allowlist)
    const knownPartial = KNOWN_PARTIAL_PORTS.find((p) => p.key === key)

    units.push({
      kind: 'hold-trigger',
      key,
      unit: s.unitToken ?? s.token,
      effect: s.effect,
      site: s.site,
      file: s.file,
      citation: allow?.cite ?? s.citation,
      status: allow ? 'allowlisted' : knownPartial ? 'unported' : classification.status,
      registeredUntested: allow || knownPartial ? false : classification.registeredUntested,
      testFile: classification.testFile,
      itemIds: s.itemIds,
      unmappedSite: prodCheck.unmappedSite,
      partialReason: knownPartial?.whatDiffers,
    })
  }

  const effectsWithHoldUnit = new Set([
    ...[...holdHits.values()].map((hit) => hit.effect),
    ...syntheticSites.map((site) => site.effect),
  ])
  for (const item of items) {
    if (!item.resolvedHoldEffect || item.resolvedHoldEffect === 'HOLD_EFFECT_NONE') continue
    if (effectsWithHoldUnit.has(item.resolvedHoldEffect)) continue
    const key = item.id
    const classification = classifyToken(key, fallbackProductionSource, nonAiTestSources, [key])
    const allow = allowlistEntryFor(key, allowlist)
    const knownPartial = KNOWN_PARTIAL_PORTS.find((p) => p.key === key)
    units.push({
      kind: 'item-data',
      key,
      unit: key,
      effect: item.resolvedHoldEffect,
      site: item.resolvedHoldEffect,
      file: ITEMS_REPO_REL,
      citation: allow?.cite ?? `none (data-only; ${ITEMS_REPO_REL})`,
      status: allow ? 'allowlisted' : knownPartial ? 'unported' : classification.status,
      registeredUntested: allow || knownPartial ? false : classification.registeredUntested,
      testFile: classification.testFile,
      itemIds: [item.id],
      partialReason: knownPartial?.whatDiffers,
    })
  }

  const naturalGiftItems = items.filter((item) => !!item.naturalGift)
  if (naturalGiftItems.length > 0) {
    const allBerryIds = naturalGiftItems.map((item) => item.id).sort()
    const effectBerryIds = naturalGiftItems
      .filter((item) => !!item.naturalGift?.effect)
      .map((item) => item.id)
      .sort()

    const naturalGiftSites: Array<{
      site: string
      token: string
      file: string
      citation: string
      functionName: string
      itemIds: string[]
      testTokens: string[]
      testRequires?: string[]
    }> = [
      {
        site: 'CalcMoveBasePower',
        token: 'attackerNaturalGiftPower',
        file: `${UPSTREAM_SRC}/battle_util.c`,
        citation: `${UPSTREAM_SRC}/battle_util.c:6840`,
        functionName: 'applyPreModifierBasePower',
        itemIds: allBerryIds,
        // basePower.test.ts calls applyPreModifierBasePower by name; it passes
        // raw power values rather than berry ids, so the function name is the
        // test token that identifies it.
        testTokens: ['applyPreModifierBasePower', ...allBerryIds],
        // basePower.test.ts is the file that calls applyPreModifierBasePower
        // directly and checks the berry's power number.
        testRequires: ['applyPreModifierBasePower'],
      },
      {
        site: 'GetMoveType',
        token: 'naturalGift',
        file: `${UPSTREAM_SRC}/battle_main.c`,
        citation: `${UPSTREAM_SRC}/battle_main.c:5072`,
        functionName: 'resolveMoveType',
        itemIds: allBerryIds,
        testTokens: allBerryIds,
        // calculate.test.ts's Natural Gift case drives the berry-holding
        // battler and asserts effectiveMoveType ELECTRIC/NORMAL.
        testRequires: ['withCheri'],
      },
      {
        site: 'SetMoveEffect',
        token: 'naturalGift',
        file: `${UPSTREAM_SRC}/battle_script_commands.c`,
        citation: `${UPSTREAM_SRC}/battle_script_commands.c:3023`,
        functionName: 'applySecondaryMoveEffects',
        itemIds: effectBerryIds,
        testTokens: effectBerryIds,
        // cycle87Effects.test.ts settles the secondary effect: Natural Gift
        // paralyses through the Cheri Berry's secondary effect.
        testRequires: ['applySecondaryMoveEffects'],
      },
      {
        site: 'EffectNaturalGift',
        token: 'EFFECT_NATURAL_GIFT',
        file: 'pipeline/.upstream/eliteredux-source/data/battle_scripts_1.s',
        citation: 'pipeline/.upstream/eliteredux-source/data/battle_scripts_1.s:3068',
        functionName: 'executeAction',
        itemIds: allBerryIds,
        testTokens: allBerryIds,
        // cycle129CopyEffects.test.ts uses this harness and asserts the berry
        // is consumed (itemId cleared, usedHeldItem recorded) after the hit.
        testRequires: ['giftUser'],
      },
      {
        site: 'GetMovePriority',
        token: 'naturalGiftPriority',
        file: `${UPSTREAM_SRC}/battle_main.c`,
        citation: `${UPSTREAM_SRC}/battle_main.c:4272`,
        functionName: 'getMovePriority',
        itemIds: ['ITEM_CUSTAP_BERRY'],
        // cycle152fNaturalGiftPriority.test.ts is the only Natural Gift test that
        // holds Enigma Berry; cycle129CopyEffects also carries the token in a
        // fixture but never pairs it with an item, so it must not satisfy this site.
        testTokens: ['ITEM_ENIGMA_BERRY'],
        testRequires: ['ITEM_ENIGMA_BERRY'],
      },
    ]

    for (const s of naturalGiftSites) {
      const key = unitKey('naturalGift', s.file, s.site)
      const prodCheck = checkProductionEvidenceForSite(
        s.site,
        s.token,
        productionFiles,
        fallbackProductionSource,
        s.functionName,
      )
      const classification = classifyToken(
        s.token,
        prodCheck.hasEvidence,
        nonAiTestSources,
        s.testTokens,
        (clean) =>
          (tokenAppears(clean, 'MOVE_NATURAL_GIFT') ||
            tokenAppears(clean, 'EFFECT_NATURAL_GIFT')) &&
          (!s.testRequires || s.testRequires.some((t) => tokenAppears(clean, t))),
      )
      const allow = allowlistEntryFor(key, allowlist)
      const knownPartial = KNOWN_PARTIAL_PORTS.find((p) => p.key === key)

      units.push({
        kind: 'natural-gift',
        key,
        unit: s.token,
        effect: 'naturalGift',
        site: s.site,
        file: s.file,
        citation: allow?.cite ?? s.citation,
        status: allow ? 'allowlisted' : knownPartial ? 'unported' : classification.status,
        registeredUntested: allow || knownPartial ? false : classification.registeredUntested,
        testFile: classification.testFile,
        itemIds: s.itemIds,
        unmappedSite: prodCheck.unmappedSite,
        partialReason: knownPartial?.whatDiffers,
      })
    }
  }

  const flingItems = parseFlingItems(flingSource)
  if (flingItems.length > 0) {
    for (const fling of flingItems) {
      const key = fling.itemId
      const prodCheck = checkProductionEvidenceForSite(
        'VARIOUS_TRY_FLING',
        key,
        productionFiles,
        fallbackProductionSource,
      )
      const classification = classifyToken(
        key,
        prodCheck.hasEvidence,
        nonAiTestSources,
        [key],
        (clean) => tokenAppears(clean, 'MOVE_FLING') || tokenAppears(clean, 'EFFECT_FLING'),
      )
      const allow = allowlistEntryFor(key, allowlist)
      const knownPartial = KNOWN_PARTIAL_PORTS.find((p) => p.key === key)

      units.push({
        kind: 'fling',
        key,
        unit: key,
        effect: 'VARIOUS_TRY_FLING',
        site: 'VARIOUS_TRY_FLING',
        file: `${UPSTREAM_SRC}/${FLING_FILE}`,
        citation: allow?.cite ?? `${UPSTREAM_SRC}/${FLING_FILE}:${fling.line}`,
        status: allow ? 'allowlisted' : knownPartial ? 'unported' : classification.status,
        registeredUntested: allow || knownPartial ? false : classification.registeredUntested,
        testFile: classification.testFile,
        itemIds: [fling.itemId],
        unmappedSite: prodCheck.unmappedSite,
        partialReason: knownPartial?.whatDiffers,
      })
    }

    const powerFling = [
      { itemId: 'ITEM_IRON_BALL', line: 6807 },
      { itemId: 'ITEM_BIG_NUGGET', line: 6808 },
    ]
    for (const pf of powerFling) {
      const key = pf.itemId
      const prodCheck = checkProductionEvidenceForSite(
        'CalcMoveBasePower',
        key,
        productionFiles,
        fallbackProductionSource,
        'applyPreModifierBasePower',
      )
      const classification = classifyToken(
        key,
        prodCheck.hasEvidence,
        nonAiTestSources,
        [key],
        (clean) => tokenAppears(clean, 'MOVE_FLING') || tokenAppears(clean, 'EFFECT_FLING'),
      )
      const allow = allowlistEntryFor(key, allowlist)
      const knownPartial = KNOWN_PARTIAL_PORTS.find((p) => p.key === key)

      units.push({
        kind: 'fling',
        key,
        unit: key,
        effect: 'VARIOUS_TRY_FLING',
        site: 'CalcMoveBasePower',
        file: `${UPSTREAM_SRC}/battle_util.c`,
        citation: allow?.cite ?? `${UPSTREAM_SRC}/battle_util.c:${pf.line}`,
        status: allow ? 'allowlisted' : knownPartial ? 'unported' : classification.status,
        registeredUntested: allow || knownPartial ? false : classification.registeredUntested,
        testFile: classification.testFile,
        itemIds: [pf.itemId],
        unmappedSite: prodCheck.unmappedSite,
        partialReason: knownPartial?.whatDiffers,
      })
    }

    const canFlingKey = 'CanFling'
    const canFlingProdCheck = checkProductionEvidenceForSite(
      'CanFling',
      canFlingKey,
      productionFiles,
      fallbackProductionSource,
    )
    const canFlingClassification = classifyToken(
      canFlingKey,
      canFlingProdCheck.hasEvidence,
      nonAiTestSources,
      [],
      (clean) => tokenAppears(clean, 'MOVE_FLING') || tokenAppears(clean, 'EFFECT_FLING'),
    )
    const canFlingAllow = allowlistEntryFor(canFlingKey, allowlist)
    const canFlingPartial = KNOWN_PARTIAL_PORTS.find((p) => p.key === canFlingKey)

    units.push({
      kind: 'fling',
      key: canFlingKey,
      unit: canFlingKey,
      effect: 'VARIOUS_TRY_FLING',
      site: 'CanFling',
      file: `${UPSTREAM_SRC}/battle_util.c`,
      citation: canFlingAllow?.cite ?? `${UPSTREAM_SRC}/battle_util.c:8414`,
      status: canFlingAllow ? 'allowlisted' : canFlingPartial ? 'unported' : canFlingClassification.status,
      registeredUntested: canFlingAllow || canFlingPartial ? false : canFlingClassification.registeredUntested,
      testFile: canFlingClassification.testFile,
      itemIds: [],
      unmappedSite: canFlingProdCheck.unmappedSite,
      partialReason: canFlingPartial?.whatDiffers,
    })
  }

  const megaRows = options.megaRows ?? loadMegaRows()
  const megaStones = items
    .filter((item) => item.resolvedHoldEffect === 'HOLD_EFFECT_MEGA_STONE')
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))

  const megaStoneProdCheck = checkProductionEvidenceForSite(
    'GetMegaEvolutionSpecies',
    'getMegaEvolutionSpecies',
    productionFiles,
    fallbackProductionSource,
  )

  for (const item of megaStones) {
    const key = item.id
    const rows = megaRows.get(key) ?? []
    const hasRows = rows.length > 0
    const allow = allowlistEntryFor(key, allowlist)
    const knownPartial = KNOWN_PARTIAL_PORTS.find((p) => p.key === key)

    const testFile = findMegaStoneTestFile(hasRows, nonAiTestSources)
    const hasProd = hasRows && megaStoneProdCheck.hasEvidence

    let status: ItemUnitStatus
    let registeredUntested = false

    if (allow) {
      status = 'allowlisted'
    } else if (knownPartial) {
      status = 'unported'
    } else if (hasProd && testFile) {
      status = 'ported'
    } else if (hasProd && !testFile) {
      status = 'unported'
      registeredUntested = true
    } else {
      status = 'unported'
    }

    units.push({
      kind: 'mega-stone',
      key,
      unit: key,
      effect: 'HOLD_EFFECT_MEGA_STONE',
      site: 'GetMegaEvolutionSpecies',
      file: `${UPSTREAM_SRC}/battle_util.c`,
      citation: allow?.cite ?? `${UPSTREAM_SRC}/battle_util.c:8092-8100`,
      status,
      registeredUntested,
      testFile: allow ? null : testFile,
      itemIds: [item.id],
      unmappedSite: megaStoneProdCheck.unmappedSite,
      partialReason: knownPartial?.whatDiffers,
    })
  }

  const summaries: ItemUnitKindSummary[] = UNIT_KIND_ORDER.map((kind) => {
    const subset = units.filter((unit) => unit.kind === kind)
    return {
      kind,
      defined: subset.length,
      ported: subset.filter((unit) => unit.status === 'ported').length,
      registeredUntested: subset.filter((unit) => unit.status === 'unported' && unit.registeredUntested).length,
      unported: subset.filter((unit) => unit.status === 'unported').length,
      unclassified: subset.filter((unit) => unit.status === 'unclassified').length,
      allowlisted: subset.filter((unit) => unit.status === 'allowlisted').length,
    }
  })

  const unportedGroups = new Map<string, UnportedTriggerKind>()
  for (const unit of units) {
    if (unit.status !== 'unported') continue
    const groupKey = `${unit.kind}\u0000${unit.site}`
    const existing = unportedGroups.get(groupKey)
    if (existing) existing.unported += 1
    else unportedGroups.set(groupKey, { kind: unit.kind, triggerKind: unit.site, unported: 1 })
  }
  const unportedByTriggerKind = [...unportedGroups.values()].sort((a, b) => {
    const kindDiff = UNIT_KIND_ORDER.indexOf(a.kind) - UNIT_KIND_ORDER.indexOf(b.kind)
    if (kindDiff !== 0) return kindDiff
    return a.triggerKind < b.triggerKind ? -1 : a.triggerKind > b.triggerKind ? 1 : 0
  })

  const total = (key: 'defined' | 'ported' | 'registeredUntested' | 'unported' | 'unclassified' | 'allowlisted') =>
    summaries.reduce((sum, summary) => sum + summary[key], 0)

  return {
    units,
    summaries,
    totalDefined: total('defined'),
    totalPorted: total('ported'),
    totalUnported: total('unported'),
    totalRegisteredUntested: total('registeredUntested'),
    totalUnclassified: total('unclassified'),
    totalAllowlisted: total('allowlisted'),
    unportedByTriggerKind,
    itemCount: items.length,
    distinctHoldEffectCount: effects.size,
  }
}

// ---------------------------------------------------------------------------
// Doc generation
// ---------------------------------------------------------------------------

function statusLabel(unit: ItemUnit): string {
  if (unit.partialReason) return `unported (partial: ${unit.partialReason})`
  let base: string = unit.status
  if (unit.status === 'unported' && unit.registeredUntested) {
    base = 'unported (registered, untested)'
  }
  if (unit.unmappedSite) {
    return `${base} (site-unmapped)`
  }
  return base
}

function formatItemList(itemIds: string[], names: Map<string, string>): string {
  const labels = itemIds.map((id) => names.get(id) ?? id)
  if (labels.length <= 5) return labels.join(', ')
  return `${labels.slice(0, 5).join(', ')} +${labels.length - 5}`
}

export function generateItemInventoryDoc(
  result: ItemInventoryResult,
  items: ItemRecord[],
  sourcesLockPath: string = SOURCES_LOCK_PATH,
): string {
  const sourcesLock = JSON.parse(readFileSync(sourcesLockPath, 'utf-8')) as {
    game_version?: string
    sources?: Record<string, { sha?: string }>
  }
  const elitereduxSourceSha = sourcesLock.sources?.['eliteredux-source']?.sha
  const erConfigSha = sourcesLock.sources?.['er-config']?.sha
  const gameVersion = sourcesLock.game_version
  if (!elitereduxSourceSha || !erConfigSha || !gameVersion) {
    throw new Error(`sources.lock.json at ${sourcesLockPath} is missing required fields`)
  }
  const names = new Map(items.map((item) => [item.id, item.name]))

  const lines: string[] = []
  lines.push('# Held-Item Completeness Inventory')
  lines.push('')
  lines.push(
    'Static inventory of every held-item unit for `data/v2.65beta/items.json` against the battle simulator and damage engine.',
  )
  lines.push('')
  lines.push(`- **Source Commit (eliteredux-source)**: \`${elitereduxSourceSha}\` (game version \`${gameVersion}\`)`)
  lines.push(`- **Source Commit (er-config)**: \`${erConfigSha}\``)
  lines.push(
    '- **Regeneration Command**: `SIM_INVENTORY_WRITE=1 npm --prefix web test -- --run src/engine/sim/driver/itemInventory.test.ts`',
  )
  lines.push('')

  lines.push('## Unit Kinds and Classification Rules')
  lines.push('')
  lines.push(
    'A unit is **ported** only when its token appears in production source in the mapped function/file that ports that C site',
  )
  lines.push(
    'and in an engine test file outside `sim/ai/` (and `sim/driver/`). Production evidence excludes `sim/ai/` for non-AI units.',
  )
  lines.push(
    'Comments and note-only gap blocks (`SWITCH_IN_HOLD_EFFECTS`, `ITEMS_1_2_HOLD_EFFECTS`, `TARGET_ITEM_EFFECTS`, etc.)',
  )
  lines.push(
    'are stripped before scanning. Skipped tests (`it.skip`, `describe.skip`, `test.skip`, `it.todo`) and test title strings',
  )
  lines.push(
    'are removed so names alone do not count as test evidence. Tests that reference any item id carrying the effect also qualify.',
  )
  lines.push(
    '`registered, untested` means production handles the unit but no qualifying test names it; it is counted as unported.',
  )
  lines.push(
    'Sites without an explicit mapping fall back to any non-AI production file and are flagged in the doc as `site-unmapped`.',
  )
  lines.push(
    'Preprocessor `#ifdef` blocks for enum symbols (compiled out) are skipped. Allowlisted units require an exact pinned C `file:line`.',
  )
  lines.push('')
  lines.push(
    '1. **hold-trigger**: one unit per (resolved hold effect, C trigger site) in `battle_util.c`,',
  )
  lines.push(
    '   `battle_script_commands.c`, `battle_main.c`, `pokemon.c`, `abilities.cc`,',
  )
  lines.push(
    '   `script_conditions.cc`, and per `jumpifholdeffect` / `jumpifnoholdeffect` line in the battle',
  )
  lines.push(
    '   script `data/battle_scripts_1.s` (site = enclosing script label, e.g. `BattleScript_HangedOnMsg`),',
  )
  lines.push(
    '   plus one synthetic site per C trigger that does not name a `HOLD_EFFECT_*` token:',
  )
  lines.push(
    '   `EatTargetBerry` (`battle_script_commands.c:4595`), `BattleScript_MoveEffectBugBite`',
  )
  lines.push(
    '   (`battle_scripts_1.s:1006`) and `EFFECT_CHANGE_TYPE_ON_ITEM` (`battle_main.c:5036`, `:5137`).',
  )
  lines.push(
    '   Enigma Berry (`ITEM_ENIGMA_BERRY`) also contributes one synthetic unit per battle-path C read: the item',
  )
  lines.push(
    '   resolves to `HOLD_EFFECT_NONE` in this build (`FREE_ENIGMA_BERRY`, `include/global.h:96`;',
  )
  lines.push(
    '   `battle_main.c:721-735` zeroes the runtime data), so the token is the item id, not a',
  )
  lines.push(
    '   `HOLD_EFFECT_*` name. The battle sites are `battle_util.c:6533`, `:6548`, `:8255`, `:504`,',
  )
  lines.push(
    '   `battle_main.c:3546`, `battle_script_commands.c:3465`, `:3497` and the AI trainer-item read',
  )
  lines.push(
    '   `battle_ai_switch_items.c:1127`; the seven `pokemon.c` reads are non-battle and allowlisted.',
  )
  lines.push(
    '   UI, field and item-name-text reads of the item id (party menu, item menu, berry blender,',
  )
  lines.push('   battle_message.c) are excluded: they never resolve a hold effect.')
  lines.push(
    '   `twoturnmoveacceleratecheck` lines in the battle script are the Power Herb trigger.',
  )
  lines.push(
    '   `BattleScript_EffectGeomancy` replaces its script-scan hit (same key) so its test',
  )
  lines.push('   evidence must drive Geomancy with a Power Herb holder, not just name Power Herb.')
  lines.push(
    '   The site is the enclosing',
  )
  lines.push(
    '   `ITEMEFFECT_*` case inside `ItemBattleEffects` (with numeric `case 1:` mapped to `ENDTURN_ITEMS1/2`),',
  )
  lines.push(
    '   top-level `constexpr Ability Impl<ABILITY_X> =` declaration in `abilities.cc`, or the nearest enclosing function/macro elsewhere.',
  )
  lines.push('   The token is the `HOLD_EFFECT_*` name. Several hits of one effect in one site collapse to one unit.')
  lines.push(
    '2. **ai-trigger**: the same rule for `battle_ai_util.c`, `battle_ai_main.c`,',
  )
  lines.push(
    '   `battle_controller_opponent.c`, `battle_ai_switch_items.c` and `battle_ai_ability.c`; production evidence must come',
  )
  lines.push('   from a source file under `web/src/engine/sim/ai/`.')
  lines.push(
    '3. **item-data**: one unit per item whose hold effect has no hold-trigger unit. The token is the item id.',
  )
  lines.push(
    '4. **natural-gift**: one unit per Natural Gift handling site (`CalcMoveBasePower`, `GetMoveType`, `SetMoveEffect`,',
  )
  lines.push(
    '   `EffectNaturalGift`, `GetMovePriority`), citing the upstream read sites.',
  )
  lines.push(
    '5. **fling**: one unit per item read by `VARIOUS_TRY_FLING`, plus power units (`ITEM_IRON_BALL`, `ITEM_BIG_NUGGET`)',
  )
  lines.push(
    '   and `CanFling`. Each requires a qualifying test that exercises Fling.',
  )
  lines.push(
    '6. **mega-stone**: one unit per item whose resolved hold effect is `HOLD_EFFECT_MEGA_STONE`. Requires production `GetMegaEvolutionSpecies` handling and sweep test evidence.',
  )
  lines.push('')
  lines.push(
    'Berry trigger conditions are represented by their `hold-trigger` units; this inventory does not create a second',
  )
  lines.push('unit kind for them.')
  lines.push('')

  lines.push('## Summary')
  lines.push('')
  lines.push('| Unit kind | Defined | Ported | Registered, untested | Unported | Unclassified | Allowlisted |')
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: |')
  for (const summary of result.summaries) {
    lines.push(
      `| \`${summary.kind}\` | ${summary.defined} | ${summary.ported} | ${summary.registeredUntested} | ${summary.unported} | ${summary.unclassified} | ${summary.allowlisted} |`,
    )
  }
  lines.push(
    `| **total** | **${result.totalDefined}** | **${result.totalPorted}** | **${result.totalRegisteredUntested}** | **${result.totalUnported}** | **${result.totalUnclassified}** | **${result.totalAllowlisted}** |`,
  )
  lines.push('')
  lines.push(
    `Items in \`data/v2.65beta/items.json\`: ${result.itemCount}; distinct non-\`HOLD_EFFECT_NONE\` resolved hold effects: ${result.distinctHoldEffectCount}.`,
  )
  lines.push('')

  if (KNOWN_PARTIAL_PORTS.length > 0) {
    lines.push('## Known Partial Ports')
    lines.push('')
    lines.push('Units whose production handling diverges from the pinned C in ways confirmed by manual audit.')
    lines.push('They are kept out of the ported count (status `unported` with a partial reason).')
    lines.push('')
    lines.push('| Unit key | What differs | C citation |')
    lines.push('| --- | --- | --- |')
    for (const partial of KNOWN_PARTIAL_PORTS) {
      lines.push(`| \`${partial.key}\` | ${partial.whatDiffers} | \`${partial.cite}\` |`)
    }
    lines.push('')
  }

  lines.push('## Known limitations')
  lines.push('')
  lines.push('Test evidence is per effect token or item id, not per site.')
  lines.push('')

  lines.push('## Unported Units by Trigger Kind')
  lines.push('')
  if (result.unportedByTriggerKind.length === 0) {
    lines.push('None.')
  } else {
    lines.push('| Unit kind | Trigger kind | Unported |')
    lines.push('| --- | --- | ---: |')
    for (const group of result.unportedByTriggerKind) {
      lines.push(`| \`${group.kind}\` | \`${group.triggerKind}\` | ${group.unported} |`)
    }
  }
  lines.push('')

  const pushSection = (kind: ItemUnitKind, title: string): void => {
    lines.push(`## ${title}`)
    lines.push('')
    lines.push(
      'One line per unit, sorted by unit key. `Items` lists the first five item names sharing the hold effect',
    )
    lines.push('(then `+N`); item-keyed units list their own item.')
    lines.push('')
    const subset = result.units.filter((unit) => unit.kind === kind).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    if (subset.length === 0) {
      lines.push('None.')
      lines.push('')
      return
    }
    lines.push('| Unit key | Items | C citation | Status | Test file |')
    lines.push('| --- | --- | --- | --- | --- |')
    for (const unit of subset) {
      const citation = `\`${unit.citation}\``
      const testFile = unit.testFile ? `\`${unit.testFile}\`` : 'none'
      lines.push(
        `| \`${unit.key}\` | ${formatItemList(unit.itemIds, names)} | ${citation} | ${statusLabel(unit)} | ${testFile} |`,
      )
    }
    lines.push('')
  }

  pushSection('hold-trigger', 'Hold-Trigger Units')
  pushSection('ai-trigger', 'AI-Trigger Units')
  pushSection('item-data', 'Item-Data Units')
  pushSection('natural-gift', 'Natural-Gift Units')
  pushSection('fling', 'Fling Units')
  pushSection('mega-stone', 'Mega-Stone Units')

  return `${lines.join('\n')}\n`
}
