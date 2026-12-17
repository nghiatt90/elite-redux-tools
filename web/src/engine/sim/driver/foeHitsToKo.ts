// How many hits the foe's best minimum roll takes to KO our battler 0, for the
// set builder's table score (setFightScoring.ts oneFoeTableScore). Kept in its
// own file to hold setFightScoring.ts within its line budget.

export interface FoeHitsToKoOptions {
  /** ITEM_FOCUS_SASH or ABILITY_STURDY at full HP (setFightScoring.ts:348-353). */
  sashOrSturdyAtFull: boolean
  /** d is a multi-hit move's summed minimum roll (aiCalcDamage.ts:645-647). */
  multiHit: boolean
  /** Our battler holds ITEM_SITRUS_BERRY. */
  sitrus: boolean
  /** Our battler has ABILITY_RIPEN. */
  ripen: boolean
  /** Our battler holds ITEM_LEFTOVERS. */
  leftovers: boolean
}

/**
 * Simulates repeated hits of `d` against a battler at `hp` / `maxHp`, capped at
 * 4 hits (returns 4 when the battler survives 4 hits or `d <= 0`).
 *
 * Focus Sash / Sturdy at full HP leaves 1 HP on the first hit instead of a KO,
 * but only for a single-hit move: a multi-hit move's summed roll breaks the
 * Sash and KOs through it (setFightScoring.ts:351-353).
 *
 * Sitrus Berry, battle_util.c:5146-5155 (HasEnoughHpToEatBerry hpFraction 2:
 * hp <= maxHP / 2) and :5311-5322 (ItemHealHp: maxHP * param / 100, param 25;
 * Ripen doubles the heal): consumed once, after the first hit that leaves
 * 0 < hp <= floor(maxHp / 2).
 *
 * Leftovers, battle_util.c:5706-5714: maxHP / 16, minimum 1, after every hit
 * that leaves hp > 0, capped at maxHp.
 */
export function foeHitsToKo(
  d: number,
  hp: number,
  maxHp: number,
  opts: FoeHitsToKoOptions,
): number {
  if (d <= 0) return 4
  let cur = hp
  let sitrusLeft = opts.sitrus
  const leftoverHeal = Math.max(1, Math.floor(maxHp / 16))
  for (let hits = 1; hits <= 4; hits++) {
    cur -= d
    if (cur <= 0) {
      if (hits === 1 && opts.sashOrSturdyAtFull && !opts.multiHit) cur = 1
      else return hits
    }
    if (sitrusLeft && cur > 0 && cur <= Math.floor(maxHp / 2)) {
      const heal = Math.floor((maxHp * 25) / 100) * (opts.ripen ? 2 : 1)
      cur = Math.min(maxHp, cur + heal)
      sitrusLeft = false
    }
    if (opts.leftovers && cur > 0) {
      cur = Math.min(maxHp, cur + leftoverHeal)
    }
  }
  return 4
}
