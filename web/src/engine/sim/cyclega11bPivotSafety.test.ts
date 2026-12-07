/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle ga11b: the pivot role hard switched into danger and the attacker
// fallback spent the turn on moves that were certain to fail.
//
// 1. `choosePivot` hard switched to `pickBenchSlot`'s mon whenever it was
//    threatened, and `pickBenchSlot` ranks by the predicted move's absolute
//    roll -- so a 10 HP bench mon that takes 5 looked safer than a fresh mon
//    that takes 46, and was sent into a KO. It now looks for a guaranteed KO
//    that strikes first before switching at all, and only hard-switches to a
//    slot whose share of its CURRENT HP is below 1 and below the active mon's.
// 2. `moveFailsNow` now recognises Substitute (already up, or too little HP)
//    and a screen that is already up (unless the user has Screen Cleaner).
//
// Fixtures follow cyclega11RolePolicy.test.ts (slowPivot/patchMon/decide/
// playTurn). Every damage number is the sim's own range call on the fixture
// named in the comment.
import { describe, expect, it } from 'vitest'

import { PARTY_SIZE, SIDE_STATUS_REFLECT, STATUS2_SUBSTITUTE } from './constants'
import { buildPlayerParty } from './driver/buildParty'
import type { PlayerMonSpec } from './driver/buildParty'
import type { PlayerChoice } from './driver/expectimax'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import type { PolicyTraceEntry } from './driver/policyBattle'
import { ourDamageRange } from './driver/policyInputs'
import type { RoleMemory, RoleName, RoleParams } from './driver/rolePolicy'
import { chooseRoleAction, highestRoll, rangeOnOurReserve } from './driver/rolePolicy'
import type { BattleSession } from './driver/session'
import { beginTurn, createSession, stepTurn } from './driver/session'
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
): BattleSession {
  return createSession({
    data,
    playerParty: buildPlayerParty(playerMons, 50, data),
    opponentTrainer: opponent(foeMons, overrides),
    rng: createRandomSource(1),
  })
}

/** Writes a patch on both copies of a party slot (the active battler's mon and
 * the party mon), the shape a fixture needs for HP/status overrides. */
function patchMon(state: BattleState, side: 0 | 1, partyIndex: number, patch: Record<string, unknown>): void {
  Object.assign(state.sides[side].party[partyIndex]!, patch)
  const active = state.battlers[side]
  if (active && active.partyIndex === partyIndex) Object.assign(active.mon, patch)
}

const memory = (): RoleMemory => ({ turn: 0, lastMove: null })

const moveId = (choice: PlayerChoice): string | null =>
  choice.action.chosenMove?.id ?? choice.action.moveToBeUsed?.id ?? null

/** One turn exactly as `playPolicyBattle` runs it: beginTurn, the policy, the
 * switch-slot write, stepTurn. An optional `trace` receives the policy entry. */
function playTurn(
  s: BattleSession,
  role: RoleName,
  params: RoleParams,
  mem: RoleMemory,
  trace?: PolicyTraceEntry[],
): PlayerChoice {
  beginTurn(s)
  const choice = chooseRoleAction(s, role, params, mem, trace)
  s.state.battlers[0]!.monToSwitchIntoId = choice.switchTo ?? PARTY_SIZE
  stepTurn(s, choice.action)
  return choice
}

/** The role's decision plus its trace tags, on a fixture already begun. */
function decide(s: BattleSession, role: RoleName, params: RoleParams = {}): { choice: PlayerChoice; tags: string[] } {
  beginTurn(s)
  const trace: PolicyTraceEntry[] = []
  const choice = chooseRoleAction(s, role, params, memory(), trace)
  return { choice, tags: trace[0]!.tags }
}

const playerOne = (moves: string[], ability?: string): PlayerMonSpec[] => [
  { species: 'SPECIES_SNORLAX', level: 50, moves, ability },
]

const playerTwo = (firstMoves: string[], ability?: string): PlayerMonSpec[] => [
  { species: 'SPECIES_SNORLAX', level: 50, moves: firstMoves, ability },
  { species: 'SPECIES_SNORLAX', level: 50, moves: ['MOVE_TACKLE'] },
]

/** Our Snorlax at 40 HP: Machamp's Body Slam is 39..46, so the predicted hit is
 * a KO (and therefore threatening). Default speeds leave Snorlax slower. */
function slowPivot(): BattleSession {
  const s = session(playerTwo(['MOVE_U_TURN', 'MOVE_BODY_SLAM']), [mon('SPECIES_MACHAMP', ['MOVE_BODY_SLAM'])])
  patchMon(s.state, 0, 0, { hp: 40 })
  return s
}

const PRESERVE_ONLY = {
  preserve: true,
  sacrifice: false,
  counter: false,
  doubleSwitch: false,
  entryAbility: false,
  support: false,
  ppLoop: false,
}

describe('cycle ga11b - a hard switch only goes to a slot that takes less of the hit', () => {
  it('does not switch a 10 HP bench mon into the predicted hit', () => {
    const s = slowPivot()
    patchMon(s.state, 0, 1, { hp: 10 })
    const benchRoll = highestRoll(rangeOnOurReserve(s, 'MOVE_BODY_SLAM', 1)!)
    // Sanity: the predicted hit KOs the 10 HP bench mon, so it cannot be the slot.
    expect(benchRoll).toBeGreaterThan(10)
    const { choice } = decide(s, 'pivot')
    expect(choice.action.action).toBe('USE_MOVE')
    expect(choice.switchTo).toBeUndefined()
  })

  it('still hard-switches into a healthy bench mon', () => {
    const s = slowPivot()
    const { choice, tags } = decide(s, 'pivot')
    expect(choice.action.action).toBe('SWITCH')
    expect(choice.switchTo).toBe(1)
    expect(tags).toEqual(['pivot', 'switch'])
  })

  it('the preserve purpose also refuses to send the 10 HP bench mon in', () => {
    // Slot 0 Snorlax is the preserve member (sacrificePriority [5,0]): the
    // preserve purpose fires only if a teammate can enter safely, and the
    // 10 HP bench mon cannot. The role rule then plays the pivot, which must
    // also refuse the hard switch.
    const s = slowPivot()
    patchMon(s.state, 0, 1, { hp: 10 })
    const layer = createTeamLayer({
      roles: ['pivot', 'attacker'],
      genes: { sacrificePriority: [5, 0, 0, 0, 0, 0], switchInSafety: 40, purposeFlags: PRESERVE_ONLY },
    })
    beginTurn(s)
    const trace: PolicyTraceEntry[] = []
    const choice = layer.policy(s, 1, trace)
    expect(choice).not.toBeNull()
    expect(choice!.action.action).toBe('USE_MOVE')
    expect(choice!.switchTo).toBeUndefined()
    expect(trace[0]!.tags).not.toContain('preserve')
    expect(s.state.battlers[0]!.partyIndex).toBe(0)
  })
})

describe('cycle ga11b - a KO that strikes first comes before any switch', () => {
  it('takes the priority KO instead of switching out', () => {
    const s = session(
      playerTwo(['MOVE_QUICK_ATTACK', 'MOVE_U_TURN']),
      [mon('SPECIES_MACHAMP', ['MOVE_BODY_SLAM'])],
    )
    patchMon(s.state, 0, 0, { hp: 40 })
    patchMon(s.state, 1, 0, { hp: 5 })
    const quickAttack = ourDamageRange(s, 'MOVE_QUICK_ATTACK', 0, 1)
    expect(highestRoll(quickAttack!)).toBeGreaterThanOrEqual(5)
    const { choice, tags } = decide(s, 'pivot')
    expect(moveId(choice)).toBe('MOVE_QUICK_ATTACK')
    expect(choice.switchTo).toBeUndefined()
    expect(tags).toEqual(['pivot', 'ko'])
  })

  it('still switches when the priority move cannot finish the target', () => {
    const s = session(
      playerTwo(['MOVE_QUICK_ATTACK', 'MOVE_U_TURN']),
      [mon('SPECIES_MACHAMP', ['MOVE_BODY_SLAM'])],
    )
    patchMon(s.state, 0, 0, { hp: 40 })
    const quickAttack = ourDamageRange(s, 'MOVE_QUICK_ATTACK', 0, 1)
    expect(highestRoll(quickAttack!)).toBeLessThan(s.state.battlers[1]!.mon.hp)
    const { choice } = decide(s, 'pivot')
    expect(choice.action.action).toBe('SWITCH')
    expect(choice.switchTo).toBe(1)
  })
})

describe('cycle ga11b - two slow pivots stop ping-ponging', () => {
  it('deals damage over six turns instead of switching back and forth', () => {
    // Both Snorlax carry U-Turn, but Body Slam is the stronger damaging move, so
    // the attacker fallback uses it. Machamp's Close Combat is 163..192 on a
    // 235 HP Snorlax: > 50%, so the pivot rule engages on every turn. Their
    // equal HP means a bench slot takes the same share as the active mon, so the
    // old pickBenchSlot-only hard switch took a switch every turn and the foe
    // never lost HP; the new safeSwitchSlot refuses the switch and the role
    // attacks. The loop runs up to six turns and stops early if the battle ends,
    // but the foe must have lost HP, which the ping-pong never did.
    const s = session(
      [
        { species: 'SPECIES_SNORLAX', level: 50, moves: ['MOVE_U_TURN', 'MOVE_BODY_SLAM'] },
        { species: 'SPECIES_SNORLAX', level: 50, moves: ['MOVE_U_TURN', 'MOVE_BODY_SLAM'] },
      ],
      [mon('SPECIES_MACHAMP', ['MOVE_CLOSE_COMBAT'])],
    )
    // Sanity: the predicted Close Combat is a threatening hit on the active
    // Snorlax (> 50% of its current HP), so the pivot role is in its switch path.
    const closeCombat = ourDamageRange(s, 'MOVE_CLOSE_COMBAT', 1, 0)!
    expect(highestRoll(closeCombat) * 100).toBeGreaterThan(50 * s.state.battlers[0]!.mon.hp)
    const foeHpBefore = s.state.battlers[1]!.mon.hp
    const mem = memory()
    for (let turn = 0; turn < 6; turn++) {
      const active = s.state.battlers[0]
      if (!active || active.mon.hp <= 0 || s.state.battlers[1]!.mon.hp <= 0) break
      playTurn(s, 'pivot', {}, mem)
    }
    expect(s.state.battlers[1]!.mon.hp).toBeLessThan(foeHpBefore)
  })
})

describe('cycle ga11b - the attacker fallback skips a substitute that would fail', () => {
  const substituteFixture = (): BattleSession =>
    session(playerOne(['MOVE_SUBSTITUTE', 'MOVE_CONFUSE_RAY']), [mon('SPECIES_MACHAMP', ['MOVE_BODY_SLAM'])])

  it('skips Substitute at exactly one quarter of max HP', () => {
    const s = substituteFixture()
    const quarter = Math.max(1, Math.floor(s.state.battlers[0]!.mon.maxHp / 4))
    patchMon(s.state, 0, 0, { hp: quarter })
    const { choice, tags } = decide(s, 'attacker')
    expect(moveId(choice)).toBe('MOVE_CONFUSE_RAY')
    expect(tags).toEqual(['attacker', 'first'])
  })

  it('chooses Substitute one HP above the quarter line', () => {
    const s = substituteFixture()
    const quarter = Math.max(1, Math.floor(s.state.battlers[0]!.mon.maxHp / 4))
    patchMon(s.state, 0, 0, { hp: quarter + 1 })
    const { choice } = decide(s, 'attacker')
    expect(moveId(choice)).toBe('MOVE_SUBSTITUTE')
  })

  it('skips Substitute when one is already up', () => {
    const s = substituteFixture()
    s.state.battlers[0]!.mon.status2 |= STATUS2_SUBSTITUTE
    const { choice, tags } = decide(s, 'attacker')
    expect(moveId(choice)).toBe('MOVE_CONFUSE_RAY')
    expect(tags).toEqual(['attacker', 'first'])
  })
})

describe('cycle ga11b - the attacker fallback skips a screen that is already up', () => {
  const reflectFixture = (ability?: string): BattleSession =>
    session(playerOne(['MOVE_REFLECT', 'MOVE_CONFUSE_RAY'], ability), [mon('SPECIES_MACHAMP', ['MOVE_BODY_SLAM'])])

  it('sets Reflect, then skips it on the next turn', () => {
    const s = reflectFixture()
    const mem = memory()
    const first = playTurn(s, 'attacker', {}, mem)
    expect(moveId(first)).toBe('MOVE_REFLECT')
    expect(s.state.sides[0].statuses & SIDE_STATUS_REFLECT).not.toBe(0)
    beginTurn(s)
    const trace: PolicyTraceEntry[] = []
    const second = chooseRoleAction(s, 'attacker', {}, mem, trace)
    expect(moveId(second)).toBe('MOVE_CONFUSE_RAY')
    expect(trace[0]!.tags).toEqual(['attacker', 'first'])
  })

  it('sets Reflect again when the user has Screen Cleaner', () => {
    const s = reflectFixture('ABILITY_SCREEN_CLEANER')
    const mem = memory()
    const first = playTurn(s, 'attacker', {}, mem)
    expect(moveId(first)).toBe('MOVE_REFLECT')
    expect(s.state.sides[0].statuses & SIDE_STATUS_REFLECT).not.toBe(0)
    beginTurn(s)
    const trace: PolicyTraceEntry[] = []
    const second = chooseRoleAction(s, 'attacker', {}, mem, trace)
    expect(moveId(second)).toBe('MOVE_REFLECT')
    expect(trace[0]!.tags).toEqual(['attacker', 'first'])
  })
})
