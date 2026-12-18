import type { RoleName } from './rolePolicy'

const ROLE_ALIASES: Record<string, RoleName> = {
  attacker: 'attacker',
  pivot: 'pivot',
  leadHazard: 'leadHazard',
  setupSweeper: 'setupSweeper',
  staller: 'staller',
  support: 'support',
  sweeper: 'setupSweeper',
  lead: 'leadHazard',
}

/** The fixture's role labels use two shorthand names; every other label is a
 * `RoleName` verbatim. An unknown label is a fixture error, so it throws. */
export function roleNameFor(raw: string): RoleName {
  const role = ROLE_ALIASES[raw]
  if (!role) throw new Error(`roleNameFor: unknown role '${raw}'`)
  return role
}

export function fallbackRoleFor(raw: string): 'attacker' | 'staller' {
  if (raw === 'attacker' || raw === 'staller') return raw
  throw new Error(`fallbackRoleFor: unknown fallback role '${raw}'`)
}
