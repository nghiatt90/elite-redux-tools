import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { diffSnapshot, unconvertedTsPaths, type CSnapshot } from '../../../../../tools/c-engine/ts/bridge'
import { calculateMoveDamage, type DamageCalcScenario } from '../../calculate'
import { buildBattlerBattleState, buildFieldBattleState, type BridgeDeps } from '../bridge'
import {
  STATUS2_DEFENSE_CURL,
  STATUS4_ELECTRIFIED,
  STATUS4_PLASMA_FISTS,
  STATUS_FIELD_ION_DELUGE,
  hasFlag,
} from '../constants'
import type { BattleState } from '../state'
import {
  baseSpeciesLookup,
  bridgeFixturePath,
  cPartyOrder,
  createCBridgeGame,
  sessionFromSnapshot,
  startLevel,
  turnDamagePredictions,
  unmappedFields,
} from './cEngineBridge'
import { loadSimData, type SimDataBundle } from './loadSimData'
import type { PolicyTraceEntry } from './policyBattle'
import { buildFightSetup, type PolicyComparisonFixture } from './policyComparison'
import type { Genome } from './roleGa'
import { beginTurn, groundingFor, turnOrderFor } from './session'
import { DEFAULT_TEAM_GENES, createTeamLayer } from './teamLayer'

// Two real C-engine snapshots of fight 0 (Sidney, fixture lead = slot 4), taken by
// ~/er-c-engine/cbridge.py at the HandleBattleEvents entry of turns 1 and 8.
const REPO = resolve(import.meta.dirname, '../../../../../')
const snapAt = (turn: number): CSnapshot =>
  JSON.parse(readFileSync(resolve(REPO, `tools/c-engine/fixtures/f0_role_g1_t${turn}.json`), 'utf8')) as CSnapshot
const fixture = JSON.parse(readFileSync(resolve(REPO, 'docs/battle-sim/role-policy-test-fights.json'), 'utf8')) as PolicyComparisonFixture
const genome = (
  JSON.parse(readFileSync(resolve(REPO, 'docs/battle-sim/ga-experiment-1-fixed2/TRAINER_SIDNEY-attack-seed1.json'), 'utf8')) as {
    best: { genome: Genome }
  }
).best.genome

const data = loadSimData()
const baseSpecies = baseSpeciesLookup(data)
const fight = fixture.fights[0]!
const setup = buildFightSetup(data, fight)
const t1 = snapAt(1)
const t8 = snapAt(8)
type Snap = { battlers: Array<{ partyIndex: number; mon: Record<string, unknown> }>; sides: Array<{ party: Array<{ species: string; hp: number; pp: number[] } | null> }> }

describe('cEngineBridge', () => {
  it('bridgeFixturePath defaults to the E4 fixture and resolves CBRIDGE_FIXTURE from the repo root', () => {
    expect(bridgeFixturePath({}, '/r')).toBe('/r/docs/battle-sim/role-policy-test-fights.json')
    expect(bridgeFixturePath({ CBRIDGE_FIXTURE: 'docs/battle-sim/other.json' }, '/r')).toBe('/r/docs/battle-sim/other.json')
    expect(bridgeFixturePath({ CBRIDGE_FIXTURE: 'fixtures/x.json' }, '/r')).toBe('/r/fixtures/x.json')
    expect(bridgeFixturePath({ CBRIDGE_FIXTURE: '/tmp/abs.json' }, '/r')).toBe('/tmp/abs.json')
  })

  it('startLevel returns 80 for every default fixture fight', () => {
    expect(fixture.fights.map((f) => startLevel(data, f))).toEqual([80, 80, 80, 80, 80, 80])
  })

  it('startLevel throws for a fight without a level cap', () => {
    expect(() => startLevel(data, { ...fight, trainer: 'TRAINER_NOT_A_TRAINER' })).toThrow(
      'buildFightSetup: unknown trainer TRAINER_NOT_A_TRAINER',
    )
  })

  it('C party order is the lead first, the rest in fixture order', () => {
    expect(cPartyOrder(6, 4)).toEqual([4, 0, 1, 2, 3, 5])
    expect(cPartyOrder(6, 0)).toEqual([0, 1, 2, 3, 4, 5])
  })

  for (const [turn, snap] of [
    [1, t1],
    [8, t8],
  ] as const) {
    it(`turn ${turn}: the rebuilt state carries every mapped C value, party back in fixture order`, () => {
      const session = sessionFromSnapshot(setup, snap, { seed: 1, leadIndex: fight.lead, baseSpecies })
      const { state } = session
      expect(diffSnapshot(state, snap, undefined, baseSpecies)).toEqual([])
      const s = snap as unknown as Snap
      const cOrder = cPartyOrder(6, fight.lead)
      // our party: fixture slot i holds C slot cOrder.indexOf(i)
      state.sides[0].party.forEach((mon, i) => {
        const c = s.sides[0]!.party[cOrder.indexOf(i)]!
        expect(mon.speciesId).toBe(fight.team[i]!.species)
        expect(mon.hp).toBe(c.hp)
        expect(mon.pp).toEqual(c.pp)
      })
      expect(state.battlers[0]!.partyIndex).toBe(cOrder[s.battlers[0]!.partyIndex])
      expect(state.battlers[0]!.mon.hp).toBe(s.battlers[0]!.mon.hp)
      expect(state.battlers[1]!.mon.speciesId).toBe(s.battlers[1]!.mon.species)
      expect(state.battlers[1]!.mon.pp).toEqual(s.battlers[1]!.mon.pp)
      // the opponent party stays in C (= trainers.json) order
      expect(state.sides[1].party.map((p) => p.speciesId)).toEqual(s.sides[1]!.party.map((p) => p?.species ?? null))
    })
  }

  it('carries lastChosenMove and the side ateBerry mask', () => {
    const { state } = sessionFromSnapshot(setup, t8, { seed: 1, leadIndex: fight.lead, baseSpecies })
    expect(state.battlers[0]!.lastChosenMove).toBe('MOVE_BOOMBURST')
    const berry = structuredClone(t8) as unknown as { sides: Array<{ ateBerry: number }> }
    berry.sides[0]!.ateBerry = 1 << 0 // C slot 0 = fixture slot 4 (the lead)
    const ate = sessionFromSnapshot(setup, berry as unknown as CSnapshot, { seed: 1, leadIndex: fight.lead, baseSpecies }).state
    expect(ate.sides[0].ateBerry).toBe(1 << 4)
  })

  it('derives volatiles.flashFire from RESOURCE_FLAG_FLASH_FIRE', () => {
    const lit = structuredClone(t1) as unknown as { battlers: Array<{ resourceFlags: number }> }
    lit.battlers[1]!.resourceFlags = 0x1
    const { state } = sessionFromSnapshot(setup, lit as unknown as CSnapshot, { seed: 1, leadIndex: fight.lead, baseSpecies })
    expect(state.battlers[1]!.volatiles.flashFire).toBe(true)
    expect(state.battlers[0]!.volatiles.flashFire).toBe(false)
  })

  it('every C leaf is either converted or listed in UNMAPPED_C with a reason', () => {
    const fields = unmappedFields(t8)
    expect(fields.filter((f) => f.reason === null)).toEqual([])
    expect(fields.map((f) => f.path)).toContain('glob.rng')
    const { state } = sessionFromSnapshot(setup, t8, { seed: 1, leadIndex: fight.lead, baseSpecies })
    expect(unconvertedTsPaths(state, t8)).toEqual([])
  })

  for (const config of ['role', 'ga', 'expectimax'] as const) {
    it(`${config}: answers in C party slots with a usable move or a live switch target`, () => {
      const game = createCBridgeGame({ data, fight, config, genome: config === 'ga' ? genome : undefined, seed: 7, baseSpecies })
      expect(game.lead).toBe(config === 'ga' ? genome.lead : fight.lead)
      // The turn-1 fixture was played with the hand-tagged lead; for 'ga' only check the answer's shape.
      const answer = game.turn(t1, 1, 0)
      const s = t1 as unknown as Snap
      if (answer.kind === 'move') {
        expect(answer.slot).toBeGreaterThanOrEqual(0)
        expect((s.battlers[0]!.mon.pp as number[])[answer.slot!]).toBeGreaterThan(0)
      } else {
        expect(answer.kind).toBe('switch')
        const target = s.sides[0]!.party[answer.switchTo!]
        expect(target && target.hp > 0 && answer.switchTo !== s.battlers[0]!.partyIndex).toBe(true)
      }
    })
  }

  it('keeps the battler object while the tenure is unchanged and replaces it on a new tenure', () => {
    const game = createCBridgeGame({ data, fight, config: 'role', seed: 7, baseSpecies })
    game.turn(t1, 1, 0)
    const first = game.lastSession()!.state.battlers[0]
    game.turn(t1, 2, 0)
    expect(game.lastSession()!.state.battlers[0]).toBe(first)
    game.turn(t1, 3, 1)
    expect(game.lastSession()!.state.battlers[0]).not.toBe(first)
  })

  it('replacement returns a live benched C slot', () => {
    const game = createCBridgeGame({ data, fight, config: 'role', seed: 7, baseSpecies })
    game.turn(t8, 8, 0)
    const fainted = structuredClone(t8) as unknown as Snap
    fainted.battlers[0]!.mon.hp = 0
    fainted.sides[0]!.party[fainted.battlers[0]!.partyIndex]!.hp = 0
    const slot = game.replace(fainted as unknown as CSnapshot)
    const target = fainted.sides[0]!.party[slot]
    expect(target && target.hp > 0 && slot !== fainted.battlers[0]!.partyIndex).toBe(true)
  })

  describe('turn damage predictions (pred)', () => {
    const moveIdsOf = (snap: CSnapshot, battlerId: number): string[] =>
      ((snap as unknown as Snap).battlers[battlerId]!.mon.moves as (string | null)[]).filter(
        (m): m is string => m !== null && m !== undefined,
      )

    /** The exact scenario the sim's damage path builds for one move on `state`,
     * as damageResolver.ts `buildScenarioFor` does with drawRandom false. */
    function scenarioOnState(
      state: BattleState,
      dataBundle: SimDataBundle,
      inverseBattle: boolean,
      attackerId: number,
      targetId: number,
      moveId: string,
    ): DamageCalcScenario {
      const roles = { attackerId, defenderId: targetId }
      const bridge: BridgeDeps = {
        grounding: groundingFor(dataBundle, state),
        turnOrder: turnOrderFor(dataBundle, state),
        statStageRatios: dataBundle.statStageRatios,
        dataContext: dataBundle.dataContext,
        inverseBattle,
      }
      const attacker = buildBattlerBattleState(state, attackerId, roles, bridge)
      const defender = buildBattlerBattleState(state, targetId, roles, bridge)
      const field = buildFieldBattleState(state, roles, bridge)
      const move = dataBundle.moveData(moveId)
      if (!move) throw new Error(`moves.json has no ${moveId}`)
      const attackerState = state.battlers[attackerId]!
      return {
        move,
        attacker: attacker.battler,
        defender: defender.battler,
        field: field.field,
        typeChart: dataBundle.typeChart,
        inverseTypeChart: dataBundle.inverseTypeChart,
        moveBehaviors: dataBundle.moveBehaviors,
        battleConstants: dataBundle.battleConstants,
        attackerActsFirst: true,
        sameMoveTurnsInARow: attackerState.sameMoveTurns,
        hitCount: attackerState.turn.multiHitCounter,
        defenderIsSwitching: false,
        magnitudeTier: null,
        attackerRolloutCounter: Math.min(3, Math.max(0, attackerState.volatiles.rolloutCounter)) as 0 | 1 | 2 | 3,
        attackerHasDefenseCurl: hasFlag(attackerState.mon.status2, STATUS2_DEFENSE_CURL),
        attackerWasHitThisTurn: attackerState.round.physicalDmg > 0 || attackerState.round.specialDmg > 0,
        beatUpBaseAttack: attacker.battler.rawStats.atk,
        beatUpHitCount: 1,
        defenderUsedGlaiveRush: false,
        attackerElectrified: hasFlag(attackerState.statuses4, STATUS4_ELECTRIFIED),
        ionDelugeActive: hasFlag(state.field.statuses, STATUS_FIELD_ION_DELUGE),
        attackerPlasmaFists: hasFlag(attackerState.statuses4, STATUS4_PLASMA_FISTS),
        attackerTimesDamaged: state.sides[attackerId & 1]?.timesDamaged[attackerState.partyIndex] ?? 0,
        flungItem: null,
        targetCount: 1,
        defenderAllyAbilitySlots: null,
        targetFoeAbilitySlots: [],
        attackerOnTargetSide: false,
        effectivePriority: 0,
        immunityMovePriority: 0,
      }
    }

    it('has one entry per non-null move for both actives, with ordered damage ranges', () => {
      const game = createCBridgeGame({ data, fight, config: 'role', seed: 7, baseSpecies })
      const answer = game.turn(t1, 1, 0)
      expect(answer.pred).not.toBeNull()
      const pred = answer.pred!
      expect(pred.ours.map((p) => p.move)).toEqual(moveIdsOf(t1, 0))
      expect(pred.foe.map((p) => p.move)).toEqual(moveIdsOf(t1, 1))
      for (const p of [...pred.ours, ...pred.foe]) {
        expect(p.min).toBeGreaterThan(0)
        expect(p.min).toBeLessThanOrEqual(p.max)
        expect(p.max).toBeLessThanOrEqual(p.critMax)
        expect(p.critMin).toBeGreaterThanOrEqual(p.min)
      }
    })

    it('a status move predicts all zeros', () => {
      const statusSnap = structuredClone(t1) as unknown as {
        battlers: Array<{ mon: { moves: (string | null)[] } }>
        sides: Array<{ party: Array<{ moves: (string | null)[] }> }>
      }
      statusSnap.battlers[0]!.mon.moves[0] = 'MOVE_RAIN_DANCE'
      statusSnap.sides[0]!.party[0]!.moves[0] = 'MOVE_RAIN_DANCE'
      const game = createCBridgeGame({ data, fight, config: 'role', seed: 7, baseSpecies })
      const answer = game.turn(statusSnap as unknown as CSnapshot, 1, 0)
      expect(answer.pred!.ours.find((p) => p.move === 'MOVE_RAIN_DANCE')).toEqual({
        move: 'MOVE_RAIN_DANCE',
        min: 0,
        max: 0,
        critMin: 0,
        critMax: 0,
      })
    })

    it('one entry equals a direct calculateMoveDamage on the same scenario', () => {
      const session = sessionFromSnapshot(setup, t1, { seed: 8, leadIndex: fight.lead, baseSpecies })
      beginTurn(session)
      const pred = turnDamagePredictions(session)!
      const entry = pred.ours.find((p) => p.move === 'MOVE_CUT')
      expect(entry).toBeDefined()
      const result = calculateMoveDamage(
        scenarioOnState(session.state, data, session.inverseBattle, 0, 1, 'MOVE_CUT'),
      )
      expect(result.isImmune).toBe(false)
      expect(entry!.min).toBe(result.rolls[0])
      expect(entry!.max).toBe(result.rolls[result.rolls.length - 1])
      const crit = result.critRolls ?? result.rolls
      expect(entry!.critMin).toBe(crit[0])
      expect(entry!.critMax).toBe(crit[crit.length - 1])
    })

    it('prediction consumes no RNG and mutates no session state', () => {
      const session = sessionFromSnapshot(setup, t1, { seed: 8, leadIndex: fight.lead, baseSpecies })
      beginTurn(session)
      const before = structuredClone({ ...session.state, rng: undefined })
      let draws = 0
      const original = session.state.rng.random16
      session.state.rng.random16 = () => {
        draws++
        return original()
      }
      const pred = turnDamagePredictions(session)
      expect(pred).not.toBeNull()
      expect(pred!.ours).toHaveLength(4)
      expect(draws).toBe(0)
      expect(structuredClone({ ...session.state, rng: undefined })).toEqual(before)
    })

    it('answer fields match the policy run without the prediction step', () => {
      const game = createCBridgeGame({ data, fight, config: 'role', seed: 7, baseSpecies })
      const answer = game.turn(t1, 1, 0)

      // Same session and policy as createCBridgeGame's turn(), minus pred.
      const layer = createTeamLayer({ roles: setup.roles, roleParams: setup.roleParams, genes: DEFAULT_TEAM_GENES })
      const session = sessionFromSnapshot(setup, t1, {
        seed: (7 + 1) >>> 0,
        leadIndex: fight.lead,
        baseSpecies,
        playerReplacement: layer.replacement,
      })
      beginTurn(session)
      const trace: PolicyTraceEntry[] = []
      const choice = layer.policy(session, 1, trace)
      const cOrder = cPartyOrder(setup.party.length, fight.lead)
      const toC = (slot: number): number => cOrder.indexOf(slot)
      expect(answer.kind).toBe(!choice ? 'none' : choice.action.action === 'SWITCH' ? 'switch' : 'move')
      if (choice && choice.action.action === 'SWITCH') {
        expect(answer.switchTo).toBe(toC(choice.switchTo!))
      } else if (choice) {
        const id = choice.action.chosenMove?.id ?? choice.action.moveToBeUsed?.id ?? null
        const moves: readonly (string | null)[] = session.state.battlers[0]?.mon.moves ?? []
        expect(answer.slot).toBe(id === null ? -1 : moves.indexOf(id))
        expect(answer.move).toBe(id)
        expect(answer.switchTo).toBe(choice.switchTo === undefined ? null : toC(choice.switchTo))
      }
      expect(answer.trace).toBe(trace.map((x) => x.choice).join(' | '))
    })

    it('is null when either active battler is fainted, and reports -1s for a move that throws', () => {
      const fainted = sessionFromSnapshot(setup, t1, { seed: 8, leadIndex: fight.lead, baseSpecies })
      beginTurn(fainted)
      fainted.state.battlers[1]!.mon.hp = 0
      expect(turnDamagePredictions(fainted)).toBeNull()

      const broken = sessionFromSnapshot(setup, t1, { seed: 8, leadIndex: fight.lead, baseSpecies })
      beginTurn(broken)
      broken.state.battlers[0]!.mon.moves[0] = 'MOVE_NOT_IN_DATA'
      const pred = turnDamagePredictions(broken)!
      expect(pred.ours[0]).toEqual({ move: 'MOVE_NOT_IN_DATA', min: -1, max: -1, critMin: -1, critMax: -1 })
      expect(pred.ours[1]!.min).toBeGreaterThan(0)
    })
  })
})
