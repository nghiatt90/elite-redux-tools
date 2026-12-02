/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// canTargetFaintAi now reproduces CanTargetFaintAi's out-of-bounds
// `simulatedDmg[battlerDef][battlerAtk][moves[i]]` read
// (pipeline/.upstream/eliteredux-source/src/battle_ai_util.c:955-968). Every
// numeric move id and every address below is derived by hand from the model in
// aiScorers.ts's own header; the assertions in `0. ids used below` fail loudly
// if the snapshot's MoveEnum order ever changes.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createBattleState, createBattlerState } from './create'
import { createRandomSource } from './rng'
import { NEUTRAL_TURN_ORDER_CONTEXT } from './turnOrder'
import type { BattleState, RandomSource, SimBattleMon } from './state'
import type { GroundingContext } from './grounding'
import type { SimDataContext, SimItemData, SimSpeciesData } from './dataContext'
import type { MoveData } from '../calculate'
import type { BridgeDeps } from './bridge'
import { aiCalcDamage, type AiDamageDeps } from './ai/aiCalcDamage'
import { recordLastUsedMoveBy } from './ai/aiHistory'
import { canTargetFaintAi } from './ai/aiScorers'
import { moveEnumId } from './moveEnumIds'

const DATA_DIR = join(import.meta.dirname, '..', '..', '..', '..', 'data', 'v2.65beta')
const read = <T,>(name: string) => JSON.parse(readFileSync(join(DATA_DIR, name), 'utf8')) as T
const rawMoves = read<Array<Record<string, any>>>('moves.json')
const moveById = new Map(rawMoves.map((m) => [m.id as string, m]))
const rawSpecies = read<Array<Record<string, any>>>('species.json')
const speciesById = new Map(rawSpecies.map((s) => [s.id as string, s]))
const rawItems = read<Array<Record<string, any>>>('items.json')
const itemsById = new Map(rawItems.map((i) => [i.id as string, i]))
const natures = read<any>('natures.json')
const holdEffectIds = read<Record<string, number>>('holdEffectIds.json')
const moveBehaviors = read<any>('moveBehaviors.json').behaviors
const chart = read<Record<string, Record<string, number>>>('types.json')
const inverseChart = read<Record<string, Record<string, number>>>('typesInverse.json')

function toMoveData(id: string): MoveData {
  const move = moveById.get(id)
  if (!move) throw new Error(`snapshot is missing ${id}`)
  const arg = move.argument as Record<string, unknown> | undefined
  return {
    id, power: move.power, type: String(move.type).replace('TYPE_', ''), type2: move.type2 ? String(move.type2).replace('TYPE_', '') : null,
    split: move.split, effectChance: move.effectChance, splitFlag: move.splitFlag, effect: move.effect, customBehavior: move.customBehavior,
    crit: move.crit, flags: move.flags ?? {}, priority: move.priority, changeTypeHoldEffect: arg?.kind === 'holdEffect' ? arg.value : null,
    miscEffect: arg?.kind === 'misc' ? arg.value : null, multiHitArgument: arg?.kind === 'int' ? arg.value : null,
  } as MoveData
}

// Fail loudly if a move this file's hand-derived addresses depend on is renamed.
for (const id of ['MOVE_POUND', 'MOVE_KARATE_CHOP', 'MOVE_CUT', 'MOVE_TACKLE', 'MOVE_STUN_SPORE', 'MOVE_SLEEP_POWDER', 'MOVE_TOXIC', 'MOVE_NIGHT_SHADE', 'MOVE_EXPLOSION', 'MOVE_DARK_VOID', 'MOVE_MOONGEIST_BEAM']) {
  if (!moveById.has(id)) throw new Error(`moves.json is missing ${id}`)
}
if (!speciesById.has('SPECIES_MUDKIP')) throw new Error('species.json is missing SPECIES_MUDKIP')

const grounding: GroundingContext = { holdEffectOf: () => null, monotypeChampType: null, isCluelessOnField: false, attackerHasMoldBreaker: false }
const dataContext: SimDataContext = {
  species: (id) => speciesById.get(id) as SimSpeciesData | undefined,
  item: (id) => itemsById.get(id) as SimItemData | undefined,
  move: (id) => {
    const m = moveById.get(id)
    if (!m) return undefined
    const arg = m.argument as Record<string, unknown> | undefined
    return { id, power: m.power, type: m.type, split: m.split, effect: m.effect, priority: m.priority, flags: m.flags ?? {}, accuracy: m.accuracy, argumentInt: arg?.kind === 'int' ? (arg.value as number) : null }
  },
}
const bridge: BridgeDeps = { grounding, turnOrder: NEUTRAL_TURN_ORDER_CONTEXT, statStageRatios: natures.statStageRatios, dataContext, inverseBattle: false }
const deps: AiDamageDeps = { ...bridge, moveData: (id) => (moveById.has(id) ? toMoveData(id) : undefined), typeChart: chart, inverseTypeChart: inverseChart, moveBehaviors, battleConstants: natures, holdEffectIds }

function mon(overrides: Partial<SimBattleMon> = {}): SimBattleMon {
  return {
    speciesId: 'SPECIES_MUDKIP', rawStats: { atk: 100, def: 90, spatk: 80, spdef: 85, spe: 100 }, moves: ['MOVE_TACKLE', null, null, null],
    pp: [35, 0, 0, 0], hp: 100, maxHp: 100, itemId: null, statStages: [], types: ['WATER', 'MYSTERY', 'MYSTERY'], level: 50, nature: 'NATURE_HARDY',
    hiddenPowerType: null, speedDown: false, abilities: { ability: null, innates: [null, null, null] }, gender: 'MALE', status1: 0, status2: 0, ...overrides,
  }
}
function state(a: Partial<SimBattleMon> = {}, d: Partial<SimBattleMon> = {}, rng: RandomSource = createRandomSource(1)): BattleState {
  return createBattleState({ battlers: [createBattlerState(0, mon(a), 0), createBattlerState(1, mon(d), 0)], rng })
}
/** canTargetFaintAi's boolean answer; the call keeps the C's (battlerDef, battlerAtk) order. */
function call(s: BattleState, po: number, pt: number): boolean {
  return canTargetFaintAi(s, po, pt, deps).canFaint
}

describe('cyclece11b canTargetFaintAi out-of-bounds model', () => {
  it('0. ids used below match the pinned MoveEnum the address arithmetic assumes', () => {
    expect(moveEnumId('MOVE_POUND')).toBe(1)
    expect(moveEnumId('MOVE_KARATE_CHOP')).toBe(2)
    expect(moveEnumId('MOVE_CUT')).toBe(15)
    expect(moveEnumId('MOVE_TACKLE')).toBe(33)
    expect(moveEnumId('MOVE_STUN_SPORE')).toBe(78)
    expect(moveEnumId('MOVE_SLEEP_POWDER')).toBe(79)
    expect(moveEnumId('MOVE_TOXIC')).toBe(92)
    expect(moveEnumId('MOVE_NIGHT_SHADE')).toBe(101)
    expect(moveEnumId('MOVE_EXPLOSION')).toBe(153)
    expect(moveEnumId('MOVE_DARK_VOID')).toBe(464)
    expect(moveEnumId('MOVE_MOONGEIST_BEAM')).toBe(668)
  })

  it('1a. the Dark Void -20 path (AI_CheckViability:2581 -> call A) stays FALSE: every player id is past the link buffer', () => {
    // player (battler 0) owns Dark Void (464) and Explosion (153), AI (battler 1) hp 100.
    // Call A: off = 44 + 4*(0*16 + 1*4 + mid) = 60 + 4*mid.
    //   Dark Void: 60 + 4*464 = 1916 >= 476 -> zeroed link buffer -> 0.
    //   Explosion: 60 + 4*153 =  672 >= 476 -> zeroed link buffer -> 0.
    // 0 >= 100 is false, so the -20 status penalty never fires -- even though the
    // real Explosion faints that 100-HP AI.
    const s = state({ moves: ['MOVE_DARK_VOID', 'MOVE_EXPLOSION', null, null], pp: [35, 35, 0, 0], hp: 100, maxHp: 100 }, { hp: 100, maxHp: 100 })
    expect(aiCalcDamage(s, 'MOVE_EXPLOSION', 0, 1, deps).dmg).toBeGreaterThanOrEqual(100)
    expect(call(s, 0, 1)).toBe(false)
  })

  it('1b. the literal call B (1,0): an AI holding Dark Void + Explosion cannot "faint" a 1-HP player because off >= 476 reads zero', () => {
    // player (battler 0) hp 1, AI (battler 1) owns Dark Void (464) and Explosion (153).
    // Call B: off = 44 + 4*(1*16 + 0*4 + mid) = 108 + 4*mid.
    //   Dark Void: 108 + 1856 = 1964 -> 0;  Explosion: 108 + 612 = 720 -> 0.
    // 0 >= 1 is false. A slot-indexed read (the old function) would have been TRUE.
    const s = state({ hp: 1, maxHp: 100 }, { moves: ['MOVE_DARK_VOID', 'MOVE_EXPLOSION', null, null], pp: [35, 35, 0, 0] })
    expect(aiCalcDamage(s, 'MOVE_EXPLOSION', 1, 0, deps).dmg).toBeGreaterThan(0)
    expect(call(s, 1, 0)).toBe(false)
  })

  describe('2. MOVE_CUT (15) in call A reads simulatedDmg[d=1][a=0][m=3]', () => {
    // off = 60 + 4*15 = 120; idx = (120 - 44)/4 = 19 = 1*16 + 0*4 + 3, so the read
    // is simulatedDmg[1][0][3]: the AI's slot-3 move against the player.
    const cutState = (playerPp: [number, number, number, number]) =>
      state(
        { moves: ['MOVE_CUT', null, null, null], pp: playerPp, hp: 100, maxHp: 100 },
        { moves: [null, null, null, 'MOVE_EXPLOSION'], pp: [0, 0, 0, 35], hp: 1, maxHp: 100 },
      )

    it('equals aiCalcDamage(AI slot-3 move, 1, 0) >= AI hp: TRUE at 1 HP, FALSE once hp exceeds the damage', () => {
      const s = cutState([35, 0, 0, 0])
      const dmg = aiCalcDamage(s, 'MOVE_EXPLOSION', 1, 0, deps).dmg
      expect(dmg).toBeGreaterThan(0)
      expect(call(s, 0, 1)).toBe(true) // 1 <= dmg
      s.battlers[1]!.mon.hp = dmg + 1
      s.battlers[1]!.mon.maxHp = dmg + 1
      expect(call(s, 0, 1)).toBe(false) // dmg < dmg + 1
    })

    it("FALSE when computeMoveLimitations disables the player's CUT slot (PP 0)", () => {
      expect(call(cutState([0, 0, 0, 0]), 0, 1)).toBe(false)
    })
  })

  describe('3. MOVE_TOXIC (92) in call A reads the BattleHistory word at payload offset 44', () => {
    // Payload layout: itemEffects[4] u8 @0, usedMoves[4][4] u16 @4 (32 B),
    // moveHistory[4][3] u16 @36, moveHistoryIndex[4] u8 @60. Battler 1's row
    // starts at 36 + 2*3 = 42: slot 1 @44, slot 2 @46.
    // off = 60 + 4*92 = 428 -> payload offset 428 - 384 = 44.
    // value = id(slot 1) | id(slot 2) << 16. recordLastUsedMoveBy PRE-increments, so
    // two calls fill slots 1 and 2: POUND (1), KARATE_CHOP (2) -> 1 | 2<<16 = 131073.
    const toxicState = (aiHp: number) => {
      const s = state(
        { moves: ['MOVE_TACKLE', 'MOVE_TOXIC', null, null], pp: [35, 35, 0, 0], hp: 100, maxHp: 100 },
        { hp: aiHp, maxHp: aiHp },
      )
      recordLastUsedMoveBy(s, 1, 'MOVE_POUND')
      recordLastUsedMoveBy(s, 1, 'MOVE_KARATE_CHOP')
      return s
    }

    it('TRUE when the packed word (131073) is at least the AI hp', () => {
      expect(call(toxicState(100), 0, 1)).toBe(true)
    })

    it('FALSE when the AI hp is above the packed word', () => {
      // Slot 0 Tackle (33) reads simulatedDmg[d=2] = 0; only the Toxic slot can fire.
      expect(call(toxicState(200000), 0, 1)).toBe(false)
    })
  })

  describe('4. header-pointer constants in call A', () => {
    const oneMove = (move: string, aiHp: number) =>
      state(
        { moves: [move, null, null, null], pp: [35, 0, 0, 0], hp: 100, maxHp: 100 },
        { hp: aiHp, maxHp: aiHp },
      )

    it('MOVE_NIGHT_SHADE (101) reads the link-buffer header size 4096', () => {
      // off = 60 + 4*101 = 464 -> 4096.
      expect(call(oneMove('MOVE_NIGHT_SHADE', 100), 0, 1)).toBe(true) // 4096 >= 100
      expect(call(oneMove('MOVE_NIGHT_SHADE', 5000), 0, 1)).toBe(false) // 4096 < 5000
    })

    it('MOVE_SLEEP_POWDER (79) reads the BattleHistory header prev word 33560304', () => {
      // off = 60 + 4*79 = 376 -> 33560304 (0x020016f0).
      expect(call(oneMove('MOVE_SLEEP_POWDER', 5000), 0, 1)).toBe(true)
    })

    it('MOVE_STUN_SPORE (78) reads the BattleHistory header payload size 76', () => {
      // off = 60 + 4*78 = 372 -> 76.
      expect(call(oneMove('MOVE_STUN_SPORE', 76), 0, 1)).toBe(true) // 76 >= 76
      expect(call(oneMove('MOVE_STUN_SPORE', 77), 0, 1)).toBe(false) // 76 < 77
    })
  })

  it('5. call B (1,0) is FALSE where a slot-indexed cache would be TRUE: MOVE_MOONGEIST_BEAM (668) kills a 1-HP player but reads the zeroed tail', () => {
    // off = 108 + 4*668 = 2780, past the 4096-byte link buffer -> 0; 0 >= 1 is false.
    const s = state({ hp: 1, maxHp: 100 }, { moves: ['MOVE_MOONGEIST_BEAM', null, null, null], pp: [35, 0, 0, 0] })
    expect(aiCalcDamage(s, 'MOVE_MOONGEIST_BEAM', 1, 0, deps).dmg).toBeGreaterThan(0)
    expect(call(s, 1, 0)).toBe(false)
  })

  describe('6. negatives', () => {
    it('empty slots are skipped', () => {
      const s = state({ moves: [null, null, null, null], pp: [0, 0, 0, 0] }, { hp: 100, maxHp: 100 })
      expect(call(s, 0, 1)).toBe(false)
    })

    it('MOVE_UNSET (0xFFFF) is skipped', () => {
      const s = state({ moves: ['MOVE_UNSET', null, null, null], pp: [35, 0, 0, 0] }, { hp: 100, maxHp: 100 })
      expect(call(s, 0, 1)).toBe(false)
    })

    it('a zero-region id is FALSE: MOVE_TACKLE (33) in call A reads simulatedDmg[d=2][a=1][m=1]', () => {
      // off = 44 + 4*(0*16 + 1*4 + 33) = 192; idx = (192 - 44)/4 = 37 = 2*16 + 1*4 + 1.
      // d = 2 is not an AI-controlled battler in singles, so GetAiLogicData never
      // wrote that row -> 0; 0 >= 100 is false.
      const s = state({ moves: ['MOVE_TACKLE', null, null, null], pp: [35, 0, 0, 0] }, { hp: 100, maxHp: 100 })
      expect(call(s, 0, 1)).toBe(false)
    })
  })
})
