/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it, vi } from 'vitest'

import { PARTY_SIZE } from './constants'
import { buildPlayerParty } from './driver/buildParty'
import type { PlayerMonSpec } from './driver/buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import type { PolicyTraceEntry } from './driver/policyBattle'
import { readPredictions, stateWithReserve } from './driver/rolePolicy'
import type { BattleSession } from './driver/session'
import { beginTurn, cloneSession, createSession, stepTurn } from './driver/session'
import type * as SessionModule from './driver/session'
import {
  createTeamLayer,
  fodderAbilityTriggers,
} from './driver/teamLayer'
import { createRandomSource } from './rng'
import type { BattleState } from './state'

vi.mock('./driver/session', async (importOriginal) => {
  const actual = await importOriginal<typeof SessionModule>()
  return {
    ...actual,
    cloneSession: vi.fn(actual.cloneSession),
    stepTurn: vi.fn(actual.stepTurn),
  }
})

const data = loadSimData()

// ---------------------------------------------------------------------------
// Scaffolding, copied from cycles20icFodderAbilities.test.ts
// ---------------------------------------------------------------------------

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

function session(
  playerMons: PlayerMonSpec[],
  foeMons: TrainerMonData[],
  seed = 1,
  playerReplacement?: (state: BattleState, battlerId: number) => number,
): BattleSession {
  return createSession({
    data,
    playerParty: buildPlayerParty(playerMons, 50, data),
    opponentTrainer: opponent(foeMons),
    rng: createRandomSource(seed),
    ...(playerReplacement ? { playerReplacement } : {}),
  })
}

function patchMon(state: BattleState, side: 0 | 1, partyIndex: number, patch: Record<string, unknown>): void {
  Object.assign(state.sides[side].party[partyIndex]!, patch)
  const active = state.battlers[side]
  if (active && active.partyIndex === partyIndex) Object.assign(active.mon, patch)
}

const OUR_SNORLAX: PlayerMonSpec = { species: 'SPECIES_SNORLAX', level: 50, moves: ['MOVE_BODY_SLAM'] }
const OUR_DONPHAN: PlayerMonSpec = { species: 'SPECIES_DONPHAN', level: 50, moves: ['MOVE_TACKLE'] }

const abilitySlots = (
  ability: string | null,
  innates: [string | null, string | null, string | null] = [null, null, null],
) => ({
  ability,
  innates,
})

interface FodderFixture {
  layer: ReturnType<typeof createTeamLayer>
  s: BattleSession
}

function fodderFixture(foeMons: TrainerMonData[], aggronMoves: string[] = ['MOVE_IRON_HEAD']): FodderFixture {
  const layer = createTeamLayer({
    roles: ['attacker', 'setupSweeper', 'attacker', 'attacker'],
    genes: { switchInSafety: 3 },
  })
  const s = session(
    [OUR_SNORLAX, { species: 'SPECIES_AGGRON', level: 50, moves: aggronMoves }, OUR_DONPHAN, OUR_DONPHAN],
    foeMons,
    1,
    layer.replacement,
  )
  patchMon(s.state, 1, 0, { hp: 150, maxHp: 150 })
  patchMon(s.state, 0, 0, { hp: 20 })
  return { layer, s }
}

describe('cycle s20icb - fodder ability probe, RNG drift and ranking cost', () => {
  it('Moody drift: shifted RNG stream does not read as a gain, and onActionsEnd isolates end-of-turn', () => {
    const { s } = fodderFixture([mon('SPECIES_MACHAMP', ['MOVE_BODY_SLAM'])])
    patchMon(s.state, 0, 3, { hp: 5, abilities: abilitySlots('ABILITY_FLAME_BODY') })
    patchMon(s.state, 1, 0, { abilities: abilitySlots('ABILITY_MOODY') })
    s.state.battlers[1]!.volatiles.isFirstTurn = 0

    beginTurn(s)
    const view = readPredictions(s, 50)
    expect(view.predictedMoveId).toBe('MOVE_BODY_SLAM')

    const reserve = s.state.sides[0].party[3]!
    const withoutReserve = { ...reserve, abilities: abilitySlots(null) }

    const driftSeeds: number[] = []
    for (let seed = 0; seed < 200; seed++) {
      const withProbe = cloneSession(
        { ...s, state: stateWithReserve(s.state, 0, reserve, 3), playerReplacement: () => PARTY_SIZE },
        seed,
      )
      withProbe.turnDeps = { ...withProbe.turnDeps, replacement: undefined }
      stepTurn(withProbe, null, structuredClone(view.predictedAction!))

      const withoutProbe = cloneSession(
        { ...s, state: stateWithReserve(s.state, 0, withoutReserve, 3), playerReplacement: () => PARTY_SIZE },
        seed,
      )
      withoutProbe.turnDeps = { ...withoutProbe.turnDeps, replacement: undefined }
      stepTurn(withoutProbe, null, structuredClone(view.predictedAction!))

      const withFoe = withProbe.state.battlers[1]!
      const withoutFoe = withoutProbe.state.battlers[1]!
      if (withFoe.mon.status1 === 0) {
        let lower = false
        for (let stat = 1; stat <= 7; stat++) {
          if (withFoe.mon.statStages[stat]! < withoutFoe.mon.statStages[stat]!) {
            lower = true
            break
          }
        }
        if (lower) {
          driftSeeds.push(seed)
        }
      }
    }
    expect(driftSeeds.length).toBeGreaterThan(0)

    // Without onActionsEnd isolation in evaluateFodderCandidate, this asserts failure
    // because Moody stat stage drift reads as a gain on driftSeeds.
    expect(fodderAbilityTriggers(s, 3, view, driftSeeds).usable).toEqual([])

    // For one drift seed, verify with onActionsEnd that foe's stat stages are equal between
    // runs at that moment and equal to pre-turn values, while full turn changed at least one.
    const driftSeed = driftSeeds[0]!
    const preTurnStages = [...s.state.battlers[1]!.mon.statStages]
    let withActionsEndStages: number[] | null = null
    let withoutActionsEndStages: number[] | null = null

    const withProbe = cloneSession(
      { ...s, state: stateWithReserve(s.state, 0, reserve, 3), playerReplacement: () => PARTY_SIZE },
      driftSeed,
    )
    withProbe.turnDeps = {
      ...withProbe.turnDeps,
      replacement: undefined,
      onActionsEnd: () => {
        withActionsEndStages = [...withProbe.state.battlers[1]!.mon.statStages]
      },
    }
    stepTurn(withProbe, null, structuredClone(view.predictedAction!))

    const withoutProbe = cloneSession(
      { ...s, state: stateWithReserve(s.state, 0, withoutReserve, 3), playerReplacement: () => PARTY_SIZE },
      driftSeed,
    )
    withoutProbe.turnDeps = {
      ...withoutProbe.turnDeps,
      replacement: undefined,
      onActionsEnd: () => {
        withoutActionsEndStages = [...withoutProbe.state.battlers[1]!.mon.statStages]
      },
    }
    stepTurn(withoutProbe, null, structuredClone(view.predictedAction!))

    expect(withActionsEndStages).toEqual(withoutActionsEndStages)
    expect(withActionsEndStages).toEqual(preTurnStages)
    expect(withProbe.state.battlers[1]!.mon.statStages).not.toEqual(preTurnStages)
  })

  it('positive twin: same fixture with Moody, default seeds triggers Flame Body', () => {
    const { s } = fodderFixture([mon('SPECIES_MACHAMP', ['MOVE_BODY_SLAM'])])
    patchMon(s.state, 0, 3, { hp: 5, abilities: abilitySlots('ABILITY_FLAME_BODY') })
    patchMon(s.state, 1, 0, { abilities: abilitySlots('ABILITY_MOODY') })
    s.state.battlers[1]!.volatiles.isFirstTurn = 0

    beginTurn(s)
    const view = readPredictions(s, 50)
    expect(fodderAbilityTriggers(s, 3, view).usable).toContain('ABILITY_FLAME_BODY')
  })

  it('three fodder slots with one Flame Body holder pick that holder', () => {
    // Three bench fodder slots (2, 3, 4). Priority [2,9,1,0,2] makes the active
    // and slot 4 rank 2, slot 2 rank 1, slot 3 rank 0 (the lowest) and slot 1 the
    // preserve member (and the designated counter, out of the pool). Flame Body
    // sits on slot 4: not the lowest priority, not the preserve member, so only
    // the ability preference can choose it over slot 3.
    const layer = createTeamLayer({
      roles: ['attacker', 'setupSweeper', 'attacker', 'attacker', 'attacker'],
      genes: { sacrificePriority: [2, 9, 1, 0, 2], switchInSafety: 3 },
    })
    const s = session(
      [
        OUR_SNORLAX,
        { species: 'SPECIES_AGGRON', level: 50, moves: ['MOVE_IRON_HEAD'] },
        OUR_DONPHAN,
        OUR_DONPHAN,
        OUR_DONPHAN,
      ],
      [mon('SPECIES_MACHAMP', ['MOVE_BODY_SLAM'])],
      1,
      layer.replacement,
    )
    patchMon(s.state, 1, 0, { hp: 150, maxHp: 150 })
    patchMon(s.state, 0, 0, { hp: 20 })
    for (const slot of [2, 3, 4]) {
      patchMon(s.state, 0, slot, {
        hp: 5,
        abilities: abilitySlots(slot === 4 ? 'ABILITY_FLAME_BODY' : 'ABILITY_GUTS'),
      })
    }
    beginTurn(s)
    const view = readPredictions(s, 50)
    expect(fodderAbilityTriggers(s, 4, view).usable).toContain('ABILITY_FLAME_BODY')
    expect(fodderAbilityTriggers(s, 3, view).usable).toEqual([])
    expect(fodderAbilityTriggers(s, 2, view).usable).toEqual([])

    const trace: PolicyTraceEntry[] = []
    const choice = layer.policy(s, 1, trace)!
    expect(trace[0]!.tags).toEqual(['team', 'sacrifice'])
    expect(choice.action.action).toBe('SWITCH')
    expect(choice.switchTo).toBe(4)
  })
})
