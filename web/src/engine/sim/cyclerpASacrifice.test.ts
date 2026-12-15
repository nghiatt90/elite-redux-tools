/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'

import { WEATHER_HAIL_TEMPORARY } from './constants'
import { createBattlerState } from './create'
import { megaEvolveBattler } from './formChange'
import { toBattleMon } from './driver/battleFormat'
import { loadSimData } from './driver/loadSimData'
import type { PolicyTraceEntry } from './driver/policyBattle'
import { buildFightSetup, type PolicyComparisonFight } from './driver/policyComparison'
import { decodeGenome, type Genome } from './driver/roleGa'
import { readPredictions } from './driver/rolePolicy'
import { beginTurn, createSession, groundingFor, type BattleSession } from './driver/session'
import { acceptableSwitchIn, createTeamLayer, isGoodCounter, scoreBench } from './driver/teamLayer'
import { createRandomSource } from './rng'
import { applySwitchInAbilities } from './switchInAbility'

const data = loadSimData()

const ATTACK_SETS = [
  { species: 'SPECIES_KINGDRA_MEGA', ability: 'ABILITY_SWIFT_SWIM', nature: 'NATURE_MODEST', evs: { spatk: 252, spe: 252, hp: 4 }, moves: ['MOVE_OCTAZOOKA', 'MOVE_DRACO_METEOR', 'MOVE_ZAP_CANNON', 'MOVE_RAIN_DANCE'] },
  { species: 'SPECIES_KAIOSEA', ability: 'ABILITY_DRACONIZE', nature: 'NATURE_ADAMANT', evs: { atk: 252, spe: 252, hp: 4 }, moves: ['MOVE_HORN_DRILL', 'MOVE_TRIPLE_DIVE', 'MOVE_SWORDS_DANCE', 'MOVE_MEGAHORN'] },
  { species: 'SPECIES_STARMIE_MEGA', ability: 'ABILITY_HUGE_POWER', nature: 'NATURE_ADAMANT', evs: { atk: 252, spe: 252, hp: 4 }, moves: ['MOVE_HIGH_JUMP_KICK', 'MOVE_TRIPLE_AXEL', 'MOVE_STONE_EDGE', 'MOVE_BULK_UP'] },
  { species: 'SPECIES_MR_MIME', ability: 'ABILITY_FILTER', nature: 'NATURE_MODEST', evs: { spatk: 252, spe: 252, hp: 4 }, moves: ['MOVE_MOONBLAST', 'MOVE_FOCUS_BLAST', 'MOVE_PSYCHIC', 'MOVE_CALM_MIND'] },
  { species: 'SPECIES_SCYTHER_MEGA', ability: 'ABILITY_AERILATE', nature: 'NATURE_ADAMANT', evs: { atk: 252, spe: 252, hp: 4 }, moves: ['MOVE_GIGA_IMPACT', 'MOVE_FURY_CUTTER', 'MOVE_SACRED_SWORD', 'MOVE_SWORDS_DANCE'] },
  { species: 'SPECIES_SOPRANICE', ability: 'ABILITY_SNOW_SONG', nature: 'NATURE_MODEST', evs: { spatk: 252, spe: 252, hp: 4 }, moves: ['MOVE_BOOMBURST', 'MOVE_EERIE_SPELL', 'MOVE_REQUIEM', 'MOVE_QUIVER_DANCE'] },
]
// Items per slot, from the trial's result.json itemPerSpecies for each fight.
const GLACIA_ITEMS = ['ITEM_CHOICE_SPECS', 'ITEM_CHOICE_BAND', 'ITEM_CHOICE_SCARF', 'ITEM_CHOICE_SPECS', 'ITEM_LIFE_ORB', 'ITEM_CHOICE_SPECS']
const DRAKE_ITEMS = ['ITEM_CHOICE_SPECS', 'ITEM_CHOICE_BAND', 'ITEM_LIFE_ORB', 'ITEM_CHOICE_SPECS', 'ITEM_CHOICE_BAND', 'ITEM_LIFE_ORB']

const STALL_TEAM: PolicyComparisonFight['team'] = [
  { species: 'SPECIES_LICKILICKY', ability: 'ABILITY_WONDER_SKIN', item: 'ITEM_LEFTOVERS', nature: 'NATURE_RELAXED', evs: { hp: 252, def: 252, spdef: 4 }, moves: ['MOVE_WRING_OUT', 'MOVE_WISH', 'MOVE_SAFE_PASSAGE', 'MOVE_PROTECT'], role: 'staller', ironPill: true },
  { species: 'SPECIES_WEEZING', ability: 'ABILITY_NEUTRALIZING_GAS', item: 'ITEM_ABILITY_SHIELD', nature: 'NATURE_BOLD', evs: { hp: 252, def: 252, spdef: 4 }, moves: ['MOVE_TOXIC', 'MOVE_TOXIC_SPIKES', 'MOVE_FIRE_BLAST', 'MOVE_PROTECT'], role: 'lead', fallbackRole: 'staller' },
  { species: 'SPECIES_RHYPERIOR', ability: 'ABILITY_WEAK_ARMOR', item: 'ITEM_LEFTOVERS', nature: 'NATURE_ADAMANT', evs: { hp: 4, atk: 252, spe: 252 }, moves: ['MOVE_MOUNTAIN_CHUNK', 'MOVE_ASTEROID_DOWNFALL', 'MOVE_ROCKET_PUNCH', 'MOVE_SWORDS_DANCE'], role: 'sweeper' },
  { species: 'SPECIES_BLISSEY', ability: 'ABILITY_TRIAGE', item: 'ITEM_LEFTOVERS', nature: 'NATURE_SASSY', evs: { hp: 252, def: 4, spdef: 252 }, moves: ['MOVE_SEISMIC_TOSS', 'MOVE_WISH', 'MOVE_SAFE_PASSAGE', 'MOVE_PROTECT'], role: 'staller', ironPill: true },
  { species: 'SPECIES_TANGROWTH', ability: 'ABILITY_BATTLE_ARMOR', item: 'ITEM_LEFTOVERS', nature: 'NATURE_BOLD', evs: { hp: 252, def: 252, spdef: 4 }, moves: ['MOVE_LEECH_SEED', 'MOVE_SUBSTITUTE', 'MOVE_DRAIN_BRAIN', 'MOVE_PROTECT'], role: 'staller' },
  { species: 'SPECIES_KANGASKHAN_MEGA', ability: 'ABILITY_TOUGH_CLAWS', item: 'ITEM_SHELL_BELL', nature: 'NATURE_JOLLY', evs: { hp: 4, atk: 252, spe: 252 }, moves: ['MOVE_FAKE_OUT', 'MOVE_DOUBLE_EDGE', 'MOVE_POWER_UP_PUNCH', 'MOVE_PROTECT'], role: 'attacker' },
]

// Genomes evolved in the trial (TRAINER_GLACIA attack, TRAINER_DRAKE attack, TRAINER_STEVEN stall).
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
const STEVEN_STALL: Genome = {
  members: [
    { role: 'pivot', params: { safetyPct: 50, badMatchup: 'either' }, sacrificePriority: 0.2071630705613643 },
    { role: 'staller', params: { safetyPct: 75, healThreshold: 66 }, sacrificePriority: 0.4634699081070721 },
    { role: 'attacker', params: { safetyPct: 75 }, sacrificePriority: 0.33276344859041274 },
    { role: 'staller', params: { safetyPct: 75, healThreshold: 33 }, sacrificePriority: 0.34928129985928535 },
    { role: 'staller', params: { safetyPct: 75, healThreshold: 50 }, sacrificePriority: 0.06665469915606081 },
    { role: 'staller', params: { safetyPct: 50, healThreshold: 66 }, sacrificePriority: 0.2072561727836728 },
  ],
  lead: 1,
  purposeOrder: ['support', 'counter', 'sacrifice', 'ppLoop', 'doubleSwitch', 'entryAbility', 'preserve'],
  purposeFlags: { preserve: true, sacrifice: true, counter: true, doubleSwitch: true, entryAbility: true, support: false, ppLoop: true },
  switchInSafety: 10,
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
function stallFight(trainer: string, genome: Genome): PolicyComparisonFight {
  return { trainer, kind: 'stall', lead: genome.lead, team: STALL_TEAM }
}

function patchMon(state: BattleSession['state'], side: 0 | 1, partyIndex: number, patch: Record<string, unknown>): void {
  Object.assign(state.sides[side].party[partyIndex]!, patch)
  const active = state.battlers[side]
  if (active && active.partyIndex === partyIndex) Object.assign(active.mon, patch)
}

interface PosSpec {
  ourLead: number
  ourHp: Record<number, number>
  foeActiveSlot?: number
  foeEntry?: boolean
  foeHp?: Record<number, number>
  foePpSpent?: string[]
  megaFoe?: boolean
}

function buildPosition(fight: PolicyComparisonFight, spec: PosSpec): BattleSession {
  const setup = buildFightSetup(data, fight)
  const s = createSession({
    data,
    playerParty: setup.party,
    opponentTrainer: setup.trainer,
    tier: setup.tier,
    rng: createRandomSource(1),
    leadIndex: spec.ourLead,
    format: setup.fightSpec.format,
    inverseBattle: setup.fightSpec.inverseBattle,
    battleEvents: setup.fightSpec.battleEvents,
    startFieldEffects: setup.fightSpec.startFieldEffects,
  })
  if (spec.foeActiveSlot !== undefined && spec.foeActiveSlot !== 0) {
    s.state.battlers[1] = createBattlerState(1, toBattleMon(s.state.sides[1].party[spec.foeActiveSlot]!), spec.foeActiveSlot)
    if (spec.foeEntry !== false) {
      // The real game runs the entering foe's abilities, for example base Rayquaza's Air Lock -> Air Blower Tailwind (switchInAbility.ts:1458-1486).
      applySwitchInAbilities(s.state, 1, {
        grounding: s.turnDeps.grounding,
        dataContext: data.dataContext,
        statStageRatios: data.statStageRatios,
      }, [])
    }
  }
  if (spec.megaFoe) {
    const deps = {
      dataContext: data.dataContext,
      grounding: groundingFor(data, s.state),
      hazardTypes: { typeChart: data.typeChart, inverseTypeChart: data.inverseTypeChart, inverseBattle: false },
      statStageRatios: data.statStageRatios,
    }
    megaEvolveBattler(s.state, 1, deps, [])
  }
  for (const [slot, hp] of Object.entries(spec.ourHp)) patchMon(s.state, 0, Number(slot), { hp })
  for (const [slot, hp] of Object.entries(spec.foeHp ?? {})) patchMon(s.state, 1, Number(slot), { hp })
  if (spec.foePpSpent && spec.foePpSpent.length > 0) {
    const active = s.state.battlers[1]
    const partyIndex = active?.partyIndex ?? 0
    for (const target of [s.state.sides[1].party[partyIndex]!, active?.mon]) {
      if (!target) continue
      for (const moveId of spec.foePpSpent) {
        const i = target.moves.indexOf(moveId)
        if (i >= 0) target.pp[i] = Math.max(0, (target.pp[i] ?? 0) - 1)
      }
    }
  }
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

describe('cyclerpa: one sacrifice per foe, and a sacrifice counter must survive or outspeed', () => {
  it('does not pay a second sacrifice against the same Steven foe party member', () => {
    const fight = stallFight('TRAINER_STEVEN', STEVEN_STALL)
    const layer = makeLayer(STEVEN_STALL)

    // History call: T1 already fired a sacrifice (Weezing -> Tangrowth).
    const t1 = buildPosition(fight, {
      ourLead: 1,
      ourHp: { 0: 405, 1: 301, 2: 299, 3: 573, 4: 325, 5: 283 },
      foeHp: { 0: 285 },
      megaFoe: true,
    })
    const hist = callPolicy(layer, t1, 1)
    expect(hist.trace[0]?.tags).toEqual(['team', 'sacrifice'])
    expect(hist.choice.switchTo).toBe(4)

    // Decision: T2, same foe party index 0 (Mewtwo-Mega-Y never fainted).
    const t2 = buildPosition(fight, {
      ourLead: 4,
      ourHp: { 0: 405, 1: 301, 2: 299, 3: 573, 4: 227, 5: 283 },
      foeHp: { 0: 285 },
      foePpSpent: ['MOVE_PSYSTRIKE'],
      megaFoe: true,
    })
    beginTurn(t2)
    const genes = decodeGenome(STEVEN_STALL).genes
    const view = readPredictions(t2, 20)
    expect(view.predictedMoveId).toBe('MOVE_FLAMETHROWER')
    const theirHp = t2.state.battlers[1]!.mon.hp
    const rhyperior = scoreBench(t2, 2, ['MOVE_FLAMETHROWER'], genes.switchInSafety)!
    const kangaskhan = scoreBench(t2, 5, ['MOVE_FLAMETHROWER'], genes.switchInSafety)!
    // Both are good-but-unsafe counters: (c) cannot be what blocks the sacrifice.
    for (const [slot, score] of [[2, rhyperior], [5, kangaskhan]] as const) {
      expect(isGoodCounter(t2, slot, score, theirHp, view.predictedAction)).toBe(true)
      expect(acceptableSwitchIn(t2, slot, ['MOVE_FLAMETHROWER'], genes)).toBeNull()
      expect(score.incomingFraction).toBeLessThan(1)
    }
    expect(kangaskhan.incomingFraction).toBeCloseTo(0.678, 2)
    expect(kangaskhan.outspeeds).toBe(false)

    const trace: PolicyTraceEntry[] = []
    const choice = layer.policy(t2, 2, trace)!
    expect(fired(trace)).toBe(false)
    expect(choice.switchTo).not.toBe(2)
  })

  it('does not pay a second sacrifice against the same Glacia foe party member', () => {
    const fight = attackFight('TRAINER_GLACIA', GLACIA_ATTACK, GLACIA_ITEMS)
    const layer = makeLayer(GLACIA_ATTACK)

    // History call: T3 already fired a sacrifice (Starmie -> Mr Mime).
    const t3 = buildPosition(fight, {
      ourLead: 2,
      ourHp: { 0: 235, 1: 259, 2: 211, 3: 179, 4: 227, 5: 0 },
      foeHp: { 0: 373 },
      foePpSpent: ['MOVE_BLIZZARD', 'MOVE_SPARKLING_ARIA'],
      megaFoe: true,
    })
    expect(t3.state.field.weather).toBe(WEATHER_HAIL_TEMPORARY)
    beginTurn(t3)
    const genes = decodeGenome(GLACIA_ATTACK).genes
    const view3 = readPredictions(t3, 20)
    expect(view3.predictedMoveId).toBe('MOVE_FREEZE_DRY')
    const scyther = scoreBench(t3, 4, ['MOVE_FREEZE_DRY'], genes.switchInSafety)!
    expect(scyther.incomingFraction).toBeCloseTo(1.256, 2)
    expect(scyther.outspeeds).toBe(true)
    const histTrace: PolicyTraceEntry[] = []
    const histChoice = layer.policy(t3, 3, histTrace)!
    expect(histTrace[0]?.tags).toEqual(['team', 'sacrifice'])
    expect(histChoice.switchTo).toBe(3)

    // Decision: T4, same foe party index 0 (Lapras-Mega never fainted).
    const t4 = buildPosition(fight, {
      ourLead: 3,
      ourHp: { 0: 235, 1: 259, 2: 211, 3: 71, 4: 227, 5: 0 },
      foeHp: { 0: 373 },
      foePpSpent: ['MOVE_BLIZZARD', 'MOVE_SPARKLING_ARIA', 'MOVE_FREEZE_DRY'],
      megaFoe: true,
    })
    beginTurn(t4)
    const view4 = readPredictions(t4, 20)
    expect(view4.predictedMoveId).toBe('MOVE_BLIZZARD')
    const starmie = scoreBench(t4, 2, ['MOVE_BLIZZARD'], genes.switchInSafety)!
    // Starmie survives and outspeeds, so (c) cannot be what blocks the sacrifice.
    expect(starmie.incomingFraction).toBeCloseTo(0.422, 2)
    expect(starmie.incomingFraction).toBeLessThan(1)
    expect(starmie.outspeeds).toBe(true)

    const trace: PolicyTraceEntry[] = []
    const choice = layer.policy(t4, 4, trace)!
    expect(fired(trace)).toBe(false)
    expect(choice.switchTo).not.toBe(4)
  })

  it('lets the fodder a sacrifice switched in stay and finish it (Glacia T1 to T2)', () => {
    const fight = attackFight('TRAINER_GLACIA', GLACIA_ATTACK, GLACIA_ITEMS)
    const layer = makeLayer(GLACIA_ATTACK)

    // History call T1: the sacrifice switches Mr Mime out for Sopranice.
    const t1 = buildPosition(fight, {
      ourLead: 3,
      ourHp: {},
      foeHp: { 0: 373 },
      megaFoe: true,
    })
    const hist = callPolicy(layer, t1, 1)
    expect(hist.trace[0]?.tags).toEqual(['team', 'sacrifice'])
    expect(hist.choice.switchTo).toBe(5)

    // Decision T2: Sopranice (the fodder) is still active against the same Lapras.
    const t2 = buildPosition(fight, {
      ourLead: 5,
      ourHp: { 5: 165 },
      foeHp: { 0: 373 },
      foePpSpent: ['MOVE_BLIZZARD'],
      megaFoe: true,
    })
    const dec = callPolicy(layer, t2, 2)
    expect(fired(dec.trace)).toBe(true)
    expect(dec.choice.switchTo).toBeUndefined()
    expect(dec.choice.action.action).toBe('USE_MOVE')
    expect(dec.choice.action.chosenMove?.id).toBe('MOVE_EERIE_SPELL')
  })

  it('a continuation never switches to a lower-ranked pool slot', () => {
    // Only Starmie's sacrifice priority is moved below Sopranice's, so that once
    // Sopranice is the fodder on the field Starmie ranks lower in the pool. Every
    // other gene is the trial genome.
    const genome: Genome = {
      ...GLACIA_ATTACK,
      members: GLACIA_ATTACK.members.map((member, slot) =>
        slot === 2 ? { ...member, sacrificePriority: 0.02 } : member,
      ),
    }
    const fight = attackFight('TRAINER_GLACIA', genome, GLACIA_ITEMS)
    const layer = makeLayer(genome)

    // History call T1: the sacrifice still brings Sopranice in.
    const t1 = buildPosition(fight, {
      ourLead: 3,
      ourHp: {},
      foeHp: { 0: 373 },
      megaFoe: true,
    })
    const hist = callPolicy(layer, t1, 1)
    expect(hist.trace[0]?.tags).toEqual(['team', 'sacrifice'])
    expect(hist.choice.switchTo).toBe(5)

    // Decision T2: Sopranice stays active. Starmie at 50 HP ranks below it and
    // is no longer the designated counter, so the unguarded rule would switch
    // Starmie in; a continuation may not switch, so the sacrifice does not fire.
    const t2 = buildPosition(fight, {
      ourLead: 5,
      ourHp: { 2: 50, 5: 165 },
      foeHp: { 0: 373 },
      foePpSpent: ['MOVE_BLIZZARD'],
      megaFoe: true,
    })
    const dec = callPolicy(layer, t2, 2)
    expect(fired(dec.trace)).toBe(false)
  })

  it('does not sacrifice for a counter that neither survives nor outspeeds (Drake)', () => {
    const fight = attackFight('TRAINER_DRAKE', DRAKE_ATTACK, DRAKE_ITEMS)
    const layer = makeLayer(DRAKE_ATTACK)
    const fangsPp = Array.from({ length: 15 }, () => 'MOVE_DRACONIC_FANGS')

    const s = buildPosition(fight, {
      ourLead: 2,
      ourHp: { 0: 0, 1: 259, 2: 211, 3: 179, 4: 0, 5: 0 },
      foeActiveSlot: 5,
      foeHp: { 0: 0, 5: 254 },
      foePpSpent: fangsPp,
      megaFoe: true,
    })
    beginTurn(s)
    const genes = decodeGenome(DRAKE_ATTACK).genes
    const view = readPredictions(s, 20)
    expect(view.predictedMoveId).toBe('MOVE_DRAGON_ASCENT')
    const theirHp = s.state.battlers[1]!.mon.hp
    expect(theirHp).toBe(254)
    const kaiosea = scoreBench(s, 1, ['MOVE_DRAGON_ASCENT'], genes.switchInSafety)!
    const mrMime = scoreBench(s, 3, ['MOVE_DRAGON_ASCENT'], genes.switchInSafety)!
    expect(kaiosea.lowestRoll).toBe(516)
    expect(kaiosea.incomingFraction).toBeCloseTo(2.212, 2)
    expect(mrMime.lowestRoll).toBe(374)
    expect(mrMime.incomingFraction).toBeCloseTo(3.391, 2)
    for (const [slot, score] of [[1, kaiosea], [3, mrMime]] as const) {
      expect(isGoodCounter(s, slot, score, theirHp, view.predictedAction)).toBe(true)
      expect(score.incomingFraction).toBeGreaterThanOrEqual(1)
      expect(score.outspeeds).toBe(false)
      expect(acceptableSwitchIn(s, slot, ['MOVE_DRAGON_ASCENT'], genes)).toBeNull()
    }

    const trace: PolicyTraceEntry[] = []
    layer.policy(s, 3, trace)!
    expect(fired(trace)).toBe(false)
  })

  it('Drake: the sacrifice counter must survive the move the AI would use on it', () => {
    const s = buildPosition(attackFight('TRAINER_DRAKE', DRAKE_ATTACK, DRAKE_ITEMS), {
      ourLead: 5, ourHp: { 5: 50 }, foeActiveSlot: 5, foeHp: { 0: 0, 5: 282 }, megaFoe: true,
    })
    const layer = makeLayer(DRAKE_ATTACK)
    const { choice, trace } = callPolicy(layer, s, 2)
    expect(fired(trace)).toBe(true)
    expect(choice).toBeDefined()

    const genes = decodeGenome(DRAKE_ATTACK).genes
    const mrMime = scoreBench(s, 3, ['MOVE_DRAGON_ASCENT'], genes.switchInSafety)!
    expect(mrMime.incomingFraction).toBeCloseTo(3.391, 2)
    expect(mrMime.outspeeds).toBe(false)

    patchMon(s.state, 0, 5, { hp: 0 })
    patchMon(s.state, 1, 5, { hp: 254 })
    const sent = layer.replacement(s.state, 0)
    // With Rayquaza's entry Tailwind up, Kingdra and Starmie no longer outspeed their own predicted move;
    // Scyther-Mega still does, so it is designated.
    expect(sent).toBe(4)
  })

  it('still sacrifices for a counter that survives (Drake, Kingdra alive)', () => {
    const fight = attackFight('TRAINER_DRAKE', DRAKE_ATTACK, DRAKE_ITEMS)
    const layer = makeLayer(DRAKE_ATTACK)
    const fangsPp = Array.from({ length: 15 }, () => 'MOVE_DRACONIC_FANGS')

    const s = buildPosition(fight, {
      ourLead: 2,
      ourHp: { 0: 235, 1: 259, 2: 211, 3: 179, 4: 0, 5: 0 },
      foeActiveSlot: 5,
      foeHp: { 0: 0, 5: 254 },
      foePpSpent: fangsPp,
      megaFoe: true,
    })
    beginTurn(s)
    const genes = decodeGenome(DRAKE_ATTACK).genes
    const view = readPredictions(s, 20)
    expect(view.predictedMoveId).toBe('MOVE_DRAGON_ASCENT')
    const theirHp = s.state.battlers[1]!.mon.hp
    const kingdra = scoreBench(s, 0, ['MOVE_DRAGON_ASCENT'], genes.switchInSafety)!
    const kaiosea = scoreBench(s, 1, ['MOVE_DRAGON_ASCENT'], genes.switchInSafety)!
    const mrMime = scoreBench(s, 3, ['MOVE_DRAGON_ASCENT'], genes.switchInSafety)!
    expect(kingdra.incomingFraction).toBeCloseTo(0.915, 2)
    expect(kingdra.incomingFraction).toBeLessThan(1)
    expect(isGoodCounter(s, 0, kingdra, theirHp, view.predictedAction)).toBe(true)
    expect(kingdra.score).toBeGreaterThan(kaiosea.score)
    expect(kingdra.score).toBeGreaterThan(mrMime.score)

    const trace: PolicyTraceEntry[] = []
    layer.policy(s, 3, trace)!
    expect(trace[0]?.tags).toEqual(['team', 'sacrifice'])
  })

  it('Drake: with no counter surviving its own move, the sacrifice still fires for the best-scored one', () => {
    const s = buildPosition(attackFight('TRAINER_DRAKE', DRAKE_ATTACK, DRAKE_ITEMS), {
      ourLead: 5, ourHp: { 0: 0, 1: 0, 2: 0, 5: 50 }, foeActiveSlot: 5, foeHp: { 0: 0, 5: 282 }, megaFoe: true,
    })
    const layer = makeLayer(DRAKE_ATTACK)
    const { choice, trace } = callPolicy(layer, s, 2)
    expect(fired(trace)).toBe(true)
    expect(choice).toBeDefined()

    const genes = decodeGenome(DRAKE_ATTACK).genes
    const mrMime = scoreBench(s, 3, ['MOVE_DRAGON_ASCENT'], genes.switchInSafety)!
    expect(mrMime.incomingFraction).toBeGreaterThanOrEqual(1)
    expect(mrMime.outspeeds).toBe(false)

    patchMon(s.state, 0, 5, { hp: 0 })
    patchMon(s.state, 1, 5, { hp: 254 })
    const sent = layer.replacement(s.state, 0)
    expect(sent).toBe(4)
  })
})
