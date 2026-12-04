/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// AI_CheckBadMove's `predictedMove` (battle_ai_main.c:499, from
// AI_DATA->predictedMoves[battlerDef] = gLastMoves[battlerDef] at :218) is the
// sim's `defender.lastMove`. These tests pin the ported sites:
//   :1108-1114 EFFECT_COUNTER / :1115-1121 EFFECT_MIRROR_COAT
//   :1190-1215 EFFECT_DISABLE / EFFECT_ENCORE
//   :1560-1569 EFFECT_SPITE / EFFECT_MIMIC
//   :1468-1470 EFFECT_COPYCAT / EFFECT_MIRROR_MOVE
//   :1714-1719 EFFECT_SEMI_INVULNERABLE
//   :1866-1875 EFFECT_ME_FIRST
//   :2036-2061 EFFECT_INSTRUCT
//   :2072-2079 EFFECT_SUCKER_PUNCH
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createBattleState, createBattlerState } from './create'
import { createRandomSource } from './rng'
import { NEUTRAL_TURN_ORDER_CONTEXT } from './turnOrder'
import { MOVE_UNSET } from './constants'
import type { BattleState, RandomSource, SimBattleMon } from './state'
import type { GroundingContext } from './grounding'
import type { SimDataContext, SimItemData, SimSpeciesData } from './dataContext'
import type { MoveData } from '../calculate'
import type { BridgeDeps } from './bridge'
import { type AiDamageDeps } from './ai/aiCalcDamage'
import { aiCheckBadMove } from './ai/aiCheckBadMove'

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
    id, power: move.power, type: move.type ? String(move.type).replace('TYPE_', '') : null, type2: move.type2 ? String(move.type2).replace('TYPE_', '') : null,
    split: move.split, effectChance: move.effectChance, splitFlag: move.splitFlag, effect: move.effect, customBehavior: move.customBehavior,
    crit: move.crit, hitsAir: move.hitsAir === 'DOESNT_HIT_AIR' ? undefined : move.hitsAir, flags: move.flags ?? {}, priority: move.priority,
    changeTypeHoldEffect: arg?.kind === 'holdEffect' ? (arg.value as string) : null,
    miscEffect: arg?.kind === 'misc' ? (arg.value as string) : null, multiHitArgument: arg?.kind === 'int' ? (arg.value as number) : null,
    target: move.target,
  } as MoveData
}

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
    pp: [35, 0, 0, 0], hp: 100, maxHp: 100, itemId: null, statStages: [], types: ['NORMAL', 'MYSTERY', 'MYSTERY'], level: 50, nature: 'NATURE_HARDY',
    hiddenPowerType: null, speedDown: false, abilities: { ability: null, innates: [null, null, null] }, gender: 'MALE', status1: 0, status2: 0, ...overrides,
  }
}
function state(a: Partial<SimBattleMon> = {}, d: Partial<SimBattleMon> = {}, rng: RandomSource = createRandomSource(1)): BattleState {
  return createBattleState({ battlers: [createBattlerState(0, mon(a), 0), createBattlerState(1, mon(d), 0)], rng })
}
function scripted(...values: number[]): RandomSource {
  let i = 0
  return { random16: () => values[i++] ?? 0 }
}
function check(s: BattleState, moveId: string, score = 100) {
  return aiCheckBadMove(s, 0, 1, moveId, score, deps)
}

// `getWhoStrikesFirst` returns 0 when battlerAtk goes first, 1 when battlerDef
// does (turnOrder.ts:557). Priority is neutral (ignoreChosenMoves true), so the
// only variable is raw Speed -- set the two explicitly to avoid a tie draw.
const FAST_ATK = { rawStats: { atk: 100, def: 90, spatk: 80, spdef: 85, spe: 100 } }
const SLOW_ATK = { rawStats: { atk: 100, def: 90, spatk: 80, spdef: 85, spe: 50 } }
const FAST_DEF = { rawStats: { atk: 100, def: 90, spatk: 80, spdef: 85, spe: 100 } }
const SLOW_DEF = { rawStats: { atk: 100, def: 90, spatk: 80, spdef: 85, spe: 50 } }

describe('AI_CheckBadMove predictedMove = defender.lastMove', () => {
  describe('EFFECT_SUCKER_PUNCH (:2072-2079)', () => {
    it('a status predicted move: draw >= 50 -> -10, draw < 50 -> -5 and -10', () => {
      const mk = (draw: number) => {
        const s = state(FAST_ATK, SLOW_DEF, scripted(draw))
        s.battlers[1]!.lastMove = 'MOVE_TOXIC' // STATUS
        return check(s, 'MOVE_SUCKER_PUNCH').score
      }
      expect(mk(99)).toBe(90)
      expect(mk(0)).toBe(85)
    })

    it('a damaging predicted move with the defender faster: draw >= 50 -> only the strikes-first -10', () => {
      const s = state(SLOW_ATK, FAST_DEF, scripted(99))
      s.battlers[1]!.lastMove = 'MOVE_TACKLE'
      expect(check(s, 'MOVE_SUCKER_PUNCH').score).toBe(90)
    })

    it('a damaging predicted move with the attacker faster: draw >= 50 -> no change, draw < 50 -> -5', () => {
      const mk = (draw: number) => {
        const s = state(FAST_ATK, SLOW_DEF, scripted(draw))
        s.battlers[1]!.lastMove = 'MOVE_TACKLE'
        return check(s, 'MOVE_SUCKER_PUNCH').score
      }
      expect(mk(99)).toBe(100)
      expect(mk(0)).toBe(95)
    })

    it('no predicted move: no draw and no change', () => {
      let draws = 0
      const rng: RandomSource = { random16: () => { draws++; return 0 } }
      const s = state(FAST_ATK, SLOW_DEF, rng)
      expect(check(s, 'MOVE_SUCKER_PUNCH').score).toBe(100)
      expect(draws).toBe(0)
    })
  })

  describe('EFFECT_COUNTER / EFFECT_MIRROR_COAT (:1108-1135)', () => {
    it('Counter punishes a SPECIAL or STATUS predicted move and MOVE_NONE, not PHYSICAL', () => {
      const mk = (lastMove: string | null) => {
        const s = state()
        s.battlers[1]!.lastMove = lastMove
        return check(s, 'MOVE_COUNTER').score
      }
      expect(mk('MOVE_TACKLE')).toBe(100) // PHYSICAL
      expect(mk('MOVE_THUNDERBOLT')).toBe(90) // SPECIAL
      expect(mk('MOVE_TOXIC')).toBe(90) // STATUS
      expect(mk(null)).toBe(90) // MOVE_NONE
    })

    it('Mirror Coat is the reverse: PHYSICAL yes, SPECIAL no', () => {
      const mk = (lastMove: string | null) => {
        const s = state()
        s.battlers[1]!.lastMove = lastMove
        return check(s, 'MOVE_MIRROR_COAT').score
      }
      expect(mk('MOVE_TACKLE')).toBe(90) // PHYSICAL
      expect(mk('MOVE_THUNDERBOLT')).toBe(100) // SPECIAL
    })
  })

  describe('EFFECT_DISABLE / EFFECT_ENCORE (:1189-1213)', () => {
    const mk = (moveId: string, lastMove: string | null, atkSpe: number, defSpe: number) => {
      const s = state(
        { rawStats: { atk: 100, def: 90, spatk: 80, spdef: 85, spe: atkSpe } },
        { rawStats: { atk: 100, def: 90, spatk: 80, spdef: 85, spe: defSpe } },
      )
      s.battlers[1]!.lastMove = lastMove
      return check(s, moveId).score
    }
    for (const moveId of ['MOVE_DISABLE', 'MOVE_ENCORE']) {
      it(`${moveId}: attacker faster + MOVE_UNSET -> -10 (gLastMoves == 0xFFFF)`, () => {
        expect(mk(moveId, MOVE_UNSET, 100, 50)).toBe(90)
      })
      it(`${moveId}: attacker slower + a real last move -> no penalty`, () => {
        expect(mk(moveId, 'MOVE_TACKLE', 50, 100)).toBe(100)
      })
      it(`${moveId}: attacker slower + no last move -> -10`, () => {
        expect(mk(moveId, null, 50, 100)).toBe(90)
      })
    }
  })

  describe('EFFECT_SPITE / EFFECT_MIMIC (:1561-1569)', () => {
    const mk = (moveId: string, lastMove: string | null, atkSpe: number, defSpe: number) => {
      const s = state(
        { rawStats: { atk: 100, def: 90, spatk: 80, spdef: 85, spe: atkSpe } },
        { rawStats: { atk: 100, def: 90, spatk: 80, spdef: 85, spe: defSpe } },
      )
      s.battlers[1]!.lastMove = lastMove
      return check(s, moveId).score
    }
    for (const moveId of ['MOVE_SPITE', 'MOVE_MIMIC']) {
      it(`${moveId}: attacker faster + MOVE_UNSET -> -10`, () => {
        expect(mk(moveId, MOVE_UNSET, 100, 50)).toBe(90)
      })
      it(`${moveId}: attacker slower + a real last move -> no penalty`, () => {
        expect(mk(moveId, 'MOVE_TACKLE', 50, 100)).toBe(100)
      })
      it(`${moveId}: attacker slower + no last move -> -10`, () => {
        expect(mk(moveId, null, 50, 100)).toBe(90)
      })
    }
  })

  describe('EFFECT_COPYCAT / EFFECT_MIRROR_MOVE (:1469-1470)', () => {
    it('recurse into AI_CheckBadMove with the predicted move (Thunderbolt vs a Ground target -> -20)', () => {
      for (const moveId of ['MOVE_COPYCAT', 'MOVE_MIRROR_MOVE']) {
        const s = state({}, { types: ['GROUND', 'MYSTERY', 'MYSTERY'] })
        s.battlers[1]!.lastMove = 'MOVE_THUNDERBOLT'
        const direct = aiCheckBadMove(s, 0, 1, 'MOVE_THUNDERBOLT', 100, deps).score
        expect(check(s, moveId).score).toBe(direct)
        expect(direct).toBe(80)
      }
    })

    it('a predicted Copycat is refused instead of recursing forever', () => {
      const s = state()
      s.battlers[1]!.lastMove = 'MOVE_COPYCAT'
      const r = check(s, 'MOVE_COPYCAT')
      expect(r.score).toBe(100)
      expect(r.unmodelled.some((u) => u.includes('would never terminate'))).toBe(true)
    })
  })

  describe('EFFECT_SEMI_INVULNERABLE (:1714-1720)', () => {
    it('defender faster with a Dig-effect predicted move -> -10', () => {
      const s = state(SLOW_ATK, FAST_DEF)
      s.battlers[1]!.lastMove = 'MOVE_DIG'
      expect(check(s, 'MOVE_DIG').score).toBe(90)
    })

    it('attacker faster -> unchanged', () => {
      const s = state(FAST_ATK, SLOW_DEF)
      s.battlers[1]!.lastMove = 'MOVE_DIG'
      expect(check(s, 'MOVE_DIG').score).toBe(100)
    })

    it('defender faster with a non-semi-invulnerable predicted move -> unchanged', () => {
      const s = state(SLOW_ATK, FAST_DEF)
      s.battlers[1]!.lastMove = 'MOVE_TACKLE'
      expect(check(s, 'MOVE_DIG').score).toBe(100)
    })
  })

  describe('EFFECT_ME_FIRST (:1865-1874)', () => {
    it('no predicted move -> -10', () => {
      const s = state()
      expect(check(s, 'MOVE_ME_FIRST').score).toBe(90)
    })

    it('defender faster -> -10', () => {
      const s = state(SLOW_ATK, FAST_DEF)
      s.battlers[1]!.lastMove = 'MOVE_TACKLE'
      expect(check(s, 'MOVE_ME_FIRST').score).toBe(90)
    })

    it('attacker faster with a harmless damaging predicted move -> the recursive score (100)', () => {
      const s = state(FAST_ATK, SLOW_DEF)
      s.battlers[1]!.lastMove = 'MOVE_TACKLE'
      expect(check(s, 'MOVE_ME_FIRST').score).toBe(100)
    })

    it('a predicted Me First is refused instead of recursing forever', () => {
      const s = state(FAST_ATK, SLOW_DEF)
      s.battlers[1]!.lastMove = 'MOVE_ME_FIRST'
      const r = check(s, 'MOVE_ME_FIRST')
      expect(r.score).toBe(100)
      expect(r.unmodelled.some((u) => u.includes('would never terminate'))).toBe(true)
    })
  })

  describe('EFFECT_INSTRUCT (:2034-2060)', () => {
    it('slower attacker instructs the defender\'s last move; a USER-target move scores -5', () => {
      const s = state(SLOW_ATK, FAST_DEF)
      s.battlers[1]!.lastMove = 'MOVE_SWORDS_DANCE' // target USER -> the :2057-2058 -5 branch
      expect(check(s, 'MOVE_INSTRUCT').score).toBe(95)
    })
  })
})
