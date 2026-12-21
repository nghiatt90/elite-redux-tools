import { PARTY_SIZE } from '../constants'
import { parseGenesOverride } from './bridgeGenes'
import { DEFAULT_EXPECTIMAX, type ExpectimaxOptions } from './expectimax'
import type { TeamGenes } from './teamBench'

/** Parse `CBRIDGE_LEAD`, `CBRIDGE_EXPECTIMAX` and `CBRIDGE_GENES` overrides
 * from an env map. */
export function bridgeOverridesFromEnv(env: Record<string, string | undefined>): {
  lead: number | null
  expectimax: ExpectimaxOptions
  genes: TeamGenes
} {
  let lead: number | null = null
  const leadRaw = env.CBRIDGE_LEAD
  if (leadRaw !== undefined && leadRaw !== '') {
    const n = Number(leadRaw)
    if (leadRaw.trim() === '' || !Number.isInteger(n) || n < 0) {
      throw new Error(`bridgeOverridesFromEnv: invalid CBRIDGE_LEAD ${JSON.stringify(leadRaw)}`)
    }
    lead = n
  }

  let expectimax: ExpectimaxOptions = { ...DEFAULT_EXPECTIMAX }
  const expRaw = env.CBRIDGE_EXPECTIMAX
  if (expRaw !== undefined && expRaw !== '') {
    let parsed: unknown
    try {
      parsed = JSON.parse(expRaw)
    } catch (err) {
      throw new Error(`bridgeOverridesFromEnv: CBRIDGE_EXPECTIMAX is not valid JSON: ${err instanceof Error ? err.message : String(err)}`)
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`bridgeOverridesFromEnv: CBRIDGE_EXPECTIMAX must be a JSON object`)
    }
    validateExpectimaxOverrides(parsed as Record<string, unknown>)
    expectimax = { ...DEFAULT_EXPECTIMAX, ...(parsed as Partial<ExpectimaxOptions>) }
  }

  const genes = parseGenesOverride(env.CBRIDGE_GENES)

  return { lead, expectimax, genes }
}

function invalidExpectimaxOverride(key: string, value: unknown, expected: string): never {
  throw new Error(
    `bridgeOverridesFromEnv: invalid CBRIDGE_EXPECTIMAX key ${JSON.stringify(key)} = ${JSON.stringify(value)} (expected ${expected})`,
  )
}

/** Reject keys and values CBRIDGE_EXPECTIMAX cannot mean. A mistyped run config
 * used to merge silently and play a different config than the one written. */
function validateExpectimaxOverrides(parsed: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(parsed)) {
    switch (key) {
      case 'depth':
      case 'samples':
      case 'innerSamples':
        if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
          invalidExpectimaxOverride(key, value, 'an integer >= 1')
        }
        break
      case 'switchMargin':
      case 'preserveWeight':
        if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
          invalidExpectimaxOverride(key, value, 'a finite number >= 0')
        }
        break
      case 'statusTerms':
        if (typeof value !== 'boolean') invalidExpectimaxOverride(key, value, 'a boolean')
        break
      case 'preserveSlot':
        if (value !== null && (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value >= PARTY_SIZE)) {
          invalidExpectimaxOverride(key, value, `null or an integer 0-${PARTY_SIZE - 1}`)
        }
        break
      // These carry live functions/objects, not JSON: there is no env spelling.
      case 'moveData':
      case 'dataContext':
        invalidExpectimaxOverride(key, value, 'not settable from CBRIDGE_EXPECTIMAX')
        break
      default:
        invalidExpectimaxOverride(key, value, 'a known ExpectimaxOptions key')
    }
  }
  // A numeric preserveSlot alone turns on the forced-replacement exclusion but
  // not the leaf term, because the replacement's preserveWeight would default
  // to 0 while preserveScore treats an undefined weight as off. Require the
  // weight whenever a slot is named; `preserveSlot: null` stays valid alone.
  if (typeof parsed.preserveSlot === 'number' && parsed.preserveWeight === undefined) {
    invalidExpectimaxOverride('preserveSlot', parsed.preserveSlot, 'used together with preserveWeight (or null)')
  }
}
