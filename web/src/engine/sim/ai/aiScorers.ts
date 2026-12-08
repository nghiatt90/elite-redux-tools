// AI_TryToFaint (battle_ai_main.c:2165-2213), AI_Risky (:4094-4126), AI_HPAware
// (:4180-4346), plus the battle_ai_util.c helpers all three call: IsTargetingPartner
// (:2288-2291), CanIndexMoveFaintTarget (:1340-1347), CanTargetFaintAi (:955-968),
// GetHealthPercentage (:559), GetMoveDamageResult (:794-850), WhichMoveBetter
// (:768-792), GetRecoilFraction (generated, tools/codegen/src/er/move/
// MoveRecoilGenerator.kt -- see getRecoilFraction's own doc), IsAiFaster
// (:916-952), AI_GetMoveEffectiveness (:878-884) and its own AI_GetEffectiveness
// switch (:886-912). IsStatRaisingEffect (:1564-1603) / IsStatLoweringEffect
// (:1605-1629) are ported inline in aiHPAware since neither is reused elsewhere
// in this batch.
//
// AI_DATA->simulatedDmg[atk][def][*] is a battle-start cache GetAiLogicData
// (battle_ai_main.c:223-268) fills by calling AI_CalcDamage once per
// battler-pair-move. This sim has no such cache (state.ts's own scope note:
// only RNG-sequence-only state is omitted, but a precomputed damage table is
// exactly the kind of derived cache a caller can recompute on demand instead of
// storing) -- every helper below that would have read the cache instead calls
// aiCalcDamage/aiCalcPartyMonDamage directly, for the SAME (moveId, attacker,
// defender) triple GetAiLogicData's own loop would have populated it with. The
// numbers are identical; only the caching is gone.
//
// CanTargetFaintAi (battle_ai_util.c:955-968) indexes
// `AI_DATA->simulatedDmg[battlerDef][battlerAtk][moves[i]]` -- the third
// subscript is a MoveEnum id (1..1031), not the 4-entry slot dimension every
// other reader of that cache uses (`CanIndexMoveFaintTarget` :1341 uses `i`).
// It is a real out-of-bounds read past the `s32 simulatedDmg[4][4][4]` cube
// into the rest of `struct AiLogicData` and then the next heap blocks, and this
// port reproduces it byte for byte rather than "fixing" it, because the AI's
// real decisions depend on the garbage (reproduce C bugs, do not correct them).
//
// Address of the read, in bytes past AI_DATA (po = battlerDef, pt = battlerAtk):
//   off = 44 + 4 * (po*16 + pt*4 + mid)   where mid is the numeric MoveEnum id
// `struct AiLogicData` layout: simulatedDmg s32[4][4][4] at 44..299,
// effectiveness u8[4][4][4] at 300..363, moveLimitations u8[4] at 364..367.
// Measured on the built C engine: 400/400 slot reads and 50/50 return values
// match this model. Regions past the struct follow AllocateBattleResources'
// allocation order (src/battle_util2.c:15-36, aiData -> battleHistory ->
// gLinkBattleSendBuffer):
//   44..299   simulatedDmg cube (s32), the intended slot's cache entry.
//   300..363  effectiveness cube (u8), read as an LE s32 of four bytes.
//   364..367  moveLimitations[4] (u8), read as an LE s32 of four bytes.
//   368..383  BattleHistory allocator header (magic, payload size, prev, next).
//   384..459  BattleHistory payload (76 bytes, LE; see battleHistoryBytes).
//   460..475  gLinkBattleSendBuffer allocator header (magic, size, prev, next).
//   476..     link buffer payload (AllocZeroed, all zero).
// The header words 0xA3A30001 (magic), 76 (BattleHistory payload size), 4096
// (link buffer size) and the prev/next pointers are build-specific: a rebuild
// that reorders AllocateBattleResources could move them, so they are hardcoded
// with this measurement basis rather than derived.

import { idiv } from '../../fixed'
import type { MoveBehaviorEntry } from '../../basePower'
// GetRecoilFraction (MoveRecoilGenerator.kt:10-20) reads gBattleMoves[].effect, which the
// codegen sets to CUSTOM_BEHAVIORS[move.customBehavior] when the move carries one
// (BattleMovesGenerator.kt:44). The sim's exported getRecoilFraction has exactly that
// shape -- customBehavior first, then moveBehaviors[effect] -- so the AI reuses it
// rather than keeping a second, effect-only copy; aiCheckBadMove.ts's own
// :2151-2158 recoil tail imports it from here as before (no cycle: moveEnd imports only
// ./ai/aiAbilityHelpers, which imports aiCalcDamage, never the scorers).
import { getRecoilFraction } from '../moveEnd'
export { getRecoilFraction }
import type { BattleState } from '../state'
import { getWhoStrikesFirst } from '../turnOrder'
import { WEATHER_STRONG_WINDS, hasFlag } from '../constants'
import { weatherHasEffect } from '../fieldEndTurn'
import { moveEnumId } from '../moveEnumIds'
import { defAbility, selfAbility } from './aiAbilityHelpers'
import { aiCalcDamage, aiGetTypeEffectiveness as aiGetTypeEffectivenessRaw, aiHoldEffectIs, aiMovePriority, isBattlerAIControlled, withAiMasking, type AiDamageDeps } from './aiCalcDamage'
import { computeMoveLimitations } from './aiMoveLimitations'

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

/** IsTargetingPartner, battle_ai_util.c:2288-2291 -- same-side battlers. Always
 * FALSE in this sim's singles battles (battlersCount 2, ids 0/1 on opposite
 * sides), ported in full anyway because AI_HPAware's own partner branch reads
 * it as its FIRST condition and staying general is cheaper than special-casing
 * singles at every call site. */
export function isTargetingPartner(battlerAtk: number, battlerDef: number): boolean {
  return (battlerAtk & 1) === (battlerDef & 1)
}

/** GetHealthPercentage, battle_ai_util.c:559. */
export function getHealthPercentage(state: BattleState, battlerId: number): number {
  const mon = state.battlers[battlerId]?.mon
  if (!mon || mon.maxHp === 0) return 0
  return idiv(100 * mon.hp, mon.maxHp)
}

/** AI_GetEffectiveness, battle_ai_util.c:886-912 -- maps a UQ_4_12 multiplier to
 * the AI_EFFECTIVENESS_x* enum (constants/battle_ai.h:18-25). `default` (any
 * multiplier not one of the six named ones, e.g. a 3x/1.5x ability-modified
 * value) reads as AI_EFFECTIVENESS_x1, matching the C's own fallthrough. */
function aiGetEffectivenessEnum(multiplier: number): number {
  switch (multiplier) {
    case 0:
      return 0 // AI_EFFECTIVENESS_x0
    case 256: // UQ_4_12(0.25) -- UQ_ONE(1024) * 0.25
      return 2 // AI_EFFECTIVENESS_x0_25
    case 512: // UQ_4_12(0.5)
      return 3 // AI_EFFECTIVENESS_x0_5
    case 1024: // UQ_4_12(1.0)
      return 4 // AI_EFFECTIVENESS_x1
    case 2048: // UQ_4_12(2.0)
      return 5 // AI_EFFECTIVENESS_x2
    case 4096: // UQ_4_12(4.0)
      return 6 // AI_EFFECTIVENESS_x4
    default:
      return 4 // AI_EFFECTIVENESS_x1
  }
}

/** AI_GetMoveEffectiveness, battle_ai_util.c:878-884. Status moves (SPLIT_STATUS)
 * are always AI_EFFECTIVENESS_x1 without ever resolving a type multiplier --
 * ported as its own early return, not as "multiply by 1", to match the C not
 * calling AI_GetTypeEffectiveness at all in that case. */
export function aiGetMoveEffectiveness(state: BattleState, moveId: string, battlerAtk: number, battlerDef: number, deps: AiDamageDeps): { effectiveness: number; unmodelled: string[] } {
  const move = deps.moveData(moveId)
  if (move?.split === 'STATUS') return { effectiveness: 4, unmodelled: [] }
  const built = aiGetTypeEffectivenessRaw(state, moveId, battlerAtk, battlerDef, deps)
  return { effectiveness: aiGetEffectivenessEnum(built.effectiveness), unmodelled: built.unmodelled }
}

/** CanIndexMoveFaintTarget, battle_ai_util.c:1340-1347. `numHits` multiplies the
 * looked-up damage before comparing -- ported even though every caller in this
 * batch passes 0 (multi-hit-aware callers are a later batch), so a future
 * caller does not have to relearn this parameter exists. */
export function canIndexMoveFaintTarget(state: BattleState, battlerAtk: number, battlerDef: number, moveId: string, numHits: number, deps: AiDamageDeps): { faints: boolean; unmodelled: string[] } {
  const target = state.battlers[battlerDef]?.mon
  if (!target) return { faints: false, unmodelled: [] }
  const { dmg, unmodelled } = aiCalcDamage(state, moveId, battlerAtk, battlerDef, deps)
  const totalDmg = numHits ? dmg * numHits : dmg
  return { faints: target.hp <= totalDmg, unmodelled }
}

/** The `s32` at byte `offset` of `bytes`, little-endian (`| 0` for the sign). */
function s32le(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) | 0
}

/** A numeric MoveEnum id for the OOB model, or 0 for a test-only synthetic name
 * `moveEnumId` would reject. The C's arrays are u16 enum ids, so a name with no
 * enum value has no address to read -- the old aiCalcDamage path also treated an
 * unknown move as unavailable (0 damage), so 0/skip is the same outcome. */
function numericMoveId(moveId: string | null | undefined): number {
  try {
    return moveEnumId(moveId)
  } catch {
    return 0
  }
}

/** The 76-byte `struct BattleHistory` payload as it sits in memory
 * (state.ts's BattleHistoryState doc has the C layout). `usedMoves` /
 * `moveHistory` hold numeric MoveEnum ids, `trainerItems` is dead-zero because
 * the Kotlin codegen emits no `.items`, and short/unset rows pack as 0. */
function battleHistoryBytes(state: BattleState): Uint8Array {
  const h = state.battleHistory
  const bytes = new Uint8Array(76)
  const putU16 = (offset: number, id: number): void => {
    bytes[offset] = id & 0xff
    bytes[offset + 1] = (id >> 8) & 0xff
  }
  for (let b = 0; b < 4; b++) bytes[b] = (h.itemEffects[b] ?? 0) & 0xff // itemEffects[4] u8 @0
  for (let b = 0; b < 4; b++) {
    for (let slot = 0; slot < 4; slot++) putU16(4 + 2 * (b * 4 + slot), numericMoveId(h.usedMoves[b]?.[slot])) // usedMoves[4][4] u16 @4
  }
  for (let b = 0; b < 4; b++) {
    for (let slot = 0; slot < 3; slot++) putU16(36 + 2 * (b * 3 + slot), numericMoveId(h.moveHistory[b]?.[slot])) // moveHistory[4][3] u16 @36
  }
  for (let b = 0; b < 4; b++) bytes[60 + b] = (h.moveHistoryIndex[b] ?? 0) & 0xff // moveHistoryIndex[4] u8 @60
  // trainerItems[4] u16 @64 are all zero (no items emitted); itemsNo u8 @72.
  bytes[72] = h.itemsNo & 0xff
  return bytes
}

/** `AI_DATA->simulatedDmg[d][a][m]`, i.e. the intended (non-buggy) slot read.
 * GetAiLogicData (battle_ai_main.c:239-267) fills this cube only for a living
 * AI-controlled attacker, skips `a === d` (it does NOT skip a fainted
 * battlerDef), and skips a slot whose move is MOVE_NONE/0xFFFF or limited;
 * every other entry stays 0 from the memset. */
function simulatedDmgValue(state: BattleState, d: number, a: number, m: number, deps: AiDamageDeps, unmodelled: string[]): number {
  if (!isBattlerAIControlled(d)) return 0
  const owner = state.battlers[d]
  const target = state.battlers[a]
  if (!owner || owner.mon.hp === 0 || a === d || !target) return 0
  const moveId = owner.mon.moves[m]
  const mid = numericMoveId(moveId)
  if (moveId === null || mid === 0 || mid === 0xffff) return 0
  const lim = computeMoveLimitations(state, d, deps)
  unmodelled.push(...lim.unmodelled)
  if (lim.mask & (1 << m)) return 0
  const result = aiCalcDamage(state, moveId, d, a, deps)
  unmodelled.push(...result.unmodelled)
  return result.dmg
}

/** `AI_DATA->effectiveness` flat byte `k` (k = d*16 + a*4 + m; k >= 64 is past
 * the 64-byte cube). Same fill rules as simulatedDmgValue; GetAiLogicData
 * (:260) calls AI_CalcDamage, whose effectiveness out-parameter
 * (battle_ai_util.c:756,762) runs CalcTypeEffectivenessMultiplier +
 * AI_GetEffectiveness for every move including status moves (no SPLIT_STATUS
 * early return). */
function effectivenessByte(state: BattleState, k: number, deps: AiDamageDeps, unmodelled: string[]): number {
  if (k >= 64) return 0
  const d = k >> 4
  const a = (k >> 2) & 3
  const m = k & 3
  if (!isBattlerAIControlled(d)) return 0
  const owner = state.battlers[d]
  const target = state.battlers[a]
  if (!owner || owner.mon.hp === 0 || a === d || !target) return 0
  const moveId = owner.mon.moves[m]
  const mid = numericMoveId(moveId)
  if (moveId === null || mid === 0 || mid === 0xffff) return 0
  const lim = computeMoveLimitations(state, d, deps)
  unmodelled.push(...lim.unmodelled)
  if (lim.mask & (1 << m)) return 0
  const result = aiGetTypeEffectivenessRaw(state, moveId, d, a, deps)
  unmodelled.push(...result.unmodelled)
  return aiGetEffectivenessEnum(result.effectiveness)
}

/** `AI_DATA->moveLimitations` byte k: only live battlers are filled
 * (computeMoveLimitations already returns 0 for dead/absent), and bytes past
 * the u8[4] are 0. */
function limitationByte(state: BattleState, k: number, deps: AiDamageDeps, unmodelled: string[]): number {
  if (k >= 4) return 0
  const result = computeMoveLimitations(state, k, deps)
  unmodelled.push(...result.unmodelled)
  return result.mask & 0xff
}

/** The little-endian `s32` the C reads at `off` bytes past AI_DATA. The
 * address formula and every region/header constant are documented in this
 * module's header; `po`/`pt` are the C's own first/second parameters. */
function oobValue(state: BattleState, po: number, pt: number, mid: number, deps: AiDamageDeps, unmodelled: string[]): number {
  const off = 44 + 4 * (po * 16 + pt * 4 + mid)
  if (off < 44 + 256) {
    const idx = (off - 44) / 4
    return simulatedDmgValue(state, idx >> 4, (idx >> 2) & 3, idx & 3, deps, unmodelled)
  }
  if (off < 300 + 64) {
    let v = 0
    for (let j = 0; j < 4; j++) v |= (effectivenessByte(state, off - 300 + j, deps, unmodelled) & 0xff) << (8 * j)
    return v | 0
  }
  if (off < 368) {
    let v = 0
    for (let j = 0; j < 4; j++) v |= (limitationByte(state, off - 364 + j, deps, unmodelled) & 0xff) << (8 * j)
    return v | 0
  }
  // Allocator header magic 0xA3A30001 as an s32 (measured: the word before both
  // the BattleHistory and link-send-buffer payloads).
  if (off === 368 || off === 460) return -1549598719
  if (off === 372) return 76 // BattleHistory header: payload size
  if (off === 376) return 33560304 // BattleHistory header prev   0x020016f0
  if (off === 380) return 33560780 // BattleHistory header next   0x020018cc
  if (off === 464) return 4096 // link send buffer header size
  if (off === 468) return 33560688 // link send buffer header prev   0x02001870
  if (off === 472) return 33564892 // link send buffer header next   0x020028dc
  if (off >= 384 && off < 460) return s32le(battleHistoryBytes(state), off - 384)
  return 0 // off >= 476: the zeroed link buffer payload
}

/** CanTargetFaintAi, battle_ai_util.c:955-968 -- an exact model of the C's
 * out-of-bounds `simulatedDmg[battlerDef][battlerAtk][moves[i]]` read; see this
 * module's header for the address formula and the region table.
 *
 * `battlerDef` is the C's first parameter (the move owner in the cache) and
 * `battlerAtk` the second (the battler whose HP is compared), kept in the C's
 * own order and names so a reader can match the source. `unusable` is
 * `computeMoveLimitations(battlerDef)` and is now read exactly as the C does:
 * bit i of the mask skips slot i.
 *
 * `GetMovesArray` (:1349-1357) returns `gBattleMons[battler].moves` because
 * every trainer carries AI_FLAG_CHECK_FOE (`IsBattlerAIControlled(battler) ||
 * IsBattlerAIControlled(BATTLE_PARTNER(battler)) || (aiFlags &
 * AI_FLAG_CHECK_FOE)`), so the real moveset is used unconditionally and the
 * `usedMoves` branch is dead on this build.
 */
export function canTargetFaintAi(state: BattleState, battlerDef: number, battlerAtk: number, deps: AiDamageDeps): { canFaint: boolean; unmodelled: string[] } {
  const owner = state.battlers[battlerDef]
  const target = state.battlers[battlerAtk]
  if (!owner || !target) return { canFaint: false, unmodelled: [] }
  const unmodelled: string[] = []
  const hp = target.mon.hp
  const lim = computeMoveLimitations(state, battlerDef, deps)
  unmodelled.push(...lim.unmodelled)
  for (let i = 0; i < 4; i++) {
    const moveId = owner.mon.moves[i]
    const mid = numericMoveId(moveId)
    if (mid === 0 || mid === 0xffff || (lim.mask & (1 << i))) continue
    if (oobValue(state, battlerDef, battlerAtk, mid, deps, unmodelled) >= hp) return { canFaint: true, unmodelled }
  }
  return { canFaint: false, unmodelled }
}

/** IS_MOVE_PHYSICAL, include/battle.h:745. */
function isMovePhysical(moveId: string, deps: AiDamageDeps): boolean {
  return deps.moveData(moveId)?.split === 'PHYSICAL'
}

/**
 * WhichMoveBetter, battle_ai_util.c:768-792. Returns 1 ("move2 is better"), 0
 * ("move1 is better") or 2 ("no preference").
 *
 * The ability/item checks (Rocky Helmet/Iron Barbs/Rough Skin/Double Iron
 * Barbs on the target, Rock Head/Steel Barrel on the AI's own battler) are
 * NARROWED to abilities only -- the C's own condition also ORs in
 * `BATTLE_HISTORY->itemEffects[gBattlerTarget] == HOLD_EFFECT_ROCKY_HELMET`
 * (the AI's OBSERVED knowledge that the target holds Rocky Helmet), but
 * `BattleHistoryState.itemEffects` is a numeric REAL hold-effect id
 * (`0` = "not yet seen"), not the `holdEffects[]` param -- `holdEffectIds` now
 * gives the id table, but nothing wires an observed-item writer to it yet, so
 * the item half stays unported. Dropping the item half is the conservative
 * direction: Rocky Helmet is rare and "not yet observed" (0) is by far the
 * common case even in the C. The ability half goes through `defAbility`
 * (`BATTLER_HAS_ABILITY`, checkMoldBreaker TRUE: Mold Breaker, Gastro Acid and
 * Neutralizing Gas suppression, with the Ability Shield exemption) for the
 * target, and `selfAbility` (checkMoldBreaker FALSE) for the AI's own battler.
 */
function whichMoveBetter(state: BattleState, battlerAtk: number, battlerDef: number, move1: string, move2: string, deps: AiDamageDeps): { result: 0 | 1 | 2; unmodelled: string[] } {
  const unmodelled: string[] = []
  const targetBattler = state.battlers[battlerDef]
  const attackerBattler = state.battlers[battlerAtk]
  const targetHasHurtBackAbility =
    !!targetBattler &&
    (defAbility(state, deps, targetBattler, 'ABILITY_IRON_BARBS', deps.grounding.attackerHasMoldBreaker) ||
      defAbility(state, deps, targetBattler, 'ABILITY_ROUGH_SKIN', deps.grounding.attackerHasMoldBreaker) ||
      defAbility(state, deps, targetBattler, 'ABILITY_DOUBLE_IRON_BARBS', deps.grounding.attackerHasMoldBreaker))
  // `AI_GetHoldEffect(gBattlerTarget) != HOLD_EFFECT_PROTECTIVE_PADS` (:770) reads the item PARAM, see `aiHoldEffectParam`.
  if (targetBattler && !aiHoldEffectIs(targetBattler, 'HOLD_EFFECT_PROTECTIVE_PADS', deps) && targetHasHurtBackAbility) {
    const move1Physical = isMovePhysical(move1, deps)
    const move2Physical = isMovePhysical(move2, deps)
    if (move1Physical && !move2Physical) return { result: 1, unmodelled }
    if (move2Physical && !move1Physical) return { result: 0, unmodelled }
  }

  const attackerBlocksRecoil = !!attackerBattler && (selfAbility(state, deps, attackerBattler, 'ABILITY_ROCK_HEAD') || selfAbility(state, deps, attackerBattler, 'ABILITY_STEEL_BARREL'))
  if (!attackerBlocksRecoil) {
    const move1Data = deps.moveData(move1)
    const move2Data = deps.moveData(move2)
    // MoveData.customBehavior is `unknown` in calculate.ts's interface; the sim's
    // getRecoilFraction takes the MoveBehaviorEntry shape the snapshot actually holds.
    const move1Recoil = getRecoilFraction(move1Data?.effect ?? null, deps.moveBehaviors, move1Data?.customBehavior as MoveBehaviorEntry | null | undefined)
    const move2Recoil = getRecoilFraction(move2Data?.effect ?? null, deps.moveBehaviors, move2Data?.customBehavior as MoveBehaviorEntry | null | undefined)
    if (move1Recoil && !move2Recoil && move2Data?.effect !== 'EFFECT_RECHARGE') return { result: 1, unmodelled }
    if (move2Recoil && !move1Recoil && move1Data?.effect !== 'EFFECT_RECHARGE') return { result: 0, unmodelled }
  }

  const effect1 = deps.moveData(move1)?.effect ?? null
  const effect2 = deps.moveData(move2)?.effect ?? null
  if (effect1 === 'EFFECT_RECHARGE' && effect2 !== 'EFFECT_RECHARGE') return { result: 1, unmodelled }
  if (effect2 === 'EFFECT_RECHARGE' && effect1 !== 'EFFECT_RECHARGE') return { result: 0, unmodelled }
  // `gBattleMoves[move].effect == 0` -- effect 0 is EFFECT_HIT
  // (er-config MoveBehavior.proto:19). moves.json usually omits it (null), but
  // a few moves (Dragon Dash, Godspeed, Molten Strike) spell it out.
  const hasEffect1 = !!effect1 && effect1 !== 'EFFECT_HIT'
  const hasEffect2 = !!effect2 && effect2 !== 'EFFECT_HIT'
  if (!hasEffect1 && hasEffect2) return { result: 1, unmodelled }
  if (!hasEffect2 && hasEffect1) return { result: 0, unmodelled }

  return { result: 2, unmodelled }
}

/**
 * GetMoveDamageResult, battle_ai_util.c:794-850 -- classifies `move` (at
 * `moveIndex`, the attacker's own slot 0-3) as MOVE_POWER_BEST(1) / GOOD(2) /
 * WEAK(3) among the attacker's OWN four moves. `sDiscouragedPowerfulMoveEffects`
 * (:367-375) is transcribed as a literal set.
 *
 * The `Random() & 1` tie-break inside WhichMoveBetter's caller loop (:827) uses
 * `state.rng`, per the plan's statistical-fidelity decision (not the game's own
 * stream).
 */
const DISCOURAGED_POWERFUL_MOVE_EFFECTS = new Set(['EFFECT_EXPLOSION', 'EFFECT_DREAM_EATER', 'EFFECT_RECHARGE', 'EFFECT_SKULL_BASH', 'EFFECT_FOCUS_PUNCH', 'EFFECT_SUPERPOWER', 'EFFECT_ERUPTION', 'EFFECT_MIND_BLOWN'])

export const MOVE_POWER_OTHER = 0
export const MOVE_POWER_BEST = 1
export const MOVE_POWER_GOOD = 2
export const MOVE_POWER_WEAK = 3

export function getMoveDamageResult(state: BattleState, battlerAtk: number, battlerDef: number, moveId: string, moveIndex: number, deps: AiDamageDeps): { result: number; unmodelled: string[] } {
  const unmodelled: string[] = []
  const attacker = state.battlers[battlerAtk]?.mon
  const defender = state.battlers[battlerDef]?.mon
  if (!attacker || !defender) return { result: MOVE_POWER_WEAK, unmodelled }

  const move = deps.moveData(moveId)
  const moveIsDiscouraged = !!move?.effect && DISCOURAGED_POWERFUL_MOVE_EFFECTS.has(move.effect)
  if (!move?.power || moveIsDiscouraged) return { result: MOVE_POWER_WEAK, unmodelled }

  const moveDmgs: number[] = [0, 0, 0, 0]
  for (let i = 0; i < attacker.moves.length; i++) {
    const checkedMoveId = attacker.moves[i]
    if (!checkedMoveId) continue
    const checkedMove = deps.moveData(checkedMoveId)
    const checkedIsDiscouraged = !!checkedMove?.effect && DISCOURAGED_POWERFUL_MOVE_EFFECTS.has(checkedMove.effect)
    if (!checkedMove?.power || checkedIsDiscouraged) continue
    const { dmg, unmodelled: u } = aiCalcDamage(state, checkedMoveId, battlerAtk, battlerDef, deps)
    unmodelled.push(...u)
    moveDmgs[i] = dmg
  }

  const hpCeiling = defender.hp + idiv(5 * defender.hp, 100)
  for (let i = 0; i < moveDmgs.length; i++) {
    if (moveDmgs[i] > hpCeiling) moveDmgs[i] = hpCeiling
  }

  // An empty slot is MOVE_NONE, whose gBattleMoves row (effect 0, power 0) WhichMoveBetter reads like any other.
  const slotMove = (i: number) => attacker.moves[i] ?? 'MOVE_NONE'
  const compare = (m1: string, m2: string) => {
    if (m1 === 'MOVE_NONE' || m2 === 'MOVE_NONE') {
      if (!deps.moveData('MOVE_NONE')) unmodelled.push('WhichMoveBetter: gBattleMoves[MOVE_NONE] is unavailable in the move data; an empty slot is read as effect 0')
    }
    const r = whichMoveBetter(state, battlerAtk, battlerDef, m1, m2, deps)
    unmodelled.push(...r.unmodelled)
    return r.result
  }

  let bestId = 0
  for (let i = 1; i < moveDmgs.length; i++) {
    if (moveDmgs[i] > moveDmgs[bestId]) bestId = i
    // No `continue`: the C's second `if` runs after an update too (moveDmgs[i] == moveDmgs[bestId] is then trivially true, and
    // WhichMoveBetter(moves[i], moves[i]) returns 2, so it draws).
    if (moveDmgs[i] === moveDmgs[bestId]) {
      const cmp = compare(slotMove(bestId), slotMove(i))
      if (cmp === 2) {
        if (state.rng.random16() & 1) continue
        bestId = i
      } else if (cmp === 1) {
        bestId = i
      }
    }
  }

  const currId = moveIndex
  let result: number
  if (currId === bestId) {
    result = MOVE_POWER_BEST
  } else {
    const percentDiff = idiv(moveDmgs[bestId] * 100, hpCeiling) - idiv(moveDmgs[currId] * 100, hpCeiling)
    const notWorse = (moveDmgs[currId] >= hpCeiling || moveDmgs[bestId] < hpCeiling) && percentDiff <= 30 ? compare(slotMove(bestId), slotMove(currId)) : 0
    result = (moveDmgs[currId] >= hpCeiling || moveDmgs[bestId] < hpCeiling) && percentDiff <= 30 && notWorse !== 0 ? MOVE_POWER_GOOD : MOVE_POWER_WEAK
  }

  return { result, unmodelled }
}

/**
 * IsAiFaster, battle_ai_util.c:916-952. `check` is `AI_CHECK_FASTER` (0) or
 * `AI_CHECK_SLOWER` (1) (include/battle_ai_util.h:7-8).
 *
 * Uses `aiMovePriority` (effective `GetMovePriority`) and masks the target
 * with `withAiMasking` (`SetBattlerData` at :520-543) so unused player moves
 * and unrevealed items are hidden. In the target-move loop (:927), the C passes
 * `battler` (`check`, 0 or 1) as the third argument to `GetMovePriority` instead
 * of `sBattler_AI`; ported as-is.
 */
export function isAiFaster(
  state: BattleState,
  aiBattlerId: number,
  targetBattlerId: number,
  aiMoveId: string,
  deps: AiDamageDeps,
  check: 0 | 1 = 0,
): boolean {
  const prioAi = aiMovePriority(state, aiBattlerId, targetBattlerId, aiMoveId, deps)
  let fasterAi = 0
  let fasterPlayer = 0
  const maskedState = withAiMasking(state, [targetBattlerId])
  const target = maskedState.battlers[targetBattlerId]
  if (target) {
    for (const moveId of target.mon.moves) {
      if (!moveId) continue
      const prioPlayer = aiMovePriority(maskedState, targetBattlerId, check, moveId, deps)
      if (prioAi > prioPlayer) fasterAi++
      else if (prioPlayer > prioAi) fasterPlayer++
    }
  }
  if (fasterAi > fasterPlayer) return check === 0
  if (fasterAi < fasterPlayer) return check === 1
  return getWhoStrikesFirst(state, aiBattlerId, targetBattlerId, [null, null, null, null], true, deps.turnOrder, deps.statStageRatios) === check
}

// ---------------------------------------------------------------------------
// Score functions
// ---------------------------------------------------------------------------

/**
 * AI_TryToFaint, battle_ai_main.c:2165-2213.
 *
 * `GetMovePriority(battlerAtk, move, battlerDef) > 0` (:2172) uses
 * `aiMovePriority` (effective `GetMovePriority`, `s8 > 0`).
 * `GetWhoStrikesFirst(battlerAtk, battlerDef, TRUE)` (:2172) is
 * `getWhoStrikesFirst` with `ignoreChosenMoves=true` and no real actions,
 * matching aiSwitching.ts's `isTruantMonVulnerable` precedent for the same C
 * call shape.
 */
export function aiTryToFaint(state: BattleState, battlerAtk: number, battlerDef: number, moveId: string, moveIndex: number, score: number, deps: AiDamageDeps): { score: number; unmodelled: string[] } {
  const unmodelled: string[] = []
  if (isTargetingPartner(battlerAtk, battlerDef)) return { score, unmodelled }

  const move = deps.moveData(moveId)
  if (!move?.power) return { score, unmodelled }

  const faintCheck = canIndexMoveFaintTarget(state, battlerAtk, battlerDef, moveId, 0, deps)
  unmodelled.push(...faintCheck.unmodelled)

  if (faintCheck.faints && move.effect !== 'EFFECT_EXPLOSION') {
    const strikesFirst = getWhoStrikesFirst(state, battlerAtk, battlerDef, [null, null, null, null], true, deps.turnOrder, deps.statStageRatios)
    const priority = aiMovePriority(state, battlerAtk, battlerDef, moveId, deps)
    if (strikesFirst === 0 || priority > 0) score += 4
    else score += 2
  } else {
    if (move.crit === 'HIGH') score += 2

    const dmgResult = getMoveDamageResult(state, battlerAtk, battlerDef, moveId, moveIndex, deps)
    unmodelled.push(...dmgResult.unmodelled)
    if (dmgResult.result === MOVE_POWER_WEAK) score -= 1
    if (dmgResult.result === MOVE_POWER_BEST) score += 1

    const effectivenessResult = aiGetMoveEffectiveness(state, moveId, battlerAtk, battlerDef, deps)
    unmodelled.push(...effectivenessResult.unmodelled)
    // :2185/:2192 -- WEATHER_HAS_EFFECT gates this, so Cloud Nine / Air Lock /
    // Clueless / Clear Skies suppress the discount.
    const strongWindsFlyingImmune =
      weatherHasEffect(state, deps.grounding) && hasFlag(state.field.weather, WEATHER_STRONG_WINDS) && state.battlers[battlerDef]?.mon.types.includes('FLYING')
    if (effectivenessResult.effectiveness === 6) {
      // AI_EFFECTIVENESS_x4
      score += strongWindsFlyingImmune ? 2 : 4
    } else if (effectivenessResult.effectiveness === 5) {
      // AI_EFFECTIVENESS_x2
      if (!strongWindsFlyingImmune) score += 2
    }
  }

  // AI_TryToFaint_CheckIfDanger, :2202-2208.
  if (!isAiFaster(state, battlerAtk, battlerDef, moveId, deps)) {
    const dangerCheck = canTargetFaintAi(state, battlerDef, battlerAtk, deps)
    unmodelled.push(...dangerCheck.unmodelled)
    if (dangerCheck.canFaint) {
      const dmgResult = getMoveDamageResult(state, battlerAtk, battlerDef, moveId, moveIndex, deps)
      unmodelled.push(...dmgResult.unmodelled)
      if (dmgResult.result !== MOVE_POWER_BEST) score -= 1
      else score += 1
    }
  }

  return { score, unmodelled }
}

/** EFFECT_* names AI_Risky's switch tests, battle_ai_main.c:4099-4118 --
 * transcribed as a literal set since every case shares the same `Random() & 1`
 * body. */
const RISKY_EFFECTS = new Set([
  'EFFECT_SLEEP',
  'EFFECT_EXPLOSION',
  'EFFECT_MIRROR_MOVE',
  'EFFECT_OHKO',
  'EFFECT_CONFUSE',
  'EFFECT_METRONOME',
  'EFFECT_PSYWAVE',
  'EFFECT_COUNTER',
  'EFFECT_DESTINY_BOND',
  'EFFECT_SWAGGER',
  'EFFECT_ATTRACT',
  'EFFECT_ALL_STATS_UP_HIT',
  'EFFECT_BELLY_DRUM',
  'EFFECT_MIRROR_COAT',
  'EFFECT_FOCUS_PUNCH',
  'EFFECT_REVENGE',
  'EFFECT_TEETER_DANCE',
])

/** AI_Risky, battle_ai_main.c:4094-4126. */
export function aiRisky(state: BattleState, battlerAtk: number, battlerDef: number, moveId: string, score: number, deps: AiDamageDeps): { score: number; unmodelled: string[] } {
  if (isTargetingPartner(battlerAtk, battlerDef)) return { score, unmodelled: [] }

  const move = deps.moveData(moveId)
  if (move?.crit === 'HIGH') score += 2

  if (move?.effect && RISKY_EFFECTS.has(move.effect) && state.rng.random16() & 1) score += 2

  return { score, unmodelled: [] }
}

/** IsStatRaisingEffect, battle_ai_util.c:1564-1603. */
const STAT_RAISING_EFFECTS = new Set([
  'EFFECT_ATTACK_UP', 'EFFECT_ATTACK_UP_2', 'EFFECT_DEFENSE_UP', 'EFFECT_DEFENSE_UP_2', 'EFFECT_DEFENSE_UP_3',
  'EFFECT_SPEED_UP', 'EFFECT_SPEED_UP_2', 'EFFECT_SPECIAL_ATTACK_UP', 'EFFECT_SPECIAL_ATTACK_UP_2', 'EFFECT_SPECIAL_ATTACK_UP_3',
  'EFFECT_SPECIAL_DEFENSE_UP', 'EFFECT_SPECIAL_DEFENSE_UP_2', 'EFFECT_ACCURACY_UP', 'EFFECT_ACCURACY_UP_2',
  'EFFECT_EVASION_UP', 'EFFECT_EVASION_UP_2', 'EFFECT_MINIMIZE', 'EFFECT_DEFENSE_CURL', 'EFFECT_CHARGE', 'EFFECT_CALM_MIND',
  'EFFECT_COSMIC_POWER', 'EFFECT_DRAGON_DANCE', 'EFFECT_ACUPRESSURE', 'EFFECT_SHELL_SMASH', 'EFFECT_SHIFT_GEAR',
  'EFFECT_ATTACK_ACCURACY_UP', 'EFFECT_ATTACK_SPATK_UP', 'EFFECT_GROWTH', 'EFFECT_COIL', 'EFFECT_QUIVER_DANCE',
  'EFFECT_BULK_UP', 'EFFECT_GEOMANCY', 'EFFECT_STOCKPILE',
]) // :1564-1603

/** IsStatLoweringEffect, battle_ai_util.c:1605-1629. */
const STAT_LOWERING_EFFECTS = new Set([
  'EFFECT_ATTACK_DOWN', 'EFFECT_DEFENSE_DOWN', 'EFFECT_SPEED_DOWN', 'EFFECT_SPECIAL_ATTACK_DOWN', 'EFFECT_SPECIAL_DEFENSE_DOWN',
  'EFFECT_ACCURACY_DOWN', 'EFFECT_EVASION_DOWN', 'EFFECT_ATTACK_DOWN_2', 'EFFECT_DEFENSE_DOWN_2', 'EFFECT_SPEED_DOWN_2',
  'EFFECT_SPECIAL_ATTACK_DOWN_2', 'EFFECT_SPECIAL_DEFENSE_DOWN_2', 'EFFECT_ACCURACY_DOWN_2', 'EFFECT_EVASION_DOWN_2',
  'EFFECT_TICKLE', 'EFFECT_CAPTIVATE', 'EFFECT_NOBLE_ROAR',
]) // :1605-1629

/** IsStatLoweringEffect, battle_ai_util.c:1605-1629. */
export function isStatLoweringEffect(effect: string | null): boolean {
  return !!effect && STAT_LOWERING_EFFECTS.has(effect)
}

/** High-HP discouraged effects, AI_HPAware :4204-4218 (`GetHealthPercentage > 70`). */
const HP_AWARE_HIGH_HP_DISCOURAGED = new Set([
  'EFFECT_EXPLOSION', 'EFFECT_RESTORE_HP', 'EFFECT_REST', 'EFFECT_DESTINY_BOND', 'EFFECT_ENDURE', 'EFFECT_MORNING_SUN',
  'EFFECT_SYNTHESIS', 'EFFECT_MOONLIGHT', 'EFFECT_SHORE_UP', 'EFFECT_SOFTBOILED', 'EFFECT_ROOST', 'EFFECT_MEMENTO', 'EFFECT_GRUDGE',
])
/** Med-HP discouraged effects, AI_HPAware :4226-4240 (30 < HP% <= 70). */
const HP_AWARE_MED_HP_DISCOURAGED = new Set([
  'EFFECT_EXPLOSION', 'EFFECT_BIDE', 'EFFECT_CONVERSION', 'EFFECT_LIGHT_SCREEN', 'EFFECT_MIST', 'EFFECT_FOCUS_ENERGY',
  'EFFECT_CONVERSION_2', 'EFFECT_SAFEGUARD', 'EFFECT_BELLY_DRUM',
])
/** Low-HP discouraged effects, AI_HPAware :4246-4273 (HP% <= 30). */
const HP_AWARE_LOW_HP_DISCOURAGED = new Set([
  'EFFECT_BIDE', 'EFFECT_CONVERSION', 'EFFECT_REFLECT', 'EFFECT_LIGHT_SCREEN', 'EFFECT_AURORA_VEIL', 'EFFECT_MIST', 'EFFECT_FOCUS_ENERGY',
  'EFFECT_RAGE', 'EFFECT_CONVERSION_2', 'EFFECT_LOCK_ON', 'EFFECT_SAFEGUARD', 'EFFECT_BELLY_DRUM', 'EFFECT_PSYCH_UP', 'EFFECT_MIRROR_COAT',
  'EFFECT_SOLARBEAM', 'EFFECT_TWO_TURNS_ATTACK', 'EFFECT_ERUPTION', 'EFFECT_TICKLE', 'EFFECT_SUNNY_DAY', 'EFFECT_SANDSTORM', 'EFFECT_HAIL', 'EFFECT_RAIN_DANCE',
])
/** Discouraged-against-a-medium-HP-target effects, AI_HPAware :4286-4329
 * (target HP 30 < HP% <= 70, the target-HP half of the function). */
const HP_AWARE_TARGET_MED_HP_DISCOURAGED = new Set([
  'EFFECT_ATTACK_UP', 'EFFECT_DEFENSE_UP', 'EFFECT_SPEED_UP', 'EFFECT_SPECIAL_ATTACK_UP', 'EFFECT_SPECIAL_DEFENSE_UP',
  'EFFECT_ACCURACY_UP', 'EFFECT_EVASION_UP', 'EFFECT_ATTACK_DOWN', 'EFFECT_DEFENSE_DOWN', 'EFFECT_SPEED_DOWN',
  'EFFECT_SPECIAL_ATTACK_DOWN', 'EFFECT_SPECIAL_DEFENSE_DOWN', 'EFFECT_ACCURACY_DOWN', 'EFFECT_EVASION_DOWN',
  'EFFECT_MIST', 'EFFECT_FOCUS_ENERGY', 'EFFECT_ATTACK_UP_2', 'EFFECT_DEFENSE_UP_2', 'EFFECT_SPEED_UP_2',
  'EFFECT_SPECIAL_ATTACK_UP_2', 'EFFECT_SPECIAL_DEFENSE_UP_2', 'EFFECT_ACCURACY_UP_2', 'EFFECT_EVASION_UP_2',
  'EFFECT_ATTACK_DOWN_2', 'EFFECT_DEFENSE_DOWN_2', 'EFFECT_SPEED_DOWN_2', 'EFFECT_SPECIAL_ATTACK_DOWN_2',
  'EFFECT_SPECIAL_DEFENSE_DOWN_2', 'EFFECT_ACCURACY_DOWN_2', 'EFFECT_EVASION_DOWN_2', 'EFFECT_POISON', 'EFFECT_PAIN_SPLIT',
  'EFFECT_PERISH_SONG', 'EFFECT_SAFEGUARD', 'EFFECT_TICKLE', 'EFFECT_COSMIC_POWER', 'EFFECT_BULK_UP', 'EFFECT_CALM_MIND',
  'EFFECT_DRAGON_DANCE', 'EFFECT_DEFENSE_UP_3', 'EFFECT_SPECIAL_ATTACK_UP_3',
])

/**
 * AI_HPAware, battle_ai_main.c:4180-4346.
 *
 * `SetTypeBeforeUsingMove`/`GET_MOVE_TYPE` (:4184-4185) resolve the move's
 * dynamic type only for the `IsTargetingPartner` branch's own Volt/Earth/Dry
 * Skin-Water-Absorb ally-safety check (:4189-4192) -- unreachable in this
 * sim's singles battles (`isTargetingPartner` is always false, see its own
 * doc), so that branch and the dynamic-type resolution it alone needs are
 * both dead code here, not a gap. Ported as a direct singles-only skip rather
 * than as unreachable-but-present code, matching aiCalcDamage.ts's own
 * FLAG_TWO_STRIKES precedent for "ported as dead code stays dead code".
 */
export function aiHPAware(state: BattleState, battlerAtk: number, battlerDef: number, moveId: string, score: number, deps: AiDamageDeps): { score: number; unmodelled: string[] } {
  const unmodelled: string[] = []
  const move = deps.moveData(moveId)
  const effect = move?.effect ?? null

  if (isTargetingPartner(battlerAtk, battlerDef)) {
    // Unreachable in singles -- see this function's own doc.
    return { score, unmodelled }
  }

  const atkHp = getHealthPercentage(state, battlerAtk)
  if (atkHp > 70) {
    if (effect && HP_AWARE_HIGH_HP_DISCOURAGED.has(effect)) score -= 2
  } else if (atkHp > 30) {
    if (effect && (STAT_RAISING_EFFECTS.has(effect) || STAT_LOWERING_EFFECTS.has(effect))) score -= 2
    if (effect && HP_AWARE_MED_HP_DISCOURAGED.has(effect)) score -= 2
  } else {
    if (effect && (STAT_RAISING_EFFECTS.has(effect) || STAT_LOWERING_EFFECTS.has(effect))) score -= 2
    if (effect && HP_AWARE_LOW_HP_DISCOURAGED.has(effect)) score -= 2
  }

  const faintCheck = canIndexMoveFaintTarget(state, battlerAtk, battlerDef, moveId, 0, deps)
  unmodelled.push(...faintCheck.unmodelled)
  if (faintCheck.faints) {
    score += 2
  } else {
    const defHp = getHealthPercentage(state, battlerDef)
    if (defHp > 70) {
      // nothing -- :4281-4283.
    } else if (defHp > 30) {
      if (effect && HP_AWARE_TARGET_MED_HP_DISCOURAGED.has(effect)) score -= 2
    } else {
      if (move?.split === 'STATUS') score -= 2 // IS_MOVE_STATUS(move), :4335.
    }
  }

  return { score, unmodelled }
}
