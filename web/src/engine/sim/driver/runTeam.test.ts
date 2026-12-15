/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'
import { FIGHTS } from './fights'
import { loadSimData, type SimDataBundle } from './loadSimData'
import { deriveRunTeams, speciesAtCap, type RunFightTeam } from './runTeam'

const data = loadSimData()

const BASE_TEAM = [
  'SPECIES_MARILL',
  'SPECIES_SUDOWOODO',
  'SPECIES_POLITOED',
  'SPECIES_HOPPIP',
  'SPECIES_AIPOM',
  'SPECIES_SUNKERN',
] as const

const SECOND_TEAM = [
  'SPECIES_RALTS',
  'SPECIES_SNORUNT',
  'SPECIES_BONSLY',
  'SPECIES_POLIWAG',
  'SPECIES_EEVEE',
  'SPECIES_PICHU',
].filter((id) => data.speciesById.has(id))

function rowFor(rows: readonly RunFightTeam[], fightId: string): RunFightTeam {
  const row = rows.find((r) => r.fightId === fightId)
  expect(row, `missing row ${fightId}`).toBeDefined()
  return row!
}

function isDescendantOrEqual(simData: SimDataBundle, ancestor: string, candidate: string): boolean {
  if (ancestor === candidate) return true
  const seen = new Set<string>()
  const stack = [ancestor]
  while (stack.length > 0) {
    const current = stack.pop()!
    if (seen.has(current)) continue
    seen.add(current)
    const evolutions = simData.speciesById.get(current)?.evolutions
    if (!Array.isArray(evolutions)) continue
    for (const entry of evolutions) {
      const to = entry?.to
      if (typeof to !== 'string') continue
      if (to === candidate) return true
      stack.push(to)
    }
  }
  return false
}

function assertMonotonic(rows: readonly RunFightTeam[], teamLength: number): void {
  const caps = [...new Set(rows.map((r) => r.cap))].sort((a, b) => a - b)
  for (let i = 1; i < caps.length; i++) {
    const prev = rowFor(rows, rows.find((r) => r.cap === caps[i - 1]!)!.fightId)
    const cur = rowFor(rows, rows.find((r) => r.cap === caps[i]!)!.fightId)
    for (let slot = 0; slot < teamLength; slot++) {
      const from = prev.species[slot]!
      const to = cur.species[slot]!
      expect(
        isDescendantOrEqual(data, from, to),
        `slot ${slot}: ${from} at cap ${prev.cap} -> ${to} at cap ${cur.cap}`,
      ).toBe(true)
    }
  }
}

describe('speciesAtCap', () => {
  it('keeps a base above the cap', () => {
    expect(speciesAtCap(data, 'SPECIES_POLITOED', 16)).toEqual({
      species: 'SPECIES_POLITOED',
      warnings: [],
    })
  })

  it('evolves at the level it reaches, not one early', () => {
    expect(speciesAtCap(data, 'SPECIES_HOPPIP', 26)).toEqual({
      species: 'SPECIES_SKIPLOOM',
      warnings: [],
    })
    expect(speciesAtCap(data, 'SPECIES_HOPPIP', 27)).toEqual({
      species: 'SPECIES_JUMPLUFF',
      warnings: [],
    })
  })

  it('stops at a branch with a warning when branchChoice is absent or invalid', () => {
    expect(speciesAtCap(data, 'SPECIES_SNORUNT', 23)).toEqual({
      species: 'SPECIES_SNORUNT',
      warnings: ['SPECIES_SNORUNT: branch SPECIES_GLALIE|SPECIES_FROSLASS needs branchChoice'],
    })
    expect(speciesAtCap(data, 'SPECIES_SNORUNT', 23, { SPECIES_SNORUNT: 'SPECIES_NOT_REAL' })).toEqual({
      species: 'SPECIES_SNORUNT',
      warnings: ['SPECIES_SNORUNT: branch SPECIES_GLALIE|SPECIES_FROSLASS needs branchChoice'],
    })
    expect(speciesAtCap(data, 'SPECIES_SNORUNT', 23, { SPECIES_SNORUNT: 'SPECIES_FROSLASS' })).toEqual({
      species: 'SPECIES_FROSLASS',
      warnings: [],
    })
  })

  it('moves to a single eligible evolution without needing branchChoice', () => {
    // SPECIES_KIRLIA has GARDEVOIR plus a MALE-only GALLADE entry: two eligible
    // entries at level 30, so still a branch; SPECIES_RALTS has one entry and moves on.
    expect(speciesAtCap(data, 'SPECIES_RALTS', 14, { SPECIES_KIRLIA: 'SPECIES_GALLADE' })).toEqual({
      species: 'SPECIES_KIRLIA',
      warnings: [],
    })
  })
})

describe('deriveRunTeams', () => {
  const rows = deriveRunTeams(data, BASE_TEAM)

  it('places every FIGHTS row in order', () => {
    expect(rows.length).toBe(FIGHTS.length)
    expect(rows.map((r) => r.fightId)).toEqual(FIGHTS.map((f) => f.fightId))
  })

  it('evolves the base team at each gym cap', () => {
    expect(rowFor(rows, 'TRAINER_ROXANNE_1')).toEqual({
      fightId: 'TRAINER_ROXANNE_1',
      cap: 16,
      species: [
        'SPECIES_MARILL',
        'SPECIES_SUDOWOODO',
        'SPECIES_POLITOED',
        'SPECIES_SKIPLOOM',
        'SPECIES_AIPOM',
        'SPECIES_SUNKERN',
      ],
      status: 'placed',
      warnings: [],
    })
    expect(rowFor(rows, 'TRAINER_BRAWLY_1')).toEqual({
      fightId: 'TRAINER_BRAWLY_1',
      cap: 23,
      species: [
        'SPECIES_AZUMARILL',
        'SPECIES_SUDOWOODO',
        'SPECIES_POLITOED',
        'SPECIES_SKIPLOOM',
        'SPECIES_AIPOM',
        'SPECIES_SUNFLORA',
      ],
      status: 'placed',
      warnings: [],
    })
    expect(rowFor(rows, 'TRAINER_WATTSON_1')).toEqual({
      fightId: 'TRAINER_WATTSON_1',
      cap: 36,
      species: [
        'SPECIES_AZUMARILL',
        'SPECIES_SUDOWOODO',
        'SPECIES_POLITOED',
        'SPECIES_JUMPLUFF',
        'SPECIES_AMBIPOM',
        'SPECIES_SUNFLORA',
      ],
      status: 'placed',
      warnings: [],
    })
    const normanSpecies = [
      'SPECIES_AZUMARILL',
      'SPECIES_DUELUMBER',
      'SPECIES_POLITOED',
      'SPECIES_JUMPLUFF',
      'SPECIES_AMBIPOM',
      'SPECIES_SUNFLORA',
    ]
    expect(rowFor(rows, 'TRAINER_NORMAN_1')).toEqual({
      fightId: 'TRAINER_NORMAN_1',
      cap: 50,
      species: normanSpecies,
      status: 'placed',
      warnings: [],
    })
    expect(rowFor(rows, 'TRAINER_SIDNEY')).toEqual({
      fightId: 'TRAINER_SIDNEY',
      cap: 80,
      species: normanSpecies,
      status: 'placed',
      warnings: [],
    })
  })

  it('reports deferred, excluded and awaitingRoute rows', () => {
    expect(rowFor(rows, 'TRAINER_MAY_ROUTE_103_TORCHIC').status).toBe('deferred')
    expect(rowFor(rows, 'TRAINER_WALLY_VR_1').status).toBe('excluded')
    expect(rows.every((r) => r.status === 'placed' || r.status === 'deferred' || r.status === 'excluded' || r.status === 'awaitingRoute')).toBe(true)
    // No current row is awaitingRoute; still verify the precedence helper's place.
    expect(rowFor(rows, 'TRAINER_WALLY_VR_2').status).toBe('excluded')
  })

  it('is monotonic along each evolution line for both teams', () => {
    assertMonotonic(rows, BASE_TEAM.length)
    const withChoice = deriveRunTeams(data, SECOND_TEAM, { SPECIES_KIRLIA: 'SPECIES_GALLADE' })
    assertMonotonic(withChoice, SECOND_TEAM.length)
  })

  it('warns on KIRLIA branch without branchChoice and takes GALLADE with it', () => {
    const noChoice = deriveRunTeams(data, SECOND_TEAM)
    const noChoiceCap80 = noChoice.filter((r) => r.cap === 80)
    expect(noChoiceCap80.length).toBeGreaterThan(0)
    for (const row of noChoiceCap80) {
      expect(row.warnings.some((w) => w.includes('SPECIES_KIRLIA'))).toBe(true)
      expect(row.species[0]).toBe('SPECIES_KIRLIA')
    }

    const withChoice = deriveRunTeams(data, SECOND_TEAM, { SPECIES_KIRLIA: 'SPECIES_GALLADE' })
    const withChoiceCap80 = withChoice.filter((r) => r.cap === 80)
    expect(withChoiceCap80.length).toBeGreaterThan(0)
    for (const row of withChoiceCap80) {
      expect(row.species[0]).toBe('SPECIES_GALLADE')
      expect(row.warnings.some((w) => w.includes('SPECIES_KIRLIA'))).toBe(false)
    }
  })

  it('throws on a base species missing from the data', () => {
    expect(() => deriveRunTeams(data, ['SPECIES_NOT_A_REAL_SPECIES'])).toThrow()
  })
})
