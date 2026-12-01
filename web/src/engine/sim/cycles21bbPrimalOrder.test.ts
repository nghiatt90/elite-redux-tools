/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle s21bb: a successful TryPrimalReversion at battle start re-enters the lead
// loop at the SAME index, so RecalculateMoveOrder re-rolls speed ties before any
// switch-in ability runs.
//
// C lines checked (pipeline/.upstream/eliteredux-source/src/):
//   battle_main.c:3359-3380  TryDoEventsBeforeFirstTurn's `while` advances
//                            switchInAbilitiesCounter at :3378, but a successful
//                            TryPrimalReversion at :3371 returns first, leaving the
//                            counter and firstTurnAbilityLoopCounter unchanged.
//   battle_main.c:3361-3362  RecalculateMoveOrder(counter, TRUE), then attacker =
//                            gBattlerByTurnOrder[counter] -- re-run on every entry.
//   battle_main.c:3363-3367  A dead attacker increments the counter with no
//                            reversion and no switch-in abilities.
//   battle_main.c:3374-3376  Switch-in abilities run only after TryPrimalReversion
//                            returned FALSE.
//   battle_main.c:3325-3328  The re-entry drains gQueuedAttackCount first (nothing is
//                            queued in these fixtures).
//   battle_main.c:3356       ABILITYEFFECT_REACTIVE repeats on every re-entry.
//   battle_main.c:4329-4347  GetFastestBattler: `Random() % dupeCount++ == 0` at
//                            :4342 is drawn on every speed tie, and dupeCount starts
//                            at 2, so an even draw picks the later battler.
//   pokemon.c:954-961        CALC_STAT at level 80 with IV 31 (pokemon.c:988-994):
//                            ((2*90 + 31) * 80) / 100 + 5 = 173 for both leads.
//   battle_util.c:3725-3727  Primal weather may only be overridden by a battler that
//                            itself has Desolate Land / Primordial Sea / Delta Stream,
//                            so the LAST weather ability to run wins.
//
// Data facts checked in data/v2.65beta/species.json and items.json, not from memory:
// Kyogre and Groudon both have base Speed 90, and their primal forms
// (SPECIES_KYOGRE_PRIMAL / SPECIES_GROUDON_PRIMAL) also have Speed 90, so the tie
// survives reversion. ITEM_BLUE_ORB and ITEM_RED_ORB both resolve to
// HOLD_EFFECT_PRIMAL_ORB and are the form-table items in each primal's `primals`.
// Their primal innates include Primordial Sea / Desolate Land, so the final weather
// records which lead's switch-in abilities ran last.
//
// The four required cases below are driven through createSession, which runs
// applyBattleStartPass (the port of TryDoEventsBeforeFirstTurn).

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { WEATHER_RAIN_PRIMAL, WEATHER_RAIN_TEMPORARY, WEATHER_SUN_PRIMAL } from './constants'
import { buildPlayerParty } from './driver/buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { buildFightSetup, type PolicyComparisonFixture } from './driver/policyComparison'
import { createSession, type BattleSession } from './driver/session'
import { createRandomSource } from './rng'
import type { RandomSource } from './state'

const data = loadSimData()

const fixture = JSON.parse(
  readFileSync(resolve(import.meta.dirname, '../../../../docs/battle-sim/role-policy-test-fights.json'), 'utf8'),
) as PolicyComparisonFixture

// TRAINER_PHOEBE's elite level cap is 80, matching the stat derivation above.
const setup = buildFightSetup(data, fixture.fights.find((entry) => entry.trainer === 'TRAINER_PHOEBE')!)

const ZERO_EVS = { hp: 0, atk: 0, def: 0, spatk: 0, spdef: 0, spe: 0 }

/** A trainer copy with one tier's party replaced by `party`. */
function trainerWithParty(party: TrainerMonData[]): TrainerData {
  return { ...setup.trainer, parties: { ...setup.trainer.parties, elite: party } }
}

function kyogreParty(item: string) {
  return buildPlayerParty(
    [
      {
        species: 'SPECIES_KYOGRE',
        ability: 'ABILITY_SWIFT_SWIM',
        item,
        nature: 'NATURE_HARDY',
        evs: {},
        moves: ['MOVE_TACKLE'],
      },
    ],
    setup.levelCap,
    data,
    { levelCap: setup.levelCap },
  )
}

function groudon(item = 'ITEM_RED_ORB'): TrainerMonData {
  return {
    species: 'SPECIES_GROUDON',
    item,
    nature: 'NATURE_HARDY',
    ability: 'ABILITY_TOUGH_CLAWS',
    evs: { ...ZERO_EVS },
    moves: ['MOVE_TACKLE'],
    ironPill: false,
    hiddenPowerType: 'TYPE_NORMAL',
  }
}

/** A slow filler with no weather ability (Speed 5 base). */
function shuckle(): TrainerMonData {
  return {
    species: 'SPECIES_SHUCKLE',
    item: 'ITEM_NONE',
    nature: 'NATURE_HARDY',
    ability: 'ABILITY_COWARD',
    evs: { ...ZERO_EVS },
    moves: ['MOVE_TACKLE'],
    ironPill: false,
    hiddenPowerType: 'TYPE_NORMAL',
  }
}

function sessionWith(playerItem: string, foeParty: TrainerMonData[], rng: RandomSource): BattleSession {
  return createSession({
    data,
    playerParty: kyogreParty(playerItem),
    opponentTrainer: trainerWithParty(foeParty),
    tier: 'elite',
    leadIndex: 0,
    rng,
  })
}

/** A seeded source that records every Random() draw. */
function countingSource(seed: number): { source: RandomSource; draws: number[] } {
  const inner = createRandomSource(seed)
  const draws: number[] = []
  return {
    source: {
      random16() {
        const value = inner.random16()
        draws.push(value)
        return value
      },
    },
    draws,
  }
}

/** A source that returns `values` in order and throws on any extra draw, so the
 * asserted count is the count the sim actually asked for. */
function scriptedSource(values: number[]): { source: RandomSource; draws: number[] } {
  let index = 0
  const draws: number[] = []
  return {
    source: {
      random16() {
        if (index >= values.length) throw new Error('unexpected extra Random() draw')
        const value = values[index++]!
        draws.push(value)
        return value
      },
    },
    draws,
  }
}

// ---------------------------------------------------------------------------
// 1. Two tied primal leads: one tie draw for the first recalc(0), one for each
//    reversion re-entry at index 0, and none at index 1 (RecalculateMoveOrder(1)
//    excludes the already-ordered battler, leaving a single candidate).
// ---------------------------------------------------------------------------
describe('s21bb 1 - a reversion re-entry repeats RecalculateMoveOrder for the same index', () => {
  it('Kyogre vs Groudon at equal Speed draws three tie rolls before index 1', () => {
    const { source, draws } = countingSource(5)
    const session = sessionWith('ITEM_BLUE_ORB', [groudon()], source)

    // Both leads really reverted, so the tie is between 90-base-Speed forms on
    // both sides of the reversion (pokemon.c:954-961 -> 173 each).
    expect(session.state.battlers[0]!.mon.speciesId).toBe('SPECIES_KYOGRE_PRIMAL')
    expect(session.state.battlers[1]!.mon.speciesId).toBe('SPECIES_GROUDON_PRIMAL')
    expect(session.state.battlers[0]!.mon.rawStats.spe).toBe(173)
    expect(session.state.battlers[1]!.mon.rawStats.spe).toBe(173)

    // Draw 1 (odd): initial RecalculateMoveOrder(0) keeps battler 0 -> Kyogre
    //   reverts, :3371 returns, the counter is unchanged.
    // Draw 2 (even): the re-entry's recalc(0) picks battler 1 -> Groudon reverts.
    // Draw 3 (even): the next recalc(0) picks battler 1 again, which is already
    //   reverted, so its abilities run and the counter advances.
    // Index 1 then excludes battler 1: one candidate, no tie, no draw.
    expect(draws).toHaveLength(3)
    expect(draws.map((draw) => draw % 2)).toEqual([1, 0, 0])

    // Battler 1's abilities ran first, battler 0's last; the last primal weather
    // setter wins (battle_util.c:3725-3727).
    expect(session.state.field.weather).toBe(WEATHER_RAIN_PRIMAL)
  })
})

// ---------------------------------------------------------------------------
// 2. A scripted roll where the re-entry changes the picked lead. The first-picked
//    lead reverts, the other reverts on the next entry, then the first is picked
//    again already reverted, so ITS switch-in abilities run first.
// ---------------------------------------------------------------------------
describe('s21bb 2 - the re-rolled tie decides which switch-in ability runs first', () => {
  it('scripted [odd, even, odd]: Kyogre runs first, Groudon overrides the weather last', () => {
    // Random() % 2: odd keeps battler 0, even picks battler 1 (battle_main.c:4342).
    const { source, draws } = scriptedSource([1, 0, 1])
    const session = sessionWith('ITEM_BLUE_ORB', [groudon()], source)

    // No fourth roll: the scripted source throws if the sim asks for one.
    expect(draws).toEqual([1, 0, 1])
    expect(session.state.battlers[0]!.mon.speciesId).toBe('SPECIES_KYOGRE_PRIMAL')
    expect(session.state.battlers[1]!.mon.speciesId).toBe('SPECIES_GROUDON_PRIMAL')

    // Kyogre's Primordial Sea runs first and sets WEATHER_RAIN_PRIMAL; Groudon's
    // Desolate Land then overrides it because a primal ability holder is exempt
    // from the WEATHER_PRIMAL_ANY block (battle_util.c:3725-3727). The sun at the
    // end therefore proves the ability order Kyogre -> Groudon.
    expect(session.state.field.weather).toBe(WEATHER_SUN_PRIMAL)

    // Control for the same two leads: mirroring every tie roll mirrors the event
    // order, and the surviving weather follows it.
    const mirrored = scriptedSource([0, 1, 0])
    const seen = sessionWith('ITEM_BLUE_ORB', [groudon()], mirrored.source)
    expect(mirrored.draws).toEqual([0, 1, 0])
    expect(seen.state.field.weather).toBe(WEATHER_RAIN_PRIMAL)
  })
})

// ---------------------------------------------------------------------------
// 3. Negative: one primal lead with no tie. The same battler wins the recalc on
//    the first entry and on the re-entry (Speed 90 before and after reversion),
//    so the draw count is the one it had before the change: zero.
// ---------------------------------------------------------------------------
describe('s21bb 3 - a single primal lead with no tie keeps the order and the draw count', () => {
  it('Kyogre vs the slower Shuckle draws no tie roll', () => {
    const { source, draws } = countingSource(1)
    const session = sessionWith('ITEM_BLUE_ORB', [shuckle()], source)

    expect(session.state.battlers[0]!.mon.speciesId).toBe('SPECIES_KYOGRE_PRIMAL')
    // Kyogre is faster before (base Speed 173) and after reversion (primal Speed
    // 173), so the re-entry's recalc(0) selects the same battler and swaps nothing.
    expect(session.state.battlers[0]!.mon.rawStats.spe).toBe(173)
    expect(session.state.battlers[1]!.mon.rawStats.spe).toBe(37)
    // Recount before the change was also zero: GetFastestBattler reaches the tie
    // branch only when `speed == maxSpeed` (:4341).
    expect(draws).toHaveLength(0)
    expect(session.state.field.weather).toBe(WEATHER_RAIN_PRIMAL)
  })
})

// ---------------------------------------------------------------------------
// 4. Negative: a tied lead without a primal orb. TryPrimalReversion's first
//    condition fails (battle_util.c:3909), so the sim never returns at
//    battle_main.c:3371 and the counter advances: the only draw is the initial
//    recalc(0) tie, with no re-entry roll.
// ---------------------------------------------------------------------------
describe('s21bb 4 - a lead without a primal orb draws no extra roll', () => {
  it('two tied bare Kyogre draw only the initial tie roll', () => {
    const { source, draws } = countingSource(1)
    const session = sessionWith(
      'ITEM_NONE',
      [
        {
          ...groudon('ITEM_NONE'),
          species: 'SPECIES_KYOGRE',
          ability: 'ABILITY_SWIFT_SWIM',
        },
      ],
      source,
    )

    expect(session.state.battlers[0]!.mon.speciesId).toBe('SPECIES_KYOGRE')
    expect(session.state.battlers[1]!.mon.speciesId).toBe('SPECIES_KYOGRE')
    // One draw for the initial 173-vs-173 tie; index 1 excludes the ordered
    // battler, and neither battler reverted, so there is no second roll.
    expect(draws).toHaveLength(1)
    expect(draws[0]! % 2).toBe(1)
    // Base Kyogre's Drizzle (not the primal ability) sets ordinary rain.
    expect(session.state.field.weather).toBe(WEATHER_RAIN_TEMPORARY)
  })
})
