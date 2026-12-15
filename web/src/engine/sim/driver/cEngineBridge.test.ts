import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { diffSnapshot, unconvertedTsPaths, type CSnapshot } from '../../../../../tools/c-engine/ts/bridge'
import {
  baseSpeciesLookup,
  bridgeFixturePath,
  cPartyOrder,
  createCBridgeGame,
  sessionFromSnapshot,
  startLevel,
  unmappedFields,
} from './cEngineBridge'
import { loadSimData } from './loadSimData'
import { buildFightSetup, type PolicyComparisonFixture } from './policyComparison'
import type { Genome } from './roleGa'

// Two real C-engine snapshots of fight 0 (Sidney, fixture lead = slot 4), taken by
// ~/er-c-engine/cbridge.py at the HandleBattleEvents entry of turns 1 and 8.
const REPO = resolve(import.meta.dirname, '../../../../../')
const snapAt = (turn: number): CSnapshot =>
  JSON.parse(readFileSync(resolve(REPO, `tools/c-engine/fixtures/f0_role_g1_t${turn}.json`), 'utf8')) as CSnapshot
const fixture = JSON.parse(readFileSync(resolve(REPO, 'docs/battle-sim/role-policy-test-fights.json'), 'utf8')) as PolicyComparisonFixture
const genome = (
  JSON.parse(readFileSync(resolve(REPO, 'docs/battle-sim/ga-experiment-1-fixed2/TRAINER_SIDNEY-attack-seed1.json'), 'utf8')) as {
    best: { genome: Genome }
  }
).best.genome

const data = loadSimData()
const baseSpecies = baseSpeciesLookup(data)
const fight = fixture.fights[0]!
const setup = buildFightSetup(data, fight)
const t1 = snapAt(1)
const t8 = snapAt(8)
type Snap = { battlers: Array<{ partyIndex: number; mon: Record<string, unknown> }>; sides: Array<{ party: Array<{ species: string; hp: number; pp: number[] } | null> }> }

describe('cEngineBridge', () => {
  it('bridgeFixturePath defaults to the E4 fixture and resolves CBRIDGE_FIXTURE from the repo root', () => {
    expect(bridgeFixturePath({}, '/r')).toBe('/r/docs/battle-sim/role-policy-test-fights.json')
    expect(bridgeFixturePath({ CBRIDGE_FIXTURE: 'docs/battle-sim/other.json' }, '/r')).toBe('/r/docs/battle-sim/other.json')
    expect(bridgeFixturePath({ CBRIDGE_FIXTURE: 'fixtures/x.json' }, '/r')).toBe('/r/fixtures/x.json')
    expect(bridgeFixturePath({ CBRIDGE_FIXTURE: '/tmp/abs.json' }, '/r')).toBe('/tmp/abs.json')
  })

  it('startLevel returns 80 for every default fixture fight', () => {
    expect(fixture.fights.map((f) => startLevel(data, f))).toEqual([80, 80, 80, 80, 80, 80])
  })

  it('startLevel throws for a fight without a level cap', () => {
    expect(() => startLevel(data, { ...fight, trainer: 'TRAINER_NOT_A_TRAINER' })).toThrow(
      'buildFightSetup: unknown trainer TRAINER_NOT_A_TRAINER',
    )
  })

  it('C party order is the lead first, the rest in fixture order', () => {
    expect(cPartyOrder(6, 4)).toEqual([4, 0, 1, 2, 3, 5])
    expect(cPartyOrder(6, 0)).toEqual([0, 1, 2, 3, 4, 5])
  })

  for (const [turn, snap] of [
    [1, t1],
    [8, t8],
  ] as const) {
    it(`turn ${turn}: the rebuilt state carries every mapped C value, party back in fixture order`, () => {
      const session = sessionFromSnapshot(setup, snap, { seed: 1, leadIndex: fight.lead, baseSpecies })
      const { state } = session
      expect(diffSnapshot(state, snap, undefined, baseSpecies)).toEqual([])
      const s = snap as unknown as Snap
      const cOrder = cPartyOrder(6, fight.lead)
      // our party: fixture slot i holds C slot cOrder.indexOf(i)
      state.sides[0].party.forEach((mon, i) => {
        const c = s.sides[0]!.party[cOrder.indexOf(i)]!
        expect(mon.speciesId).toBe(fight.team[i]!.species)
        expect(mon.hp).toBe(c.hp)
        expect(mon.pp).toEqual(c.pp)
      })
      expect(state.battlers[0]!.partyIndex).toBe(cOrder[s.battlers[0]!.partyIndex])
      expect(state.battlers[0]!.mon.hp).toBe(s.battlers[0]!.mon.hp)
      expect(state.battlers[1]!.mon.speciesId).toBe(s.battlers[1]!.mon.species)
      expect(state.battlers[1]!.mon.pp).toEqual(s.battlers[1]!.mon.pp)
      // the opponent party stays in C (= trainers.json) order
      expect(state.sides[1].party.map((p) => p.speciesId)).toEqual(s.sides[1]!.party.map((p) => p?.species ?? null))
    })
  }

  it('carries lastChosenMove and the side ateBerry mask', () => {
    const { state } = sessionFromSnapshot(setup, t8, { seed: 1, leadIndex: fight.lead, baseSpecies })
    expect(state.battlers[0]!.lastChosenMove).toBe('MOVE_BOOMBURST')
    const berry = structuredClone(t8) as unknown as { sides: Array<{ ateBerry: number }> }
    berry.sides[0]!.ateBerry = 1 << 0 // C slot 0 = fixture slot 4 (the lead)
    const ate = sessionFromSnapshot(setup, berry as unknown as CSnapshot, { seed: 1, leadIndex: fight.lead, baseSpecies }).state
    expect(ate.sides[0].ateBerry).toBe(1 << 4)
  })

  it('derives volatiles.flashFire from RESOURCE_FLAG_FLASH_FIRE', () => {
    const lit = structuredClone(t1) as unknown as { battlers: Array<{ resourceFlags: number }> }
    lit.battlers[1]!.resourceFlags = 0x1
    const { state } = sessionFromSnapshot(setup, lit as unknown as CSnapshot, { seed: 1, leadIndex: fight.lead, baseSpecies })
    expect(state.battlers[1]!.volatiles.flashFire).toBe(true)
    expect(state.battlers[0]!.volatiles.flashFire).toBe(false)
  })

  it('every C leaf is either converted or listed in UNMAPPED_C with a reason', () => {
    const fields = unmappedFields(t8)
    expect(fields.filter((f) => f.reason === null)).toEqual([])
    expect(fields.map((f) => f.path)).toContain('glob.rng')
    const { state } = sessionFromSnapshot(setup, t8, { seed: 1, leadIndex: fight.lead, baseSpecies })
    expect(unconvertedTsPaths(state, t8)).toEqual([])
  })

  for (const config of ['role', 'ga', 'expectimax'] as const) {
    it(`${config}: answers in C party slots with a usable move or a live switch target`, () => {
      const game = createCBridgeGame({ data, fight, config, genome: config === 'ga' ? genome : undefined, seed: 7, baseSpecies })
      expect(game.lead).toBe(config === 'ga' ? genome.lead : fight.lead)
      // The turn-1 fixture was played with the hand-tagged lead; for 'ga' only check the answer's shape.
      const answer = game.turn(t1, 1, 0)
      const s = t1 as unknown as Snap
      if (answer.kind === 'move') {
        expect(answer.slot).toBeGreaterThanOrEqual(0)
        expect((s.battlers[0]!.mon.pp as number[])[answer.slot!]).toBeGreaterThan(0)
      } else {
        expect(answer.kind).toBe('switch')
        const target = s.sides[0]!.party[answer.switchTo!]
        expect(target && target.hp > 0 && answer.switchTo !== s.battlers[0]!.partyIndex).toBe(true)
      }
    })
  }

  it('keeps the battler object while the tenure is unchanged and replaces it on a new tenure', () => {
    const game = createCBridgeGame({ data, fight, config: 'role', seed: 7, baseSpecies })
    game.turn(t1, 1, 0)
    const first = game.lastSession()!.state.battlers[0]
    game.turn(t1, 2, 0)
    expect(game.lastSession()!.state.battlers[0]).toBe(first)
    game.turn(t1, 3, 1)
    expect(game.lastSession()!.state.battlers[0]).not.toBe(first)
  })

  it('replacement returns a live benched C slot', () => {
    const game = createCBridgeGame({ data, fight, config: 'role', seed: 7, baseSpecies })
    game.turn(t8, 8, 0)
    const fainted = structuredClone(t8) as unknown as Snap
    fainted.battlers[0]!.mon.hp = 0
    fainted.sides[0]!.party[fainted.battlers[0]!.partyIndex]!.hp = 0
    const slot = game.replace(fainted as unknown as CSnapshot)
    const target = fainted.sides[0]!.party[slot]
    expect(target && target.hp > 0 && slot !== fainted.battlers[0]!.partyIndex).toBe(true)
  })
})
