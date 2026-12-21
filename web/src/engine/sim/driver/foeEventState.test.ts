/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'

import type { BattleState } from '../state'
import type { PlayerMonSpec } from './buildParty'
import { withFoeLeadBoosts } from './foeEventState'
import { loadSimData } from './loadSimData'
import {
  EMPTY_MODIFIER,
  buildFoeWithOptionalMega,
  isDamagingMove,
  resolveFightContext,
  scoreFoeWithState,
  scoreFoesForSpec,
  setupSpecFight,
  type FightContext,
  type FoeMatchupEntry,
} from './setFightScoring'
import { EV_TEMPLATES } from './solver'

const data = loadSimData()

const SPEC: PlayerMonSpec = {
  species: 'SPECIES_AZUMARILL',
  ability: 'ABILITY_HUGE_POWER',
  nature: 'NATURE_ADAMANT',
  evs: EV_TEMPLATES.atkSpe,
  item: 'ITEM_LIFE_ORB',
  moves: ['MOVE_LIQUIDATION', 'MOVE_SURF', 'MOVE_AQUA_JET', 'MOVE_PLAY_ROUGH'],
}

/** Same loop `scoreFoesForSpec` runs, against a caller-supplied fight context. */
function tableForFight(fight: FightContext, spec: PlayerMonSpec): FoeMatchupEntry[] {
  const { party, session } = setupSpecFight(data, fight, spec, false)
  const damaging = spec.moves.filter((m): m is string => Boolean(m && isDamagingMove(data, m)))
  const foeParty = session.state.sides[1].party
  const entries: FoeMatchupEntry[] = []
  for (let j = 0; j < foeParty.length; j++) {
    const s = buildFoeWithOptionalMega(data, session.state, party[0]!, foeParty[j]!, j, EMPTY_MODIFIER)
    entries.push(scoreFoeWithState(data, s, fight.fightSpec.inverseBattle, damaging))
  }
  return entries
}

function foeStatesForFight(fight: FightContext, spec: PlayerMonSpec): BattleState[] {
  const { party, session } = setupSpecFight(data, fight, spec, false)
  const foeParty = session.state.sides[1].party
  const states: BattleState[] = []
  for (let j = 0; j < foeParty.length; j++) {
    states.push(buildFoeWithOptionalMega(data, session.state, party[0]!, foeParty[j]!, j, EMPTY_MODIFIER))
  }
  return states
}

describe('pl1222f: set builder scores the foe lead with its gym posture boost', () => {
  it('TRAINER_BRAWLY_1 (POSTURE_OFFENSE): the lead has extraAttackLevel 4, every other foe 0', () => {
    const fight = resolveFightContext(data, 'TRAINER_BRAWLY_1')
    expect(fight.fightSpec.battleEvents.some((e) => e.event === 'BATTLE_EVENT_POSTURE_OFFENSE')).toBe(true)
    const { session } = setupSpecFight(data, fight, SPEC, false)
    expect(session.state.battlers[1]!.volatiles.extraAttackLevel).toBe(4)

    const states = foeStatesForFight(fight, SPEC)
    expect(states.length).toBeGreaterThan(1)
    expect(states[0]!.battlers[1]!.volatiles.extraAttackLevel).toBe(4)
    for (let j = 1; j < states.length; j++) {
      expect(states[j]!.battlers[1]!.volatiles.extraAttackLevel).toBe(0)
    }
    // Negative case: the other four extra levels stay 0 everywhere.
    for (const state of states) {
      expect(state.battlers[1]!.volatiles.extraDefenseLevel).toBe(0)
      expect(state.battlers[1]!.volatiles.extraSpAttackLevel).toBe(0)
      expect(state.battlers[1]!.volatiles.extraSpDefenseLevel).toBe(0)
      expect(state.battlers[1]!.volatiles.extraSpeedLevel).toBe(0)
    }

    const table = scoreFoesForSpec(data, 'TRAINER_BRAWLY_1', SPEC)
    expect(table).toHaveLength(states.length)
  })

  it('TRAINER_WINONA_1 (POSTURE_DEFENSE + POSTURE_SPDEF): lead takes less damage, other five foes unchanged', () => {
    const real = scoreFoesForSpec(data, 'TRAINER_WINONA_1', SPEC)
    expect(real).toHaveLength(6)

    const fight = resolveFightContext(data, 'TRAINER_WINONA_1')
    const strippedFight: FightContext = {
      ...fight,
      fightSpec: {
        ...fight.fightSpec,
        battleEvents: fight.fightSpec.battleEvents.filter(
          (e) => e.event !== 'BATTLE_EVENT_POSTURE_DEFENSE' && e.event !== 'BATTLE_EVENT_POSTURE_SPDEF',
        ),
      },
    }
    const stripped = tableForFight(strippedFight, SPEC)
    expect(stripped).toHaveLength(6)

    const realLead = real[0]!.moves['MOVE_LIQUIDATION']!.maxPct
    const strippedLead = stripped[0]!.moves['MOVE_LIQUIDATION']!.maxPct
    expect(realLead).toBeGreaterThan(0)
    expect(realLead).toBeLessThan(strippedLead)

    // Negative case: the five non-lead entries are deep-equal.
    for (let j = 1; j < 6; j++) {
      expect(stripped[j]).toEqual(real[j])
    }
  })

  it('a fight without posture events returns the same state object from withFoeLeadBoosts', () => {
    const fight = resolveFightContext(data, 'TRAINER_SIDNEY')
    const { party, session } = setupSpecFight(data, fight, SPEC, false)
    const foeParty = session.state.sides[1].party
    const state = buildFoeWithOptionalMega(data, session.state, party[0]!, foeParty[0]!, 0, EMPTY_MODIFIER)
    expect(withFoeLeadBoosts(state, session.state, 0)).toBe(state)
  })

  it('withFoeLeadBoosts copies the lead levels without mutating either input and ignores non-lead indices', () => {
    const fight = resolveFightContext(data, 'TRAINER_WINONA_1')
    const { party, session } = setupSpecFight(data, fight, SPEC, false)
    const foeParty = session.state.sides[1].party
    const baseLead = session.state.battlers[1]!
    const before = { ...baseLead.volatiles }
    const built = buildFoeWithOptionalMega(data, session.state, party[0]!, foeParty[0]!, 0, EMPTY_MODIFIER)
    const lead = built.battlers[1]!
    const plain: BattleState = {
      ...built,
      battlers: built.battlers.map((b) =>
        b === lead
          ? {
              ...b,
              volatiles: {
                ...b.volatiles,
                extraAttackLevel: 0,
                extraDefenseLevel: 0,
                extraSpAttackLevel: 0,
                extraSpDefenseLevel: 0,
                extraSpeedLevel: 0,
              },
            }
          : b,
      ),
    }
    const boosted = withFoeLeadBoosts(plain, session.state, 0)
    expect(boosted).not.toBe(plain)
    expect(boosted.battlers[1]!.volatiles.extraDefenseLevel).toBe(4)
    expect(boosted.battlers[1]!.volatiles.extraSpDefenseLevel).toBe(4)
    expect(plain.battlers[1]!.volatiles.extraDefenseLevel).toBe(0)
    // Base state untouched.
    expect(baseLead.volatiles).toEqual(before)

    // Non-lead index: same object back.
    expect(withFoeLeadBoosts(plain, session.state, 1)).toBe(plain)
  })
})
