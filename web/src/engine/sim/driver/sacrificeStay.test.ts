/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'

import { createBattlerState } from '../create'
import { megaEvolveBattler } from '../formChange'
import { toBattleMon } from './battleFormat'
import { loadSimData } from './loadSimData'
import type { PolicyTraceEntry } from './policyBattle'
import { buildFightSetup, type PolicyComparisonFight } from './policyComparison'
import { decodeGenome, type Genome } from './roleGa'
import { activeCanDamage, activeIsSpent } from './sacrificeStay'
import { beginTurn, createSession, groundingFor, type BattleSession } from './session'
import { createTeamLayer } from './teamLayer'
import { createRandomSource } from '../rng'
import { applySwitchInAbilities } from '../switchInAbility'

const data = loadSimData()

const ATTACK_SETS = [
  { species: 'SPECIES_KINGDRA_MEGA', ability: 'ABILITY_SWIFT_SWIM', nature: 'NATURE_MODEST', evs: { spatk: 252, spe: 252, hp: 4 }, moves: ['MOVE_OCTAZOOKA', 'MOVE_DRACO_METEOR', 'MOVE_ZAP_CANNON', 'MOVE_RAIN_DANCE'] },
  { species: 'SPECIES_KAIOSEA', ability: 'ABILITY_DRACONIZE', nature: 'NATURE_ADAMANT', evs: { atk: 252, spe: 252, hp: 4 }, moves: ['MOVE_HORN_DRILL', 'MOVE_TRIPLE_DIVE', 'MOVE_SWORDS_DANCE', 'MOVE_MEGAHORN'] },
  { species: 'SPECIES_STARMIE_MEGA', ability: 'ABILITY_HUGE_POWER', nature: 'NATURE_ADAMANT', evs: { atk: 252, spe: 252, hp: 4 }, moves: ['MOVE_HIGH_JUMP_KICK', 'MOVE_TRIPLE_AXEL', 'MOVE_STONE_EDGE', 'MOVE_BULK_UP'] },
  { species: 'SPECIES_MR_MIME', ability: 'ABILITY_FILTER', nature: 'NATURE_MODEST', evs: { spatk: 252, spe: 252, hp: 4 }, moves: ['MOVE_MOONBLAST', 'MOVE_FOCUS_BLAST', 'MOVE_PSYCHIC', 'MOVE_CALM_MIND'] },
  { species: 'SPECIES_SCYTHER_MEGA', ability: 'ABILITY_AERILATE', nature: 'NATURE_ADAMANT', evs: { atk: 252, spe: 252, hp: 4 }, moves: ['MOVE_GIGA_IMPACT', 'MOVE_FURY_CUTTER', 'MOVE_SACRED_SWORD', 'MOVE_SWORDS_DANCE'] },
  { species: 'SPECIES_SOPRANICE', ability: 'ABILITY_SNOW_SONG', nature: 'NATURE_MODEST', evs: { spatk: 252, spe: 252, hp: 4 }, moves: ['MOVE_BOOMBURST', 'MOVE_EERIE_SPELL', 'MOVE_REQUIEM', 'MOVE_QUIVER_DANCE'] },
]
const GLACIA_ITEMS = ['ITEM_CHOICE_SPECS', 'ITEM_CHOICE_BAND', 'ITEM_CHOICE_SCARF', 'ITEM_CHOICE_SPECS', 'ITEM_LIFE_ORB', 'ITEM_CHOICE_SPECS']
const DRAKE_ITEMS = ['ITEM_CHOICE_SPECS', 'ITEM_CHOICE_BAND', 'ITEM_LIFE_ORB', 'ITEM_CHOICE_SPECS', 'ITEM_CHOICE_BAND', 'ITEM_LIFE_ORB']

const GLACIA_ATTACK: Genome = {
  members: [
    { role: 'support', params: { safetyPct: 50, fallbackRole: 'attacker', targetStage: 2, supportOverKo: true }, sacrificePriority: 0.5309307512361556 },
    { role: 'setupSweeper', params: { safetyPct: 25, targetStage: 3 }, sacrificePriority: 0.7719926645513624 },
    { role: 'attacker', params: { safetyPct: 25 }, sacrificePriority: 0.9688721837010235 },
    { role: 'setupSweeper', params: { safetyPct: 75, targetStage: 3 }, sacrificePriority: 0.40326679591089487 },
    { role: 'setupSweeper', params: { safetyPct: 50, targetStage: 2 }, sacrificePriority: 0.2432452014181763 },
    { role: 'setupSweeper', params: { safetyPct: 50, targetStage: 1 }, sacrificePriority: 0.11980013293214142 },
  ],
  lead: 3,
  purposeOrder: ['entryAbility', 'doubleSwitch', 'counter', 'preserve', 'support', 'ppLoop', 'sacrifice'],
  purposeFlags: { preserve: true, sacrifice: true, counter: false, doubleSwitch: false, entryAbility: true, support: false, ppLoop: false },
  switchInSafety: 20,
  otherMoveKoRisk: 0.15,
}

const DRAKE_ATTACK: Genome = {
  members: [
    { role: 'attacker', params: { safetyPct: 50 }, sacrificePriority: 0.6257624004501849 },
    { role: 'setupSweeper', params: { safetyPct: 25, targetStage: 6 }, sacrificePriority: 0.13490898022428155 },
    { role: 'attacker', params: { safetyPct: 75 }, sacrificePriority: 0.9026200084481388 },
    { role: 'attacker', params: { safetyPct: 25 }, sacrificePriority: 0.4397510732524097 },
    { role: 'setupSweeper', params: { safetyPct: 25, targetStage: 3 }, sacrificePriority: 0.4717843388207257 },
    { role: 'setupSweeper', params: { safetyPct: 25, targetStage: 3 }, sacrificePriority: 0.11491349851712584 },
  ],
  lead: 5,
  purposeOrder: ['doubleSwitch', 'counter', 'preserve', 'entryAbility', 'support', 'sacrifice', 'ppLoop'],
  purposeFlags: { preserve: true, sacrifice: true, counter: true, doubleSwitch: false, entryAbility: false, support: true, ppLoop: false },
  switchInSafety: 20,
  otherMoveKoRisk: 0.3,
}

function attackFight(trainer: string, genome: Genome, items: string[]): PolicyComparisonFight {
  return {
    trainer,
    kind: 'attack',
    lead: genome.lead,
    team: ATTACK_SETS.map((spec, slot) => ({ ...spec, item: items[slot] ?? null, role: 'attacker' })),
  }
}

function patchMon(state: BattleSession['state'], side: 0 | 1, partyIndex: number, patch: Record<string, unknown>): void {
  Object.assign(state.sides[side].party[partyIndex]!, patch)
  const active = state.battlers[side]
  if (active && active.partyIndex === partyIndex) Object.assign(active.mon, patch)
}

function buildPosition(
  fight: PolicyComparisonFight,
  ourLead: number,
  ourHp: Record<number, number>,
  foeHp: Record<number, number>,
  megaFoe: boolean,
  foeActiveSlot = 0,
): BattleSession {
  const setup = buildFightSetup(data, fight)
  const s = createSession({
    data,
    playerParty: setup.party,
    opponentTrainer: setup.trainer,
    tier: setup.tier,
    rng: createRandomSource(1),
    leadIndex: ourLead,
    format: setup.fightSpec.format,
    inverseBattle: setup.fightSpec.inverseBattle,
    battleEvents: setup.fightSpec.battleEvents,
    startFieldEffects: setup.fightSpec.startFieldEffects,
  })
  if (foeActiveSlot !== 0) {
    s.state.battlers[1] = createBattlerState(1, toBattleMon(s.state.sides[1].party[foeActiveSlot]!), foeActiveSlot)
    applySwitchInAbilities(s.state, 1, {
      grounding: s.turnDeps.grounding,
      dataContext: data.dataContext,
      statStageRatios: data.statStageRatios,
    }, [])
  }
  if (megaFoe) {
    const deps = {
      dataContext: data.dataContext,
      grounding: groundingFor(data, s.state),
      hazardTypes: { typeChart: data.typeChart, inverseTypeChart: data.inverseTypeChart, inverseBattle: false },
      statStageRatios: data.statStageRatios,
    }
    megaEvolveBattler(s.state, 1, deps, [])
  }
  for (const [slot, hp] of Object.entries(ourHp)) patchMon(s.state, 0, Number(slot), { hp })
  for (const [slot, hp] of Object.entries(foeHp)) patchMon(s.state, 1, Number(slot), { hp })
  return s
}

function makeLayer(genome: Genome) {
  const decoded = decodeGenome(genome)
  return createTeamLayer({ roles: decoded.roles, roleParams: decoded.roleParams, genes: decoded.genes })
}

function callPolicy(layer: ReturnType<typeof createTeamLayer>, s: BattleSession, turn: number) {
  beginTurn(s)
  const trace: PolicyTraceEntry[] = []
  const choice = layer.policy(s, turn, trace)!
  return { choice, trace }
}

const fired = (trace: PolicyTraceEntry[]) => trace.some((t) => t.tags[0] === 'team' && t.tags[1] === 'sacrifice')

describe('activeIsSpent', () => {
  it('is true at or below 25% HP', () => {
    expect(activeIsSpent(1, 291)).toBe(true)
    expect(activeIsSpent(72, 291)).toBe(true)
  })

  it('is false above 25% HP and with no max HP', () => {
    expect(activeIsSpent(73, 291)).toBe(false)
    expect(activeIsSpent(0, 0)).toBe(false)
    expect(activeIsSpent(291, 291)).toBe(false)
  })
})

describe('activeCanDamage', () => {
  it('is false when the only usable move is Electric into a Ground-type foe', () => {
    const fight = attackFight('TRAINER_GLACIA', GLACIA_ATTACK, GLACIA_ITEMS)
    const s = buildPosition(fight, 3, {}, { 0: 373 }, true)
    patchMon(s.state, 1, 0, { types: ['GROUND', 'MYSTERY', 'MYSTERY'] })
    const pp = s.state.sides[0].party[3]!.pp.map(() => 15)
    patchMon(s.state, 0, 3, { moves: ['MOVE_THUNDERBOLT', null, null, null], pp })
    expect(activeCanDamage(s)).toBe(false)
  })

  it('is true when a second move can damage the Ground-type foe', () => {
    const fight = attackFight('TRAINER_GLACIA', GLACIA_ATTACK, GLACIA_ITEMS)
    const s = buildPosition(fight, 3, {}, { 0: 373 }, true)
    patchMon(s.state, 1, 0, { types: ['GROUND', 'MYSTERY', 'MYSTERY'] })
    const pp = s.state.sides[0].party[3]!.pp.map(() => 15)
    patchMon(s.state, 0, 3, { moves: ['MOVE_THUNDERBOLT', 'MOVE_SURF', null, null], pp })
    expect(activeCanDamage(s)).toBe(true)
  })
})

describe('cyclerpa: a spent active mon stays instead of sacrificing fodder', () => {
  it('returns a sacrifice-tagged move instead of switching fodder in at 1 HP', () => {
    const fight = attackFight('TRAINER_GLACIA', GLACIA_ATTACK, GLACIA_ITEMS)
    const layer = makeLayer(GLACIA_ATTACK)

    // Full HP: the sacrifice switches Mr Mime out for Sopranice.
    const full = buildPosition(fight, 3, {}, { 0: 373 }, true)
    const fullResult = callPolicy(layer, full, 1)
    expect(fired(fullResult.trace)).toBe(true)
    expect(fullResult.choice.switchTo).toBe(5)

    // 1 HP: the active mon is spent, so it stays and attacks. A fresh layer,
    // because the layer guards one sacrifice per foe.
    const spentLayer = makeLayer(GLACIA_ATTACK)
    const spent = buildPosition(fight, 3, { 3: 1 }, { 0: 373 }, true)
    const spentResult = callPolicy(spentLayer, spent, 1)
    expect(fired(spentResult.trace)).toBe(true)
    expect(spentResult.choice.switchTo).toBeUndefined()
    expect(spentResult.choice.action.action).toBe('USE_MOVE')
  })
})

describe('sacrifice stay-by-rank: a mon that cannot damage the foe switches instead', () => {
  it('Drake: switches fodder in instead of staying with only Ground moves vs Rayquaza', () => {
    const fight = attackFight('TRAINER_DRAKE', DRAKE_ATTACK, DRAKE_ITEMS)
    // Lead Sopranice (slot 5) ranks lowest, so it stays by rank when it can damage.
    const baseline = buildPosition(fight, 5, {}, { 0: 0, 5: 282 }, true, 5)
    const baselineResult = callPolicy(makeLayer(DRAKE_ATTACK), baseline, 2)
    expect(fired(baselineResult.trace)).toBe(true)
    expect(baselineResult.choice.action.action).toBe('USE_MOVE')

    // Ground is immune on Rayquaza (Dragon/Flying): no legal move can damage it.
    const s = buildPosition(fight, 5, {}, { 0: 0, 5: 282 }, true, 5)
    const pp = s.state.sides[0].party[5]!.pp.map(() => 15)
    patchMon(s.state, 0, 5, { moves: ['MOVE_EARTHQUAKE', null, null, null], pp })
    const result = callPolicy(makeLayer(DRAKE_ATTACK), s, 2)
    expect(fired(result.trace)).toBe(true)
    expect(result.choice.action.action).toBe('SWITCH')
    expect(result.choice.switchTo).toBeDefined()
  })
})
