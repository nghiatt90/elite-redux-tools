/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it, vi } from 'vitest'

import { PARTY_SIZE } from './constants'
import { buildPlayerParty } from './driver/buildParty'
import type { PlayerMonSpec } from './driver/buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { readPredictions, stateWithReserve } from './driver/rolePolicy'
import type { BattleSession } from './driver/session'
import { beginTurn, cloneSession, createSession, stepTurn } from './driver/session'
import type * as SessionModule from './driver/session'
import {
  createTeamLayer,
  fodderAbilityTriggers,
  monUsefulness,
  rankBenchFodder,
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

  it('cost of rankBenchFodder: early return on single slot and single usefulness evaluation on three slots', () => {
    const { s } = fodderFixture([mon('SPECIES_MACHAMP', ['MOVE_BODY_SLAM'])])
    patchMon(s.state, 0, 3, { hp: 5, abilities: abilitySlots('ABILITY_FLAME_BODY') })
    beginTurn(s)
    const view = readPredictions(s, 50)

    // Single slot whose mon has Flame Body: returns [3] without calling cloneSession or stepTurn
    vi.mocked(cloneSession).mockClear()
    vi.mocked(stepTurn).mockClear()
    expect(rankBenchFodder(s, [3], view)).toEqual([3])
    expect(vi.mocked(cloneSession)).not.toHaveBeenCalled()
    expect(vi.mocked(stepTurn)).not.toHaveBeenCalled()

    // Three bench slots with ABILITY_GUTS and null innates
    const layer5 = createTeamLayer({
      roles: ['attacker', 'setupSweeper', 'attacker', 'attacker', 'attacker'],
      genes: { switchInSafety: 3 },
    })
    const s5 = session(
      [
        OUR_SNORLAX,
        { species: 'SPECIES_AGGRON', level: 50, moves: ['MOVE_IRON_HEAD'] },
        OUR_DONPHAN,
        OUR_DONPHAN,
        OUR_DONPHAN,
      ],
      [mon('SPECIES_MACHAMP', ['MOVE_BODY_SLAM'])],
      1,
      layer5.replacement,
    )
    patchMon(s5.state, 1, 0, { hp: 150, maxHp: 150 })
    patchMon(s5.state, 0, 0, { hp: 20 })
    patchMon(s5.state, 0, 2, { hp: 30, abilities: abilitySlots('ABILITY_GUTS') })
    patchMon(s5.state, 0, 3, { hp: 10, abilities: abilitySlots('ABILITY_GUTS') })
    patchMon(s5.state, 0, 4, { hp: 20, abilities: abilitySlots('ABILITY_GUTS') })
    beginTurn(s5)
    const view5 = readPredictions(s5, 50)

    vi.mocked(cloneSession).mockClear()
    vi.mocked(stepTurn).mockClear()
    const u2 = monUsefulness(s5, 2, view5)
    const clones2 = vi.mocked(cloneSession).mock.calls.length
    const steps2 = vi.mocked(stepTurn).mock.calls.length

    vi.mocked(cloneSession).mockClear()
    vi.mocked(stepTurn).mockClear()
    const u3 = monUsefulness(s5, 3, view5)
    const clones3 = vi.mocked(cloneSession).mock.calls.length
    const steps3 = vi.mocked(stepTurn).mock.calls.length

    vi.mocked(cloneSession).mockClear()
    vi.mocked(stepTurn).mockClear()
    const u4 = monUsefulness(s5, 4, view5)
    const clones4 = vi.mocked(cloneSession).mock.calls.length
    const steps4 = vi.mocked(stepTurn).mock.calls.length

    expect(u3.damageFraction).toBeLessThan(u4.damageFraction)
    expect(u4.damageFraction).toBeLessThan(u2.damageFraction)

    const sumClones = clones2 + clones3 + clones4
    const sumSteps = steps2 + steps3 + steps4

    vi.mocked(cloneSession).mockClear()
    vi.mocked(stepTurn).mockClear()
    const ranked = rankBenchFodder(s5, [2, 3, 4], view5)
    expect(ranked).toEqual([3, 4, 2])
    expect(vi.mocked(cloneSession)).toHaveBeenCalledTimes(sumClones)
    expect(vi.mocked(stepTurn)).toHaveBeenCalledTimes(sumSteps)
  })
})
