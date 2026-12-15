/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { createRandomSource } from './rng'
import type { PlayerMonSpec } from './driver/buildParty'
import { loadSimData } from './driver/loadSimData'
import {
  buildFightSetup,
  eligibleRoles,
  type PolicyComparisonFight,
  type PolicyComparisonFixture,
} from './driver/policyComparison'
import { chooseRoleAction } from './driver/rolePolicy'
import { createSession } from './driver/session'
import { roleTagsFor } from './driver/trialSolve'

const data = loadSimData()
const fixture = JSON.parse(
  readFileSync(resolve(import.meta.dirname, '../../../../docs/battle-sim/role-policy-test-fights.json'), 'utf8'),
) as PolicyComparisonFixture
const glaciaStall = fixture.fights.find((f) => f.trainer === 'TRAINER_GLACIA' && f.kind === 'stall')!

function setsFromTeam(fight: PolicyComparisonFight): PlayerMonSpec[] {
  return fight.team.map((m) => ({
    species: m.species,
    ability: m.ability,
    item: m.item,
    nature: m.nature,
    evs: m.evs,
    moves: [...m.moves],
    ironPill: m.ironPill,
  }))
}

describe('cyclerpC: no attacker role on a mon with no damaging move', () => {
  it('(1) Glacia-stall Tangrowth is not attacker or setupSweeper, still staller', () => {
    const setup = buildFightSetup(data, glaciaStall)
    const slot = setup.party.findIndex((m) => m.speciesId === 'SPECIES_TANGROWTH')
    expect(slot).toBe(4)

    // Prove the fixture: all four moves are STATUS.
    for (const moveId of ['MOVE_LEECH_SEED', 'MOVE_SUBSTITUTE', 'MOVE_DRAIN_BRAIN', 'MOVE_PROTECT']) {
      expect(data.dataContext.move(moveId)?.split).toBe('STATUS')
    }

    const roles = eligibleRoles(setup, slot)
    expect(roles).not.toContain('attacker')
    expect(roles).not.toContain('setupSweeper')
    expect(roles).toContain('staller')
    expect(roles).toEqual(['staller'])
  })

  it('(2) positive controls: every mon with a damaging move keeps attacker; Sidney spot-checks', () => {
    const setup = buildFightSetup(data, glaciaStall)
    for (const species of [
      'SPECIES_LICKILICKY',
      'SPECIES_WEEZING',
      'SPECIES_RHYPERIOR',
      'SPECIES_BLISSEY',
      'SPECIES_KANGASKHAN_MEGA',
    ]) {
      const slot = setup.party.findIndex((m) => m.speciesId === species)
      expect(slot).toBeGreaterThanOrEqual(0)
      expect(eligibleRoles(setup, slot)).toContain('attacker')
    }

    const sidney = fixture.fights.find((f) => f.trainer === 'TRAINER_SIDNEY')!
    const sidneySetup = buildFightSetup(data, sidney)
    const mrMime = sidneySetup.party.findIndex((m) => m.speciesId === 'SPECIES_MR_MIME')
    const kingdra = sidneySetup.party.findIndex((m) => m.speciesId === 'SPECIES_KINGDRA_MEGA')
    const scyther = sidneySetup.party.findIndex((m) => m.speciesId === 'SPECIES_SCYTHER_MEGA')
    expect(eligibleRoles(sidneySetup, mrMime)).toEqual(['attacker', 'pivot', 'setupSweeper', 'support'])
    expect(eligibleRoles(sidneySetup, kingdra)).toEqual(['attacker', 'support'])
    expect(eligibleRoles(sidneySetup, scyther)).toEqual(['attacker'])
  })

  it('(3) a status-only mon with no other eligible role keeps attacker', () => {
    const customFight: PolicyComparisonFight = {
      ...glaciaStall,
      team: glaciaStall.team.map((m) =>
        m.species === 'SPECIES_TANGROWTH'
          ? { ...m, moves: ['MOVE_TAIL_WHIP', 'MOVE_LEER', 'MOVE_STRING_SHOT', 'MOVE_SCREECH'] }
          : m,
      ),
    }
    for (const moveId of ['MOVE_TAIL_WHIP', 'MOVE_LEER', 'MOVE_STRING_SHOT', 'MOVE_SCREECH']) {
      expect(data.dataContext.move(moveId)?.split).toBe('STATUS')
    }
    const setup = buildFightSetup(data, customFight)
    const slot = setup.party.findIndex((m) => m.speciesId === 'SPECIES_TANGROWTH')
    expect(eligibleRoles(setup, slot)).toEqual(['attacker'])
  })

  it('(4) roleTagsFor falls back to the first eligible role when the fixture role is ineligible', () => {
    const sets = setsFromTeam(glaciaStall)
    const tangrowthSlot = sets.findIndex((s) => s.species === 'SPECIES_TANGROWTH')

    for (const role of ['attacker', 'sweeper']) {
      const customFixture: PolicyComparisonFixture = {
        ...fixture,
        fights: fixture.fights.map((f) =>
          f.trainer === 'TRAINER_GLACIA' && f.kind === 'stall'
            ? { ...f, team: f.team.map((m) => (m.species === 'SPECIES_TANGROWTH' ? { ...m, role } : m)) }
            : f,
        ),
      }
      const tags = roleTagsFor(
        data,
        { trainers: ['TRAINER_GLACIA'], kind: 'stall' },
        sets,
        customFixture,
      )['TRAINER_GLACIA']!
      expect(tags[tangrowthSlot]).toEqual({ role: 'staller' })
    }
  })

  it('(5) roleTagsFor falls back for a mon missing from the fixture entry', () => {
    const sets = setsFromTeam(glaciaStall)
    const tangrowthSlot = sets.findIndex((s) => s.species === 'SPECIES_TANGROWTH')

    const customFixture: PolicyComparisonFixture = {
      ...fixture,
      fights: fixture.fights.map((f) =>
        f.trainer === 'TRAINER_GLACIA' && f.kind === 'stall'
          ? { ...f, team: f.team.filter((m) => m.species !== 'SPECIES_TANGROWTH') }
          : f,
      ),
    }
    const customTags = roleTagsFor(
      data,
      { trainers: ['TRAINER_GLACIA'], kind: 'stall' },
      sets,
      customFixture,
    )['TRAINER_GLACIA']!
    expect(customTags[tangrowthSlot]).toEqual({ role: 'staller' })

    const baseTags = roleTagsFor(
      data,
      { trainers: ['TRAINER_GLACIA'], kind: 'stall' },
      sets,
      fixture,
    )['TRAINER_GLACIA']!
    for (let slot = 0; slot < sets.length; slot++) {
      if (slot === tangrowthSlot) continue
      expect(customTags[slot]).toEqual(baseTags[slot])
    }
  })

  it('(6) other slots keep their fixture tags', () => {
    const sets = setsFromTeam(glaciaStall)
    const tags = roleTagsFor(
      data,
      { trainers: ['TRAINER_GLACIA'], kind: 'stall' },
      sets,
      fixture,
    )['TRAINER_GLACIA']!
    expect(tags[0]).toEqual({ role: 'staller' })
    expect(tags[1]).toEqual({ role: 'leadHazard', fallbackRole: 'staller' })
    expect(tags[2]).toEqual({ role: 'setupSweeper' })
    expect(tags[3]).toEqual({ role: 'staller' })
    expect(tags[4]).toEqual({ role: 'staller' })
    expect(tags[5]).toEqual({ role: 'attacker' })
  })

  it('(7) a status-only leadHazard mon with fallbackRole attacker stalls once hazards are up', () => {
    const setup = buildFightSetup(data, glaciaStall)
    const slot = setup.party.findIndex((m) => m.speciesId === 'SPECIES_TANGROWTH')
    const session = createSession({
      data: setup.data,
      playerParty: setup.party,
      opponentTrainer: setup.trainer,
      tier: setup.tier,
      leadIndex: slot,
      rng: createRandomSource(0),
      format: setup.fightSpec.format,
      inverseBattle: setup.fightSpec.inverseBattle,
      battleEvents: setup.fightSpec.battleEvents,
      startFieldEffects: setup.fightSpec.startFieldEffects,
    })

    const withAttacker = chooseRoleAction(session, 'leadHazard', { fallbackRole: 'attacker' })
    const withStaller = chooseRoleAction(session, 'leadHazard', { fallbackRole: 'staller' })
    expect(withAttacker).toEqual(withStaller)
  })

  it('(8) a status-only support mon with fallbackRole attacker stalls once support is done', () => {
    const setup = buildFightSetup(data, glaciaStall)
    const slot = setup.party.findIndex((m) => m.speciesId === 'SPECIES_TANGROWTH')
    const session = createSession({
      data: setup.data,
      playerParty: setup.party,
      opponentTrainer: setup.trainer,
      tier: setup.tier,
      leadIndex: slot,
      rng: createRandomSource(0),
      format: setup.fightSpec.format,
      inverseBattle: setup.fightSpec.inverseBattle,
      battleEvents: setup.fightSpec.battleEvents,
      startFieldEffects: setup.fightSpec.startFieldEffects,
    })

    const withAttacker = chooseRoleAction(session, 'support', { fallbackRole: 'attacker' })
    const withStaller = chooseRoleAction(session, 'support', { fallbackRole: 'staller' })
    expect(withAttacker).toEqual(withStaller)
  })
})
