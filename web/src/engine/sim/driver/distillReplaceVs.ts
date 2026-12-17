import type { DistillGame } from './distillPlaybook'

/** Per-foe replacement preferences seen in the selected games. A foe gets an
 * entry only with >= 3 replacement events and when its most frequent species
 * (ties by first occurrence) differs from the fight's default `replace[0]`.
 * Each entry lists the observed species by count desc, ties by first occurrence. */
export function replaceVsOf(
  games: readonly DistillGame[],
  replace: readonly string[],
): Record<string, string[]> {
  const byFoe = new Map<string, Map<string, number>>()
  for (const game of games) {
    for (const event of game.replacements) {
      if (event.foe === null) continue
      let counts = byFoe.get(event.foe)
      if (!counts) {
        counts = new Map<string, number>()
        byFoe.set(event.foe, counts)
      }
      counts.set(event.species, (counts.get(event.species) ?? 0) + 1)
    }
  }
  const out: Record<string, string[]> = {}
  for (const [foe, counts] of byFoe) {
    let total = 0
    for (const count of counts.values()) total += count
    if (total < 3) continue
    // Map keys are in first-occurrence order and Array#sort is stable.
    const order = [...counts.keys()].sort((a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0))
    if (order[0] === replace[0]) continue
    out[foe] = order
  }
  return out
}
