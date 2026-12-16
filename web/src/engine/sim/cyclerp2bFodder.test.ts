/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'

import { buildPlayerParty } from './driver/buildParty'
import type { PlayerMonSpec } from './driver/buildParty'
import type { PlayerChoice } from './driver/expectimax'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import type { PolicyTraceEntry } from './driver/policyBattle'
import { readPredictions } from './driver/rolePolicy'
import { beginTurn, createSession } from './driver/session'
import type { BattleSession } from './driver/session'
import { createTeamLayer, fodderAbilityTriggers } from './driver/teamLayer'
import { createRandomSource } from './rng'
import type { BattleState } from './state'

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

const choiceMoveId = (choice: PlayerChoice): string | null =>
  choice.action.chosenMove?.id ?? choice.action.moveToBeUsed?.id ?? null

const OUR_SNORLAX: PlayerMonSpec = { species: 'SPECIES_SNORLAX', level: 50, moves: ['MOVE_BODY_SLAM'] }
const OUR_DONPHAN: PlayerMonSpec = { species: 'SPECIES_DONPHAN', level: 50, moves: ['MOVE_TACKLE'] }
const MACHAMP_BODY_SLAM = ['MOVE_BODY_SLAM']

/** The ability object a patched bench mon carries. Innates are nulled so only
 * the slot under test differs between the compared bench mons. */
const abilitySlots = (ability: string | null, innates: (string | null)[] = [null, null, null]) => ({
  ability,
  innates,
})

interface FodderFixture {
  layer: ReturnType<typeof createTeamLayer>
  s: BattleSession
}

/** Snorlax (active, 80 HP, above the 25% spent line so the sacrifice switch
 * rule still applies) + Aggron (slot 1, the designated unsafe good
 * counter, excluded from the fodder pool) + two Donphan bench fodder mons. The
 * foe is at 150 HP so Aggron's Iron Head is a good counter (2 * 78 >= 150);
 * switchInSafety 3 makes the 5-damage Body Slam entry unsafe (5 * 100 > 3 * 165).
 * `priority` is the sacrifice ranking gene, so the caller controls the preserve
 * member (the highest value) and the fodder order. */
function fodderFixture(
  priority: number[],
  foeMons: TrainerMonData[] = [mon('SPECIES_MACHAMP', MACHAMP_BODY_SLAM)],
): FodderFixture {
  const layer = createTeamLayer({
    roles: ['attacker', 'setupSweeper', 'attacker', 'attacker'],
    genes: { sacrificePriority: priority, switchInSafety: 3 },
  })
  const s = session(
    [OUR_SNORLAX, { species: 'SPECIES_AGGRON', level: 50, moves: ['MOVE_IRON_HEAD'] }, OUR_DONPHAN, OUR_DONPHAN],
    foeMons,
    1,
    layer.replacement,
  )
  patchMon(s.state, 1, 0, { hp: 150, maxHp: 150 })
  patchMon(s.state, 0, 0, { hp: 80 })
  return { layer, s }
}

/** Patch both fodder Donphans with GUTS (no hit/absorb/revive hook) at 5 HP,
 * then optionally give slot 3 Flame Body. */
function patchFodder(s: BattleSession, flameBodySlot?: number): void {
  for (const slot of [2, 3]) {
    patchMon(s.state, 0, slot, {
      hp: 5,
      abilities: abilitySlots(slot === flameBodySlot ? 'ABILITY_FLAME_BODY' : 'ABILITY_GUTS'),
    })
  }
}

describe('cycle rp2b - fodder ability preference on top of sacrificePriority', () => {
  it('a: a gaining slot is switched in over a lower-priority non-gaining slot', () => {
    // Priority [2,5,0,1]: slot 2 ranks lowest (0), slot 3 next (1); slot 1 is the
    // preserve member but is the designated counter, so it is out of the pool.
    // Flame Body on slot 3 is the only gain, and it outranks its priority.
    const { layer, s } = fodderFixture([2, 5, 0, 1])
    patchFodder(s, 3)
    beginTurn(s)
    const view = readPredictions(s, 50)
    expect(fodderAbilityTriggers(s, 3, view).usable).toContain('ABILITY_FLAME_BODY')
    expect(fodderAbilityTriggers(s, 2, view).usable).toEqual([])

    const trace: PolicyTraceEntry[] = []
    const choice = layer.policy(s, 1, trace)!
    expect(trace[0]!.tags).toEqual(['team', 'sacrifice'])
    expect(choice.action.action).toBe('SWITCH')
    expect(choice.switchTo).toBe(3)
  })

  it('b: with no gaining slot the sacrificePriority rule picks the lowest-ranked pool slot', () => {
    const { layer, s } = fodderFixture([2, 5, 0, 1])
    patchFodder(s)
    beginTurn(s)
    const view = readPredictions(s, 50)
    expect(fodderAbilityTriggers(s, 3, view).usable).toEqual([])
    expect(fodderAbilityTriggers(s, 2, view).usable).toEqual([])

    const trace: PolicyTraceEntry[] = []
    const choice = layer.policy(s, 1, trace)!
    expect(trace[0]!.tags).toEqual(['team', 'sacrifice'])
    expect(choice.action.action).toBe('SWITCH')
    expect(choice.switchTo).toBe(2)
  })

  it('c: of two gaining slots the lower-ranked one is picked, even when it sits in the higher slot index', () => {
    // Priority [2,5,1,0]: slot 3 ranks lowest (0), slot 2 next (1). Both gain, so
    // the lower priority (slot 3) wins; slot order alone would pick slot 2.
    const { layer, s } = fodderFixture([2, 5, 1, 0])
    patchFodder(s, 2)
    patchMon(s.state, 0, 3, { abilities: abilitySlots('ABILITY_FLAME_BODY') })
    beginTurn(s)
    const view = readPredictions(s, 50)
    expect(fodderAbilityTriggers(s, 2, view).usable).toContain('ABILITY_FLAME_BODY')
    expect(fodderAbilityTriggers(s, 3, view).usable).toContain('ABILITY_FLAME_BODY')

    const trace: PolicyTraceEntry[] = []
    const choice = layer.policy(s, 1, trace)!
    expect(trace[0]!.tags).toEqual(['team', 'sacrifice'])
    expect(choice.action.action).toBe('SWITCH')
    expect(choice.switchTo).toBe(3)
  })

  it('d: the active mon ranking lowest still yields to a gaining slot, and stays with none', () => {
    // Priority [0,5,1,2]: the active slot 0 ranks lowest, so the rp2 fallback would
    // keep it in; slot 3 is the gaining fodder.
    const gains = fodderFixture([0, 5, 1, 2])
    patchFodder(gains.s, 3)
    beginTurn(gains.s)
    const gainsView = readPredictions(gains.s, 50)
    expect(fodderAbilityTriggers(gains.s, 3, gainsView).usable).toContain('ABILITY_FLAME_BODY')
    expect(fodderAbilityTriggers(gains.s, 2, gainsView).usable).toEqual([])
    const gainsTrace: PolicyTraceEntry[] = []
    const gainsChoice = gains.layer.policy(gains.s, 1, gainsTrace)!
    expect(gainsTrace[0]!.tags).toEqual(['team', 'sacrifice'])
    expect(gainsChoice.action.action).toBe('SWITCH')
    expect(gainsChoice.switchTo).toBe(3)

    // Same ranking, no gaining slot: the active stays and attacks.
    const none = fodderFixture([0, 5, 1, 2])
    patchFodder(none.s)
    beginTurn(none.s)
    const noneView = readPredictions(none.s, 50)
    expect(fodderAbilityTriggers(none.s, 3, noneView).usable).toEqual([])
    expect(fodderAbilityTriggers(none.s, 2, noneView).usable).toEqual([])
    const noneTrace: PolicyTraceEntry[] = []
    const noneChoice = none.layer.policy(none.s, 1, noneTrace)!
    expect(noneTrace[0]!.tags).toEqual(['team', 'sacrifice'])
    expect(noneChoice.action.action).toBe('USE_MOVE')
    expect(choiceMoveId(noneChoice)).toBe('MOVE_BODY_SLAM')
  })

  it('e: the preserve member is never picked for its ability', () => {
    // Priority [2,1,0,5]: slot 3 is the preserve member (highest value). Flame
    // Body only on slot 3 gains, but a preserve slot is skipped, so slot 2 wins.
    const skip = fodderFixture([2, 1, 0, 5])
    patchFodder(skip.s, 3)
    beginTurn(skip.s)
    const skipView = readPredictions(skip.s, 50)
    expect(fodderAbilityTriggers(skip.s, 3, skipView).usable).toContain('ABILITY_FLAME_BODY')
    expect(fodderAbilityTriggers(skip.s, 2, skipView).usable).toEqual([])
    const skipTrace: PolicyTraceEntry[] = []
    const skipChoice = skip.layer.policy(skip.s, 1, skipTrace)!
    expect(skipTrace[0]!.tags).toEqual(['team', 'sacrifice'])
    expect(skipChoice.action.action).toBe('SWITCH')
    expect(skipChoice.switchTo).toBe(2)

    // Priority [0,1,2,5]: the active ranks lowest and the only gain is the
    // preserve member (slot 3), so there is no non-preserve gain and the active
    // stays and attacks.
    const stay = fodderFixture([0, 1, 2, 5])
    patchFodder(stay.s, 3)
    beginTurn(stay.s)
    const stayView = readPredictions(stay.s, 50)
    expect(fodderAbilityTriggers(stay.s, 3, stayView).usable).toContain('ABILITY_FLAME_BODY')
    expect(fodderAbilityTriggers(stay.s, 2, stayView).usable).toEqual([])
    const stayTrace: PolicyTraceEntry[] = []
    const stayChoice = stay.layer.policy(stay.s, 1, stayTrace)!
    expect(stayTrace[0]!.tags).toEqual(['team', 'sacrifice'])
    expect(stayChoice.action.action).toBe('USE_MOVE')
    expect(choiceMoveId(stayChoice)).toBe('MOVE_BODY_SLAM')
  })
})
