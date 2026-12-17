import { levelCapForTrainer } from './fights'

/** The level cap a fixture fight runs at: its own `levelCap` when it carries a
 * finite one (deferred fights, which `levelCapForTrainer` refuses), else the
 * story cap from `levelCapForTrainer`. Throws when neither yields a cap. */
export function fightLevelCap(trainer: string, explicit: number | undefined): number {
  if (typeof explicit === 'number' && Number.isFinite(explicit)) return explicit
  const resolved = levelCapForTrainer(trainer)
  if (!resolved || !('cap' in resolved)) {
    throw new Error(`buildFightSetup: no level cap for ${trainer}`)
  }
  return resolved.cap
}
