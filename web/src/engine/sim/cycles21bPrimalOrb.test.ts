/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle s21b: Primal Reversion for foe orb holders.
//
// C lines checked (pipeline/.upstream/eliteredux-source/src/):
//   battle_util.c:3908-3920   TryPrimalReversion needs GetBattlerHoldEffect(battler, FALSE)
//                             == HOLD_EFFECT_PRIMAL_ORB and a non-none
//                             GetPrimalReversionSpecies(species, item).
//   battle_util.c:8102-8110   GetPrimalReversionSpecies: form-table entry with method
//                             EVO_PRIMAL_REVERSION whose param is the held item.
//   tools/codegen/src/er/data/EvolutionsGenerator.kt:125-130  Those form-table entries are
//                             generated from each target species' own primalList.
//   battle_main.c:3371        Call site at battle start (TryDoEventsBeforeFirstTurn lead loop).
//   battle_script_commands.c:5519  Call site on every later switch-in (Cmd_switchineffects,
//                             after hazards, before switch-in abilities).
//   battle_script_commands.c:7428-7489  VARIOUS_HANDLE_PRIMAL_REVERSION: writes
//                             primalRevertedSpecies, GetPrimalReversionSpecies, species change,
//                             RecalcBattlerStats and the party record's species.
//   pokemon.c:954-961         CALC_STAT: ((2*base + iv + ev/4) * level) / 100 + 5, then nature,
//                             integer truncation at each step.
//   pokemon.c:1002-1003       HP: ((2*base + iv + ev/4) * level) / 100 + level + 10.
//   pokemon.c:988-994         IVs are forced to 31 (Speed 0 only under the iron-pill flag).
//   pokemon.c:3484-3506       ModifyStatByNature: n*110/100 or n*90/100, integer division.
//
// Every expected number below is hand-derived from those lines at level 80 (the level cap for
// the three Elite Four fixtures), not read back from the simulator.
//
// Out of scope (reported in REPORT.md): the C returns right after TryPrimalReversion at battle
// start and re-enters, calling RecalculateMoveOrder again for the same index
// (battle_main.c:3358-3372). The sim goes straight to applySwitchInAbilities
// (switchInAbility.ts:2605-2608), so a lead whose Speed drops on reverting may keep a turn-order
// slot the game would hand to another battler.

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { buildFightSetup, type PolicyComparisonFixture } from './driver/policyComparison'
import { buildMoveAction, createSession, stepTurn, type BattleSession } from './driver/session'
import { createRandomSource } from './rng'
import type { ChosenAction } from './turnOrder'

const data = loadSimData()

const fixture = JSON.parse(
  readFileSync(resolve(import.meta.dirname, '../../../../docs/battle-sim/role-policy-test-fights.json'), 'utf8'),
) as PolicyComparisonFixture

const setupCache = new Map<string, ReturnType<typeof buildFightSetup>>()

function setupFor(trainerId: string) {
  const cached = setupCache.get(trainerId)
  if (cached) return cached
  const fight = fixture.fights.find((entry) => entry.trainer === trainerId)
  if (!fight) throw new Error(`no fixture fight for ${trainerId}`)
  const setup = buildFightSetup(data, fight)
  setupCache.set(trainerId, setup)
  return setup
}

/** A trainer copy with one tier's party replaced by `party`. The real party entries are reused
 * verbatim, so their natures/EVs/abilities/moves are not retyped. */
function trainerWithParty(
  setup: ReturnType<typeof buildFightSetup>,
  tier: 'elite' | 'hell',
  party: TrainerMonData[],
): TrainerData {
  return { ...setup.trainer, parties: { ...setup.trainer.parties, [tier]: party } }
}

function sessionWith(
  setup: ReturnType<typeof buildFightSetup>,
  tier: 'elite' | 'hell',
  foeParty: TrainerMonData[],
): BattleSession {
  return createSession({
    data,
    playerParty: setup.party,
    opponentTrainer: trainerWithParty(setup, tier, foeParty),
    tier,
    leadIndex: setup.leadIndex,
    rng: createRandomSource(1),
  })
}

interface OrbRow {
  label: string
  trainerId: string
  tier: 'elite' | 'hell'
  index: number
  baseSpecies: string
  revertedSpecies: string
  /** hp / atk / def / spatk / spdef / spe, hand-derived from the C formula at level 80. */
  baseStats: readonly number[]
  revertedStats: readonly number[]
  baseTypes: readonly string[]
  revertedTypes: readonly string[]
  baseAbility: string
  revertedAbility: string
  baseInnates: readonly string[]
  revertedInnates: readonly string[]
}

const GIRATINA_INNATES = ['ABILITY_SHADOW_SHIELD', 'ABILITY_SHADOW_TAG', 'ABILITY_SOUL_EATER']
const DIALGA_INNATES = ['ABILITY_PRIMAL_ARMOR', 'ABILITY_IMPENETRABLE', 'ABILITY_POWER_CORE']
const ZACIAN_BASE_INNATES = ['ABILITY_INTREPID_SWORD', 'ABILITY_ANGER_POINT', 'ABILITY_PIXILATE']
const ZACIAN_REVERTED_INNATES = ['ABILITY_STEELWORKER', 'ABILITY_BATTLE_ARMOR', 'ABILITY_KEEN_EDGE']
const ZAMAZENTA_BASE_INNATES = ['ABILITY_DAUNTLESS_SHIELD', 'ABILITY_STAMINA', 'ABILITY_FIGHT_SPIRIT']
const ZAMAZENTA_REVERTED_INNATES = ['ABILITY_STEELWORKER', 'ABILITY_BATTLE_ARMOR', 'ABILITY_LEAD_COAT']

const ROWS: OrbRow[] = [
  {
    label: 'TRAINER_PHOEBE elite 0 Giratina',
    trainerId: 'TRAINER_PHOEBE',
    tier: 'elite',
    index: 0,
    baseSpecies: 'SPECIES_GIRATINA',
    revertedSpecies: 'SPECIES_GIRATINA_ORIGIN',
    baseStats: [392, 170, 221, 264, 221, 187],
    revertedStats: [392, 227, 221, 334, 221, 219],
    baseTypes: ['GHOST', 'DRAGON', 'MYSTERY'],
    revertedTypes: ['GHOST', 'DRAGON', 'MYSTERY'],
    baseAbility: 'ABILITY_LOW_VISIBILITY',
    revertedAbility: 'ABILITY_LOW_VISIBILITY',
    baseInnates: GIRATINA_INNATES,
    revertedInnates: GIRATINA_INNATES,
  },
  {
    label: 'TRAINER_PHOEBE hell 0 Giratina',
    trainerId: 'TRAINER_PHOEBE',
    tier: 'hell',
    index: 0,
    baseSpecies: 'SPECIES_GIRATINA',
    revertedSpecies: 'SPECIES_GIRATINA_ORIGIN',
    baseStats: [405, 170, 272, 264, 272, 224],
    revertedStats: [405, 227, 272, 334, 272, 256],
    baseTypes: ['GHOST', 'DRAGON', 'MYSTERY'],
    revertedTypes: ['GHOST', 'DRAGON', 'MYSTERY'],
    baseAbility: 'ABILITY_FEARMONGER',
    revertedAbility: 'ABILITY_FEARMONGER',
    baseInnates: GIRATINA_INNATES,
    revertedInnates: GIRATINA_INNATES,
  },
  {
    label: 'TRAINER_DRAKE elite 0 Dialga',
    trainerId: 'TRAINER_DRAKE',
    tier: 'elite',
    index: 0,
    baseSpecies: 'SPECIES_DIALGA',
    revertedSpecies: 'SPECIES_DIALGA_ORIGIN',
    baseStats: [325, 198, 221, 352, 189, 174],
    revertedStats: [325, 198, 253, 387, 253, 206],
    baseTypes: ['STEEL', 'DRAGON', 'MYSTERY'],
    revertedTypes: ['DRAGON', 'STEEL', 'MYSTERY'],
    baseAbility: 'ABILITY_TEMPORAL_RUPTURE',
    revertedAbility: 'ABILITY_TEMPORAL_RUPTURE',
    baseInnates: DIALGA_INNATES,
    revertedInnates: DIALGA_INNATES,
  },
  {
    label: 'TRAINER_DRAKE hell 1 Dialga',
    trainerId: 'TRAINER_DRAKE',
    tier: 'hell',
    index: 1,
    baseSpecies: 'SPECIES_DIALGA',
    revertedSpecies: 'SPECIES_DIALGA_ORIGIN',
    baseStats: [325, 198, 272, 352, 240, 224],
    revertedStats: [325, 198, 304, 387, 304, 256],
    baseTypes: ['STEEL', 'DRAGON', 'MYSTERY'],
    revertedTypes: ['DRAGON', 'STEEL', 'MYSTERY'],
    baseAbility: 'ABILITY_TEMPORAL_RUPTURE',
    revertedAbility: 'ABILITY_TEMPORAL_RUPTURE',
    baseInnates: DIALGA_INNATES,
    revertedInnates: DIALGA_INNATES,
  },
  {
    label: 'TRAINER_DRAKE hell 4 Eternatus',
    trainerId: 'TRAINER_DRAKE',
    tier: 'hell',
    index: 4,
    baseSpecies: 'SPECIES_ETERNATUS',
    revertedSpecies: 'SPECIES_ETERNATUS_ETERNAMAX',
    baseStats: [389, 148, 232, 312, 232, 316],
    revertedStats: [389, 177, 248, 376, 264, 334],
    baseTypes: ['POISON', 'DRAGON', 'MYSTERY'],
    revertedTypes: ['POISON', 'DRAGON', 'MYSTERY'],
    baseAbility: 'ABILITY_POWER_CORE',
    revertedAbility: 'ABILITY_POWER_CORE',
    baseInnates: ['ABILITY_LEVITATE', 'ABILITY_MEGA_LAUNCHER', 'ABILITY_PRIMAL_ARMOR'],
    revertedInnates: ['ABILITY_LEVITATE', 'ABILITY_MASTER_HAND', 'ABILITY_PRIMAL_ARMOR'],
  },
  {
    label: 'TRAINER_DRAKE hell 5 Palkia',
    trainerId: 'TRAINER_DRAKE',
    tier: 'hell',
    index: 5,
    baseSpecies: 'SPECIES_PALKIA',
    revertedSpecies: 'SPECIES_PALKIA_ORIGIN',
    baseStats: [309, 198, 240, 320, 240, 299],
    revertedStats: [309, 198, 272, 352, 304, 334],
    baseTypes: ['WATER', 'DRAGON', 'MYSTERY'],
    revertedTypes: ['DRAGON', 'WATER', 'MYSTERY'],
    baseAbility: 'ABILITY_HEAVEN_ASUNDER',
    revertedAbility: 'ABILITY_HEAVEN_ASUNDER',
    baseInnates: ['ABILITY_PRIMAL_ARMOR', 'ABILITY_OVERWHELM', 'ABILITY_POWER_CORE'],
    revertedInnates: ['ABILITY_PRISM_SCALES', 'ABILITY_PRIMAL_ARMOR', 'ABILITY_POWER_CORE'],
  },
  {
    label: 'TRAINER_STEVEN elite 1 Zacian',
    trainerId: 'TRAINER_STEVEN',
    tier: 'elite',
    index: 1,
    baseSpecies: 'SPECIES_ZACIAN',
    revertedSpecies: 'SPECIES_ZACIAN_CROWNED_SWORD',
    baseStats: [262, 288, 213, 141, 213, 331],
    revertedStats: [262, 352, 213, 141, 213, 348],
    baseTypes: ['FAIRY', 'MYSTERY', 'MYSTERY'],
    revertedTypes: ['FAIRY', 'STEEL', 'MYSTERY'],
    baseAbility: 'ABILITY_SCARE',
    revertedAbility: 'ABILITY_CROWNED_SWORD',
    baseInnates: ZACIAN_BASE_INNATES,
    revertedInnates: ZACIAN_REVERTED_INNATES,
  },
  {
    label: 'TRAINER_STEVEN elite 3 Zamazenta',
    trainerId: 'TRAINER_STEVEN',
    tier: 'elite',
    index: 3,
    baseSpecies: 'SPECIES_ZAMAZENTA',
    revertedSpecies: 'SPECIES_ZAMAZENTA_CROWNED_SHIELD',
    baseStats: [312, 237, 214, 141, 290, 250],
    revertedStats: [312, 205, 278, 141, 360, 234],
    baseTypes: ['FIGHTING', 'MYSTERY', 'MYSTERY'],
    revertedTypes: ['FIGHTING', 'STEEL', 'MYSTERY'],
    baseAbility: 'ABILITY_INTIMIDATE',
    revertedAbility: 'ABILITY_CROWNED_SHIELD',
    baseInnates: ZAMAZENTA_BASE_INNATES,
    revertedInnates: ZAMAZENTA_REVERTED_INNATES,
  },
  {
    label: 'TRAINER_STEVEN hell 1 Zacian',
    trainerId: 'TRAINER_STEVEN',
    tier: 'hell',
    index: 1,
    baseSpecies: 'SPECIES_ZACIAN',
    revertedSpecies: 'SPECIES_ZACIAN_CROWNED_SWORD',
    baseStats: [312, 288, 264, 141, 264, 331],
    revertedStats: [312, 352, 264, 141, 264, 348],
    baseTypes: ['FAIRY', 'MYSTERY', 'MYSTERY'],
    revertedTypes: ['FAIRY', 'STEEL', 'MYSTERY'],
    baseAbility: 'ABILITY_INTIMIDATE',
    revertedAbility: 'ABILITY_CROWNED_SWORD',
    baseInnates: ZACIAN_BASE_INNATES,
    revertedInnates: ZACIAN_REVERTED_INNATES,
  },
  {
    label: 'TRAINER_STEVEN hell 3 Zamazenta',
    trainerId: 'TRAINER_STEVEN',
    tier: 'hell',
    index: 3,
    baseSpecies: 'SPECIES_ZAMAZENTA',
    revertedSpecies: 'SPECIES_ZAMAZENTA_CROWNED_SHIELD',
    baseStats: [312, 316, 264, 141, 264, 301],
    revertedStats: [312, 281, 328, 141, 328, 285],
    baseTypes: ['FIGHTING', 'MYSTERY', 'MYSTERY'],
    revertedTypes: ['FIGHTING', 'STEEL', 'MYSTERY'],
    baseAbility: 'ABILITY_SCARE',
    revertedAbility: 'ABILITY_CROWNED_SHIELD',
    baseInnates: ZAMAZENTA_BASE_INNATES,
    revertedInnates: ZAMAZENTA_REVERTED_INNATES,
  },
]

function rowByLabel(label: string): OrbRow {
  const row = ROWS.find((entry) => entry.label === label)
  if (!row) throw new Error(`unknown row ${label}`)
  return row
}

/** hp / atk / def / spatk / spdef / spe for a battler. */
function statLine(mon: { maxHp: number; rawStats: Record<'atk' | 'def' | 'spatk' | 'spdef' | 'spe', number> }): number[] {
  return [mon.maxHp, mon.rawStats.atk, mon.rawStats.def, mon.rawStats.spatk, mon.rawStats.spdef, mon.rawStats.spe]
}

function expectForm(
  session: BattleSession,
  partyIndex: number,
  species: string,
  stats: readonly number[],
  types: readonly string[],
  ability: string,
  innates: readonly string[],
): void {
  const foe = session.state.battlers[1]!
  const record = session.state.sides[1].party[foe.partyIndex]!
  expect(foe.partyIndex).toBe(partyIndex)
  expect(foe.mon.speciesId).toBe(species)
  expect(record.speciesId).toBe(species)
  expect(foe.mon.types).toEqual(types)
  expect(record.types).toEqual(types)
  expect(foe.mon.abilities.ability).toBe(ability)
  expect(record.abilities.ability).toBe(ability)
  expect(foe.mon.abilities.innates).toEqual(innates)
  expect(record.abilities.innates).toEqual(innates)
  expect(statLine(foe.mon)).toEqual([...stats])
  // Full HP: 0 -> maxHP at switch-in, and the reversion moves current HP by the max-HP delta
  // (pokemon.c:1040-1046 via RecalcBattlerStats, battle_script_commands.c:7485-7487).
  expect(foe.mon.hp).toBe(foe.mon.maxHp)
  expect(record.hp).toBe(record.maxHp)
}

function expectReverted(session: BattleSession, row: OrbRow, partyIndex: number): void {
  expectForm(
    session,
    partyIndex,
    row.revertedSpecies,
    row.revertedStats,
    row.revertedTypes,
    row.revertedAbility,
    row.revertedInnates,
  )
}

function expectBase(session: BattleSession, row: OrbRow, partyIndex: number): void {
  expectForm(session, partyIndex, row.baseSpecies, row.baseStats, row.baseTypes, row.baseAbility, row.baseInnates)
}

/** The row's real party with the holder first (index 0 stays as-is; every other row is
 * reordered so the holder leads). */
function leadParty(row: OrbRow): TrainerMonData[] {
  const setup = setupFor(row.trainerId)
  const party = setup.trainer.parties[row.tier]
  if (row.index === 0) return party
  const holder = party[row.index]!
  return [holder, ...party.filter((_, index) => index !== row.index)]
}

/** The row's holder with `item` replaced, leading. */
function leadPartyWithItem(row: OrbRow, item: string): TrainerMonData[] {
  const setup = setupFor(row.trainerId)
  const party = setup.trainer.parties[row.tier]
  const holder = { ...party[row.index]!, item }
  return [holder, ...party.filter((_, index) => index !== row.index)]
}

/** A harmless real-species filler with no orb: SPECIES_MUDKIP's species data is Water with no
 * switch-in weather setter among its innates (Torrent / Field Explorer / Water Veil). */
function filler(): TrainerMonData {
  return {
    species: 'SPECIES_MUDKIP',
    item: 'ITEM_NONE',
    nature: 'NATURE_HARDY',
    ability: 'ABILITY_GUTS',
    evs: { hp: 0, atk: 0, def: 0, spatk: 0, spdef: 0, spe: 0 },
    moves: ['MOVE_TACKLE'],
    ironPill: false,
    hiddenPowerType: 'TYPE_NORMAL',
  }
}

/** A damaging move the fixture's player lead actually knows, used to KO the 1-HP filler. The
 * player lead depends on the fixture's `lead` index: PHOEBE 0 = Kingdra Mega, DRAKE 5 =
 * Sopranice, STEVEN 2 = Starmie Mega. */
const PLAYER_MOVE: Record<string, string> = {
  TRAINER_PHOEBE: 'MOVE_DRAGON_PULSE',
  TRAINER_DRAKE: 'MOVE_REQUIEM',
  TRAINER_STEVEN: 'MOVE_ICE_SPINNER',
}

/** Drops the active foe (party slot 0) to 1 HP on both the battler and the party record, then
 * runs one turn where the player's damaging move KOs it. Returns the session. */
function faintFillerAndReplace(setup: ReturnType<typeof buildFightSetup>, tier: 'elite' | 'hell', holder: TrainerMonData, trainerId: string): BattleSession {
  const session = sessionWith(setup, tier, [filler(), holder])
  const focal = session.state.battlers[1]!
  expect(focal.partyIndex).toBe(0)
  focal.mon.hp = 1
  session.state.sides[1].party[0]!.hp = 1
  const playerMove = PLAYER_MOVE[trainerId]!
  stepTurn(
    session,
    buildMoveAction(session.state, data, 0, playerMove, session.turnDeps.damage),
    null,
  )
  return session
}

const SWITCH_ACTION: ChosenAction = { action: 'SWITCH', moveToBeUsed: null, chosenMove: null, target: null }

// ---------------------------------------------------------------------------
// 1. Lead: every orb holder is already in its reverted form after createSession.
//    battle_main.c:3371 -- TryPrimalReversion runs in the battle-start lead loop.
// ---------------------------------------------------------------------------
describe('s21b 1 - primal reversion at battle start (lead)', () => {
  for (const row of ROWS) {
    it(`${row.label}: ${row.baseSpecies} -> ${row.revertedSpecies} with reverted stats/types/abilities`, () => {
      const setup = setupFor(row.trainerId)
      const session = sessionWith(setup, row.tier, leadParty(row))
      expectReverted(session, row, 0)
    })
  }
})

// ---------------------------------------------------------------------------
// 2. Sent out after a faint: battle_script_commands.c:5519 calls TryPrimalReversion on
//    every later switch-in too. The holder's party record must still be the base species
//    before the turn, because the reversion happens when it actually enters.
// ---------------------------------------------------------------------------
describe('s21b 2 - primal reversion on a faint replacement', () => {
  for (const row of ROWS) {
    it(`${row.label}: base in the party until it is sent in, then ${row.revertedSpecies}`, () => {
      const setup = setupFor(row.trainerId)
      const holder = setup.trainer.parties[row.tier][row.index]!
      const session = sessionWith(setup, row.tier, [filler(), holder])
      // The holder is a reserve, so the battle-start pass has not touched it.
      expect(session.state.sides[1].party[1]!.speciesId).toBe(row.baseSpecies)

      const focal = session.state.battlers[1]!
      expect(focal.partyIndex).toBe(0)
      focal.mon.hp = 1
      session.state.sides[1].party[0]!.hp = 1
      stepTurn(
        session,
        buildMoveAction(session.state, data, 0, PLAYER_MOVE[row.trainerId]!, session.turnDeps.damage),
        null,
      )

      // The filler really fainted and was replaced by the holder.
      const foe = session.state.battlers[1]!
      expect(foe.partyIndex).toBe(1)
      expect(session.state.sides[1].party[0]!.hp).toBe(0)
      expectReverted(session, row, 1)
    })
  }
})

// ---------------------------------------------------------------------------
// 3. Voluntary switch-in: the same Cmd_switchineffects path (battle_script_commands.c:5519).
//    The foe's fixed action is a SWITCH; the slot comes from monToSwitchIntoId
//    (turn.ts's performSwitchAction, battle_main.c:849).
// ---------------------------------------------------------------------------
describe('s21b 3 - primal reversion on a voluntary switch-in', () => {
  it('TRAINER_STEVEN elite 1 Zacian reverts to Zacian Crowned Sword after switching in', () => {
    const row = rowByLabel('TRAINER_STEVEN elite 1 Zacian')
    const setup = setupFor(row.trainerId)
    const holder = setup.trainer.parties[row.tier][row.index]!
    const session = sessionWith(setup, row.tier, [filler(), holder])
    expect(session.state.sides[1].party[1]!.speciesId).toBe(row.baseSpecies)

    session.state.battlers[1]!.monToSwitchIntoId = 1
    stepTurn(session, null, SWITCH_ACTION)

    expect(session.state.battlers[1]!.partyIndex).toBe(1)
    expectReverted(session, row, 1)
  })
})

// ---------------------------------------------------------------------------
// 4. Negative control: no orb. TryPrimalReversion's first condition
//    (battle_util.c:3909, HOLD_EFFECT_PRIMAL_ORB) fails, so the holder stays base --
//    as lead and after a faint.
// ---------------------------------------------------------------------------
describe('s21b 4 - a holder with no orb stays in its base form', () => {
  for (const label of ['TRAINER_PHOEBE elite 0 Giratina', 'TRAINER_STEVEN elite 1 Zacian']) {
    const row = rowByLabel(label)

    it(`${label}: ITEM_NONE lead stays ${row.baseSpecies} at base stats`, () => {
      const setup = setupFor(row.trainerId)
      const session = sessionWith(setup, row.tier, leadPartyWithItem(row, 'ITEM_NONE'))
      expectBase(session, row, 0)
    })

    it(`${label}: ITEM_NONE after a faint stays ${row.baseSpecies} at base stats`, () => {
      const setup = setupFor(row.trainerId)
      const holder = { ...setup.trainer.parties[row.tier][row.index]!, item: 'ITEM_NONE' }
      const session = faintFillerAndReplace(setup, row.tier, holder, row.trainerId)
      const foe = session.state.battlers[1]!
      expect(foe.partyIndex).toBe(1)
      expect(session.state.sides[1].party[0]!.hp).toBe(0)
      expectBase(session, row, 1)
    })
  }
})

// ---------------------------------------------------------------------------
// 5. Negative control: the wrong orb. GetPrimalReversionSpecies
//    (battle_util.c:8102-8110) matches EVO_PRIMAL_REVERSION entries by item, so Dialga
//    holding Giratina's Griseous Orb finds no entry and stays Dialga.
// ---------------------------------------------------------------------------
describe('s21b 5 - a holder with the wrong orb stays in its base form', () => {
  it('TRAINER_DRAKE elite 0 Dialga holding ITEM_GRISEOUS_ORB stays SPECIES_DIALGA', () => {
    const row = rowByLabel('TRAINER_DRAKE elite 0 Dialga')
    const setup = setupFor(row.trainerId)
    const session = sessionWith(setup, row.tier, leadPartyWithItem(row, 'ITEM_GRISEOUS_ORB'))
    expectBase(session, row, 0)
  })
})
