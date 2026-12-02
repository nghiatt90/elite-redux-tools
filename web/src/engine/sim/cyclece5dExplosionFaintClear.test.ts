/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle ce5d: Explosion and Mind Blown defer FaintClearSetData to tryfaintmon BS_ATTACKER
// after the target loop / on miss (data/battle_scripts_1.s:3492-3552).
import { describe, expect, it } from 'vitest'

import {
  DEFAULT_STAT_STAGE,
  NUM_BATTLE_STATS,
  STAT_ACC,
  STAT_ATK,
  STAT_SPATK,
  STATUS2_FOCUS_ENERGY,
  hasFlag,
} from './constants'
import { buildPlayerParty } from './driver/buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { buildMoveAction, createSession, stepTurn, type BattleSession } from './driver/session'
import type { RandomSource } from './state'

const data = loadSimData()

function onesRng(): RandomSource {
  return { random16: () => 1 }
}

function scriptedRng(values: number[], fallback = 1): RandomSource {
  let i = 0
  return { random16: () => (i < values.length ? values[i++]! : fallback) }
}

function foeMon(species: string, ability: string, moves: string[], item = 'ITEM_NONE'): TrainerMonData {
  return {
    species,
    item,
    nature: 'NATURE_HARDY',
    ability,
    evs: { hp: 0, atk: 0, def: 0, spatk: 0, spdef: 0, spe: 0 },
    moves,
    ironPill: false,
    hiddenPowerType: 'TYPE_NORMAL',
  }
}

function trainer(mons: TrainerMonData[], opts: { forcedDouble?: boolean } = {}): TrainerData {
  return {
    ...data.trainersById.get('TRAINER_SAWYER_1')!,
    noSwitching: true,
    forcedDouble: opts.forcedDouble ?? false,
    parties: { ace: mons, elite: mons, hell: mons },
  }
}

function playerParty(
  moveIds: string[],
  count = 1,
  opts: { species?: string; ability?: string | null } = {},
) {
  const party = buildPlayerParty(
    Array.from({ length: count }, () => ({
      species: opts.species ?? 'SPECIES_MUDKIP',
      level: 50,
      moves: moveIds,
    })),
    50,
    data,
  )
  for (const slot of party) {
    slot.abilities = { ability: opts.ability ?? null, innates: [null, null, null] }
  }
  return party
}

function session(
  foeMons: TrainerMonData[],
  playerMoves: string[],
  opts: {
    playerCount?: number
    species?: string
    ability?: string | null
    rng?: RandomSource
    forcedDouble?: boolean
  } = {},
): BattleSession {
  return createSession({
    data,
    playerParty: playerParty(playerMoves, opts.playerCount ?? 1, {
      species: opts.species,
      ability: opts.ability,
    }),
    opponentTrainer: trainer(foeMons, { forcedDouble: opts.forcedDouble }),
    rng: opts.rng ?? onesRng(),
  })
}

function setHp(s: BattleSession, battlerId: number, hp: number, maxHp?: number): void {
  const battler = s.state.battlers[battlerId]!
  battler.mon.hp = hp
  if (maxHp !== undefined) battler.mon.maxHp = maxHp
  else battler.mon.maxHp = Math.max(battler.mon.maxHp, hp)
  const slot = s.state.sides[battlerId & 1].party[battler.partyIndex]
  if (slot) {
    slot.hp = hp
    slot.maxHp = battler.mon.maxHp
  }
}

function expectDefaultStages(s: BattleSession, battlerId: number): void {
  const b = s.state.battlers[battlerId]!
  for (let i = 0; i < NUM_BATTLE_STATS; i++) {
    expect(b.mon.statStages[i]).toBe(DEFAULT_STAT_STAGE)
  }
}

describe('cyclece5d: Explosion & Mind Blown deferred FaintClearSetData', () => {
  it('1. Explosion user at +2 Atk deals +2 damage and clears stages afterwards', () => {
    const foes = [foeMon('SPECIES_SNORLAX', 'ABILITY_NONE', ['MOVE_SPLASH'])]
    const s = session(foes, ['MOVE_EXPLOSION'])
    setHp(s, 1, 500)
    s.state.battlers[0]!.mon.statStages[STAT_ATK] = 8

    // Twin states at +2 and +0 Atk to derive expected damage with onesRng()
    const twinBoosted = session(foes, ['MOVE_EXPLOSION'])
    setHp(twinBoosted, 1, 500)
    twinBoosted.state.battlers[0]!.mon.statStages[STAT_ATK] = 8
    const action = buildMoveAction(twinBoosted.state, data, 0, 'MOVE_EXPLOSION')
    const expectedBoosted = twinBoosted.turnDeps.damage.resolve(twinBoosted.state, 0, 1, action).targetDamage!

    const twinNeutral = session(foes, ['MOVE_EXPLOSION'])
    setHp(twinNeutral, 1, 500)
    const expectedNeutral = twinNeutral.turnDeps.damage.resolve(twinNeutral.state, 0, 1, action).targetDamage!

    expect(expectedBoosted).toBeGreaterThan(expectedNeutral)

    const step = stepTurn(
      s,
      buildMoveAction(s.state, data, 0, 'MOVE_EXPLOSION'),
      buildMoveAction(s.state, data, 1, 'MOVE_SPLASH'),
    )
    const actionOut = step.outcome.actions.find((a) => a.battlerId === 0)!
    expect(actionOut.targetDamage).toBe(expectedBoosted)
    expect(s.state.battlers[0]!.mon.hp).toBe(0)
    expectDefaultStages(s, 0)
  })

  it('1b. Explosion on Protect path faints user and clears stages afterwards', () => {
    const foes = [foeMon('SPECIES_SNORLAX', 'ABILITY_NONE', ['MOVE_PROTECT'])]
    const s = session(foes, ['MOVE_EXPLOSION'])
    setHp(s, 1, 500)
    s.state.battlers[0]!.mon.statStages[STAT_ATK] = 8

    const step = stepTurn(
      s,
      buildMoveAction(s.state, data, 0, 'MOVE_EXPLOSION'),
      buildMoveAction(s.state, data, 1, 'MOVE_PROTECT'),
    )
    const actionOut = step.outcome.actions.find((a) => a.battlerId === 0)!
    expect(actionOut.missed).toBe(true)
    expect(actionOut.targetDamage).toBeNull()
    expect(s.state.battlers[1]!.mon.hp).toBe(500)
    expect(s.state.battlers[0]!.mon.hp).toBe(0)
    expectDefaultStages(s, 0)
  })

  it('2. Mind Blown user at <= 50% HP with STATUS2_FOCUS_ENERGY keeps status2 through damagecalc, then clears it', () => {
    const foes = [foeMon('SPECIES_SNORLAX', 'ABILITY_NONE', ['MOVE_SPLASH'])]
    const s = session(foes, ['MOVE_MIND_BLOWN'])
    setHp(s, 0, 50, 100)
    setHp(s, 1, 500)
    s.state.battlers[0]!.mon.status2 = STATUS2_FOCUS_ENERGY

    // Observe battler 0's status2 when damagecalc runs (before tryfaintmon BS_ATTACKER clears it).
    let status2AtDamageCalc: number | null = null
    const origResolve = s.turnDeps.damage.resolve.bind(s.turnDeps.damage)
    s.turnDeps.damage.resolve = (state, attackerId, targetId, action, context) => {
      if (attackerId === 0) status2AtDamageCalc = state.battlers[0]!.mon.status2
      return origResolve(state, attackerId, targetId, action, context)
    }

    stepTurn(
      s,
      buildMoveAction(s.state, data, 0, 'MOVE_MIND_BLOWN'),
      buildMoveAction(s.state, data, 1, 'MOVE_SPLASH'),
    )

    expect(status2AtDamageCalc).not.toBeNull()
    expect(hasFlag(status2AtDamageCalc!, STATUS2_FOCUS_ENERGY)).toBe(true)
    expect(s.state.battlers[0]!.mon.hp).toBe(0)
    expect(s.state.battlers[0]!.mon.status2).toBe(0)
  })

  it('3. Mind Blown user at <= 50% HP with +2 SpAtk uses +2 SpAtk for damage, then clears stages', () => {
    const foes = [foeMon('SPECIES_SNORLAX', 'ABILITY_NONE', ['MOVE_SPLASH'])]
    const s = session(foes, ['MOVE_MIND_BLOWN'])
    setHp(s, 0, 50, 100)
    setHp(s, 1, 500)
    s.state.battlers[0]!.mon.statStages[STAT_SPATK] = 8

    const twinBoosted = session(foes, ['MOVE_MIND_BLOWN'])
    setHp(twinBoosted, 0, 50, 100)
    setHp(twinBoosted, 1, 500)
    twinBoosted.state.battlers[0]!.mon.statStages[STAT_SPATK] = 8
    const action = buildMoveAction(twinBoosted.state, data, 0, 'MOVE_MIND_BLOWN')
    const expectedBoosted = twinBoosted.turnDeps.damage.resolve(twinBoosted.state, 0, 1, action).targetDamage!

    const twinNeutral = session(foes, ['MOVE_MIND_BLOWN'])
    setHp(twinNeutral, 0, 50, 100)
    setHp(twinNeutral, 1, 500)
    const expectedNeutral = twinNeutral.turnDeps.damage.resolve(twinNeutral.state, 0, 1, action).targetDamage!

    expect(expectedBoosted).toBeGreaterThan(expectedNeutral)

    const step = stepTurn(
      s,
      buildMoveAction(s.state, data, 0, 'MOVE_MIND_BLOWN'),
      buildMoveAction(s.state, data, 1, 'MOVE_SPLASH'),
    )
    const actionOut = step.outcome.actions.find((a) => a.battlerId === 0)!
    expect(actionOut.targetDamage).toBe(expectedBoosted)
    expect(s.state.battlers[0]!.mon.hp).toBe(0)
    expectDefaultStages(s, 0)
  })

  it('4. negative: Mind Blown user > 50% HP survives, keeps +2 SpAtk, and deals +2 damage', () => {
    const foes = [foeMon('SPECIES_SNORLAX', 'ABILITY_NONE', ['MOVE_SPLASH'])]
    const s = session(foes, ['MOVE_MIND_BLOWN'])
    setHp(s, 0, 80, 100)
    setHp(s, 1, 500)
    s.state.battlers[0]!.mon.statStages[STAT_SPATK] = 8

    const twinBoosted = session(foes, ['MOVE_MIND_BLOWN'])
    setHp(twinBoosted, 0, 80, 100)
    setHp(twinBoosted, 1, 500)
    twinBoosted.state.battlers[0]!.mon.statStages[STAT_SPATK] = 8
    const action = buildMoveAction(twinBoosted.state, data, 0, 'MOVE_MIND_BLOWN')
    const expectedBoosted = twinBoosted.turnDeps.damage.resolve(twinBoosted.state, 0, 1, action).targetDamage!

    const step = stepTurn(
      s,
      buildMoveAction(s.state, data, 0, 'MOVE_MIND_BLOWN'),
      null,
    )
    const actionOut = step.outcome.actions.find((a) => a.battlerId === 0)!
    expect(actionOut.targetDamage).toBe(expectedBoosted)
    expect(s.state.battlers[0]!.mon.hp).toBe(30)
    expect(s.state.battlers[0]!.mon.statStages[STAT_SPATK]).toBe(8)
  })

  it('5. negative: Mind Blown with Rock Head or Magic Guard takes no self-damage and keeps stages', () => {
    for (const ability of ['ABILITY_ROCK_HEAD', 'ABILITY_MAGIC_GUARD']) {
      const foes = [foeMon('SPECIES_SNORLAX', 'ABILITY_NONE', ['MOVE_SPLASH'])]
      const s = session(foes, ['MOVE_MIND_BLOWN'], { ability })
      setHp(s, 0, 50, 100)
      setHp(s, 1, 500)
      s.state.battlers[0]!.mon.statStages[STAT_SPATK] = 8

      stepTurn(
        s,
        buildMoveAction(s.state, data, 0, 'MOVE_MIND_BLOWN'),
        null,
      )

      expect(s.state.battlers[0]!.mon.hp).toBe(50)
      expect(s.state.battlers[0]!.mon.statStages[STAT_SPATK]).toBe(8)
    }
  })

  it('6. Explosion on a miss (BattleScript_ExplosionMissed :3529-3535) faints user and clears stages', () => {
    const foes = [foeMon('SPECIES_SNORLAX', 'ABILITY_NONE', ['MOVE_SPLASH'])]
    // -6 accuracy (3/9 = 33%); first RNG draw 99 -> 99 % 100 >= 33 -> miss.
    const s = session(foes, ['MOVE_EXPLOSION'], { rng: scriptedRng([99]) })
    setHp(s, 1, 500)
    s.state.battlers[0]!.mon.statStages[STAT_ACC] = 0
    s.state.battlers[0]!.mon.statStages[STAT_ATK] = 8

    const step = stepTurn(
      s,
      buildMoveAction(s.state, data, 0, 'MOVE_EXPLOSION'),
      buildMoveAction(s.state, data, 1, 'MOVE_SPLASH'),
    )
    const actionOut = step.outcome.actions.find((a) => a.battlerId === 0)!
    expect(actionOut.missed).toBe(true)
    expect(actionOut.targetDamage).toBeNull()
    expect(s.state.battlers[1]!.mon.hp).toBe(500)
    expect(s.state.battlers[0]!.mon.hp).toBe(0)
    expectDefaultStages(s, 0)
  })

  it('7. doubles: Mind Blown at <= 50% HP hits both foes and ally with +2 SpAtk, then clears stages', () => {
    const foes = [
      foeMon('SPECIES_SNORLAX', 'ABILITY_NONE', ['MOVE_SPLASH']),
      foeMon('SPECIES_SNORLAX', 'ABILITY_NONE', ['MOVE_SPLASH']),
    ]
    const s = session(foes, ['MOVE_MIND_BLOWN'], {
      playerCount: 2,
      forcedDouble: true,
    })
    setHp(s, 0, 50, 100)
    setHp(s, 1, 500)
    setHp(s, 2, 500)
    setHp(s, 3, 500)
    s.state.battlers[0]!.mon.statStages[STAT_SPATK] = 8

    // Derive expected +2 SpAtk spread damage on twin doubles state for battler 1 & 3
    const twinBoosted = session(foes, ['MOVE_MIND_BLOWN'], { playerCount: 2, forcedDouble: true })
    setHp(twinBoosted, 0, 50, 100)
    setHp(twinBoosted, 1, 500)
    setHp(twinBoosted, 2, 500)
    setHp(twinBoosted, 3, 500)
    twinBoosted.state.battlers[0]!.mon.statStages[STAT_SPATK] = 8
    const action = buildMoveAction(twinBoosted.state, data, 0, 'MOVE_MIND_BLOWN')
    const expectedFoe1 = twinBoosted.turnDeps.damage.resolve(twinBoosted.state, 0, 1, action).targetDamage!
    const expectedAlly2 = twinBoosted.turnDeps.damage.resolve(twinBoosted.state, 0, 2, action).targetDamage!
    const expectedFoe3 = twinBoosted.turnDeps.damage.resolve(twinBoosted.state, 0, 3, action).targetDamage!

    const twinNeutral = session(foes, ['MOVE_MIND_BLOWN'], { playerCount: 2, forcedDouble: true })
    setHp(twinNeutral, 0, 50, 100)
    setHp(twinNeutral, 1, 500)
    setHp(twinNeutral, 2, 500)
    setHp(twinNeutral, 3, 500)
    const neutralFoe1 = twinNeutral.turnDeps.damage.resolve(twinNeutral.state, 0, 1, action).targetDamage!

    expect(expectedFoe1).toBeGreaterThan(neutralFoe1)

    const step = stepTurn(
      s,
      buildMoveAction(s.state, data, 0, 'MOVE_MIND_BLOWN'),
      buildMoveAction(s.state, data, 1, 'MOVE_SPLASH'),
      {
        2: null,
        3: buildMoveAction(s.state, data, 3, 'MOVE_SPLASH'),
      },
    )
    const actionOut = step.outcome.actions.find((a) => a.battlerId === 0)!
    expect(actionOut.targets?.map((t) => [t.targetId, t.targetDamage])).toEqual([
      [1, expectedFoe1],
      [2, expectedAlly2],
      [3, expectedFoe3],
    ])
    expect(s.state.battlers[0]!.mon.hp).toBe(0)
    expectDefaultStages(s, 0)
  })
})
