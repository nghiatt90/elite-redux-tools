/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import type { CSnapshot } from '../../../../../tools/c-engine/ts/bridge'
import { baseSpeciesLookup, createCBridgeGame } from './cEngineBridge'
import { loadSimData } from './loadSimData'
import type { Playbook } from './playbook'
import type { PolicyComparisonFixture } from './policyComparison'

const REPO = resolve(import.meta.dirname, '../../../../../')
const snapAt = (turn: number): CSnapshot =>
  JSON.parse(readFileSync(resolve(REPO, `tools/c-engine/fixtures/f0_role_g1_t${turn}.json`), 'utf8')) as CSnapshot
const fixture = JSON.parse(readFileSync(resolve(REPO, 'docs/battle-sim/role-policy-test-fights.json'), 'utf8')) as PolicyComparisonFixture
const data = loadSimData()
const baseSpecies = baseSpeciesLookup(data)
const fight = fixture.fights[0]!
const t1 = snapAt(1)
type Snap = {
  battlers: Array<{ partyIndex: number; mon: { species: string; hp: number; stats: Record<string, number> } }>
  sides: Array<{ party: Array<{ species: string; hp: number } | null> }>
}

const playbookWith = (trainer: string, rules: Record<string, Playbook['fights'][number]['rules'][string]>, replace: string[]): Playbook => ({
  version: 1,
  fights: [{ trainer, rules, replace }],
})

describe('cEngineBridge playbook config', () => {
  it('turns with the rule move in the converted snapshot and reports its C slot index', () => {
    const playbook = playbookWith(fight.trainer, { SPECIES_SCYTHER_MEGA: [{ do: { move: 'MOVE_KARATE_CHOP' } }] }, [])
    const game = createCBridgeGame({ data, fight, config: 'playbook', playbook, seed: 7, baseSpecies })
    expect(game.lead).toBe(fight.lead)
    const answer = game.turn(t1, 1, 0)
    expect(answer.kind).toBe('move')
    expect(answer.move).toBe('MOVE_KARATE_CHOP')
    expect(answer.slot).toBe(2)
    expect(answer.trace).toBe('playbook:0 MOVE_KARATE_CHOP')
    expect(game.expectimax).toBeNull()
  })

  it('maps a playbook switch target from fixture slot to C party slot', () => {
    const playbook = playbookWith(fight.trainer, { SPECIES_SCYTHER_MEGA: [{ do: { switch: 'SPECIES_STARMIE_MEGA' } }] }, [])
    const game = createCBridgeGame({ data, fight, config: 'playbook', playbook, seed: 7, baseSpecies })
    expect(game.cOrder).toEqual([4, 0, 1, 2, 3, 5])
    // The switch guard skips a target the foe can KO on entry; weaken the foe so
    // the mapped switch target is safe and this test stays about slot mapping.
    const safe = structuredClone(t1) as unknown as Snap
    safe.battlers[1]!.mon.stats.atk = 0
    safe.battlers[1]!.mon.stats.spatk = 0
    const answer = game.turn(safe as unknown as CSnapshot, 1, 0)
    expect(answer.kind).toBe('switch')
    expect(answer.switchTo).toBe(3)
    expect(answer.trace).toBe('playbook:0 SWITCH SPECIES_STARMIE_MEGA')
  })

  it('replace() follows the playbook replace order in C party slots', () => {
    const playbook = playbookWith(fight.trainer, {}, ['SPECIES_KAIOSEA', 'SPECIES_KINGDRA_MEGA'])
    const game = createCBridgeGame({ data, fight, config: 'playbook', playbook, seed: 7, baseSpecies })
    // Kaiosea is fixture slot 1 -> C slot 2; Kingdra is fixture slot 0 -> C slot 1.
    expect(game.replace(t1)).toBe(2)
    const faintKaiosea = structuredClone(t1) as unknown as Snap
    const kaiosea = faintKaiosea.sides[0]!.party.find((p) => p?.species === 'SPECIES_KAIOSEA')!
    kaiosea.hp = 0
    expect(game.replace(faintKaiosea as unknown as CSnapshot)).toBe(1)
  })

  it('throws when config playbook has no playbook', () => {
    expect(() => createCBridgeGame({ data, fight, config: 'playbook', seed: 7, baseSpecies })).toThrow(
      'createCBridgeGame: config playbook needs a playbook',
    )
  })

  it('throws when the fight trainer is absent from the playbook', () => {
    const playbook = playbookWith('TRAINER_NOT_THE_FIGHT', {}, [])
    expect(() => createCBridgeGame({ data, fight, config: 'playbook', playbook, seed: 7, baseSpecies })).toThrow(
      `createPlaybookPolicy: no fight found for trainer "${fight.trainer}"`,
    )
  })
})
