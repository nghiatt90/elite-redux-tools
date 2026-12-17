import type { TeamGenes } from './teamBench'
import { DEFAULT_TEAM_GENES } from './teamGenes'

function freshTeamGenes(): TeamGenes {
  return {
    purposeOrder: [...DEFAULT_TEAM_GENES.purposeOrder],
    purposeFlags: { ...DEFAULT_TEAM_GENES.purposeFlags },
    switchInSafety: DEFAULT_TEAM_GENES.switchInSafety,
    otherMoveKoRisk: DEFAULT_TEAM_GENES.otherMoveKoRisk,
    sacrificePriority: [...DEFAULT_TEAM_GENES.sacrificePriority],
    sacrificeFallback: DEFAULT_TEAM_GENES.sacrificeFallback,
    entryAbilitySkipsPreserve: DEFAULT_TEAM_GENES.entryAbilitySkipsPreserve,
  }
}

function invalidGenesOverride(message: string): never {
  throw new Error(`bridgeOverridesFromEnv: invalid CBRIDGE_GENES ${message}`)
}

/** Parse `CBRIDGE_GENES` into team-layer genes: a fresh deep copy of
 * `DEFAULT_TEAM_GENES` when unset or empty, else a validated JSON override
 * merged key by key over the defaults (`purposeFlags` merges per flag). */
export function parseGenesOverride(raw: string | undefined): TeamGenes {
  if (raw === undefined || raw === '') return freshTeamGenes()
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    throw new Error(
      `bridgeOverridesFromEnv: CBRIDGE_GENES is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
    )
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    invalidGenesOverride('must be a JSON object')
  }
  const record = parsed as Record<string, unknown>
  const defaultKeys = Object.keys(DEFAULT_TEAM_GENES) as (keyof TeamGenes)[]
  for (const key of Object.keys(record)) {
    if (!defaultKeys.includes(key as keyof TeamGenes)) {
      invalidGenesOverride(`key ${JSON.stringify(key)} is not a TeamGenes key`)
    }
  }
  const out = freshTeamGenes()
  if ('purposeOrder' in record) {
    const order = record.purposeOrder
    const expected = DEFAULT_TEAM_GENES.purposeOrder
    if (
      !Array.isArray(order) ||
      order.length !== expected.length ||
      new Set(order).size !== expected.length ||
      !order.every((p) => typeof p === 'string' && (expected as readonly string[]).includes(p))
    ) {
      invalidGenesOverride(`purposeOrder ${JSON.stringify(order)} is not a permutation of ${JSON.stringify(expected)}`)
    }
    out.purposeOrder = [...(order as TeamGenes['purposeOrder'])]
  }
  if ('purposeFlags' in record) {
    const flags = record.purposeFlags
    if (flags === null || typeof flags !== 'object' || Array.isArray(flags)) {
      invalidGenesOverride(`purposeFlags ${JSON.stringify(flags)} must be an object`)
    }
    const defaults = DEFAULT_TEAM_GENES.purposeFlags
    for (const [key, value] of Object.entries(flags as Record<string, unknown>)) {
      if (!Object.prototype.hasOwnProperty.call(defaults, key)) {
        invalidGenesOverride(`unknown purposeFlags key ${JSON.stringify(key)}`)
      }
      if (typeof value !== 'boolean') {
        invalidGenesOverride(`purposeFlags.${key} = ${JSON.stringify(value)} must be a boolean`)
      }
    }
    out.purposeFlags = { ...defaults, ...(flags as Partial<TeamGenes['purposeFlags']>) }
  }
  if ('switchInSafety' in record) {
    const value = record.switchInSafety
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      invalidGenesOverride(`switchInSafety ${JSON.stringify(value)} must be a finite number`)
    }
    out.switchInSafety = value
  }
  if ('otherMoveKoRisk' in record) {
    const value = record.otherMoveKoRisk
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      invalidGenesOverride(`otherMoveKoRisk ${JSON.stringify(value)} must be a finite number`)
    }
    out.otherMoveKoRisk = value
  }
  if ('sacrificePriority' in record) {
    const value = record.sacrificePriority
    if (!Array.isArray(value) || !value.every((n) => typeof n === 'number' && Number.isFinite(n))) {
      invalidGenesOverride(`sacrificePriority ${JSON.stringify(value)} must be an array of finite numbers`)
    }
    out.sacrificePriority = [...(value as number[])]
  }
  if ('sacrificeFallback' in record) {
    const value = record.sacrificeFallback
    if (typeof value !== 'boolean') {
      invalidGenesOverride(`sacrificeFallback ${JSON.stringify(value)} must be a boolean`)
    }
    out.sacrificeFallback = value
  }
  if ('entryAbilitySkipsPreserve' in record) {
    const value = record.entryAbilitySkipsPreserve
    if (typeof value !== 'boolean') {
      invalidGenesOverride(`entryAbilitySkipsPreserve ${JSON.stringify(value)} must be a boolean`)
    }
    out.entryAbilitySkipsPreserve = value
  }
  return out
}
