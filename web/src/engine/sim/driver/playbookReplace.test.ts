/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'
import { createRandomSource } from '../rng'
import type { PlayerMonSpec } from './buildParty'
import { buildPlayerParty } from './buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './loadSimData'
import { createPlaybookPolicy, type Playbook } from './playbook'
import { guardedReplacement } from './playbookReplace'
import type { BattleSession } from './session'
import { createSession } from './session'
import type { BattleState } from '../state'

const data = loadSimData()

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

const opponent = (mons: TrainerMonData[]): TrainerData => ({
  ...data.trainersById.get('TRAINER_SAWYER_1')!,
  noSwitching: true,
  parties: parties(mons),
})

const PLAYBOOK: Playbook = {
  version: 1,
  fights: [
    {
      trainer: 'TRAINER_SAWYER_1',
      rules: {},
      replace: ['SPECIES_SUNFLORA', 'SPECIES_SNORLAX'],
    },
  ],
}

/** Writes a patch on both the party slot and the active battler holding it. */
function patchMon(state: BattleState, side: 0 | 1, partyIndex: number, patch: Record<string, unknown>): void {
  Object.assign(state.sides[side].party[partyIndex]!, patch)
  const active = state.battlers[side]
  if (active && active.partyIndex === partyIndex) Object.assign(active.mon, patch)
}

function stats(state: BattleState, side: 0 | 1, partyIndex: number): Record<string, number> {
  const active = state.battlers[side]
  if (active && active.partyIndex === partyIndex) return active.mon.rawStats
  return state.sides[side].party[partyIndex]!.rawStats
}

/** Lead Politoed at slot 0, Sunflora (candidate A) at slot 1, Snorlax
 * (candidate B) at slot 2; the foe active is a Naganadel with Sludge Wave. */
function makeSession(aMoves: string[]): BattleSession {
  const playerParty: PlayerMonSpec[] = [
    { species: 'SPECIES_POLITOED', level: 50, moves: ['MOVE_TACKLE'] },
    { species: 'SPECIES_SUNFLORA', level: 50, moves: aMoves },
    { species: 'SPECIES_SNORLAX', level: 50, moves: ['MOVE_TACKLE'] },
  ]
  return createSession({
    data,
    playerParty: buildPlayerParty(playerParty, 50, data),
    opponentTrainer: opponent([mon('SPECIES_NAGANADEL', ['MOVE_SLUDGE_WAVE'])]),
    rng: createRandomSource(1),
  })
}

/** The foe Naganadel is fast and strong enough to KO candidate A (Sunflora),
 * which has paper-thin Sp. Def; candidate B (Snorlax) is bulky against it. */
function threateningFoe(session: BattleSession): BattleSession {
  patchMon(session.state, 1, 0, {
    rawStats: { ...stats(session.state, 1, 0), spatk: 300, spe: 500 },
  })
  patchMon(session.state, 0, 1, {
    rawStats: { ...stats(session.state, 0, 1), spdef: 5, spe: 5 },
  })
  patchMon(session.state, 0, 2, {
    rawStats: { ...stats(session.state, 0, 2), spdef: 2000, spe: 5 },
  })
  return session
}

describe('guardedReplacement - playbook faint replacement skips a pick the foe KOs first', () => {
  it('skips candidate A when the foe outspeeds and KOs it, returning B', () => {
    const session = threateningFoe(makeSession(['MOVE_TACKLE']))
    const { policy, replacement } = createPlaybookPolicy(PLAYBOOK, 'TRAINER_SAWYER_1')
    policy(session, 1, [])

    // Direct guard check: A (slot 1) is unsafe, B (slot 2) is safe.
    expect(guardedReplacement(session, [1, 2])).toBe(2)
    // Default replacement uses the guard.
    expect(replacement(session.state, 0)).toBe(2)
  })

  it('keeps candidate A when A is faster and can KO the foe first', () => {
    const session = threateningFoe(makeSession(['MOVE_ICE_BEAM']))
    // A is faster than the foe and strong enough to KO it.
    patchMon(session.state, 0, 1, {
      rawStats: { ...stats(session.state, 0, 1), spe: 9999, spatk: 9999 },
    })
    const { policy, replacement } = createPlaybookPolicy(PLAYBOOK, 'TRAINER_SAWYER_1')
    policy(session, 1, [])

    expect(guardedReplacement(session, [1, 2])).toBe(1)
    expect(replacement(session.state, 0)).toBe(1)
  })

  it('returns order[0] when every candidate is unsafe', () => {
    const session = threateningFoe(makeSession(['MOVE_TACKLE']))
    // Make B unsafe too: frail and slower than the foe.
    patchMon(session.state, 0, 2, {
      rawStats: { ...stats(session.state, 0, 2), spdef: 5 },
    })
    const { policy, replacement } = createPlaybookPolicy(PLAYBOOK, 'TRAINER_SAWYER_1')
    policy(session, 1, [])

    expect(guardedReplacement(session, [1, 2])).toBe(1)
    expect(replacement(session.state, 0)).toBe(1)
  })

  it('replaceGuard: false returns today\'s unguarded choice', () => {
    const session = threateningFoe(makeSession(['MOVE_TACKLE']))
    const unguarded = createPlaybookPolicy(PLAYBOOK, 'TRAINER_SAWYER_1', { replaceGuard: false })
    unguarded.policy(session, 1, [])
    expect(unguarded.replacement(session.state, 0)).toBe(1)

    // The default guard picks the safe candidate B instead.
    const guarded = createPlaybookPolicy(PLAYBOOK, 'TRAINER_SAWYER_1')
    guarded.policy(session, 1, [])
    expect(guarded.replacement(session.state, 0)).toBe(2)
  })
})
