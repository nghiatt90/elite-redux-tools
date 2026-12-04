/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle ga9b - `legalChoices` must offer only moves the game lets the player select.
//
// battle_main.c:3680-3692: when the player picks Fight, `AreAllMovesUnusable()` runs
// first. If it is true the battler has no valid move and uses Struggle; otherwise an
// encored battler is handed its encored move and only then does the menu open.
// `AreAllMovesUnusable` (:1668-1681) is `CheckMoveLimitations(battlerId, 0, 0xFF) == 0xF`
// (battle_util.c:1622-1666), the same mask the AI already ports as
// `computeMoveLimitations`. TrySetCantSelectMoveBattleScript (:1414-1618) refuses an
// individually picked move with the same rules plus a zero-PP refusal (kept here by the
// existing `pp > 0` test) and the Evasion Clause (:1543, IsEvasionClauseDisablingMove
// :4931-4952). Before this cycle `legalChoices` only checked PP, the vests, the Choice
// lock and three ability locks, so a policy could pick Gigaton Hammer three turns in a
// row or Toxic under Taunt and lose the turn.
import { describe, expect, it } from 'vitest'

import { STATUS2_TORMENT } from './constants'
import { buildPlayerParty } from './driver/buildParty'
import type { PlayerMonSpec } from './driver/buildParty'
import type { PlayerChoice } from './driver/expectimax'
import { chooseExpectimaxAction, legalChoices } from './driver/expectimax'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import type { RoleMemory } from './driver/rolePolicy'
import { chooseRoleAction } from './driver/rolePolicy'
import { beginTurn, buildMoveAction, createSession, stepTurn } from './driver/session'
import type { BattleSession } from './driver/session'
import { createRandomSource } from './rng'
import type { BattleState } from './state'
import { getAbilityStateOf } from './endTurn'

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

function session(
  playerMons: PlayerMonSpec[],
  foeMons: TrainerMonData[],
  overrides: Partial<TrainerData> = {},
  seed = 1,
  tier: 'ace' | 'elite' | 'hell' = 'elite',
): BattleSession {
  return createSession({
    data,
    tier,
    playerParty: buildPlayerParty(playerMons, 50, data),
    opponentTrainer: opponent(foeMons, overrides),
    rng: createRandomSource(seed),
  })
}

/** Writes a patch on both copies of a party slot (the active battler's mon and
 * the party mon), the shape a fixture needs for HP/status overrides. */
function patchMon(state: BattleState, side: 0 | 1, partyIndex: number, patch: Record<string, unknown>): void {
  Object.assign(state.sides[side].party[partyIndex]!, patch)
  const active = state.battlers[side]
  if (active && active.partyIndex === partyIndex) Object.assign(active.mon, patch)
}

const choiceMoveId = (choice: PlayerChoice): string | null =>
  choice.action.chosenMove?.id ?? choice.action.moveToBeUsed?.id ?? null

/** The move ids among a legal-choice list, in order (SWITCH choices dropped). */
function moveIds(s: BattleSession): string[] {
  return legalChoices(s)
    .filter((choice) => choice.action.action === 'USE_MOVE')
    .map(choiceMoveId)
    .filter((id): id is string => id !== null)
}

/** The switch slots among a legal-choice list. */
function switchSlots(s: BattleSession): number[] {
  return legalChoices(s)
    .filter((choice) => choice.action.action === 'SWITCH')
    .map((choice) => choice.switchTo)
    .filter((slot): slot is number => slot !== undefined)
}

/** The player's move action for `moveId`, taken from the legal list. */
function moveAction(s: BattleSession, moveId: string) {
  const choice = legalChoices(s).find((c) => choiceMoveId(c) === moveId)
  expect(choice, `${moveId} must be a legal choice`).toBeDefined()
  return choice!.action
}

/** The foe always Celebrates: no damage, so a test turn changes only what it
 * means to change. */
function celebrateAction(s: BattleSession) {
  return buildMoveAction(s.state, data, 1, 'MOVE_CELEBRATE')
}

const OUR_SNORLAX: PlayerMonSpec = {
  species: 'SPECIES_SNORLAX',
  level: 50,
  moves: ['MOVE_BODY_SLAM', 'MOVE_CELEBRATE'],
}
const OUR_AGGRON: PlayerMonSpec = { species: 'SPECIES_AGGRON', level: 50, moves: ['MOVE_IRON_HEAD'] }

describe('cycle ga9b - every-other-turn moves (battle_util.c:1656-1658)', () => {
  // A bulky foe so two turns of Gigaton Hammer do not end the battle.
  const tank = () => mon('SPECIES_MACHAMP', ['MOVE_CELEBRATE'], {})

  function gigatonSession(ability?: string): BattleSession {
    const s = session(
      [{ species: 'SPECIES_SNORLAX', level: 50, ability, moves: ['MOVE_GIGATON_HAMMER', 'MOVE_TACKLE'] }],
      [tank()],
    )
    patchMon(s.state, 1, 0, { hp: 5000, maxHp: 5000 })
    return s
  }

  it('case 1: Gigaton Hammer disappears the next turn and returns one turn later', () => {
    const s = gigatonSession()
    beginTurn(s)
    expect(moveIds(s)).toContain('MOVE_GIGATON_HAMMER')

    stepTurn(s, moveAction(s, 'MOVE_GIGATON_HAMMER'), celebrateAction(s))
    expect(s.state.battlers[0]!.lastChosenMove).toBe('MOVE_GIGATON_HAMMER')
    expect(moveIds(s)).not.toContain('MOVE_GIGATON_HAMMER')
    // Body Slam / Tackle stays usable: only the every-other-turn slot is refused.
    expect(moveIds(s)).toContain('MOVE_TACKLE')

    stepTurn(s, moveAction(s, 'MOVE_TACKLE'), celebrateAction(s))
    expect(s.state.battlers[0]!.lastChosenMove).toBe('MOVE_TACKLE')
    expect(moveIds(s)).toContain('MOVE_GIGATON_HAMMER')
  })

  it('case 2: an active Rampage ability state keeps Gigaton Hammer selectable', () => {
    // GetAbilityState(battler, ABILITY_RAMPAGE) (battle_util.c:3974-3980) reads this slot.
    const s = gigatonSession('ABILITY_RAMPAGE')
    expect(getAbilityStateOf(s.state.battlers[0]!, 'ABILITY_RAMPAGE')).toBe(0)
    s.state.battlers[0]!.volatiles.abilityState[0] = 1
    expect(getAbilityStateOf(s.state.battlers[0]!, 'ABILITY_RAMPAGE')).toBe(1)

    beginTurn(s)
    stepTurn(s, moveAction(s, 'MOVE_GIGATON_HAMMER'), celebrateAction(s))
    expect(s.state.battlers[0]!.lastChosenMove).toBe('MOVE_GIGATON_HAMMER')
    expect(moveIds(s)).toContain('MOVE_GIGATON_HAMMER')
  })
})

describe('cycle ga9b - selection filters come from CheckMoveLimitations', () => {
  it('case 3: Taunt removes power-0 moves but leaves damaging ones', () => {
    const taunted = session([OUR_SNORLAX], [mon('SPECIES_MACHAMP', ['MOVE_CELEBRATE'])])
    taunted.state.battlers[0]!.volatiles.tauntTimer = 2
    expect(moveIds(taunted)).toEqual(['MOVE_BODY_SLAM'])

    const control = session([OUR_SNORLAX], [mon('SPECIES_MACHAMP', ['MOVE_CELEBRATE'])])
    expect(moveIds(control)).toEqual(['MOVE_BODY_SLAM', 'MOVE_CELEBRATE'])
  })

  it('case 4: Disable removes the disabled move', () => {
    const s = session(
      [{ species: 'SPECIES_SNORLAX', level: 50, moves: ['MOVE_BODY_SLAM', 'MOVE_TACKLE'] }],
      [mon('SPECIES_MACHAMP', ['MOVE_CELEBRATE'])],
    )
    s.state.battlers[0]!.volatiles.disabledMove = 'MOVE_BODY_SLAM'
    expect(moveIds(s)).toEqual(['MOVE_TACKLE'])

    s.state.battlers[0]!.volatiles.disabledMove = null
    expect(moveIds(s)).toEqual(['MOVE_BODY_SLAM', 'MOVE_TACKLE'])
  })

  it('case 5: Torment removes the last move used', () => {
    const s = session(
      [{ species: 'SPECIES_SNORLAX', level: 50, moves: ['MOVE_BODY_SLAM', 'MOVE_TACKLE'] }],
      [mon('SPECIES_MACHAMP', ['MOVE_CELEBRATE'])],
    )
    patchMon(s.state, 0, 0, { status2: STATUS2_TORMENT })
    s.state.battlers[0]!.lastMove = 'MOVE_BODY_SLAM'
    expect(moveIds(s)).toEqual(['MOVE_TACKLE'])

    s.state.battlers[0]!.lastMove = 'MOVE_TACKLE'
    expect(moveIds(s)).toEqual(['MOVE_BODY_SLAM'])
  })

  it('case 6: all moves refused gives exactly one Struggle plus the switches', () => {
    const s = session(
      [{ species: 'SPECIES_SNORLAX', level: 50, moves: ['MOVE_TOXIC', 'MOVE_CELEBRATE'] }, OUR_AGGRON],
      [mon('SPECIES_MACHAMP', ['MOVE_CELEBRATE'])],
    )
    s.state.battlers[0]!.volatiles.tauntTimer = 2
    expect(moveIds(s)).toEqual(['MOVE_STRUGGLE'])
    expect(switchSlots(s)).toEqual([1])
    expect(legalChoices(s)).toHaveLength(2)
  })
})

describe('cycle ga9b - Encore (battle_util.c:1645, battle_main.c:3689-3691)', () => {
  it('case 7: only the encored move is offered', () => {
    const s = session(
      [{ species: 'SPECIES_SNORLAX', level: 50, moves: ['MOVE_BODY_SLAM', 'MOVE_TACKLE'] }],
      [mon('SPECIES_MACHAMP', ['MOVE_CELEBRATE'])],
    )
    s.state.battlers[0]!.volatiles.encoredMove = 'MOVE_BODY_SLAM'
    s.state.battlers[0]!.volatiles.encoredMovePos = 0
    s.state.battlers[0]!.volatiles.encoreTimer = 3
    expect(moveIds(s)).toEqual(['MOVE_BODY_SLAM'])

    // Negative control: without the encore both slots are offered.
    s.state.battlers[0]!.volatiles.encoredMove = null
    s.state.battlers[0]!.volatiles.encoreTimer = 0
    expect(moveIds(s)).toEqual(['MOVE_BODY_SLAM', 'MOVE_TACKLE'])
  })

  it('case 8: an encored move Taunt also refuses leaves Struggle, which the turn uses', () => {
    const s = session(
      [{ species: 'SPECIES_SNORLAX', level: 50, moves: ['MOVE_BODY_SLAM', 'MOVE_CELEBRATE'] }, OUR_AGGRON],
      [mon('SPECIES_MACHAMP', ['MOVE_CELEBRATE'])],
    )
    const b = s.state.battlers[0]!
    b.volatiles.encoredMove = 'MOVE_CELEBRATE'
    b.volatiles.encoredMovePos = 1
    b.volatiles.encoreTimer = 3
    b.volatiles.tauntTimer = 2
    expect(moveIds(s)).toEqual(['MOVE_STRUGGLE'])

    beginTurn(s)
    stepTurn(s, moveAction(s, 'MOVE_STRUGGLE'), celebrateAction(s))
    // applyEncore must not replace the forced Struggle with the encored Celebrate.
    expect(s.state.battlers[0]!.lastMove).toBe('MOVE_STRUGGLE')
  })
})

describe('cycle ga9b - Evasion Clause (battle_util.c:4931-4952)', () => {
  const ourMon = (): PlayerMonSpec => ({
    species: 'SPECIES_SNORLAX',
    level: 50,
    moves: ['MOVE_DOUBLE_TEAM', 'MOVE_BODY_SLAM'],
  })

  it('case 9: Double Team is refused in Hell mode and offered on elite', () => {
    const hell = session([ourMon()], [mon('SPECIES_MACHAMP', ['MOVE_CELEBRATE'])], {}, 1, 'hell')
    expect(moveIds(hell)).toEqual(['MOVE_BODY_SLAM'])

    const elite = session([ourMon()], [mon('SPECIES_MACHAMP', ['MOVE_CELEBRATE'])], {}, 1, 'elite')
    expect(moveIds(elite)).toEqual(['MOVE_DOUBLE_TEAM', 'MOVE_BODY_SLAM'])
  })

  it('case 10: the clause does not apply to the foe side', () => {
    // A Hell-mode battle still offers the foe its own evasion move: the C gates on
    // GetBattlerSide(battlerId) == B_SIDE_PLAYER.
    const hell = session([ourMon()], [mon('SPECIES_MACHAMP', ['MOVE_DOUBLE_TEAM'])], {}, 1, 'hell')
    expect(moveIds(hell)).toEqual(['MOVE_BODY_SLAM'])
    expect(
      legalChoices(hell, 1)
        .filter((choice) => choice.action.action === 'USE_MOVE')
        .map(choiceMoveId),
    ).toEqual(['MOVE_DOUBLE_TEAM'])
  })
})

describe('cycle ga9b - policies no longer pick Toxic under Taunt', () => {
  const options = { depth: 1, samples: 1, innerSamples: 1, switchMargin: 0.05 }
  const toxicSession = (): BattleSession => {
    const s = session(
      [{ species: 'SPECIES_SNORLAX', level: 50, moves: ['MOVE_TOXIC', 'MOVE_BODY_SLAM'] }],
      [mon('SPECIES_MACHAMP', ['MOVE_CELEBRATE'])],
    )
    patchMon(s.state, 0, 0, { hp: 150 })
    return s
  }
  const memory = (): RoleMemory => ({ turn: 0, lastMove: null })

  it('case 11: chooseExpectimaxAction returns Body Slam, not Toxic', () => {
    const s = toxicSession()
    s.state.battlers[0]!.volatiles.tauntTimer = 2
    const choice = chooseExpectimaxAction(s, options, 12345)
    expect(choice).not.toBeNull()
    expect(choiceMoveId(choice!)).toBe('MOVE_BODY_SLAM')
  })

  it('case 12: chooseRoleAction (staller) returns Body Slam, not Toxic', () => {
    const s = toxicSession()
    s.state.battlers[0]!.volatiles.tauntTimer = 2
    beginTurn(s)
    const choice = chooseRoleAction(s, 'staller', {}, memory())
    expect(choiceMoveId(choice)).toBe('MOVE_BODY_SLAM')
  })
})
