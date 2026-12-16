/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle pl1217g: playPolicyBattle plays doubles with a caller-supplied joint policy,
// and doublesPolicy.ts provides a ready-made joint-expectimax double policy.
// Setup copied from cycle5eJointExpectimax.test.ts (Tate & Liza 1 is a forced double
// whose session has battlersCount === 4 without a format option).
import { describe, expect, it } from 'vitest'

import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { buildPlayerParty } from './driver/buildParty'
import { legalChoices } from './driver/expectimax'
import type { PlayerChoice } from './driver/expectimax'
import { playPolicyBattle, type PolicyTraceEntry } from './driver/policyBattle'
import {
  DEFAULT_DOUBLES_EXPECTIMAX,
  createJointExpectimaxDoublePolicy,
} from './driver/doublesPolicy'
import type { BattleSession } from './driver/session'

const data = loadSimData()
const tateAndLiza = data.trainersById.get('TRAINER_TATE_AND_LIZA_1')!

const PLAYER_4_MONS = [
  { species: 'SPECIES_SWAMPERT', level: 50, moves: ['MOVE_WATERFALL', 'MOVE_EARTHQUAKE', 'MOVE_ICE_BEAM', 'MOVE_PROTECT'] },
  { species: 'SPECIES_TYRANITAR', level: 50, moves: ['MOVE_ROCK_SLIDE', 'MOVE_CRUNCH', 'MOVE_EARTHQUAKE', 'MOVE_PROTECT'] },
  { species: 'SPECIES_METAGROSS', level: 50, moves: ['MOVE_METEOR_MASH', 'MOVE_BULLET_PUNCH', 'MOVE_PSYCHIC', 'MOVE_PROTECT'] },
  { species: 'SPECIES_SALAMENCE', level: 50, moves: ['MOVE_DRAGON_CLAW', 'MOVE_FLY', 'MOVE_FLAMETHROWER', 'MOVE_PROTECT'] },
]

function make4MonParty() {
  return buildPlayerParty(PLAYER_4_MONS, 50, data)
}

const mon = (species: string, moves: string[]): TrainerMonData => ({
  species,
  item: 'ITEM_NONE',
  nature: 'NATURE_HARDY',
  ability: 'ABILITY_GUTS',
  evs: { hp: 0, atk: 0, def: 0, spatk: 0, spdef: 0, spe: 0 },
  moves,
  ironPill: false,
  hiddenPowerType: 'TYPE_NORMAL',
})

const parties = (mons: TrainerMonData[]) => ({ ace: mons, elite: mons, hell: mons })

const opponent = (mons: TrainerMonData[], overrides: Partial<TrainerData> = {}): TrainerData => ({
  ...data.trainersById.get('TRAINER_SAWYER_1')!,
  noSwitching: true,
  parties: parties(mons),
  ...overrides,
})

describe('cycle pl1217g: playPolicyBattle doubles with a joint policy', () => {
  it('1. doubles without doublePolicy throws the existing error', () => {
    expect(() =>
      playPolicyBattle({
        data,
        playerParty: make4MonParty(),
        opponentTrainer: tateAndLiza,
        tier: 'elite',
        seed: 7,
        policy: () => null,
      }),
    ).toThrow(/doubles are not supported/)
  })

  it('2. doublePolicy is called once per turn and drives both battlers', () => {
    let calls = 0
    const nonNullByTurn: Array<[number, boolean, boolean]> = []
    const doublePolicy = (
      session: BattleSession,
      turn: number,
      _trace: PolicyTraceEntry[],
    ): { 0: PlayerChoice | null; 2: PlayerChoice | null } => {
      calls++
      const pick = (id: 0 | 2): PlayerChoice | null => {
        const battler = session.state.battlers[id]
        if (!battler) return null
        return legalChoices(session, id).find((c) => c.action.action === 'USE_MOVE') ?? null
      }
      const c0 = pick(0)
      const c2 = pick(2)
      nonNullByTurn.push([turn, c0 !== null, c2 !== null])
      return { 0: c0, 2: c2 }
    }

    const result = playPolicyBattle({
      data,
      playerParty: make4MonParty(),
      opponentTrainer: tateAndLiza,
      tier: 'elite',
      seed: 7,
      maxTurns: 30,
      policy: () => null,
      doublePolicy,
    })

    expect(result.turns).toBeGreaterThanOrEqual(1)
    expect(calls).toBe(result.turns)
    expect(nonNullByTurn[0]).toEqual([1, true, true])
  })

  it('3. createJointExpectimaxDoublePolicy plays doubles and traces joint-expectimax', () => {
    const result = playPolicyBattle({
      data,
      playerParty: make4MonParty(),
      opponentTrainer: tateAndLiza,
      tier: 'elite',
      seed: 7,
      maxTurns: 5,
      policy: () => null,
      doublePolicy: createJointExpectimaxDoublePolicy(DEFAULT_DOUBLES_EXPECTIMAX, 7),
    })

    expect(result.turns).toBeGreaterThanOrEqual(1)
    expect(result.trace[0]?.tags).toContain('joint-expectimax')
    expect(result.trace[0]?.turn).toBe(1)
  })

  it('4. singles ignores doublePolicy even when it would throw', () => {
    const stallPolicy = (s: BattleSession) =>
      legalChoices(s).find((c) => c.action.action === 'USE_MOVE') ?? null

    const result = playPolicyBattle({
      data,
      playerParty: buildPlayerParty(
        [{ species: 'SPECIES_SNORLAX', level: 50, moves: ['MOVE_NIGHTMARE'] }],
        50,
        data,
      ),
      opponentTrainer: opponent([mon('SPECIES_MACHAMP', ['MOVE_CELEBRATE'])]),
      seed: 5,
      maxTurns: 5,
      policy: stallPolicy,
      doublePolicy: () => {
        throw new Error('doublePolicy must not be called in singles')
      },
    })

    expect(result.turns).toBe(5)
    expect(result.capped).toBe(true)
  })
})
