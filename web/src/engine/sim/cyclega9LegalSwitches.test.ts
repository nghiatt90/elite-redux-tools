/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle ga9 - `legalChoices` must not offer a voluntary switch the game refuses.
//
// battle_main.c:3747-3755: the party menu rejects a voluntary SWITCH (the player
// chooses again) when `BATTLE_TYPE_ARENA` is set or `CanBattlerEscape` is false, and
// then when `IsAbilityPreventingEscape` returns nonzero. Before this cycle
// `legalChoices` pushed the SWITCH choices unconditionally, so a policy could pick
// one that `performSwitchAction` (turn.ts:2052-2064) then dropped, wasting the turn.
//
// Escape facts and their C lines (escape.ts, src/battle_util.c):
// - Shed Shell bypasses both checks (IsAbilityPreventingEscape :4827,
//   CanBattlerEscape :4838).
// - A Ghost type bypasses both checks (:4828, :4840-4843).
// - Shadow Tag's onTrap does nothing when the switching mon also has Shadow Tag
//   (or Frenzied Phantom): (:4831) via the shadowTag predicate in abilityHooks.json.
// - STATUS2_ESCAPE_PREVENTION / STATUS2_WRAPPED trap a non-Ghost (:4839-4840),
//   STATUS3_ROOTED traps anyone (:4846-4847).
// - Move-switches (pivot moves) ignore escape prevention entirely
//   (jumpifcantswitch SWITCH_IGNORE_ESCAPE_PREVENTION, battle_scripts_1.s:5271).
//
// Fixtures are built through `createSession` and advanced with `beginTurn` /
// `stepTurn`, the shape cycle947's team-layer test uses. HP / status are patched
// on the created session only BEFORE a decision.
import { describe, expect, it } from 'vitest'

import {
  BATTLE_TYPE_ARENA,
  PARTY_SIZE,
  SIDE_STATUS_LIGHTSCREEN,
  STATUS2_ESCAPE_PREVENTION,
  STATUS2_WRAPPED,
  STATUS3_ROOTED,
} from './constants'
import { buildPlayerParty } from './driver/buildParty'
import type { PlayerMonSpec } from './driver/buildParty'
import type { PlayerChoice } from './driver/expectimax'
import { chooseExpectimaxAction, legalChoices } from './driver/expectimax'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import type { PolicyTraceEntry } from './driver/policyBattle'
import type { RoleMemory } from './driver/rolePolicy'
import { chooseRoleAction } from './driver/rolePolicy'
import { beginTurn, createSession, stepTurn } from './driver/session'
import type { BattleSession } from './driver/session'
import { createTeamLayer } from './driver/teamLayer'
import { createRandomSource } from './rng'
import type { BattleState } from './state'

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
): BattleSession {
  return createSession({
    data,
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

/** Give the foe at side 1, slot 0 the ability `abilityId` (chosen slot only). */
function patchFoeAbility(s: BattleSession, abilityId: string): void {
  patchMon(s.state, 1, 0, { abilities: { ability: abilityId, innates: [] } })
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

const OUR_SNORLAX: PlayerMonSpec = {
  species: 'SPECIES_SNORLAX',
  level: 50,
  moves: ['MOVE_BODY_SLAM', 'MOVE_CELEBRATE'],
}
const OUR_AGGRON: PlayerMonSpec = { species: 'SPECIES_AGGRON', level: 50, moves: ['MOVE_IRON_HEAD'] }
const OUR_GENGAR: PlayerMonSpec = { species: 'SPECIES_GENGAR', level: 50, moves: ['MOVE_SHADOW_BALL'] }
const OUR_SHADOW_TAG: PlayerMonSpec = {
  species: 'SPECIES_SNORLAX',
  level: 50,
  ability: 'ABILITY_SHADOW_TAG',
  moves: ['MOVE_BODY_SLAM', 'MOVE_CELEBRATE'],
}
const OUR_SHED_SHELL: PlayerMonSpec = {
  species: 'SPECIES_SNORLAX',
  level: 50,
  item: 'ITEM_SHED_SHELL',
  moves: ['MOVE_BODY_SLAM', 'MOVE_CELEBRATE'],
}
const MACHAMP_BODY_SLAM = ['MOVE_BODY_SLAM']

describe('cycle ga9 - legalChoices drops refused switches', () => {
  it('case 1: a Shadow Tag foe removes the SWITCH choice but leaves the moves alone', () => {
    const trapped = session([OUR_SNORLAX, OUR_AGGRON], [mon('SPECIES_MACHAMP', MACHAMP_BODY_SLAM)])
    const untrapped = session([OUR_SNORLAX, OUR_AGGRON], [mon('SPECIES_MACHAMP', MACHAMP_BODY_SLAM)])
    patchFoeAbility(trapped, 'ABILITY_SHADOW_TAG')

    // Positive control: a live bench mon means the untrapped SWITCH is real.
    expect(switchSlots(untrapped)).toEqual([1])
    expect(switchSlots(trapped)).toEqual([])
    // The move choices are unchanged by the trap.
    expect(moveIds(trapped)).toEqual(moveIds(untrapped))
    expect(moveIds(trapped)).toEqual(['MOVE_BODY_SLAM', 'MOVE_CELEBRATE'])
  })

  it('case 2: removing the trapper in the same session restores the SWITCH choice', () => {
    const s = session([OUR_SNORLAX, OUR_AGGRON], [mon('SPECIES_MACHAMP', MACHAMP_BODY_SLAM)])
    patchFoeAbility(s, 'ABILITY_SHADOW_TAG')
    expect(switchSlots(s)).toEqual([])

    patchFoeAbility(s, 'ABILITY_GUTS')
    expect(switchSlots(s)).toEqual([1])
  })

  it('case 3: our mon also holding Shadow Tag is not trapped (battle_util.c:4831)', () => {
    const s = session([OUR_SHADOW_TAG, OUR_AGGRON], [mon('SPECIES_MACHAMP', MACHAMP_BODY_SLAM)])
    expect(s.state.battlers[0]!.mon.abilities.ability).toBe('ABILITY_SHADOW_TAG')
    patchFoeAbility(s, 'ABILITY_SHADOW_TAG')
    expect(switchSlots(s)).toEqual([1])
  })

  it('case 4: Shed Shell switches out of Shadow Tag and STATUS2_ESCAPE_PREVENTION (:4827, :4838)', () => {
    // Shed Shell bypasses IsAbilityPreventingEscape and CanBattlerEscape alike.
    const vsTag = session([OUR_SHED_SHELL, OUR_AGGRON], [mon('SPECIES_MACHAMP', MACHAMP_BODY_SLAM)])
    patchFoeAbility(vsTag, 'ABILITY_SHADOW_TAG')
    expect(switchSlots(vsTag)).toEqual([1])

    const vsPrevention = session([OUR_SHED_SHELL, OUR_AGGRON], [mon('SPECIES_MACHAMP', MACHAMP_BODY_SLAM)])
    patchMon(vsPrevention.state, 0, 0, { status2: STATUS2_ESCAPE_PREVENTION })
    expect(switchSlots(vsPrevention)).toEqual([1])
  })

  it('case 5: a Ghost escapes Shadow Tag and STATUS2_ESCAPE_PREVENTION but not STATUS3_ROOTED (:4828, :4841-4847)', () => {
    const vsTag = session([OUR_GENGAR, OUR_AGGRON], [mon('SPECIES_MACHAMP', MACHAMP_BODY_SLAM)])
    patchFoeAbility(vsTag, 'ABILITY_SHADOW_TAG')
    expect(switchSlots(vsTag)).toEqual([1])

    const vsPrevention = session([OUR_GENGAR, OUR_AGGRON], [mon('SPECIES_MACHAMP', MACHAMP_BODY_SLAM)])
    patchMon(vsPrevention.state, 0, 0, { status2: STATUS2_ESCAPE_PREVENTION })
    expect(switchSlots(vsPrevention)).toEqual([1])

    const rooted = session([OUR_GENGAR, OUR_AGGRON], [mon('SPECIES_MACHAMP', MACHAMP_BODY_SLAM)])
    rooted.state.battlers[0]!.statuses3 |= STATUS3_ROOTED
    expect(switchSlots(rooted)).toEqual([])
  })

  it('case 6: STATUS2_WRAPPED and BATTLE_TYPE_ARENA both remove the SWITCH choice (:4839, :3747)', () => {
    const wrapped = session([OUR_SNORLAX, OUR_AGGRON], [mon('SPECIES_MACHAMP', MACHAMP_BODY_SLAM)])
    patchMon(wrapped.state, 0, 0, { status2: STATUS2_WRAPPED })
    expect(switchSlots(wrapped)).toEqual([])

    const arena = session([OUR_SNORLAX, OUR_AGGRON], [mon('SPECIES_MACHAMP', MACHAMP_BODY_SLAM)])
    expect(switchSlots(arena)).toEqual([1])
    arena.state.battleTypeFlags |= BATTLE_TYPE_ARENA
    expect(switchSlots(arena)).toEqual([])
  })
})

describe('cycle ga9 - expectimax avoids the refused switch', () => {
  // Snorlax at 10 HP: Machamp's Body Slam (39..46) KOs it either way. Switching to
  // the Aggron bench keeps Snorlax's slot alive and only the bench takes the hit,
  // so the switch wins the one-turn leaf by a wide margin.
  const options = { depth: 1, samples: 1, innerSamples: 1, switchMargin: 0.05 }

  const position = (): BattleSession => {
    const s = session([OUR_SNORLAX, OUR_AGGRON], [mon('SPECIES_MACHAMP', MACHAMP_BODY_SLAM)])
    patchMon(s.state, 0, 0, { hp: 10 })
    return s
  }

  it('picks the SWITCH when untrapped and a USE_MOVE when trapped; same seed and options', () => {
    const untrapped = position()
    const control = chooseExpectimaxAction(untrapped, options, 12345)
    expect(control).not.toBeNull()
    expect(control!.action.action).toBe('SWITCH')
    expect(control!.switchTo).toBe(1)

    const trapped = position()
    patchFoeAbility(trapped, 'ABILITY_SHADOW_TAG')
    const choice = chooseExpectimaxAction(trapped, options, 12345)
    expect(choice).not.toBeNull()
    expect(choice!.action.action).toBe('USE_MOVE')
    expect(choice!.switchTo).toBeUndefined()
  })
})

describe('cycle ga9 - role policy support hard switch is filtered too', () => {
  // Light Screen is already up so the support setter (step 1) is satisfied; there
  // is no pivot move, so step 3 is the only switch path. The Ghost bench Gengar is
  // immune to the predicted Fighting move, so it "takes the predicted move better".
  const supportSetup = (): BattleSession => {
    const s = session(
      [
        { species: 'SPECIES_SNORLAX', level: 50, moves: ['MOVE_LIGHT_SCREEN', 'MOVE_BODY_SLAM', 'MOVE_TOXIC'] },
        { species: 'SPECIES_GENGAR', level: 50, moves: ['MOVE_SHADOW_BALL'] },
      ],
      // Fighting move: Gengar is immune, since Normal no longer is (battle_util.c:7989).
      [mon('SPECIES_MACHAMP', ['MOVE_POWER_UP_PUNCH'])],
    )
    s.state.sides[0].statuses |= SIDE_STATUS_LIGHTSCREEN
    s.state.sides[0].timers.lightscreenTimer = 5
    patchMon(s.state, 0, 0, { hp: 80 })
    return s
  }
  const memory = (): RoleMemory => ({ turn: 0, lastMove: null })

  it('hard-switches untrapped and falls back to a move when trapped', () => {
    const untrapped = supportSetup()
    beginTurn(untrapped)
    const control = chooseRoleAction(untrapped, 'support', {}, memory())
    expect(control.action.action).toBe('SWITCH')
    expect(control.switchTo).toBe(1)

    const trapped = supportSetup()
    patchFoeAbility(trapped, 'ABILITY_SHADOW_TAG')
    beginTurn(trapped)
    const choice = chooseRoleAction(trapped, 'support', {}, memory())
    expect(choice.action.action).toBe('USE_MOVE')
    expect(choice.switchTo).toBeUndefined()
  })
})

describe('cycle ga9 - team layer still pivots while trapped', () => {
  it('a trapped faster U-turn holder pivots and the switch resolves', () => {
    const s = session(
      [{ species: 'SPECIES_JOLTEON', level: 50, moves: ['MOVE_U_TURN'] }, OUR_AGGRON],
      [mon('SPECIES_MACHAMP', MACHAMP_BODY_SLAM)],
    )
    expect(s.state.battlers[0]!.mon.rawStats.spe).toBe(150)
    expect(s.state.battlers[1]!.mon.rawStats.spe).toBe(75)
    expect(s.state.battlers[0]!.mon.rawStats.spe).toBeGreaterThan(s.state.battlers[1]!.mon.rawStats.spe)
    // Low HP so the preserve purpose fires; Shadow Tag traps the hard switch.
    patchMon(s.state, 0, 0, { hp: 40 })
    patchFoeAbility(s, 'ABILITY_SHADOW_TAG')

    const layer = createTeamLayer({ roles: ['attacker', 'attacker'], genes: { sacrificePriority: [5, 0, 0, 0, 0, 0] } })
    const trace: PolicyTraceEntry[] = []
    beginTurn(s)
    const choice = layer.policy(s, 1, trace)
    expect(trace[0]!.tags).toEqual(['team', 'preserve'])
    expect(choice!.action.action).toBe('USE_MOVE')
    expect(choiceMoveId(choice!)).toBe('MOVE_U_TURN')
    expect(choice!.switchTo).toBe(1)

    // The pivot's switch resolves: as playPolicyBattle, write the slot then step.
    s.state.battlers[0]!.monToSwitchIntoId = choice!.switchTo ?? PARTY_SIZE
    stepTurn(s, choice!.action)
    expect(s.state.battlers[0]!.partyIndex).toBe(1)
  })
})
