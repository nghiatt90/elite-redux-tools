/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'
import { createRandomSource } from '../rng'
import type { PlayerMonSpec } from './buildParty'
import { buildPlayerParty } from './buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './loadSimData'
import { createPlaybookPolicy, type Playbook } from './playbook'
import { foeCanKoSlot } from './playbookReplace'
import type { PolicyTraceEntry } from './policyBattle'
import type { BattleSession } from './session'
import { createSession } from './session'
import type { BattleState } from '../state'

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

const opponent = (mons: TrainerMonData[]): TrainerData => ({
  ...data.trainersById.get('TRAINER_SAWYER_1')!,
  noSwitching: true,
  parties: parties(mons),
})

const PLAYBOOK: Playbook = {
  version: 1,
  fights: [
    {
      trainer: 'TRAINER_SAWYER_1',
      rules: {
        SPECIES_POLITOED: [
          { do: { switch: 'SPECIES_SUNFLORA' } },
          { do: { switch: 'SPECIES_SNORLAX' } },
        ],
      },
      replace: ['SPECIES_SUNFLORA', 'SPECIES_SNORLAX'],
    },
  ],
}

/** Writes a patch on both the party slot and the active battler holding it. */
function patchMon(state: BattleState, side: 0 | 1, partyIndex: number, patch: Record<string, unknown>): void {
  Object.assign(state.sides[side].party[partyIndex]!, patch)
  const active = state.battlers[side]
  if (active && active.partyIndex === partyIndex) Object.assign(active.mon, patch)
}

function stats(state: BattleState, side: 0 | 1, partyIndex: number): Record<string, number> {
  const active = state.battlers[side]
  if (active && active.partyIndex === partyIndex) return active.mon.rawStats
  return state.sides[side].party[partyIndex]!.rawStats
}

/** Lead Politoed at slot 0, Sunflora (candidate A) at slot 1, Snorlax
 * (candidate B) at slot 2; the foe active is a Naganadel with Sludge Wave. */
function makeSession(): BattleSession {
  const playerParty: PlayerMonSpec[] = [
    { species: 'SPECIES_POLITOED', level: 50, moves: ['MOVE_TACKLE'] },
    { species: 'SPECIES_SUNFLORA', level: 50, moves: ['MOVE_TACKLE'] },
    { species: 'SPECIES_SNORLAX', level: 50, moves: ['MOVE_TACKLE'] },
  ]
  return createSession({
    data,
    playerParty: buildPlayerParty(playerParty, 50, data),
    opponentTrainer: opponent([mon('SPECIES_NAGANADEL', ['MOVE_SLUDGE_WAVE'])]),
    rng: createRandomSource(1),
  })
}

function pick(policy: ReturnType<typeof createPlaybookPolicy>['policy'], session: BattleSession) {
  const trace: PolicyTraceEntry[] = []
  const choice = policy(session, 1, trace)!
  return { choice, trace }
}

describe('playbook switch guard - skips a SWITCH rule whose target the foe KOs on entry', () => {
  it('skips Sunflora when the foe can KO it and switches to Snorlax', () => {
    const session = makeSession()
    // Sunflora (slot 1) is KO-able; Snorlax (slot 2) survives Sludge Wave.
    patchMon(session.state, 0, 1, { hp: 1 })
    patchMon(session.state, 0, 2, {
      rawStats: { ...stats(session.state, 0, 2), spdef: 2000 },
    })
    expect(foeCanKoSlot(session, 1)).toBe(true)
    expect(foeCanKoSlot(session, 2)).toBe(false)

    const guarded = createPlaybookPolicy(PLAYBOOK, 'TRAINER_SAWYER_1')
    const { choice, trace } = pick(guarded.policy, session)
    expect(choice.action.action).toBe('SWITCH')
    expect(choice.switchTo).toBe(2)
    expect(trace).toEqual([
      { turn: 1, choice: 'playbook:1 SWITCH SPECIES_SNORLAX', tags: ['playbook'] },
    ])

    const unguarded = createPlaybookPolicy(PLAYBOOK, 'TRAINER_SAWYER_1', { switchGuard: false })
    const unguardedChoice = pick(unguarded.policy, session)
    expect(unguardedChoice.choice.action.action).toBe('SWITCH')
    expect(unguardedChoice.choice.switchTo).toBe(1)
  })

  it('falls back to a move when every SWITCH target is KO-able', () => {
    const session = makeSession()
    patchMon(session.state, 0, 1, { hp: 1 })
    patchMon(session.state, 0, 2, { hp: 1 })
    expect(foeCanKoSlot(session, 1)).toBe(true)
    expect(foeCanKoSlot(session, 2)).toBe(true)

    const guarded = createPlaybookPolicy(PLAYBOOK, 'TRAINER_SAWYER_1')
    const { choice, trace } = pick(guarded.policy, session)
    expect(choice.action.action).toBe('USE_MOVE')
    expect(choice.switchTo).toBeUndefined()
    expect(trace[0]!.choice).toMatch(/^playbook:fallback /)
  })

  it('keeps the first SWITCH rule when neither target is KO-able', () => {
    const session = makeSession()
    patchMon(session.state, 0, 1, {
      rawStats: { ...stats(session.state, 0, 1), spdef: 2000 },
    })
    patchMon(session.state, 0, 2, {
      rawStats: { ...stats(session.state, 0, 2), spdef: 2000 },
    })
    expect(foeCanKoSlot(session, 1)).toBe(false)
    expect(foeCanKoSlot(session, 2)).toBe(false)

    const guarded = createPlaybookPolicy(PLAYBOOK, 'TRAINER_SAWYER_1')
    const guardedPick = pick(guarded.policy, session)
    expect(guardedPick.choice.action.action).toBe('SWITCH')
    expect(guardedPick.choice.switchTo).toBe(1)

    const unguarded = createPlaybookPolicy(PLAYBOOK, 'TRAINER_SAWYER_1', { switchGuard: false })
    const unguardedPick = pick(unguarded.policy, session)
    expect(unguardedPick.choice.action.action).toBe('SWITCH')
    expect(unguardedPick.choice.switchTo).toBe(1)
  })
})
