/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// ce3: a mono-type species' type1 is repeated into types[1], as the C does.
//
// C sources:
// - BaseStatsGenerator.kt:38-45 emits `.type1 = species.type` and, when
//   `species.type2 == TYPE_NONE`, `.type2 = species.type` -- the generated
//   gBaseStats repeats type1 into type2 for a mono-type species.
// - Cmd_switchindataupdate (battle_script_commands.c:5008-5026) copies
//   gBaseStats[species].type1/type2 into the battler and forces type3 to
//   TYPE_MYSTERY. So slot 1 repeats slot 0 for a mono species.
// - GetBestMonOffensive (battle_ai_switch_items.c:876-936) multiplies the
//   unnormalised UQ_4_12 modifiers inside a u32 (`typeDmg *= ...`); the TS port
//   is aiSwitching.ts:183-245 with `wrapMul`. With MYSTERY in slot 1 the extra
//   multiply is present where the C's `atkType2 != atkType1` is false, and the
//   product wraps to 0 for the mono candidate.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { UQ_ONE } from '../fixed'
import { createBattleState, createBattlerState } from './create'
import { resolveTypes } from './driver/buildParty'
import { createRandomSource } from './rng'
import { NEUTRAL_TURN_ORDER_CONTEXT } from './turnOrder'
import { PARTY_SIZE } from './constants'
import type { BattleState, RandomSource, SimBattleMon, SimPartyMon } from './state'
import type { GroundingContext } from './grounding'
import type { SimDataContext, SimItemData, SimSpeciesData } from './dataContext'
import type { MoveData } from '../calculate'
import type { BridgeDeps } from './bridge'
import { type AiDamageDeps } from './ai/aiCalcDamage'
import { getMostSuitableMonToSwitchInto } from './ai/aiSwitching'

const DATA_DIR = join(import.meta.dirname, '..', '..', '..', '..', 'data', 'v2.65beta')
const read = <T,>(name: string) => JSON.parse(readFileSync(join(DATA_DIR, name), 'utf8')) as T
const rawMoves = read<Array<Record<string, any>>>('moves.json')
const moveById = new Map(rawMoves.map((m) => [m.id as string, m]))
const rawSpecies = read<Array<Record<string, any>>>('species.json')
const speciesById = new Map(rawSpecies.map((s) => [s.id as string, s]))
const rawItems = read<Array<Record<string, any>>>('items.json')
const itemsById = new Map(rawItems.map((i) => [i.id as string, i]))
const natures = read<any>('natures.json')
const holdEffectIds = read<Record<string, number>>('holdEffectIds.json')
const moveBehaviors = read<any>('moveBehaviors.json').behaviors
const chart = read<Record<string, Record<string, number>>>('types.json')
const inverseChart = read<Record<string, Record<string, number>>>('typesInverse.json')

function requireSpecies(id: string): string {
  if (!speciesById.has(id)) throw new Error(`species.json has no ${id}`)
  return id
}
function toMoveData(id: string): MoveData {
  const move = moveById.get(id)
  if (!move) throw new Error(`moves.json is missing ${id}`)
  const arg = move.argument as Record<string, unknown> | undefined
  return {
    id, power: move.power, type: String(move.type).replace('TYPE_', ''), type2: move.type2 ? String(move.type2).replace('TYPE_', '') : null,
    split: move.split, effectChance: move.effectChance, splitFlag: move.splitFlag, effect: move.effect, customBehavior: move.customBehavior,
    crit: move.crit, flags: move.flags ?? {}, priority: move.priority, changeTypeHoldEffect: arg?.kind === 'holdEffect' ? arg.value : null,
    miscEffect: arg?.kind === 'misc' ? arg.value : null, multiHitArgument: arg?.kind === 'int' ? arg.value : null,
  } as MoveData
}

// --- verified fixture ids -------------------------------------------------
// The hand-derived products below depend on these exact typings.
const NINCADA = requireSpecies('SPECIES_NINCADA') // Bug/Ground, the active foe
const CHARMANDER = requireSpecies('SPECIES_CHARMANDER') // mono Fire, the super-effective bench mon
const LARVESTA = requireSpecies('SPECIES_LARVESTA') // Bug/Fire, the dual-type bench mon
if (resolveTypes(speciesById.get(NINCADA)).join('/') !== 'BUG/GROUND/MYSTERY') throw new Error('SPECIES_NINCADA is no longer Bug/Ground')
if (resolveTypes(speciesById.get(CHARMANDER)).join('/') !== 'FIRE/FIRE/MYSTERY') throw new Error('SPECIES_CHARMANDER is no longer mono Fire')
if (resolveTypes(speciesById.get(LARVESTA)).join('/') !== 'BUG/FIRE/MYSTERY') throw new Error('SPECIES_LARVESTA is no longer Bug/Fire')
for (const id of ['MOVE_EMBER', 'MOVE_TACKLE']) {
  if (!moveById.has(id)) throw new Error(`moves.json is missing ${id}`)
}
if (moveById.get('MOVE_EMBER')!.type !== 'TYPE_FIRE') throw new Error('MOVE_EMBER is no longer Fire-type')

const grounding: GroundingContext = { holdEffectOf: () => null, monotypeChampType: null, isCluelessOnField: false, attackerHasMoldBreaker: false }
const dataContext: SimDataContext = {
  species: (id) => speciesById.get(id) as SimSpeciesData | undefined,
  item: (id) => itemsById.get(id) as SimItemData | undefined,
  move: (id) => {
    const m = moveById.get(id)
    if (!m) return undefined
    const arg = m.argument as Record<string, unknown> | undefined
    return { id, power: m.power, type: m.type, split: m.split, effect: m.effect, priority: m.priority, flags: m.flags ?? {}, accuracy: m.accuracy, argumentInt: arg?.kind === 'int' ? (arg.value as number) : null }
  },
}
const bridge: BridgeDeps = { grounding, turnOrder: NEUTRAL_TURN_ORDER_CONTEXT, statStageRatios: natures.statStageRatios, dataContext, inverseBattle: false }
const deps: AiDamageDeps = { ...bridge, moveData: (id) => (moveById.has(id) ? toMoveData(id) : undefined), typeChart: chart, inverseTypeChart: inverseChart, moveBehaviors, battleConstants: natures, holdEffectIds }

function mon(overrides: Partial<SimBattleMon> = {}): SimBattleMon {
  return {
    speciesId: 'SPECIES_MUDKIP', rawStats: { atk: 100, def: 90, spatk: 80, spdef: 85, spe: 100 }, moves: ['MOVE_TACKLE', null, null, null],
    pp: [35, 0, 0, 0], hp: 100, maxHp: 100, itemId: null, statStages: [], types: ['WATER', 'WATER', 'MYSTERY'], level: 50, nature: 'NATURE_HARDY',
    hiddenPowerType: null, speedDown: false, abilities: { ability: null, innates: [null, null, null] }, gender: 'MALE', status1: 0, status2: 0, ...overrides,
  }
}
function partyMon(overrides: Partial<SimPartyMon> = {}): SimPartyMon {
  return {
    speciesId: 'SPECIES_MUDKIP', hp: 100, maxHp: 100, level: 50, moves: ['MOVE_TACKLE', null, null, null], pp: [35, 0, 0, 0], itemId: null,
    abilities: { ability: null, innates: [null, null, null] }, rawStats: { atk: 100, def: 90, spatk: 80, spdef: 85, spe: 100 }, nature: 'NATURE_HARDY',
    hiddenPowerType: null, speedDown: false, gender: 'MALE', status1: 0, types: ['WATER', 'WATER', 'MYSTERY'], ...overrides,
  }
}
function battle(
  specs: { spe: number; hp?: number; types?: SimBattleMon['types'] }[],
  playerParty: SimPartyMon[],
  opponentParty: SimPartyMon[],
  rng: RandomSource = createRandomSource(1),
): BattleState {
  return createBattleState({
    battlers: specs.map((s, i) =>
      createBattlerState(
        i,
        mon({ rawStats: { atk: 100, def: 90, spatk: 80, spdef: 85, spe: s.spe }, hp: s.hp ?? 100, types: s.types ?? ['WATER', 'WATER', 'MYSTERY'] }),
        0,
      ),
    ),
    rng,
    playerParty,
    opponentParty,
  })
}
function scripted(...values: number[]): RandomSource {
  let i = 0
  return { random16: () => values[i++] ?? 0 }
}

/**
 * The C's GetBestMonOffensive type-damage product, battle_ai_switch_items.c:901-915:
 * a u32 seeded with UQ_4_12(1.0), multiplied AFTER each `*=` (the C reassigns the
 * running u32), with `atkType2 != atkType1` gating the second attacker multiply
 * and `defType2 != defType1` gating the last two. Replicated with plain JS
 * multiplication + `>>> 0`; every product here is exact and below 2**53.
 */
function offensiveProduct(atkTypes: readonly string[], defTypes: readonly string[]): number {
  const [a1, a2] = atkTypes
  const [d1, d2] = defTypes
  const tm = (atk: string, def: string) => Math.trunc((chart[atk]?.[def] ?? 1) * UQ_ONE)
  let p = UQ_ONE
  p = (p * tm(a1!, d1!)) >>> 0
  if (a2 !== a1) p = (p * tm(a2!, d1!)) >>> 0
  if (d2 !== d1) {
    p = (p * tm(a1!, d2!)) >>> 0
    if (a2 !== a1) p = (p * tm(a2!, d2!)) >>> 0
  }
  return p
}

describe('ce3 - resolveTypes repeats a mono-type species into slot 1', () => {
  it('a mono species returns [type, type, MYSTERY] (BaseStatsGenerator.kt:38-45, battle_script_commands.c:5017-5021)', () => {
    expect(resolveTypes({ types: ['TYPE_DARK'] })).toEqual(['DARK', 'DARK', 'MYSTERY'])
    expect(resolveTypes(speciesById.get(CHARMANDER))).toEqual(['FIRE', 'FIRE', 'MYSTERY'])
  })

  it('a dual-type species is unchanged', () => {
    expect(resolveTypes({ types: ['TYPE_BUG', 'TYPE_GROUND'] })).toEqual(['BUG', 'GROUND', 'MYSTERY'])
    expect(resolveTypes(speciesById.get(NINCADA))).toEqual(['BUG', 'GROUND', 'MYSTERY'])
  })

  it('a species with no types at all stays all MYSTERY', () => {
    expect(resolveTypes({ types: [] })).toEqual(['MYSTERY', 'MYSTERY', 'MYSTERY'])
    expect(resolveTypes({})).toEqual(['MYSTERY', 'MYSTERY', 'MYSTERY'])
  })
})

describe('ce3 - GetBestMonOffensive reads the doubled type', () => {
  // Active foe: NINCADA (Bug/Ground). Fire is the super-effective cut.
  // Padded CHARMANDER ([FIRE, FIRE]): 1024 * 2048 (Fire->Bug 2x) * 1024
  //   (Fire->Ground 1x) = 2**31 = 2147483648, with `atkType2 === atkType1`
  //   skipping the second multiply (battle_ai_switch_items.c:909-915).
  // Old spelling ([FIRE, MYSTERY]): the second attacker multiply is added --
  //   1024 * 2048 * 1024 * 1024 * 1024 = 2**51, which is 0 mod 2**32.
  // LARVESTA ([BUG, FIRE], dual): 1024 * 1024 * 2048 * 1024 * 1024 = 2**51
  //   -> 0 mod 2**32.
  it('hand-derives the UQ products from the C', () => {
    expect(offensiveProduct(['FIRE', 'FIRE'], ['BUG', 'GROUND'])).toBe(2147483648)
    expect(offensiveProduct(['FIRE', 'MYSTERY'], ['BUG', 'GROUND'])).toBe(0)
    expect(offensiveProduct(['BUG', 'FIRE'], ['BUG', 'GROUND'])).toBe(0)
  })

  it('picks the mono Fire candidate built by resolveTypes over a dual-type candidate whose product wraps to 0', () => {
    const charmanderTypes = resolveTypes(speciesById.get(CHARMANDER))
    const state = battle(
      [{ spe: 200, hp: 100, types: ['BUG', 'GROUND', 'MYSTERY'] }, { spe: 50, hp: 0 }],
      [partyMon({ hp: 100, speciesId: NINCADA, types: ['BUG', 'GROUND', 'MYSTERY'] })],
      [
        partyMon({ hp: 0 }), // the fainted active mon -- excluded from the candidate set
        partyMon({
          hp: 40,
          speciesId: CHARMANDER,
          types: charmanderTypes,
          rawStats: { atk: 10, def: 90, spatk: 10, spdef: 85, spe: 100 },
          moves: ['MOVE_EMBER', null, null, null],
        }),
        partyMon({
          hp: 40,
          speciesId: LARVESTA,
          types: ['BUG', 'FIRE', 'MYSTERY'],
          rawStats: { atk: 500, def: 90, spatk: 80, spdef: 85, spe: 100 },
          moves: ['MOVE_TACKLE', null, null, null],
        }),
      ],
      scripted(), // no Baton Pass candidate, so no draw is attempted
    )
    // Offensive step: Charmander's 2**31 beats Larvesta's wrapped-to-0 product,
    // and MOVE_EMBER is super-effective (2x) against the Bug/Ground foe.
    const { partyIndex } = getMostSuitableMonToSwitchInto(state, 1, deps)
    expect(partyIndex).toBe(1)
  })

  it('drops the mono candidate when slot 1 is forced back to MYSTERY (the pre-ce3 spelling)', () => {
    const state = battle(
      [{ spe: 200, hp: 100, types: ['BUG', 'GROUND', 'MYSTERY'] }, { spe: 50, hp: 0 }],
      [partyMon({ hp: 100, speciesId: NINCADA, types: ['BUG', 'GROUND', 'MYSTERY'] })],
      [
        partyMon({ hp: 0 }),
        partyMon({
          hp: 40,
          speciesId: CHARMANDER,
          types: ['FIRE', 'MYSTERY', 'MYSTERY'],
          rawStats: { atk: 10, def: 90, spatk: 10, spdef: 85, spe: 100 },
          moves: ['MOVE_EMBER', null, null, null],
        }),
        partyMon({
          hp: 40,
          speciesId: LARVESTA,
          types: ['BUG', 'FIRE', 'MYSTERY'],
          rawStats: { atk: 500, def: 90, spatk: 80, spdef: 85, spe: 100 },
          moves: ['MOVE_TACKLE', null, null, null],
        }),
      ],
      scripted(),
    )
    // Both candidates now wrap to 0 in GetBestMonOffensive, so the strict
    // `bestDmg < typeDmg` never records one and the Dmg step decides.
    const { partyIndex } = getMostSuitableMonToSwitchInto(state, 1, deps)
    expect(partyIndex).not.toBe(1)
    expect(partyIndex).not.toBe(PARTY_SIZE)
  })
})
