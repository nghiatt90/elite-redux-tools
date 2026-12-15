import { eligibleRoles, gameSeed, type PolicyFightSetup } from './policyComparison'
import {
  DEFAULT_HEAL_THRESHOLD,
  DEFAULT_SAFETY_PCT,
  DEFAULT_TARGET_STAGE,
  HAZARD_EFFECTS,
  type RoleName,
  type RoleParams,
} from './rolePolicy'
import { DEFAULT_TEAM_GENES, TEAM_PURPOSES, type TeamGenes, type TeamPurpose } from './teamLayer'

export interface GaMember {
  role: RoleName
  params: RoleParams
  sacrificePriority: number
  utility?: boolean
}

export interface Genome {
  members: GaMember[]
  lead: number
  purposeOrder: TeamPurpose[]
  purposeFlags: Record<TeamPurpose, boolean>
  switchInSafety: number
  otherMoveKoRisk: number
}

export interface GaSlotSpace {
  eligibleRoles: RoleName[]
  hazardMax: number
}

export interface DecodedGenome {
  roles: RoleName[]
  roleParams: RoleParams[]
  genes: TeamGenes
  leadIndex: number
}

export const SAFETY_PCT_VALUES = [25, 50, 75] as const
export const BAD_MATCHUP_VALUES = ['threatened', 'noDamage', 'either'] as const
export const FALLBACK_ROLE_VALUES = ['attacker', 'staller'] as const
export const TARGET_STAGE_VALUES = [1, 2, 3, 6] as const
export const HEAL_THRESHOLD_VALUES = [33, 50, 66] as const
export const SUPPORT_OVER_KO_VALUES = [true, false] as const
export const SWITCH_IN_SAFETY_VALUES = [10, 20, 30] as const
export const OTHER_MOVE_KO_RISK_VALUES = [0.05, 0.15, 0.3] as const

const PARAM_KEY_ORDER = [
  'safetyPct',
  'badMatchup',
  'targetLayers',
  'fallbackRole',
  'targetStage',
  'healThreshold',
  'supportOverKo',
] as const satisfies readonly (keyof RoleParams)[]

const MAX_DUPLICATE_MUTATIONS = 10

export const MIN_ELITE_GAMES = 16

export function gaSpaceFor(setup: PolicyFightSetup): GaSlotSpace[] {
  return setup.party.map((member, slot) => {
    let hazardMax = 0
    for (const moveId of member.moves) {
      if (moveId === null) continue
      const effect = setup.data.dataContext.move(moveId)?.effect
      if (!effect) continue
      const row = HAZARD_EFFECTS.find((entry) => entry.effect === effect)
      if (row && row.max > hazardMax) hazardMax = row.max
    }
    return {
      eligibleRoles: eligibleRoles(setup, slot),
      hazardMax,
    }
  })
}

export function canonicalRoleParams(role: RoleName, params: Partial<RoleParams> = {}): RoleParams {
  const safetyPct = params.safetyPct ?? DEFAULT_SAFETY_PCT
  switch (role) {
    case 'attacker':
      return { safetyPct }
    case 'pivot':
      return {
        safetyPct,
        badMatchup: params.badMatchup ?? 'either',
      }
    case 'leadHazard':
      return {
        safetyPct,
        targetLayers: params.targetLayers ?? 1,
        fallbackRole: params.fallbackRole ?? 'attacker',
      }
    case 'setupSweeper':
      return {
        safetyPct,
        targetStage: params.targetStage ?? DEFAULT_TARGET_STAGE,
      }
    case 'staller':
      return {
        safetyPct,
        healThreshold: params.healThreshold ?? DEFAULT_HEAL_THRESHOLD,
      }
    case 'support':
      return {
        safetyPct,
        fallbackRole: params.fallbackRole ?? 'attacker',
        targetStage: params.targetStage ?? DEFAULT_TARGET_STAGE,
        supportOverKo: params.supportOverKo ?? true,
      }
  }
}

function cloneMember(member: GaMember): GaMember {
  return {
    role: member.role,
    params: { ...member.params },
    sacrificePriority: member.sacrificePriority,
    ...(member.utility === undefined ? {} : { utility: member.utility }),
  }
}

export function decodeGenome(genome: Genome): DecodedGenome {
  return {
    roles: genome.members.map((member) => member.role),
    roleParams: genome.members.map((member) => ({
      ...member.params,
      ...(member.utility ? { utility: true } : {}),
    })),
    genes: {
      purposeOrder: [...genome.purposeOrder],
      purposeFlags: { ...genome.purposeFlags },
      switchInSafety: genome.switchInSafety,
      otherMoveKoRisk: genome.otherMoveKoRisk,
      sacrificePriority: genome.members.map((member) => member.sacrificePriority),
    },
    leadIndex: genome.lead,
  }
}

export function genomeKey(genome: Genome): string {
  const members = genome.members.map((member) => {
    const canonical = canonicalRoleParams(member.role, member.params)
    const effectiveUtility =
      member.utility === true &&
      member.role !== 'staller' &&
      !((member.role === 'leadHazard' || member.role === 'support') && canonical.fallbackRole === 'staller')
    return [member.role, PARAM_KEY_ORDER.map((key) => canonical[key] ?? null), effectiveUtility]
  })
  // The raw priorities are not a gene: teamLayer.ts only orders slots by them
  // (compareSacrificeRank), so two sets that give the same order play the same.
  // Ascending priority, ties by lower slot, exactly as that comparator does.
  const sacrificeOrder = genome.members
    .map((_member, slot) => slot)
    .sort((a, b) => {
      const pa = genome.members[a]!.sacrificePriority
      const pb = genome.members[b]!.sacrificePriority
      if (pa !== pb) return pa - pb
      return a - b
    })
  // A disabled purpose is never checked, so its position in the order is not a
  // gene either (teamLayer.ts skips purposes whose flag is off).
  const purposeOrder = genome.purposeOrder.filter((purpose) => genome.purposeFlags[purpose])
  return JSON.stringify([
    members,
    genome.lead,
    purposeOrder,
    sacrificeOrder,
    genome.switchInSafety,
    genome.otherMoveKoRisk,
  ])
}

export function createGaRng(gaSeed: number): () => number {
  let state = gaSeed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function orderCrossover(
  a: readonly TeamPurpose[],
  b: readonly TeamPurpose[],
  rng: () => number,
): TeamPurpose[] {
  const n = a.length
  const p = Math.floor(rng() * n)
  const q = Math.floor(rng() * n)
  const i = Math.min(p, q)
  const j = Math.max(p, q)
  const result = new Array<TeamPurpose>(n)
  const used = new Set<TeamPurpose>()

  for (let k = i; k <= j; k++) {
    const purpose = a[k]!
    result[k] = purpose
    used.add(purpose)
  }

  let writeIdx = (j + 1) % n
  for (let step = 0; step < n; step++) {
    const candidate = b[(j + 1 + step) % n]!
    if (used.has(candidate)) continue
    result[writeIdx] = candidate
    used.add(candidate)
    writeIdx = (writeIdx + 1) % n
  }

  return result
}

export function crossoverGenomes(a: Genome, b: Genome, rng: () => number): Genome {
  const members = a.members.map((memberA, slot) => {
    const chosen = rng() < 0.5 ? memberA : b.members[slot]!
    return cloneMember(chosen)
  })
  const lead = rng() < 0.5 ? a.lead : b.lead
  const purposeFlags = {} as Record<TeamPurpose, boolean>
  for (const purpose of TEAM_PURPOSES) {
    purposeFlags[purpose] = rng() < 0.5 ? a.purposeFlags[purpose] : b.purposeFlags[purpose]
  }
  const switchInSafety = rng() < 0.5 ? a.switchInSafety : b.switchInSafety
  const otherMoveKoRisk = rng() < 0.5 ? a.otherMoveKoRisk : b.otherMoveKoRisk
  const purposeOrder = orderCrossover(a.purposeOrder, b.purposeOrder, rng)

  return {
    members,
    lead,
    purposeOrder,
    purposeFlags,
    switchInSafety,
    otherMoveKoRisk,
  }
}

function targetLayersValues(hazardMax: number): number[] {
  const values: number[] = []
  for (let layer = 1; layer <= hazardMax; layer++) values.push(layer)
  return values
}

function paramSpecsFor(
  role: RoleName,
  hazardMax: number,
): { key: keyof RoleParams; values: readonly (number | string | boolean)[] }[] {
  switch (role) {
    case 'attacker':
      return [{ key: 'safetyPct', values: SAFETY_PCT_VALUES }]
    case 'pivot':
      return [
        { key: 'safetyPct', values: SAFETY_PCT_VALUES },
        { key: 'badMatchup', values: BAD_MATCHUP_VALUES },
      ]
    case 'leadHazard':
      return [
        { key: 'safetyPct', values: SAFETY_PCT_VALUES },
        { key: 'targetLayers', values: targetLayersValues(hazardMax) },
        { key: 'fallbackRole', values: FALLBACK_ROLE_VALUES },
      ]
    case 'setupSweeper':
      return [
        { key: 'safetyPct', values: SAFETY_PCT_VALUES },
        { key: 'targetStage', values: TARGET_STAGE_VALUES },
      ]
    case 'staller':
      return [
        { key: 'safetyPct', values: SAFETY_PCT_VALUES },
        { key: 'healThreshold', values: HEAL_THRESHOLD_VALUES },
      ]
    case 'support':
      return [
        { key: 'safetyPct', values: SAFETY_PCT_VALUES },
        { key: 'fallbackRole', values: FALLBACK_ROLE_VALUES },
        { key: 'targetStage', values: TARGET_STAGE_VALUES },
        { key: 'supportOverKo', values: SUPPORT_OVER_KO_VALUES },
      ]
  }
}

function adjacentValue<T>(values: readonly T[], current: T, rng: () => number): T {
  const idx = values.indexOf(current)
  if (idx === -1) return values[0]!
  if (idx === 0) return values[1]!
  if (idx === values.length - 1) return values[values.length - 2]!
  return rng() < 0.5 ? values[idx - 1]! : values[idx + 1]!
}

type MutationKind = 'role' | 'param' | 'lead' | 'priority' | 'team' | 'utility'

export function mutateGenome(
  genome: Genome,
  space: readonly GaSlotSpace[],
  rng: () => number,
): Genome {
  const next: Genome = {
    members: genome.members.map(cloneMember),
    lead: genome.lead,
    purposeOrder: [...genome.purposeOrder],
    purposeFlags: { ...genome.purposeFlags },
    switchInSafety: genome.switchInSafety,
    otherMoveKoRisk: genome.otherMoveKoRisk,
  }

  const roleEligibleSlots: number[] = []
  for (let i = 0; i < space.length; i++) {
    if (space[i]!.eligibleRoles.length > 1) roleEligibleSlots.push(i)
  }

  const kinds: MutationKind[] = ['param', 'priority', 'team']
  if (roleEligibleSlots.length > 0) kinds.push('role')
  if (next.members.length > 1) kinds.push('lead')
  kinds.push('utility')

  const kind = kinds[Math.floor(rng() * kinds.length)]!

  switch (kind) {
    case 'role': {
      const slot = roleEligibleSlots[Math.floor(rng() * roleEligibleSlots.length)]!
      const member = next.members[slot]!
      const alternatives = space[slot]!.eligibleRoles.filter((role) => role !== member.role)
      const newRole = alternatives[Math.floor(rng() * alternatives.length)]!
      member.role = newRole
      member.params = canonicalRoleParams(newRole)
      return next
    }
    case 'param': {
      const candidates: {
        slot: number
        key: keyof RoleParams
        values: readonly (number | string | boolean)[]
      }[] = []
      for (let slot = 0; slot < next.members.length; slot++) {
        const specs = paramSpecsFor(next.members[slot]!.role, space[slot]!.hazardMax)
        for (const spec of specs) {
          if (spec.values.length >= 2) {
            candidates.push({ slot, key: spec.key, values: spec.values })
          }
        }
      }
      const picked = candidates[Math.floor(rng() * candidates.length)]!
      const member = next.members[picked.slot]!
      const current = member.params[picked.key]
      const updated = adjacentValue(picked.values, current, rng)
      member.params = { ...member.params, [picked.key]: updated }
      return next
    }
    case 'lead': {
      let drawn = Math.floor(rng() * (next.members.length - 1))
      if (drawn >= next.lead) drawn++
      next.lead = drawn
      return next
    }
    case 'priority': {
      const slot = Math.floor(rng() * next.members.length)
      next.members[slot]!.sacrificePriority = rng()
      return next
    }
    case 'team': {
      const sub = Math.floor(rng() * 4)
      if (sub === 0) {
        const purpose = TEAM_PURPOSES[Math.floor(rng() * TEAM_PURPOSES.length)]!
        next.purposeFlags[purpose] = !next.purposeFlags[purpose]
      } else if (sub === 1) {
        const n = next.purposeOrder.length
        const i = Math.floor(rng() * n)
        let j = Math.floor(rng() * (n - 1))
        if (j >= i) j++
        const tmp = next.purposeOrder[i]!
        next.purposeOrder[i] = next.purposeOrder[j]!
        next.purposeOrder[j] = tmp
      } else if (sub === 2) {
        next.switchInSafety = adjacentValue(SWITCH_IN_SAFETY_VALUES, next.switchInSafety, rng)
      } else {
        next.otherMoveKoRisk = adjacentValue(OTHER_MOVE_KO_RISK_VALUES, next.otherMoveKoRisk, rng)
      }
      return next
    }
    case 'utility': {
      const slot = Math.floor(rng() * next.members.length)
      const member = next.members[slot]!
      member.utility = !(member.utility === true)
      return next
    }
  }
}

export function breedUnique(
  breed: () => Genome,
  mutate: (g: Genome) => Genome,
  taken: Set<string>,
): Genome {
  while (true) {
    let child = breed()
    let key = genomeKey(child)
    let tries = 0
    while (taken.has(key) && tries < MAX_DUPLICATE_MUTATIONS) {
      child = mutate(child)
      key = genomeKey(child)
      tries++
    }
    if (!taken.has(key)) {
      taken.add(key)
      return child
    }
  }
}

function cloneGenome(genome: Genome): Genome {
  return {
    members: genome.members.map(cloneMember),
    lead: genome.lead,
    purposeOrder: [...genome.purposeOrder],
    purposeFlags: { ...genome.purposeFlags },
    switchInSafety: genome.switchInSafety,
    otherMoveKoRisk: genome.otherMoveKoRisk,
  }
}

export function handTaggedGenome(setup: PolicyFightSetup): Genome {
  const count = setup.party.length
  return {
    members: setup.roles.map((role, slot) => ({
      role,
      params: canonicalRoleParams(role, setup.roleParams[slot]),
      // Rescale slot index to [0, 1) so crossover mixes priorities on the same scale as random genomes.
      sacrificePriority: (DEFAULT_TEAM_GENES.sacrificePriority[slot] ?? slot) / count,
    })),
    lead: setup.leadIndex,
    purposeOrder: [...DEFAULT_TEAM_GENES.purposeOrder],
    purposeFlags: { ...DEFAULT_TEAM_GENES.purposeFlags },
    switchInSafety: DEFAULT_TEAM_GENES.switchInSafety,
    otherMoveKoRisk: DEFAULT_TEAM_GENES.otherMoveKoRisk,
  }
}

function pickUniform<T>(values: readonly T[], rng: () => number): T {
  return values[Math.floor(rng() * values.length)]!
}

export function randomGenome(space: readonly GaSlotSpace[], rng: () => number): Genome {
  const members: GaMember[] = space.map((slotSpace) => {
    const role = pickUniform(slotSpace.eligibleRoles, rng)
    const rawParams: Partial<RoleParams> = {}
    for (const spec of paramSpecsFor(role, slotSpace.hazardMax)) {
      if (spec.values.length > 0) {
        ;(rawParams as Record<string, number | string | boolean>)[spec.key] = pickUniform(
          spec.values,
          rng,
        )
      }
    }
    return {
      role,
      params: canonicalRoleParams(role, rawParams),
      sacrificePriority: rng(),
      utility: rng() < 0.5,
    }
  })

  const purposeOrder = [...TEAM_PURPOSES]
  for (let i = purposeOrder.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    const tmp = purposeOrder[i]!
    purposeOrder[i] = purposeOrder[j]!
    purposeOrder[j] = tmp
  }

  const purposeFlags = {} as Record<TeamPurpose, boolean>
  for (const purpose of TEAM_PURPOSES) {
    purposeFlags[purpose] = rng() < 0.5
  }

  return {
    members,
    lead: Math.floor(rng() * space.length),
    purposeOrder,
    purposeFlags,
    switchInSafety: pickUniform(SWITCH_IN_SAFETY_VALUES, rng),
    otherMoveKoRisk: pickUniform(OTHER_MOVE_KO_RISK_VALUES, rng),
  }
}

export interface GaEvalResult {
  won: boolean
  fitness: number
}

export type GaEvaluate = (genome: Genome, seed: number) => GaEvalResult

export type GaOrigin =
  | 'handTagged'
  | 'random'
  | 'copy'
  | 'crossover'
  | 'mutation'
  | 'crossover+mutation'

export interface GaIndividual {
  key: string
  genome: Genome
  origin: GaOrigin
  parents: string[]
  elite: boolean
  games: number
  wins: number
  meanFitness: number
}

export interface GaGeneration {
  generation: number
  individuals: GaIndividual[]
  best: GaIndividual
  gamesPlayed: number
}

export interface RunRoleGaOptions {
  space: readonly GaSlotSpace[]
  handTagged: Genome
  gaSeed: number
  evaluate: GaEvaluate
  generations?: number
  extraSeeds?: readonly Genome[]
}

export interface GaEvalJob {
  genome: Genome
  seed: number
}

export type GaEvaluateBatch = (jobs: GaEvalJob[]) => Promise<GaEvalResult[]>

export interface RunRoleGaAsyncOptions extends Omit<RunRoleGaOptions, 'evaluate'> {
  evaluateBatch: GaEvaluateBatch
  deadline?: () => boolean
}

export interface RunRoleGaResult {
  generations: GaGeneration[]
  totalGames: number
}

interface GaRecord {
  games: number
  wins: number
  fitnessSum: number
}

interface Candidate {
  key: string
  genome: Genome
  origin: GaOrigin
  parents: string[]
  elite: boolean
}

function compareByStats(
  aKey: string,
  aMean: number,
  aWinRate: number,
  bKey: string,
  bMean: number,
  bWinRate: number,
): number {
  if (aMean !== bMean) return bMean - aMean
  if (aWinRate !== bWinRate) return bWinRate - aWinRate
  if (aKey < bKey) return -1
  if (aKey > bKey) return 1
  return 0
}

function compareRecords(aKey: string, aRec: GaRecord, bKey: string, bRec: GaRecord): number {
  return compareByStats(
    aKey,
    aRec.fitnessSum / aRec.games,
    aRec.wins / aRec.games,
    bKey,
    bRec.fitnessSum / bRec.games,
    bRec.wins / bRec.games,
  )
}

function compareIndividuals(a: GaIndividual, b: GaIndividual): number {
  return compareByStats(
    a.key,
    a.meanFitness,
    a.wins / a.games,
    b.key,
    b.meanFitness,
    b.wins / b.games,
  )
}

function tournamentSelect(population: readonly GaIndividual[], rng: () => number): GaIndividual {
  let best = population[Math.floor(rng() * population.length)]!
  for (let i = 1; i < 3; i++) {
    const candidate = population[Math.floor(rng() * population.length)]!
    if (compareIndividuals(candidate, best) < 0) best = candidate
  }
  return best
}

function breedOrigin(didCrossover: boolean, didMutate: boolean): GaOrigin {
  if (didCrossover && didMutate) return 'crossover+mutation'
  if (didCrossover) return 'crossover'
  if (didMutate) return 'mutation'
  return 'copy'
}

/** Picks the highest-fitness individual with at least `minGames` games, or null if none qualify. */
export function selectFinalBest(
  individuals: readonly GaIndividual[],
  minGames = MIN_ELITE_GAMES,
): GaIndividual | null {
  const eligible = individuals.filter((ind) => ind.games >= minGames)
  if (eligible.length === 0) return null
  eligible.sort(compareIndividuals)
  return eligible[0]!
}

const POPULATION_SIZE = 20

function buildGen0Candidates(
  space: readonly GaSlotSpace[],
  handTagged: Genome,
  extraSeeds: readonly Genome[] | undefined,
  rng: () => number,
): Candidate[] {
  const gen0Base = cloneGenome(handTagged)
  const gen0BaseKey = genomeKey(gen0Base)
  const gen0Taken = new Set<string>([gen0BaseKey])
  const gen0Candidates: Candidate[] = [
    {
      key: gen0BaseKey,
      genome: gen0Base,
      origin: 'handTagged',
      parents: [],
      elite: false,
    },
  ]

  for (const seed of extraSeeds ?? []) {
    if (gen0Candidates.length >= POPULATION_SIZE) break
    const cloned = cloneGenome(seed)
    const key = genomeKey(cloned)
    if (gen0Taken.has(key)) continue
    gen0Taken.add(key)
    gen0Candidates.push({
      key,
      genome: cloned,
      origin: 'handTagged',
      parents: [],
      elite: false,
    })
  }

  while (gen0Candidates.length < POPULATION_SIZE) {
    const genome = breedUnique(
      () => randomGenome(space, rng),
      (g) => mutateGenome(g, space, rng),
      gen0Taken,
    )
    gen0Candidates.push({
      key: genomeKey(genome),
      genome,
      origin: 'random',
      parents: [],
      elite: false,
    })
  }

  return gen0Candidates
}

function halvingTiersFor(candidateCount: number): [number, number][] {
  return [
    [candidateCount, 2],
    [Math.ceil(candidateCount / 2), 4],
    [4, 8],
    [2, 16],
  ]
}

function selectTierSurvivors(
  survivors: readonly Candidate[],
  keepCount: number,
  records: ReadonlyMap<string, GaRecord>,
): Candidate[] {
  if (keepCount >= survivors.length) return [...survivors]
  const sorted = [...survivors].sort((a, b) =>
    compareRecords(a.key, records.get(a.key)!, b.key, records.get(b.key)!),
  )
  return sorted.slice(0, keepCount)
}

function selectElites(prevIndividuals: readonly GaIndividual[]): GaIndividual[] {
  const rankedPrev = [...prevIndividuals].sort(compareIndividuals)
  return rankedPrev.filter((ind) => ind.games >= MIN_ELITE_GAMES).slice(0, 2)
}

function toEliteCandidates(elites: readonly GaIndividual[]): Candidate[] {
  return elites.map((elite) => ({
    key: elite.key,
    genome: elite.genome,
    origin: elite.origin,
    parents: elite.parents,
    elite: true,
  }))
}

function breedGenerationChildren(
  prevIndividuals: readonly GaIndividual[],
  eliteCandidates: readonly Candidate[],
  space: readonly GaSlotSpace[],
  rng: () => number,
): Candidate[] {
  const taken = new Set<string>(eliteCandidates.map((e) => e.key))
  const childCandidates: Candidate[] = []
  for (let i = 0; i < 18; i++) {
    let didCrossover = false
    let didMutate = false
    let parents: string[] = []
    const child = breedUnique(
      () => {
        const parentA = tournamentSelect(prevIndividuals, rng)
        didCrossover = rng() < 0.9
        let candidate: Genome
        if (didCrossover) {
          const parentB = tournamentSelect(prevIndividuals, rng)
          candidate = crossoverGenomes(parentA.genome, parentB.genome, rng)
          parents = [parentA.key, parentB.key]
        } else {
          candidate = cloneGenome(parentA.genome)
          parents = [parentA.key]
        }
        didMutate = rng() < 0.3
        if (didMutate) candidate = mutateGenome(candidate, space, rng)
        return candidate
      },
      (g) => {
        didMutate = true
        return mutateGenome(g, space, rng)
      },
      taken,
    )
    childCandidates.push({
      key: genomeKey(child),
      genome: child,
      origin: breedOrigin(didCrossover, didMutate),
      parents,
      elite: false,
    })
  }
  return childCandidates
}

function snapshotCandidates(
  candidates: readonly Candidate[],
  records: ReadonlyMap<string, GaRecord>,
): GaIndividual[] {
  return candidates.map((entry) => {
    const rec = records.get(entry.key)!
    return {
      key: entry.key,
      genome: entry.genome,
      origin: entry.origin,
      parents: [...entry.parents],
      elite: entry.elite,
      games: rec.games,
      wins: rec.wins,
      meanFitness: rec.fitnessSum / rec.games,
    }
  })
}

function bestOf(individuals: readonly GaIndividual[]): GaIndividual {
  let best = individuals[0]!
  for (let i = 1; i < individuals.length; i++) {
    if (compareIndividuals(individuals[i]!, best) < 0) best = individuals[i]!
  }
  return best
}

function getOrCreateRecord(records: Map<string, GaRecord>, key: string): GaRecord {
  let rec = records.get(key)
  if (!rec) {
    rec = { games: 0, wins: 0, fitnessSum: 0 }
    records.set(key, rec)
  }
  return rec
}

export function runRoleGa(options: RunRoleGaOptions): RunRoleGaResult {
  const { space, handTagged, gaSeed, evaluate, generations = 10, extraSeeds } = options
  const rng = createGaRng(gaSeed)
  const records = new Map<string, GaRecord>()

  const ensureGames = (key: string, genome: Genome, targetGames: number): number => {
    const rec = getOrCreateRecord(records, key)
    let played = 0
    while (rec.games < targetGames) {
      const gameNumber = rec.games + 1
      const result = evaluate(genome, gameSeed(0, gameNumber))
      rec.games = gameNumber
      if (result.won) rec.wins++
      rec.fitnessSum += result.fitness
      played++
    }
    return played
  }

  const runHalving = (candidates: readonly Candidate[]): number => {
    let played = 0
    let survivors = [...candidates]
    for (const [keepCount, targetGames] of halvingTiersFor(candidates.length)) {
      survivors = selectTierSurvivors(survivors, keepCount, records)
      for (const entry of survivors) {
        played += ensureGames(entry.key, entry.genome, targetGames)
      }
    }
    return played
  }

  const output: GaGeneration[] = []
  let totalGames = 0

  const gen0Candidates = buildGen0Candidates(space, handTagged, extraSeeds, rng)
  const gen0Played = runHalving(gen0Candidates)
  totalGames += gen0Played
  const gen0Individuals = snapshotCandidates(gen0Candidates, records)
  output.push({
    generation: 0,
    individuals: gen0Individuals,
    best: bestOf(gen0Individuals),
    gamesPlayed: gen0Played,
  })

  for (let gen = 1; gen <= generations; gen++) {
    const prevIndividuals = output[gen - 1]!.individuals
    const elites = selectElites(prevIndividuals)

    let played = 0
    for (const elite of elites) {
      const currentGames = records.get(elite.key)!.games
      played += ensureGames(elite.key, elite.genome, currentGames + 4)
    }
    const eliteCandidates = toEliteCandidates(elites)
    const childCandidates = breedGenerationChildren(prevIndividuals, eliteCandidates, space, rng)

    played += runHalving(childCandidates)
    totalGames += played
    const allCandidates = [...eliteCandidates, ...childCandidates]
    const individuals = snapshotCandidates(allCandidates, records)
    output.push({
      generation: gen,
      individuals,
      best: bestOf(individuals),
      gamesPlayed: played,
    })
  }

  return { generations: output, totalGames }
}

interface PlannedGame {
  rec: GaRecord
  gameNumber: number
  job: GaEvalJob
}

/**
 * Runs the role-policy GA asynchronously by batching each halving tier's games
 * (and each generation's elite games) into a single `evaluateBatch` call,
 * stopping before any tier where `deadline()` returns true and dropping any
 * incomplete generation.
 */
export async function runRoleGaAsync(options: RunRoleGaAsyncOptions): Promise<RunRoleGaResult> {
  const { space, handTagged, gaSeed, evaluateBatch, deadline, generations = 10, extraSeeds } =
    options
  const rng = createGaRng(gaSeed)
  const records = new Map<string, GaRecord>()

  const planGames = (
    planned: PlannedGame[],
    key: string,
    genome: Genome,
    targetGames: number,
    plannedCounts: Map<string, number>,
  ): void => {
    const rec = getOrCreateRecord(records, key)
    let count = plannedCounts.get(key) ?? rec.games
    while (count < targetGames) {
      count++
      planned.push({
        rec,
        gameNumber: count,
        job: { genome, seed: gameSeed(0, count) },
      })
    }
    plannedCounts.set(key, count)
  }

  const runPlannedBatch = async (planned: PlannedGame[]): Promise<number> => {
    if (planned.length === 0) return 0
    const results = await evaluateBatch(planned.map((entry) => entry.job))
    for (let i = 0; i < planned.length; i++) {
      const { rec, gameNumber } = planned[i]!
      const result = results[i]!
      rec.games = gameNumber
      if (result.won) rec.wins++
      rec.fitnessSum += result.fitness
    }
    return planned.length
  }

  const output: GaGeneration[] = []
  let totalGames = 0

  const runHalvingAsync = async (candidates: readonly Candidate[]): Promise<number | null> => {
    let played = 0
    let survivors = [...candidates]
    for (const [keepCount, targetGames] of halvingTiersFor(candidates.length)) {
      if (deadline?.()) return null
      survivors = selectTierSurvivors(survivors, keepCount, records)
      const planned: PlannedGame[] = []
      const plannedCounts = new Map<string, number>()
      for (const entry of survivors) {
        planGames(planned, entry.key, entry.genome, targetGames, plannedCounts)
      }
      const batchPlayed = await runPlannedBatch(planned)
      played += batchPlayed
      totalGames += batchPlayed
    }
    return played
  }

  const gen0Candidates = buildGen0Candidates(space, handTagged, extraSeeds, rng)
  const gen0Played = await runHalvingAsync(gen0Candidates)
  if (gen0Played === null) {
    return { generations: output, totalGames }
  }
  const gen0Individuals = snapshotCandidates(gen0Candidates, records)
  output.push({
    generation: 0,
    individuals: gen0Individuals,
    best: bestOf(gen0Individuals),
    gamesPlayed: gen0Played,
  })

  for (let gen = 1; gen <= generations; gen++) {
    if (deadline?.()) break

    const prevIndividuals = output[gen - 1]!.individuals
    const elites = selectElites(prevIndividuals)

    const elitePlanned: PlannedGame[] = []
    const elitePlannedCounts = new Map<string, number>()
    for (const elite of elites) {
      const currentGames = records.get(elite.key)!.games
      planGames(elitePlanned, elite.key, elite.genome, currentGames + 4, elitePlannedCounts)
    }
    const elitePlayed = await runPlannedBatch(elitePlanned)
    totalGames += elitePlayed

    const eliteCandidates = toEliteCandidates(elites)
    const childCandidates = breedGenerationChildren(prevIndividuals, eliteCandidates, space, rng)

    const childPlayed = await runHalvingAsync(childCandidates)
    if (childPlayed === null) break

    const allCandidates = [...eliteCandidates, ...childCandidates]
    const individuals = snapshotCandidates(allCandidates, records)
    output.push({
      generation: gen,
      individuals,
      best: bestOf(individuals),
      gamesPlayed: elitePlayed + childPlayed,
    })
  }

  return { generations: output, totalGames }
}
