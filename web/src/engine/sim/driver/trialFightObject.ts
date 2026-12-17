import type { PlayerMonSpec } from './buildParty'
import type { PolicyComparisonFight } from './policyComparison'
import type { RoleName } from './rolePolicy'
import type { RoleTag, TrialKind } from './trialSolve'

export function buildFightObject(
  trainer: string,
  kind: TrialKind,
  lead: number,
  sets: readonly PlayerMonSpec[],
  items: readonly string[],
  tags: readonly RoleTag[],
  levelCap?: number,
): PolicyComparisonFight {
  return {
    trainer,
    kind,
    lead,
    ...(levelCap !== undefined ? { levelCap } : {}),
    team: sets.map((spec, slot) => {
      const tag = tags[slot] ?? { role: 'attacker' as RoleName }
      return {
        species: spec.species,
        ability: spec.ability ?? null,
        item: items[slot] ?? spec.item ?? null,
        nature: spec.nature ?? 'NATURE_HARDY',
        evs: spec.evs ?? {},
        moves: spec.moves,
        role: tag.role,
        ...(tag.fallbackRole ? { fallbackRole: tag.fallbackRole } : {}),
        ...(spec.ironPill !== undefined ? { ironPill: spec.ironPill } : {}),
      }
    }),
  }
}
