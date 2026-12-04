/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle ga6b: a cancelled move, and a move blocked by an immunity ability, must run the move-end
// cases the C runs. Every canceller returns before HITMARKER_OBEYS is set (battle_script_commands.c:
// 1146), so case 17 writes lastMove/lastResultingMove = 0xFFFF and case 9's Choice lock is skipped
// (:4550). The immunity block at :1093-1097 runs for damaging moves too, before the accuracy roll.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { createBattleState, createBattlerState } from './create'
import { createRandomSource } from './rng'
import { NEUTRAL_TURN_ORDER_CONTEXT } from './turnOrder'
import { MOVE_UNSET, STATUS1_PARALYSIS, STATUS1_SLEEP, STATUS2_FLINCHED, setCounter } from './constants'
import type { BattleState, RandomSource, SimBattleMon } from './state'
import type { GroundingContext } from './grounding'
import type { SimDataContext, SimItemData, SimSpeciesData } from './dataContext'
import type { MoveData } from '../calculate'
import type { BridgeDeps } from './bridge'
import type { AiDamageDeps } from './ai/aiCalcDamage'
import { aiCheckBadMove } from './ai/aiCheckBadMove'

import { buildPlayerParty } from './driver/buildParty'
import type { PlayerMonSpec } from './driver/buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { aiDamageDepsFor } from './driver/session'
import { beginTurn, buildMoveAction, createSession, stepTurn } from './driver/session'
import type { BattleSession } from './driver/session'

const data = loadSimData()

const mon = (species: string, moves: string[], overrides: Partial<TrainerMonData> = {}): TrainerMonData => ({
  species,
  item: 'ITEM_NONE',
  nature: 'NATURE_HARDY',
  ability: 'ABILITY_GUTS',
  evs: { hp: 0, atk: 0, def: 0, spatk: 0, spdef: 0, spe: 0 },
  moves,
  ironPill: false,
  hiddenPowerType: 'TYPE_NORMAL',
  ...overrides,
})

const parties = (mons: TrainerMonData[]) => ({ ace: mons, elite: mons, hell: mons })

const opponent = (mons: TrainerMonData[], overrides: Partial<TrainerData> = {}): TrainerData => ({
  ...data.trainersById.get('TRAINER_SAWYER_1')!,
  noSwitching: true,
  parties: parties(mons),
  ...overrides,
})

/** A RandomSource whose turn-time queue can be reset after createSession (which draws once for the
 * battle-start speed order). `calls` counts every draw since the last `queue`. */
type CtlRng = RandomSource & { calls: number; queue: (values: number[]) => void }
function makeRng(): CtlRng {
  let values: number[] = []
  let i = 0
  const rng = {
    calls: 0,
    random16: () => {
      rng.calls++
      return values[i++] ?? 0
    },
    queue: (next: number[]) => {
      values = next
      i = 0
      rng.calls = 0
    },
  }
  return rng
}

function session(playerMons: PlayerMonSpec[], foeMons: TrainerMonData[], rng: RandomSource): BattleSession {
  return createSession({
    data,
    playerParty: buildPlayerParty(playerMons, 50, data),
    opponentTrainer: opponent(foeMons),
    rng,
  })
}

/** Writes an explicit Speed on both copies of party slot 0 so the turn order is deterministic. */
function patchSpe(s: BattleSession, side: 0 | 1, spe: number): void {
  s.state.sides[side].party[0]!.rawStats.spe = spe
  const active = s.state.battlers[side]
  if (active) active.mon.rawStats.spe = spe
}

const playerOne = (moves: string[], ability?: string, item?: string): PlayerMonSpec[] => [
  { species: 'SPECIES_SNORLAX', level: 50, moves, ...(ability ? { ability } : {}), ...(item ? { item } : {}) },
]

const IDLE = () => mon('SPECIES_SNORLAX', ['MOVE_CELEBRATE'])

/** Drives one player action with no opponent action, after a controllable RNG reset. */
function playerTurn(s: BattleSession, rng: CtlRng, moveId: string, draws: number[]): number {
  rng.queue(draws)
  beginTurn(s)
  stepTurn(s, buildMoveAction(s.state, data, 0, moveId), null)
  return rng.calls
}

function aiScore(s: BattleSession, moveId: string, atk = 1, def = 0): number {
  const deps = aiDamageDepsFor(s.data, s.state, s.inverseBattle)
  return aiCheckBadMove(s.state, atk, def, moveId, 100, deps).score
}

describe('cycle ga6b - cancelled moves run move-end bookkeeping', () => {
  it('sleep, flinch and full paralysis clear lastMove; a normal Tackle records it and an acted-through paralysis keeps it', () => {
    for (const setup of [
      (s: BattleSession) => { s.state.battlers[0]!.mon.status1 = setCounter(0, STATUS1_SLEEP, 3) },
      (s: BattleSession) => { s.state.battlers[0]!.mon.status2 |= STATUS2_FLINCHED },
      (s: BattleSession) => { s.state.battlers[0]!.mon.status1 = STATUS1_PARALYSIS },
    ]) {
      const rng = makeRng()
      const s = session(playerOne(['MOVE_TACKLE']), [IDLE()], rng)
      patchSpe(s, 0, 10)
      patchSpe(s, 1, 200)
      setup(s)
      // Paralysis draws its immobility roll first; 0 cancels (Random() % 4 == 0). Sleep/flinch draw none.
      playerTurn(s, rng, 'MOVE_TACKLE', [0])
      expect(s.state.battlers[0]!.lastMove).toBe(MOVE_UNSET)
    }

    // Negative: a normal Tackle records the move.
    {
      const rng = makeRng()
      const s = session(playerOne(['MOVE_TACKLE']), [IDLE()], rng)
      patchSpe(s, 0, 100)
      patchSpe(s, 1, 10)
      const draws = playerTurn(s, rng, 'MOVE_TACKLE', [])
      expect(s.state.battlers[0]!.lastMove).toBe('MOVE_TACKLE')
      expect(s.state.battlers[1]!.mon.hp).toBeLessThan(s.state.battlers[1]!.mon.maxHp)
      expect(draws).toBeGreaterThan(0) // accuracy + damage rolls
    }

    // Negative: a paralysis roll that is not 0 lets the move through, and lastMove is recorded.
    {
      const rng = makeRng()
      const s = session(playerOne(['MOVE_TACKLE']), [IDLE()], rng)
      patchSpe(s, 0, 100)
      patchSpe(s, 1, 10)
      s.state.battlers[0]!.mon.status1 = STATUS1_PARALYSIS
      playerTurn(s, rng, 'MOVE_TACKLE', [1])
      expect(s.state.battlers[0]!.lastMove).toBe('MOVE_TACKLE')
    }
  })

  it('Encore and Disable score -10 for a faster AI after a sleep/flinch/paralysis cancel', () => {
    const setups: ((s: BattleSession) => void)[] = [
      (s) => { s.state.battlers[0]!.mon.status1 = setCounter(0, STATUS1_SLEEP, 3) },
      (s) => { s.state.battlers[0]!.mon.status2 |= STATUS2_FLINCHED },
      (s) => { s.state.battlers[0]!.mon.status1 = STATUS1_PARALYSIS },
    ]
    for (const setup of setups) {
      const rng = makeRng()
      const s = session(playerOne(['MOVE_TACKLE']), [IDLE()], rng)
      patchSpe(s, 0, 10)
      patchSpe(s, 1, 200) // the AI (battler 1) moves first
      setup(s)
      playerTurn(s, rng, 'MOVE_TACKLE', [0])
      expect(s.state.battlers[0]!.lastMove).toBe(MOVE_UNSET)
      expect(aiScore(s, 'MOVE_ENCORE')).toBe(90)
      expect(aiScore(s, 'MOVE_DISABLE')).toBe(90)
    }

    // Control: the same move was used normally, so the record is not 0xFFFF and there is no -10.
    {
      const rng = makeRng()
      const s = session(playerOne(['MOVE_TACKLE']), [IDLE()], rng)
      patchSpe(s, 0, 10)
      patchSpe(s, 1, 200)
      playerTurn(s, rng, 'MOVE_TACKLE', [])
      expect(s.state.battlers[0]!.lastMove).toBe('MOVE_TACKLE')
      expect(aiScore(s, 'MOVE_ENCORE')).toBe(100)
      expect(aiScore(s, 'MOVE_DISABLE')).toBe(100)
    }
  })

  it('Sucker Punch loses the status-move penalty when the predicted status move was cancelled', () => {
    // Cancelled: the sleeping attacker's Celebrate never leaves lastMove set.
    const cancelledRng = makeRng()
    const cancelled = session(playerOne(['MOVE_CELEBRATE', 'MOVE_TACKLE']), [IDLE()], cancelledRng)
    patchSpe(cancelled, 0, 10)
    patchSpe(cancelled, 1, 200)
    cancelled.state.battlers[0]!.mon.status1 = setCounter(0, STATUS1_SLEEP, 3)
    playerTurn(cancelled, cancelledRng, 'MOVE_CELEBRATE', [])
    expect(cancelled.state.battlers[0]!.lastMove).toBe(MOVE_UNSET)
    cancelledRng.queue([99]) // Random() % 100 < 50 is false: no -5 from the extra roll
    expect(aiScore(cancelled, 'MOVE_SUCKER_PUNCH')).toBe(100)

    // Control: the status move succeeded, so IS_MOVE_STATUS(predictedMove) takes -10.
    const controlRng = makeRng()
    const control = session(playerOne(['MOVE_CELEBRATE', 'MOVE_TACKLE']), [IDLE()], controlRng)
    patchSpe(control, 0, 10)
    patchSpe(control, 1, 200)
    playerTurn(control, controlRng, 'MOVE_CELEBRATE', [])
    expect(control.state.battlers[0]!.lastMove).toBe('MOVE_CELEBRATE')
    controlRng.queue([99])
    expect(aiScore(control, 'MOVE_SUCKER_PUNCH')).toBe(90)
  })

  it('a cancelled Choice holder is not locked in, and a sleep cancel does not update lastPrintedMove', () => {
    const rng = makeRng()
    const s = session(playerOne(['MOVE_TACKLE'], undefined, 'ITEM_CHOICE_BAND'), [IDLE()], rng)
    patchSpe(s, 0, 10)
    patchSpe(s, 1, 200)
    s.state.battlers[0]!.mon.status1 = setCounter(0, STATUS1_SLEEP, 3)
    playerTurn(s, rng, 'MOVE_TACKLE', [])
    expect(s.state.battlers[0]!.choicedMove).toBeNull()
    expect(s.state.battlers[0]!.lastPrintedMove).toBeNull()
    expect(s.state.lastUsedMove).toBeNull()

    // Control: the same Choice holder that uses the move is locked into it and prints it.
    const rng2 = makeRng()
    const c = session(playerOne(['MOVE_TACKLE'], undefined, 'ITEM_CHOICE_BAND'), [IDLE()], rng2)
    patchSpe(c, 0, 100)
    patchSpe(c, 1, 10)
    playerTurn(c, rng2, 'MOVE_TACKLE', [])
    expect(c.state.battlers[0]!.choicedMove).toBe('MOVE_TACKLE')
    expect(c.state.battlers[0]!.lastPrintedMove).toBe('MOVE_TACKLE')
    expect(c.state.lastUsedMove).toBe('MOVE_TACKLE')
  })

  it('a Truant loaf does not update the last-used-move record', () => {
    const rng = makeRng()
    const s = session(playerOne(['MOVE_TACKLE'], 'ABILITY_TRUANT'), [IDLE()], rng)
    patchSpe(s, 0, 100)
    patchSpe(s, 1, 10)
    s.state.battlers[0]!.volatiles.abilityState[0] = 1 // TRUANT's ability slot
    const historyBefore = [...s.state.battleHistory.moveHistory[0]!]
    playerTurn(s, rng, 'MOVE_TACKLE', [])
    // The loafing script ends in moveendto MOVEEND_NEXT_TARGET: cases 9/17 run (obeys false writes
    // lastMove = 0xFFFF) but case 21 (RecordLastUsedMoveBy) and case 30 do not.
    expect(s.state.battlers[0]!.lastMove).toBe(MOVE_UNSET)
    expect(s.state.lastUsedMove).toBeNull()
    expect(s.state.battleHistory.moveHistory[0]).toEqual(historyBefore)
  })
})

describe('cycle ga6b - immunity abilities block damaging moves before accuracy', () => {
  function queenlySession(rng: CtlRng, moveId: string): BattleSession {
    const s = session(playerOne([moveId]), [mon('SPECIES_SNORLAX', ['MOVE_CELEBRATE'], { ability: 'ABILITY_QUEENLY_MAJESTY' })], rng)
    patchSpe(s, 0, 100)
    patchSpe(s, 1, 10)
    return s
  }

  it('a damaging priority move into Queenly Majesty: 0 damage, PP spent, lastMove 0xFFFF, no accuracy draw, lastMoveFailed clear', () => {
    const rng = makeRng()
    const s = queenlySession(rng, 'MOVE_QUICK_ATTACK')
    const ppBefore = s.state.battlers[0]!.mon.pp[0]!
    const hpBefore = s.state.battlers[1]!.mon.hp
    const draws = playerTurn(s, rng, 'MOVE_QUICK_ATTACK', [])
    expect(s.state.battlers[1]!.mon.hp).toBe(hpBefore) // damage 0
    expect(s.state.battlers[0]!.mon.pp[0]).toBe(ppBefore - 1) // the script runs ppreduce
    expect(s.state.battlers[0]!.lastMove).toBe(MOVE_UNSET)
    expect(draws).toBe(0) // the block is before accuracy / secondary / ability draws
    // DazzlingProtected sets no move-result flag (data/battle_scripts_1.s:10134-10141).
    expect(s.state.lastMoveFailed & (1 << 0)).toBe(0)
  })

  it('a damaging sound move into Soundproof: 0 damage, PP spent, lastMove 0xFFFF, no accuracy draw, lastMoveFailed set', () => {
    const rng = makeRng()
    const s = session(playerOne(['MOVE_HYPER_VOICE']), [mon('SPECIES_SNORLAX', ['MOVE_CELEBRATE'], { ability: 'ABILITY_SOUNDPROOF' })], rng)
    patchSpe(s, 0, 100)
    patchSpe(s, 1, 10)
    const ppBefore = s.state.battlers[0]!.mon.pp[0]!
    const hpBefore = s.state.battlers[1]!.mon.hp
    const draws = playerTurn(s, rng, 'MOVE_HYPER_VOICE', [])
    expect(s.state.battlers[1]!.mon.hp).toBe(hpBefore)
    expect(s.state.battlers[0]!.mon.pp[0]).toBe(ppBefore - 1)
    expect(s.state.battlers[0]!.lastMove).toBe(MOVE_UNSET)
    expect(draws).toBe(0)
    // SoundproofProtected sets MOVE_RESULT_DOESNT_AFFECT_FOE (:10122), which is part of moveFailed.
    expect(s.state.lastMoveFailed & (1 << 0)).not.toBe(0)
  })

  it('negative: a non-priority move into Queenly Majesty records normally', () => {
    const rng = makeRng()
    const s = queenlySession(rng, 'MOVE_TACKLE')
    const hpBefore = s.state.battlers[1]!.mon.hp
    const draws = playerTurn(s, rng, 'MOVE_TACKLE', [])
    expect(s.state.battlers[1]!.mon.hp).toBeLessThan(hpBefore)
    expect(s.state.battlers[0]!.lastMove).toBe('MOVE_TACKLE')
    expect(draws).toBeGreaterThan(0)
  })
})

// ---------------------------------------------------------------------------
// Part 3: Copycat / Mirror Move recursing into a predicted Me First
// ---------------------------------------------------------------------------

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
const aiDeps: AiDamageDeps = { ...bridge, moveData: (id) => (moveById.has(id) ? toMoveData(id) : undefined), typeChart: chart, inverseTypeChart: inverseChart, moveBehaviors, battleConstants: natures, holdEffectIds }

function aiMon(overrides: Partial<SimBattleMon> = {}): SimBattleMon {
  return {
    speciesId: 'SPECIES_MUDKIP', rawStats: { atk: 100, def: 90, spatk: 80, spdef: 85, spe: 100 }, moves: ['MOVE_TACKLE', null, null, null],
    pp: [35, 0, 0, 0], hp: 100, maxHp: 100, itemId: null, statStages: [], types: ['NORMAL', 'MYSTERY', 'MYSTERY'], level: 50, nature: 'NATURE_HARDY',
    hiddenPowerType: null, speedDown: false, abilities: { ability: null, innates: [null, null, null] }, gender: 'MALE', status1: 0, status2: 0, ...overrides,
  }
}
function aiState(a: Partial<SimBattleMon> = {}, d: Partial<SimBattleMon> = {}): BattleState {
  return createBattleState({ battlers: [createBattlerState(0, aiMon(a), 0), createBattlerState(1, aiMon(d), 0)], rng: createRandomSource(1) })
}
const FAST_ATK = { rawStats: { atk: 100, def: 90, spatk: 80, spdef: 85, spe: 100 } }
const SLOW_ATK = { rawStats: { atk: 100, def: 90, spatk: 80, spdef: 85, spe: 50 } }
const FAST_DEF = { rawStats: { atk: 100, def: 90, spatk: 80, spdef: 85, spe: 100 } }
const SLOW_DEF = { rawStats: { atk: 100, def: 90, spatk: 80, spdef: 85, spe: 50 } }
function checkBadMove(s: BattleState, moveId: string): { score: number; unmodelled: string[] } {
  return aiCheckBadMove(s, 0, 1, moveId, 100, aiDeps)
}

describe('cycle ga6b - Copycat / Mirror Move with a predicted Me First', () => {
  for (const moveId of ['MOVE_COPYCAT', 'MOVE_MIRROR_MOVE']) {
    it(`${moveId}: a faster defender whose last move is Me First scores -10 with no recursion note`, () => {
      const s = aiState(SLOW_ATK, FAST_DEF)
      s.battlers[1]!.lastMove = 'MOVE_ME_FIRST'
      const r = checkBadMove(s, moveId)
      expect(r.score).toBe(90)
      expect(r.unmodelled.some((u) => u.includes('would never terminate'))).toBe(false)
    })

    it(`${moveId}: with the attacker faster, the inner Me First refusal still raises the note`, () => {
      const s = aiState(FAST_ATK, SLOW_DEF)
      s.battlers[1]!.lastMove = 'MOVE_ME_FIRST'
      const r = checkBadMove(s, moveId)
      expect(r.score).toBe(100)
      expect(r.unmodelled.some((u) => u.includes('would never terminate'))).toBe(true)
    })
  }
})
