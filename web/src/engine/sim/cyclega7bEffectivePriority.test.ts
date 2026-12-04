/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle ga7b: effective priority must count Grassy Glide's terrain bonus and
// Mycelium Might's goes-last rule, and Higher Rank must read the effective
// (not the declared) priority.
//
// GetMovePriority (battle_main.c:4257-4292) reads, live:
//   - EFFECT_GRASSY_GLIDE: +1 when IsBattlerTerrainAffected(battler,
//     STATUS_FIELD_GRASSY_TERRAIN) (:4266).
// MYCELIUM_MIGHT_AFFECTED (:4294-4295) is a status move that does not target the
// user, and GetMoveSpeed (:4319) adds it to goesLast -- it does NOT change priority.
// Higher Rank's onOffensiveMultiplier is `GetMovePriority(...) > 0 -> MUL(1.2)`
// (abilities.cc:8246-8251), with no gProcessingExtraAttacks check.
import { describe, expect, it } from 'vitest'

import { STATUS4_CUTTHROAT, STATUS_FIELD_GRASSY_TERRAIN } from './constants'
import { buildPlayerParty } from './driver/buildParty'
import type { PlayerMonSpec } from './driver/buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { ourDamageRange } from './driver/policyInputs'
import { beginTurn, buildMoveAction, createSession } from './driver/session'
import type { BattleSession } from './driver/session'
import { createRandomSource } from './rng'
import { buildTurnOrderContext } from './turn'
import { getMovePriority, getWhoStrikesFirst } from './turnOrder'

const data = loadSimData()

const mon = (species: string, moves: string[], ability = 'ABILITY_LIMBER'): TrainerMonData => ({
  species,
  item: 'ITEM_NONE',
  nature: 'NATURE_HARDY',
  ability,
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

function session(player: PlayerMonSpec, foe: TrainerMonData): BattleSession {
  return createSession({
    data,
    playerParty: buildPlayerParty([player], 50, data),
    opponentTrainer: opponent([foe]),
    rng: createRandomSource(1),
  })
}

function speeds(s: BattleSession, player: number, foe: number): void {
  s.state.battlers[0]!.mon.rawStats.spe = player
  s.state.battlers[1]!.mon.rawStats.spe = foe
}

/** The two actions the turn order compares, both built through session.ts's own
 * view builder so the fields under test are the ones the sim really carries. */
function actions(s: BattleSession, playerMove: string, foeMove: string) {
  const player = buildMoveAction(s.state, s.data, 0, playerMove, s.turnDeps.damage, 1)
  const foe = buildMoveAction(s.state, s.data, 1, foeMove, s.turnDeps.damage, 0)
  return { player, foe }
}

function firstOf(s: BattleSession, playerMove: string, foeMove: string): 0 | 1 {
  const { player, foe } = actions(s, playerMove, foeMove)
  return getWhoStrikesFirst(
    s.state,
    0,
    1,
    [player, foe],
    false,
    buildTurnOrderContext(s.state, s.turnDeps),
    s.data.statStageRatios,
  )
}

describe('cycle ga7b - effective priority (Grassy Glide, Mycelium Might, Higher Rank)', () => {
  it('a slower grounded Grassy Glide user moves first only in Grassy Terrain', () => {
    // battle_main.c:4266. Snorlax (Normal) is grounded; its speed is lowered and
    // the foe's raised below the stat-stage table so priority alone decides.
    const s = session(
      { species: 'SPECIES_SNORLAX', level: 50, moves: ['MOVE_GRASSY_GLIDE'], ability: 'ABILITY_LIMBER' },
      mon('SPECIES_SNORLAX', ['MOVE_TACKLE']),
    )
    beginTurn(s)
    speeds(s, 10, 200)

    // Terrain up: the view resolves "would Grassy Terrain affect this battler",
    // and getMovePriority sees the field bit -> effective priority 1.
    s.state.field.statuses |= STATUS_FIELD_GRASSY_TERRAIN
    const withTerrain = actions(s, 'MOVE_GRASSY_GLIDE', 'MOVE_TACKLE')
    expect(withTerrain.player.chosenMove!.isGrassyTerrainAffected).toBe(true)
    expect(getMovePriority(s.state, 0, withTerrain.player.chosenMove!, 1)).toBe(1)
    expect(firstOf(s, 'MOVE_GRASSY_GLIDE', 'MOVE_TACKLE')).toBe(0)

    // Negative: no terrain, same speeds -> the slower user moves second.
    s.state.field.statuses &= ~STATUS_FIELD_GRASSY_TERRAIN
    const noTerrain = actions(s, 'MOVE_GRASSY_GLIDE', 'MOVE_TACKLE')
    expect(noTerrain.player.chosenMove!.isGrassyTerrainAffected).toBe(true)
    expect(getMovePriority(s.state, 0, noTerrain.player.chosenMove!, 1)).toBe(0)
    expect(firstOf(s, 'MOVE_GRASSY_GLIDE', 'MOVE_TACKLE')).toBe(1)
  })

  it('a Flying user gets no Grassy Glide bonus, so it still moves second', () => {
    // IsBattlerTerrainAffected also requires grounding (battle_util.c:4901-4928).
    // Skarmory (Steel/Flying) is airborne, so the field bit alone is not enough.
    const s = session(
      { species: 'SPECIES_SKARMORY', level: 50, moves: ['MOVE_GRASSY_GLIDE'], ability: 'ABILITY_LIMBER' },
      mon('SPECIES_SNORLAX', ['MOVE_TACKLE']),
    )
    beginTurn(s)
    speeds(s, 10, 200)
    s.state.field.statuses |= STATUS_FIELD_GRASSY_TERRAIN

    const { player } = actions(s, 'MOVE_GRASSY_GLIDE', 'MOVE_TACKLE')
    expect(player.chosenMove!.isGrassyTerrainAffected).toBe(false)
    expect(getMovePriority(s.state, 0, player.chosenMove!, 1)).toBe(0)
    expect(firstOf(s, 'MOVE_GRASSY_GLIDE', 'MOVE_TACKLE')).toBe(1)
  })

  it('drops the bonus when the terrain is cleared after the move is chosen', () => {
    // The view is built at selection time; GetMovePriority is read at use time.
    const s = session(
      { species: 'SPECIES_SNORLAX', level: 50, moves: ['MOVE_GRASSY_GLIDE'], ability: 'ABILITY_LIMBER' },
      mon('SPECIES_SNORLAX', ['MOVE_TACKLE']),
    )
    beginTurn(s)
    s.state.field.statuses |= STATUS_FIELD_GRASSY_TERRAIN
    const { player } = actions(s, 'MOVE_GRASSY_GLIDE', 'MOVE_TACKLE')
    expect(player.chosenMove!.isGrassyTerrainAffected).toBe(true)
    expect(getMovePriority(s.state, 0, player.chosenMove!, 1)).toBe(1)

    s.state.field.statuses &= ~STATUS_FIELD_GRASSY_TERRAIN
    expect(getMovePriority(s.state, 0, player.chosenMove!, 1)).toBe(0)
  })

  it('Queenly Majesty blocks Grassy Glide in the terrain and not without it', () => {
    // Queenly Majesty's onImmune is `GetMovePriority(attacker, move, battler) > 0`
    // (abilities.cc:2981-2991), so the terrain +1 is what makes it block.
    const s = session(
      { species: 'SPECIES_SNORLAX', level: 50, moves: ['MOVE_GRASSY_GLIDE'], ability: 'ABILITY_LIMBER' },
      mon('SPECIES_SNORLAX', ['MOVE_TACKLE'], 'ABILITY_QUEENLY_MAJESTY'),
    )
    beginTurn(s)

    s.state.field.statuses |= STATUS_FIELD_GRASSY_TERRAIN
    const inTerrain = ourDamageRange(s, 'MOVE_GRASSY_GLIDE', 0, 1)!
    expect(inTerrain.isImmune).toBe(true)
    expect(inTerrain.rolls.every((r) => r === 0)).toBe(true)

    s.state.field.statuses &= ~STATUS_FIELD_GRASSY_TERRAIN
    const noTerrain = ourDamageRange(s, 'MOVE_GRASSY_GLIDE', 0, 1)!
    expect(noTerrain.isImmune).toBe(false)
    expect(noTerrain.rolls.some((r) => r > 0)).toBe(true)
  })

  it('a faster Mycelium Might holder goes last with a foe-target status move only', () => {
    // MYCELIUM_MIGHT_AFFECTED (battle_main.c:4294-4295): status, not USER-target.
    // GetMoveSpeed (:4319) folds it into goesLast, not priority.
    const s = session(
      {
        species: 'SPECIES_SNORLAX',
        level: 50,
        moves: ['MOVE_TOXIC', 'MOVE_SWORDS_DANCE', 'MOVE_TACKLE'],
        ability: 'ABILITY_MYCELIUM_MIGHT',
      },
      mon('SPECIES_SNORLAX', ['MOVE_TACKLE']),
    )
    beginTurn(s)
    speeds(s, 200, 10)

    const toxic = actions(s, 'MOVE_TOXIC', 'MOVE_TACKLE')
    expect(toxic.player.chosenMove!.myceliumMightAffected).toBe(true)
    expect(firstOf(s, 'MOVE_TOXIC', 'MOVE_TACKLE')).toBe(1)

    // A damaging move is unaffected: the faster holder moves first.
    const tackle = actions(s, 'MOVE_TACKLE', 'MOVE_TACKLE')
    expect(tackle.player.chosenMove!.myceliumMightAffected).toBe(false)
    expect(firstOf(s, 'MOVE_TACKLE', 'MOVE_TACKLE')).toBe(0)

    // A USER-target status move is exempt (target != MOVE_TARGET_USER is false).
    const dance = actions(s, 'MOVE_SWORDS_DANCE', 'MOVE_TACKLE')
    expect(dance.player.chosenMove!.myceliumMightAffected).toBe(false)
    expect(firstOf(s, 'MOVE_SWORDS_DANCE', 'MOVE_TACKLE')).toBe(0)
  })

  it('Higher Rank multiplies Fury Swipes by 1.2 because Perfectionist makes it priority 1', () => {
    // SPECIES_SCYTHER_MEGA innates are Perfectionist/Edgelord/Technician. Edgelord
    // sets STATUS4_CUTTHROAT on switch-in; clear it so the precondition is exactly
    // the declared 0 + Perfectionist's +1 (power 25 <= 25).
    const higher = (ability: string): BattleSession => {
      const s = session(
        {
          species: 'SPECIES_SCYTHER_MEGA',
          level: 50,
          moves: ['MOVE_FURY_SWIPES', 'MOVE_TACKLE'],
          ability,
        },
        mon('SPECIES_SNORLAX', ['MOVE_TACKLE']),
      )
      beginTurn(s)
      s.state.battlers[0]!.statuses4 &= ~STATUS4_CUTTHROAT
      return s
    }

    const boosted = higher('ABILITY_HIGHER_RANK')
    const neutral = higher('ABILITY_LIMBER')

    const boostedView = buildMoveAction(boosted.state, boosted.data, 0, 'MOVE_FURY_SWIPES', boosted.turnDeps.damage, 1)
    expect(boostedView.chosenMove!.priority).toBe(0)
    expect(getMovePriority(boosted.state, 0, boostedView.chosenMove!, 1)).toBe(1)

    const boostedRolls = ourDamageRange(boosted, 'MOVE_FURY_SWIPES', 0, 1)!.rolls
    const neutralRolls = ourDamageRange(neutral, 'MOVE_FURY_SWIPES', 0, 1)!.rolls
    for (let i = 0; i < boostedRolls.length; i++) {
      expect(boostedRolls[i]!).toBeGreaterThan(neutralRolls[i]!)
      // MUL(1.2) is UQ_4_12; allow one point of rounding per roll.
      expect(Math.abs(boostedRolls[i]! - Math.round(neutralRolls[i]! * 1.2))).toBeLessThanOrEqual(1)
    }

    // Negative: Tackle's effective priority is 0, so Higher Rank does nothing.
    const boostedTackle = ourDamageRange(boosted, 'MOVE_TACKLE', 0, 1)!.rolls
    const neutralTackle = ourDamageRange(neutral, 'MOVE_TACKLE', 0, 1)!.rolls
    expect(boostedTackle).toEqual(neutralTackle)
  })
})
