/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'

import { STATUS_FIELD_PSYCHIC_TERRAIN, WEATHER_RAIN_TEMPORARY } from './constants'
import type { PlayerMonSpec } from './driver/buildParty'
import { fightSpecFor } from './driver/fightSpec'
import { levelCapForTrainer } from './driver/fights'
import { loadSimData } from './driver/loadSimData'
import { RECOVERY_EFFECTS } from './driver/rolePolicy'
import {
  anyWeatherSpeedGain,
  buildUnitSets,
  chooseUtilitySwap,
  fightTableScore,
  oneFoeTableScore,
  passesWeatherGate,
  scoreFoesForSpec,
  scoreUnitWithTable,
  specFightSession,
  type FoeMatchupEntry,
  type UtilitySwapCandidate,
} from './driver/setBuilder'
import { EV_TEMPLATES, ITEM_POOL } from './driver/solver'

const data = loadSimData()

function isRecoveryMove(moveId: string): boolean {
  const effect = data.dataContext.move(moveId)?.effect
  return Boolean(effect && (RECOVERY_EFFECTS.has(effect) || effect === 'EFFECT_WISH'))
}

function fightContext(trainerId: string) {
  const capInfo = levelCapForTrainer(trainerId)
  if (!capInfo || !('cap' in capInfo)) throw new Error(`no level cap for ${trainerId}`)
  return {
    trainerId,
    levelCap: capInfo.cap,
    fightSpec: fightSpecFor(data, trainerId),
    trainer: data.trainersById.get(trainerId)!,
  }
}

describe('trc: matchup table and shared-set builder (ungated)', () => {
  it('(a) unit score equals the sum of the per-fight table scores at each fight\'s chosen item', () => {
    const spec: PlayerMonSpec = {
      species: 'SPECIES_KINGDRA_MEGA',
      ability: 'ABILITY_SWIFT_SWIM',
      nature: 'NATURE_MODEST',
      evs: EV_TEMPLATES.spaSpe,
      item: null,
      moves: ['MOVE_DRACO_METEOR', 'MOVE_HYDRO_PUMP', 'MOVE_ICE_BEAM', 'MOVE_FLASH_CANNON'],
    }
    const trainerIds = ['TRAINER_STEVEN', 'TRAINER_DRAKE']
    // The real table shape: [fight][item][foe], built with the builder's own scorer
    // and the builder's skip-the-pass field.
    const table = trainerIds.map((trainerId) =>
      ITEM_POOL.map((item) =>
        scoreFoesForSpec(data, trainerId, { ...spec, item }, { skipBattleStartPass: true }),
      ),
    )

    const { unitScore, items } = scoreUnitWithTable(table, spec.moves)

    let expected = 0
    for (let f = 0; f < trainerIds.length; f++) {
      const chosenIdx = ITEM_POOL.indexOf(items[f]!)
      expect(chosenIdx).toBeGreaterThanOrEqual(0)
      const chosenScore = fightTableScore(table[f]![chosenIdx]!, spec.moves)
      // Independently: the chosen item is the per-fight maximum.
      const perFightMax = Math.max(
        ...ITEM_POOL.map((_, i) => fightTableScore(table[f]![i]!, spec.moves)),
      )
      expect(chosenScore).toBeCloseTo(perFightMax, 10)
      expected += chosenScore
    }

    expect(unitScore).toBeGreaterThan(0)
    expect(unitScore).toBeCloseTo(expected, 10)
  })

  it('(b) table score of a hand-made set against TRAINER_STEVEN matches a hand count from the table', () => {
    const spec: PlayerMonSpec = {
      species: 'SPECIES_KINGDRA_MEGA',
      ability: 'ABILITY_SWIFT_SWIM',
      nature: 'NATURE_MODEST',
      evs: EV_TEMPLATES.spaSpe,
      item: 'ITEM_LIFE_ORB',
      moves: ['MOVE_DRACO_METEOR', 'MOVE_HYDRO_PUMP', 'MOVE_ICE_BEAM', 'MOVE_FLASH_CANNON'],
    }
    const foes = scoreFoesForSpec(data, 'TRAINER_STEVEN', spec)
    expect(foes.length).toBeGreaterThan(0)

    let twoHkos = 0
    let ohkos = 0
    let outspeedOhkos = 0
    let chipSum = 0
    let koPenaltySum = 0
    for (const foe of foes) {
      let bestMin = 0
      let bestMax = 0
      for (const m of spec.moves) {
        if (!m) continue
        const entry = foe.moves[m]
        if (!entry) continue
        if (entry.minPct > bestMin) bestMin = entry.minPct
        if (entry.maxPct > bestMax) bestMax = entry.maxPct
      }
      if (bestMin >= 50) twoHkos++
      if (bestMin >= 100) {
        ohkos++
        if (foe.outspeeds) outspeedOhkos++
      }
      chipSum += Math.min(bestMax, 100) / 100
      // pl1218t: hits-to-KO penalty (undefined falls back to the old foeOhkosUs rule).
      const koPenalty =
        foe.foeHitsToKoUs === undefined
          ? foe.foeOhkosUs === true ? 3 : 0
          : foe.foeHitsToKoUs === 1 ? 3 : foe.foeHitsToKoUs === 2 ? 1 : 0
      koPenaltySum += koPenalty
      expect(oneFoeTableScore(foe, spec.moves)).toBeCloseTo(
        10 * (bestMin >= 50 ? 1 : 0) +
          4 * (bestMin >= 100 ? 1 : 0) +
          Math.min(bestMax, 100) / 100 +
          2 * (foe.outspeeds && bestMin >= 100 ? 1 : 0) -
          koPenalty,
        10,
      )
    }

    const expected = 10 * twoHkos + 4 * ohkos + chipSum + 2 * outspeedOhkos - koPenaltySum
    expect(fightTableScore(foes, spec.moves)).toBeCloseTo(expected, 10)
  })

  it('(c) set rule on SPECIES_KINGDRA_MEGA vs TRAINER_STEVEN produces 3 distinct valid sets', { timeout: 120_000 }, () => {
    const t0 = performance.now()
    const result = buildUnitSets(data, ['TRAINER_STEVEN'], ['SPECIES_KINGDRA_MEGA'], 3, { maxUtility: 1 })
    const elapsedMs = performance.now() - t0
    console.log(`ungated buildUnitSets (1 species, 1 fight): ${elapsedMs.toFixed(1)} ms`)

    const sets = result.sets[0]!
    const scores = result.unitScores[0]!
    const items = result.itemsPerFight[0]!
    expect(sets).toHaveLength(3)
    expect(scores).toHaveLength(3)
    expect(items).toHaveLength(3)

    const species = data.speciesById.get('SPECIES_KINGDRA_MEGA')!
    const allowedAbilities = new Set((species.abilities ?? []).filter(Boolean))
    const innates = new Set((species.innates ?? []).filter(Boolean))

    // Pairwise different
    const sigs = sets.map((s) => `${s.ability}|${s.nature}|${[...s.moves].sort().join(',')}`)
    expect(new Set(sigs).size).toBe(3)

    for (let i = 0; i < 3; i++) {
      const s = sets[i]!
      expect(s.item).toBeNull()
      expect(items[i]).toHaveLength(1)
      expect(ITEM_POOL).toContain(items[i]![0])
      expect(allowedAbilities.has(s.ability!)).toBe(true)
      // Only fail innate check if the ability is strictly an innate not in abilities
      if (!allowedAbilities.has(s.ability!)) {
        expect(innates.has(s.ability!)).toBe(false)
      }

      const nonNullMoves = s.moves.filter((m): m is string => m !== null)
      expect(nonNullMoves).toHaveLength(4)
      const utilityCount = nonNullMoves.filter((m) => {
        const power = data.dataContext.move(m)?.power
        return !power || power <= 1
      }).length
      expect(utilityCount).toBeLessThanOrEqual(1)
    }

    // Set 1 has the highest unit score
    expect(scores[0]!).toBeGreaterThanOrEqual(scores[1]!)
    expect(scores[0]!).toBeGreaterThanOrEqual(scores[2]!)

    // Sets 2 and 3 each lack one damaging move of Set 1
    const set1Damaging = sets[0]!.moves.filter((m): m is string => {
      if (!m) return false
      const power = data.dataContext.move(m)?.power
      return Boolean(power && power > 1)
    })
    for (const idx of [1, 2]) {
      const moveSet = new Set(sets[idx]!.moves)
      const lackingFromSet1 = set1Damaging.filter((m) => !moveSet.has(m))
      expect(lackingFromSet1.length).toBeGreaterThanOrEqual(1)
    }
  })

  it('(1) skipBattleStartPass keeps the foe lead\'s Psychic Terrain off the table field', () => {
    const spec: PlayerMonSpec = {
      species: 'SPECIES_KINGDRA_MEGA',
      ability: 'ABILITY_SWIFT_SWIM',
      nature: 'NATURE_MODEST',
      evs: EV_TEMPLATES.spaSpe,
      item: 'ITEM_LIFE_ORB',
      moves: ['MOVE_PSYCHIC', null, null, null],
    }

    const sessionSkip = specFightSession(data, 'TRAINER_STEVEN', spec, { skipBattleStartPass: true })
    const sessionPass = specFightSession(data, 'TRAINER_STEVEN', spec, { skipBattleStartPass: false })
    expect(sessionSkip.state.field.statuses & STATUS_FIELD_PSYCHIC_TERRAIN).toBe(0)
    expect(sessionPass.state.field.statuses & STATUS_FIELD_PSYCHIC_TERRAIN).not.toBe(0)

    const foesSkip = scoreFoesForSpec(data, 'TRAINER_STEVEN', spec, { skipBattleStartPass: true })
    const foesPass = scoreFoesForSpec(data, 'TRAINER_STEVEN', spec, { skipBattleStartPass: false })
    // Elite party index 0 is the Psychic Surge lead (Mewtwo); index 1 is a non-Mewtwo foe.
    const nonMewtwo = 1
    expect(foesSkip[nonMewtwo]!.moves['MOVE_PSYCHIC']!.minPct).toBeLessThan(
      foesPass[nonMewtwo]!.moves['MOVE_PSYCHIC']!.minPct,
    )
  })

  it('(2) with a self-boost already in the set, a weather move with no speed gain fails the gate', () => {
    const noMoves: Record<string, { minPct: number; maxPct: number }> = {}
    const foeThatOutspeeds = (outspeeds: boolean): FoeMatchupEntry[] => [{ outspeeds, moves: noMoves }]

    // "Current boosts only" and "weather + current boosts" both already outspeed:
    // the boost is in the set, so weather adds nothing.
    const boostsOnly: FoeMatchupEntry[][] = [foeThatOutspeeds(true)]
    const boostsPlusWeather: FoeMatchupEntry[][] = [foeThatOutspeeds(true)]
    expect(passesWeatherGate([boostsOnly], [boostsPlusWeather], [0])).toBe(false)

    // The old shape compared a no-boost baseline, so the same boost read as a
    // weather gain; that is exactly the confound this gate must not have.
    const noBoosts: FoeMatchupEntry[][] = [foeThatOutspeeds(false)]
    expect(passesWeatherGate([noBoosts], [boostsPlusWeather], [0])).toBe(true)
  })

  it('(3) the builder never adds a recovery or Wish move, even when the unit is weak', { timeout: 120_000 }, () => {
    const trainers = ['TRAINER_SIDNEY', 'TRAINER_PHOEBE', 'TRAINER_GLACIA']

    // WYNAUT has no damaging move at all, so it cannot 2HKO half of any of the
    // three fights. Before the recovery path was dropped this passed the old
    // recovery gate and the builder added a recovery move; now it must add none.
    const weak = buildUnitSets(data, trainers, ['SPECIES_WYNAUT'], 1, { maxUtility: 1 })
    for (const set of weak.sets[0]!) {
      const weakRecovery = set.moves.filter((m): m is string => Boolean(m && isRecoveryMove(m)))
      expect(weakRecovery).toHaveLength(0)
    }

    // Huge Power Starmie-Mega 2HKOs more than half the foes in some fight, so the
    // utility step keeps its weather/boost path. It still spends the slot on a
    // utility move, just not on recovery.
    const strong = buildUnitSets(data, trainers, ['SPECIES_STARMIE_MEGA'], 1, { maxUtility: 1 })
    const strongSet = strong.sets[0]![0]!
    const strongRecovery = strongSet.moves.filter((m): m is string => Boolean(m && isRecoveryMove(m)))
    expect(strongRecovery).toHaveLength(0)
    const strongUtility = strongSet.moves.filter((m): m is string => {
      if (!m) return false
      const power = data.dataContext.move(m)?.power
      return !power || power <= 1
    })
    // It still spends the slot on a utility move, just not on recovery.
    expect(strongUtility.length).toBeGreaterThan(0)
    expect(strongUtility.some((m) => isRecoveryMove(m))).toBe(false)
  })

  it('(d) anyWeatherSpeedGain: true for Swift Swim in rain, false for Sniper', () => {
    const baseMoves = ['MOVE_DRACO_METEOR', 'MOVE_HYDRO_PUMP', 'MOVE_ICE_BEAM', 'MOVE_FLASH_CANNON']
    const fight = fightContext('TRAINER_STEVEN')

    const variant = (ability: string) => ({
      ability,
      nature: 'NATURE_MODEST',
      evs: EV_TEMPLATES.spaSpe,
    })
    const baselineTable = (ability: string): FoeMatchupEntry[][] =>
      ITEM_POOL.map((item) =>
        scoreFoesForSpec(
          data,
          'TRAINER_STEVEN',
          {
            species: 'SPECIES_KINGDRA_MEGA',
            ability,
            nature: 'NATURE_MODEST',
            evs: EV_TEMPLATES.spaSpe,
            item,
            moves: baseMoves,
          },
          { skipBattleStartPass: true },
        ),
      )

    const swiftSwimBaseline = baselineTable('ABILITY_SWIFT_SWIM')
    expect(
      anyWeatherSpeedGain(
        data,
        [fight],
        'SPECIES_KINGDRA_MEGA',
        variant('ABILITY_SWIFT_SWIM'),
        WEATHER_RAIN_TEMPORARY,
        [swiftSwimBaseline],
      ),
    ).toBe(true)

    const sniperBaseline = baselineTable('ABILITY_SNIPER')
    expect(
      anyWeatherSpeedGain(
        data,
        [fight],
        'SPECIES_KINGDRA_MEGA',
        variant('ABILITY_SNIPER'),
        WEATHER_RAIN_TEMPORARY,
        [sniperBaseline],
      ),
    ).toBe(false)
  })

  // The utility-swap tie-break on a hand-built table. Table shape is
  // [fight][item][foe]; one fight and one foe keep the arithmetic
  // hand-checkable, and no session or 5-fight build runs.
  const foe = (moves: Record<string, { minPct: number; maxPct: number }>): FoeMatchupEntry => ({
    outspeeds: false,
    moves,
  })
  // `scoreUnitWithTable` scans every `ITEM_POOL` slot, so repeat the same foe
  // for each item; the best item is then whichever comes first.
  const tableOf = (entry: FoeMatchupEntry): FoeMatchupEntry[][][] => [
    ITEM_POOL.map(() => [entry]),
  ]

  /** Unboosted baseline: B's drop-one loss is 0.1 and C's is 0.0. */
  const tiedSwapBaseTable = tableOf(
    foe({
      MOVE_A: { minPct: 40, maxPct: 40 },
      MOVE_B: { minPct: 60, maxPct: 60 },
      MOVE_C: { minPct: 50, maxPct: 50 },
      MOVE_D: { minPct: 30, maxPct: 30 },
    }),
  )
  const tiedSwapMoves = ['MOVE_A', 'MOVE_B', 'MOVE_C', 'MOVE_D']
  const tiedSwapActiveScore = scoreUnitWithTable(tiedSwapBaseTable, tiedSwapMoves).unitScore
  const tiedSwapLoss = (move: string): number =>
    tiedSwapActiveScore -
    scoreUnitWithTable(
      tiedSwapBaseTable,
      tiedSwapMoves.filter((m) => m !== move),
    ).unitScore

  const swapCandidate = (
    boostedTable: FoeMatchupEntry[][][],
    moves: string[],
    replacedMove: string,
  ): UtilitySwapCandidate => ({
    moves,
    table: boostedTable,
    ...scoreUnitWithTable(boostedTable, moves),
    replacedMove,
  })

  it('(4) a tied self-boost swap evicts the move with the smaller unboosted drop-one loss', () => {
    // Baseline B is worth more than C, so evicting B loses more.
    expect(tiedSwapLoss('MOVE_B')).toBeGreaterThan(tiedSwapLoss('MOVE_C'))

    // Boosted table: A alone caps both swaps at min 80 / max 80, so replacing
    // B and replacing C score the same (10.8). The scores cannot break the tie.
    const boostedTable = tableOf(
      foe({
        MOVE_A: { minPct: 80, maxPct: 80 },
        MOVE_B: { minPct: 70, maxPct: 70 },
        MOVE_C: { minPct: 70, maxPct: 70 },
        MOVE_D: { minPct: 20, maxPct: 20 },
      }),
    )
    // Earlier slot first: the B-replacement is tried before the C-replacement.
    const replaceB = swapCandidate(
      boostedTable,
      ['MOVE_A', 'MOVE_BOOST', 'MOVE_C', 'MOVE_D'],
      'MOVE_B',
    )
    const replaceC = swapCandidate(
      boostedTable,
      ['MOVE_A', 'MOVE_B', 'MOVE_BOOST', 'MOVE_D'],
      'MOVE_C',
    )
    expect(replaceB.unitScore).toBeCloseTo(replaceC.unitScore, 10)

    const chosen = chooseUtilitySwap(tiedSwapBaseTable, tiedSwapMoves, tiedSwapActiveScore, [
      replaceB,
      replaceC,
    ])
    expect(chosen).not.toBeNull()
    // The strict-`>` parent kept replaceB and evicted B; the tie-break keeps the
    // larger unboosted loss and evicts C instead.
    expect(chosen!.replacedMove).toBe('MOVE_C')
    expect(chosen!.moves).toEqual(['MOVE_A', 'MOVE_B', 'MOVE_BOOST', 'MOVE_D'])
    expect(chosen!.moves).toContain('MOVE_B')
  })

  it('(5) with unequal swap scores the higher score wins despite a larger unboosted loss', () => {
    // Baseline unchanged: replacing B loses more than replacing C.
    expect(tiedSwapLoss('MOVE_B')).toBeGreaterThan(tiedSwapLoss('MOVE_C'))

    // Boosted table makes the B-replacement clearly better (C at 80) than the
    // C-replacement (B at 20): 10.8 against 10.5.
    const boostedTable = tableOf(
      foe({
        MOVE_A: { minPct: 50, maxPct: 50 },
        MOVE_B: { minPct: 20, maxPct: 20 },
        MOVE_C: { minPct: 80, maxPct: 80 },
        MOVE_D: { minPct: 10, maxPct: 10 },
      }),
    )
    const replaceB = swapCandidate(
      boostedTable,
      ['MOVE_A', 'MOVE_BOOST', 'MOVE_C', 'MOVE_D'],
      'MOVE_B',
    )
    const replaceC = swapCandidate(
      boostedTable,
      ['MOVE_A', 'MOVE_B', 'MOVE_BOOST', 'MOVE_D'],
      'MOVE_C',
    )
    expect(replaceB.unitScore).toBeGreaterThan(replaceC.unitScore)

    const activeScore = 10.0
    expect(replaceC.unitScore).toBeGreaterThan(activeScore)
    const chosen = chooseUtilitySwap(tiedSwapBaseTable, tiedSwapMoves, activeScore, [
      replaceB,
      replaceC,
    ])
    expect(chosen).not.toBeNull()
    // A loss-first comparison would pick replaceC; the higher score must win.
    expect(chosen!.replacedMove).toBe('MOVE_B')
  })
})

describe.skipIf(process.env.SIM_TRIAL !== '1')('trc: full 5-fight unit check (gated)', () => {
  const UNIT_TRAINERS = [
    'TRAINER_SIDNEY',
    'TRAINER_PHOEBE',
    'TRAINER_GLACIA',
    'TRAINER_DRAKE',
    'TRAINER_STEVEN',
  ] as const

  const UNIT_SPECIES = [
    'SPECIES_KINGDRA_MEGA',
    'SPECIES_KAIOSEA',
    'SPECIES_STARMIE_MEGA',
    'SPECIES_MR_MIME',
    'SPECIES_SCYTHER_MEGA',
    'SPECIES_SOPRANICE',
  ] as const

  it('(e)-(g) builds 3 sets per species for E4 + Steven and satisfies Starmie/Kingdra checks', { timeout: 1_800_000 }, () => {
    const t0 = performance.now()
    const result = buildUnitSets(data, UNIT_TRAINERS, UNIT_SPECIES, 3, { maxUtility: 1 })
    const elapsedMs = performance.now() - t0
    console.log(`buildUnitSets (6 species, 5 fights): ${elapsedMs.toFixed(1)} ms`)

    const kingdraSets = result.sets[0]!
    const starmieSets = result.sets[2]!

    // (e) Huge Power Starmie-Mega has a physical coverage move (MOVE_SUPERPOWER) in
    // at least one of its 3 sets. pl1222e: Stone Edge is no longer picked because the
    // newer Sash/Sturdy priority-finisher scoring gives +2 for any priority move
    // against each foe that outspeeds us and hangs on (Sidney Darkrai, Phoebe
    // Marshadow, Glacia Beedrill, Glacia Chien Pao = 4 x 2 = 8). Best Huge Power sets
    // over the 5 fights (all with the builder's own 5-fight score):
    //   without Stone Edge (returned set 1): Bulk Up / Superpower / Triple Axel /
    //     Aqua Jet = 440.455625 (the best Bulk Up + 3 damaging set is 440.65 with
    //     Wave Crash instead of Aqua Jet)
    //   with Stone Edge: Bulk Up / Superpower / Stone Edge / Triple Axel = 432.455625
    //     (8.0 below returned set 1, i.e. the same set with Aqua Jet replaced by Stone Edge).
    expect(
      starmieSets.some((s) => s.ability === 'ABILITY_HUGE_POWER' && s.moves.includes('MOVE_SUPERPOWER')),
    ).toBe(true)

    // (f) Swift Swim Kingdra-Mega has MOVE_RAIN_DANCE in at least one set.
    expect(
      kingdraSets.some((s) => s.ability === 'ABILITY_SWIFT_SWIM' && s.moves.includes('MOVE_RAIN_DANCE')),
    ).toBe(true)
  })
})
