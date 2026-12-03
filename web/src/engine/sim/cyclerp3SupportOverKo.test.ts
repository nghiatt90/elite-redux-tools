/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle rp3: the support role's supportOverKo gene (plan decision 14). With the
// gene false an attacker KO comes before any support effect; the default true
// keeps the support effect first. Drake game 1 turn 2 is the fixture: Mega
// Kingdra (support) casts Rain Dance while Dialga Origin sits at 62/325 and is
// then KOed. Nothing here is a game mechanic, so there is no C to cite.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { aiDamageRolls } from './ai/aiCalcDamage'
import type { PlayerChoice } from './driver/expectimax'
import { loadSimData } from './driver/loadSimData'
import type { PolicyTraceEntry } from './driver/policyBattle'
import {
  buildFightSetup,
  type PolicyComparisonFixture,
  type PolicyFightSetup,
} from './driver/policyComparison'
import type { RoleMemory } from './driver/rolePolicy'
import { chooseRoleAction } from './driver/rolePolicy'
import type { BattleSession } from './driver/session'
import { aiDamageDepsFor, beginTurn, createSession } from './driver/session'
import { createRandomSource } from './rng'
import type { BattleState } from './state'

const data = loadSimData()

const fixture = JSON.parse(
  readFileSync(
    resolve(import.meta.dirname, '../../../../docs/battle-sim/role-policy-test-fights.json'),
    'utf8',
  ),
) as PolicyComparisonFixture

const drake: PolicyFightSetup = buildFightSetup(
  data,
  fixture.fights.find((fight) => fight.trainer === 'TRAINER_DRAKE')!,
)

/** Writes a patch on both copies of a party slot (the active battler's mon and
 * the party mon), the shape a fixture needs for HP overrides. */
function patchMon(state: BattleState, side: 0 | 1, partyIndex: number, patch: Record<string, unknown>): void {
  Object.assign(state.sides[side].party[partyIndex]!, patch)
  const active = state.battlers[side]
  if (active && active.partyIndex === partyIndex) Object.assign(active.mon, patch)
}

function drakeSession(): BattleSession {
  return createSession({
    data: drake.data,
    playerParty: drake.party,
    opponentTrainer: drake.trainer,
    tier: drake.tier,
    rng: createRandomSource(1),
    leadIndex: 0,
    format: drake.fightSpec.format,
    inverseBattle: drake.fightSpec.inverseBattle,
    battleEvents: drake.fightSpec.battleEvents,
    startFieldEffects: drake.fightSpec.startFieldEffects,
  })
}

const memory = (): RoleMemory => ({ turn: 0, lastMove: null })

const moveId = (choice: PlayerChoice): string | null =>
  choice.action.chosenMove?.id ?? choice.action.moveToBeUsed?.id ?? null

/** The lowest roll of every legal move from our active mon onto their active
 * mon, from the sim's own damage path. */
function lowestRolls(s: BattleSession): Array<{ id: string; low: number }> {
  const deps = aiDamageDepsFor(data, s.state, s.inverseBattle)
  const moves = s.state.battlers[0]!.mon.moves.filter((id): id is string => id !== null)
  return moves.map((id) => {
    const range = aiDamageRolls(s.state, id, 0, 1, deps)
    if (!range || range.isImmune) return { id, low: 0 }
    return { id, low: (range.totalRolls ?? range.rolls)[0]! }
  })
}

describe('cycle rp3 - supportOverKo', () => {
  it('takes the attacker KO with the gene false, and Rain Dance by default', () => {
    const s = drakeSession()
    expect(s.state.battlers[0]!.mon.speciesId).toBe('SPECIES_KINGDRA_MEGA')
    expect(s.state.battlers[1]!.mon.speciesId).toBe('SPECIES_DIALGA_ORIGIN')
    patchMon(s.state, 1, 0, { hp: 62 })
    beginTurn(s)

    const rolls = lowestRolls(s)
    // Snipe Shot 69 and Dragon Pulse 139 both finish 62; Sludge Bomb and Rain
    // Dance are immune / non-damaging.
    expect(rolls).toEqual([
      { id: 'MOVE_SNIPE_SHOT', low: 69 },
      { id: 'MOVE_DRAGON_PULSE', low: 139 },
      { id: 'MOVE_SLUDGE_BOMB', low: 0 },
      { id: 'MOVE_RAIN_DANCE', low: 0 },
    ])
    const kos = rolls.filter((entry) => entry.low >= 62)
    expect(kos.map((entry) => entry.id)).toEqual(['MOVE_SNIPE_SHOT', 'MOVE_DRAGON_PULSE'])

    const trace: PolicyTraceEntry[] = []
    const koChoice = chooseRoleAction(
      s,
      'support',
      { supportOverKo: false, fallbackRole: 'attacker' },
      memory(),
      trace,
    )
    const koMove = moveId(koChoice)
    expect(trace[0]!.tags).toEqual(['support', 'ko'])
    expect(koMove).toBe('MOVE_DRAGON_PULSE')
    expect(rolls.find((entry) => entry.id === koMove)!.low).toBe(139)

    const defaultTrace: PolicyTraceEntry[] = []
    expect(moveId(chooseRoleAction(s, 'support', {}, memory(), defaultTrace))).toBe('MOVE_RAIN_DANCE')
    expect(defaultTrace[0]!.tags).toEqual(['support', 'weather'])

    expect(moveId(chooseRoleAction(s, 'support', { supportOverKo: true }, memory()))).toBe(
      'MOVE_RAIN_DANCE',
    )
  })

  it('uses the setter when no KO is available, whatever the gene', () => {
    const s = drakeSession()
    beginTurn(s)

    const rolls = lowestRolls(s)
    expect(rolls.every((entry) => entry.low < 325)).toBe(true)

    expect(moveId(chooseRoleAction(s, 'support', { supportOverKo: false }, memory()))).toBe(
      'MOVE_RAIN_DANCE',
    )
    expect(moveId(chooseRoleAction(s, 'support', {}, memory()))).toBe('MOVE_RAIN_DANCE')
    expect(moveId(chooseRoleAction(s, 'support', { supportOverKo: true }, memory()))).toBe(
      'MOVE_RAIN_DANCE',
    )
  })
})
