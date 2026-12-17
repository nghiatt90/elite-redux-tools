/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'

import { createRandomSource } from '../rng'
import type { BattleState } from '../state'
import { buildPlayerParty, type PlayerMonSpec } from './buildParty'
import { counterCommitHolds } from './counterCommit'
import { loadSimData, type TrainerData, type TrainerMonData } from './loadSimData'
import type { PolicyTraceEntry } from './policyBattle'
import { readPredictions } from './rolePolicy'
import { beginTurn, createSession, type BattleSession } from './session'
import type { TeamGenes } from './teamBench'
import { createTeamLayer } from './teamFactory'
import { ruleSacrifice } from './teamFodder'
import { DEFAULT_TEAM_GENES } from './teamGenes'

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

function session(playerMons: PlayerMonSpec[], foeMons: TrainerMonData[], leadIndex: number): BattleSession {
  return createSession({
    data,
    playerParty: buildPlayerParty(playerMons, 50, data),
    opponentTrainer: opponent(foeMons),
    rng: createRandomSource(1),
    leadIndex,
  })
}

function patchMon(state: BattleState, side: 0 | 1, partyIndex: number, patch: Record<string, unknown>): void {
  Object.assign(state.sides[side].party[partyIndex]!, patch)
  const active = state.battlers[side]
  if (active && active.partyIndex === partyIndex) Object.assign(active.mon, patch)
}

const OUR_TEAM: PlayerMonSpec[] = [
  { species: 'SPECIES_SNORLAX', level: 50, moves: ['MOVE_CELEBRATE'] },
  { species: 'SPECIES_AGGRON', level: 50, moves: ['MOVE_IRON_HEAD'] },
  { species: 'SPECIES_MACHAMP', level: 50, moves: ['MOVE_CLOSE_COMBAT'] },
]
const THEIR_MACHAMP = (): TrainerMonData => mon('SPECIES_MACHAMP', ['MOVE_BODY_SLAM'])

// Counter first, sacrifice second, so the sacrifice purpose is the next purpose
// reached when the counter purpose does not fire on the following turn.
const GENES: TeamGenes = {
  ...DEFAULT_TEAM_GENES,
  purposeOrder: ['counter', 'sacrifice', 'preserve', 'doubleSwitch', 'entryAbility', 'support', 'ppLoop'],
  switchInSafety: 20,
}

describe('pl1217bb: counterCommitHolds', () => {
  it('holds only for the same pair of active party slots', () => {
    const commit = { ourSlot: 1, theirSlot: 0 }
    expect(counterCommitHolds(commit, 1, 0)).toBe(true)
    expect(counterCommitHolds(null, 1, 0)).toBe(false)
    expect(counterCommitHolds(commit, 2, 0)).toBe(false)
    expect(counterCommitHolds(commit, 1, 1)).toBe(false)
  })
})

describe('pl1217bb: a counter just switched in is not switched out by sacrifice vs the same foe', () => {
  it('skips the sacrifice purpose for a mon the counter purpose just brought in', () => {
    const layer = createTeamLayer({ roles: ['attacker', 'attacker', 'attacker'], genes: GENES })

    // Turn 1: Snorlax (slot 0) faces Machamp; the counter purpose switches safe
    // counter Aggron (slot 1) in against foe party slot 0.
    const t1 = session(OUR_TEAM, [THEIR_MACHAMP()], 0)
    patchMon(t1.state, 0, 0, { hp: 80 })
    patchMon(t1.state, 1, 0, { hp: 128 })
    beginTurn(t1)
    const trace1: PolicyTraceEntry[] = []
    const choice1 = layer.policy(t1, 1, trace1)!
    expect(trace1[0]?.tags).toEqual(['team', 'counter'])
    expect(choice1.action.action).toBe('SWITCH')
    expect(choice1.switchTo).toBe(1)

    // Turn 2: the counter (Aggron, slot 1) is active against the same Machamp.
    // The unguarded sacrifice rule would switch it out for Snorlax (slot 0):
    // Machamp on the bench is a good counter that cannot enter safely.
    const t2 = session(OUR_TEAM, [THEIR_MACHAMP()], 1)
    patchMon(t2.state, 1, 0, { hp: 128 })
    beginTurn(t2)
    const view = readPredictions(t2, 20)
    expect(view.predictedMoveId).toBe('MOVE_BODY_SLAM')
    const direct = ruleSacrifice(t2, view, GENES, new Set(), false)
    expect(direct).not.toBeNull()
    expect(direct!.choice.action.action).toBe('SWITCH')
    expect(direct!.choice.switchTo).toBeDefined()

    const trace2: PolicyTraceEntry[] = []
    layer.policy(t2, 2, trace2)
    expect(trace2.some((entry) => entry.tags[0] === 'team' && entry.tags[1] === 'sacrifice')).toBe(false)
  })
})
