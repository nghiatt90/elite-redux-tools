import { eligibleRoles, type PolicyFightSetup } from './policyComparison'
import {
  DEFAULT_HEAL_THRESHOLD,
  DEFAULT_SAFETY_PCT,
  DEFAULT_TARGET_STAGE,
  HAZARD_EFFECTS,
  type RoleName,
  type RoleParams,
} from './rolePolicy'
import { TEAM_PURPOSES, type TeamGenes, type TeamPurpose } from './teamLayer'

export interface GaMember {
  role: RoleName
  params: RoleParams
  sacrificePriority: number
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
  }
}

export function decodeGenome(genome: Genome): DecodedGenome {
  return {
    roles: genome.members.map((member) => member.role),
    roleParams: genome.members.map((member) => ({ ...member.params })),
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
    return [
      member.role,
      PARAM_KEY_ORDER.map((key) => canonical[key] ?? null),
      member.sacrificePriority,
    ]
  })
  const flags = TEAM_PURPOSES.map((purpose) => genome.purposeFlags[purpose])
  return JSON.stringify([
    members,
    genome.lead,
    genome.purposeOrder,
    flags,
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

type MutationKind = 'role' | 'param' | 'lead' | 'priority' | 'team'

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
