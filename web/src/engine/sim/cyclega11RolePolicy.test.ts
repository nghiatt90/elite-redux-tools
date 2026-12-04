/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle ga11: two player-side role-policy fixes seen on the C engine.
//
// 1. `choosePivot` took the first usable pivot move even when it acted after
//    the predicted hit (Safe Passage is priority 0), so the mon being saved was
//    KO'd before it moved. A threatened pivot now follows the same rule the team
//    layer already used (`switchChoice` in rolePolicy.ts): a pivot move only when
//    `!view.threatened || outspeeds(...)`, else the hard switch `legalChoices`
//    offers, else the attacker fallback.
// 2. `chooseAttacker`'s last fallback returned the first non-blocked move, so a
//    staller repeated Leech Seed on a seeded target. It now skips moves certain
//    to fail (`moveFailsNow`).
//
// Fixtures go through `createSession` / `beginTurn` / `stepTurn`, the shape
// cycle945b's test uses. Damage numbers are the sim's own range calls on the
// fixture named in the comment; every threshold is a MODEL CHOICE.
import { describe, expect, it } from 'vitest'

import { PARTY_SIZE, STATUS3_LEECHSEED } from './constants'
import { buildPlayerParty } from './driver/buildParty'
import type { PlayerMonSpec } from './driver/buildParty'
import type { PlayerChoice } from './driver/expectimax'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import type { PolicyTraceEntry } from './driver/policyBattle'
import { ourDamageRange } from './driver/policyInputs'
import type { RoleMemory, RoleName, RoleParams } from './driver/rolePolicy'
import { chooseRoleAction, highestRoll } from './driver/rolePolicy'
import type { BattleSession } from './driver/session'
import { beginTurn, createSession, stepTurn } from './driver/session'
import { createRandomSource } from './rng'
import type { BattleState } from './state'

const data = loadSimData()

const mon = (species: string, moves: string[]): TrainerMonData => ({
  species,
  item: 'ITEM_NONE',
  nature: 'NATURE_HARDY',
  ability: 'ABILITY_GUTS',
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
 * the party mon), the shape a fixture needs for HP/speed overrides. */
function patchMon(state: BattleState, side: 0 | 1, partyIndex: number, patch: Record<string, unknown>): void {
  Object.assign(state.sides[side].party[partyIndex]!, patch)
  const active = state.battlers[side]
  if (active && active.partyIndex === partyIndex) Object.assign(active.mon, patch)
}

/** Give the foe at side 1, slot 0 the ability `abilityId` (chosen slot only). */
function patchFoeAbility(s: BattleSession, abilityId: string): void {
  patchMon(s.state, 1, 0, { abilities: { ability: abilityId, innates: [] } })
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

const playerOne = (moves: string[]): PlayerMonSpec[] => [{ species: 'SPECIES_SNORLAX', level: 50, moves }]

const playerTwo = (firstMoves: string[]): PlayerMonSpec[] => [
  { species: 'SPECIES_SNORLAX', level: 50, moves: firstMoves },
  { species: 'SPECIES_SNORLAX', level: 50, moves: ['MOVE_TACKLE'] },
]

/** Our Snorlax at 40 HP: Machamp's Body Slam is 39..46, so the predicted hit is
 * a KO (and therefore threatening). Default speeds leave Snorlax slower. */
function slowPivot(): BattleSession {
  const s = session(playerTwo(['MOVE_U_TURN', 'MOVE_BODY_SLAM']), [mon('SPECIES_MACHAMP', ['MOVE_BODY_SLAM'])])
  patchMon(s.state, 0, 0, { hp: 40 })
  return s
}

/** The same position with Snorlax sped past the Machamp (rawStats.spe, as
 * cycle945b's Shed Tail case does). */
function fastPivot(): BattleSession {
  const s = slowPivot()
  patchMon(s.state, 0, 0, { rawStats: { ...s.state.battlers[0]!.mon.rawStats, spe: 200 } })
  patchMon(s.state, 1, 0, { rawStats: { ...s.state.battlers[1]!.mon.rawStats, spe: 1 } })
  return s
}

describe('cycle ga11 - pivot: a pivot move that acts after the predicted hit is not taken', () => {
  it('hard-switches when a slower pivot move would be KOed before it moves', () => {
    const s = slowPivot()
    const incoming = ourDamageRange(s, 'MOVE_BODY_SLAM', 1, 0)
    expect(highestRoll(incoming!)).toBeGreaterThanOrEqual(40)
    const hpBefore = s.state.sides[0].party[0]!.hp
    const trace: PolicyTraceEntry[] = []
    const choice = playTurn(s, 'pivot', {}, memory(), trace)
    expect(choice.action.action).toBe('SWITCH')
    expect(moveId(choice)).toBeNull()
    expect(choice.switchTo).toBe(1)
    expect(trace[0]!.tags).toEqual(['pivot', 'switch'])
    // The hard switch resolves before moves: the saved mon was not hit and the
    // bench slot is now the active one.
    expect(s.state.sides[0].party[0]!.hp).toBe(hpBefore)
    expect(s.state.battlers[0]!.partyIndex).toBe(1)
  })

  it('still pivots with a faster pivot move', () => {
    const s = fastPivot()
    const { choice, tags } = decide(s, 'pivot')
    expect(moveId(choice)).toBe('MOVE_U_TURN')
    expect(choice.switchTo).toBe(1)
    expect(tags).toEqual(['pivot', 'pivot'])
  })

  it('attacks when slower and trapped (no pivot, no hard switch)', () => {
    const s = slowPivot()
    patchFoeAbility(s, 'ABILITY_SHADOW_TAG')
    const { choice } = decide(s, 'pivot')
    expect(choice.action.action).toBe('USE_MOVE')
    expect(choice.switchTo).toBeUndefined()
  })

  it('still pivots when faster and trapped (a pivot ignores escape prevention)', () => {
    const s = fastPivot()
    patchFoeAbility(s, 'ABILITY_SHADOW_TAG')
    const { choice } = decide(s, 'pivot')
    expect(moveId(choice)).toBe('MOVE_U_TURN')
    expect(choice.switchTo).toBe(1)
  })
})

describe('cycle ga11 - attacker fallback skips a move certain to fail', () => {
  it('picks a working status move over Leech Seed on a seeded target', () => {
    const s = session(playerOne(['MOVE_LEECH_SEED', 'MOVE_CONFUSE_RAY']), [mon('SPECIES_MACHAMP', ['MOVE_BODY_SLAM'])])
    s.state.battlers[1]!.statuses3 |= STATUS3_LEECHSEED
    const { choice, tags } = decide(s, 'staller')
    expect(moveId(choice)).toBe('MOVE_CONFUSE_RAY')
    expect(tags).toEqual(['staller', 'first'])
  })

  it('still picks Leech Seed when the target is not seeded', () => {
    const s = session(playerOne(['MOVE_LEECH_SEED', 'MOVE_CONFUSE_RAY']), [mon('SPECIES_MACHAMP', ['MOVE_BODY_SLAM'])])
    const { choice } = decide(s, 'staller')
    expect(moveId(choice)).toBe('MOVE_LEECH_SEED')
  })

  it('keeps a lone Leech Seed when every move would fail', () => {
    const s = session(playerOne(['MOVE_LEECH_SEED']), [mon('SPECIES_MACHAMP', ['MOVE_BODY_SLAM'])])
    s.state.battlers[1]!.statuses3 |= STATUS3_LEECHSEED
    const { choice, tags } = decide(s, 'staller')
    expect(moveId(choice)).toBe('MOVE_LEECH_SEED')
    expect(tags).toEqual(['staller', 'first'])
  })

  it('skips a full-HP recovery move for a working move', () => {
    const s = session(playerOne(['MOVE_RECOVER', 'MOVE_CONFUSE_RAY']), [mon('SPECIES_MACHAMP', ['MOVE_BODY_SLAM'])])
    expect(s.state.battlers[0]!.mon.hp).toBe(s.state.battlers[0]!.mon.maxHp)
    const { choice, tags } = decide(s, 'staller')
    expect(moveId(choice)).toBe('MOVE_CONFUSE_RAY')
    expect(tags).toEqual(['staller', 'first'])
  })

  it('skips Protect right after a Protect', () => {
    // Seeded target so the staller's residual rule uses Protect on turn 1; then
    // `usedProtectionLastTurn` makes the fallback skip a second Protect.
    const s = session(playerOne(['MOVE_PROTECT', 'MOVE_CONFUSE_RAY']), [mon('SPECIES_MACHAMP', ['MOVE_BODY_SLAM'])])
    s.state.battlers[1]!.statuses3 |= STATUS3_LEECHSEED
    const mem = memory()
    const firstTrace: PolicyTraceEntry[] = []
    const first = playTurn(s, 'staller', {}, mem, firstTrace)
    expect(moveId(first)).toBe('MOVE_PROTECT')
    expect(firstTrace[0]!.tags).toEqual(['staller', 'protect'])
    beginTurn(s)
    const trace: PolicyTraceEntry[] = []
    const second = chooseRoleAction(s, 'staller', {}, mem, trace)
    expect(moveId(second)).toBe('MOVE_CONFUSE_RAY')
    expect(trace[0]!.tags).toEqual(['staller', 'first'])
  })
})
