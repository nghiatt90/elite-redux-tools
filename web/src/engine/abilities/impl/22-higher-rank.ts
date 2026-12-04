// Batch T: Higher Rank, unblocked by threading move.priority through to
// OffensiveMultiplierContext. The sim now supplies the effective priority
// (scenario.effectivePriority) so ability bonuses like Perfectionist count.

import { MUL } from '../macros'
import type { AbilityImpl } from '../types'

export const HIGHER_RANK_ABILITIES: AbilityImpl[] = [
  {
    // GetMovePriority(battler, move, target) > 0 (abilities.cc:8246-8251). The
    // context's movePriority is the effective value in the simulator; the
    // standalone calculator leaves it at the declared priority.
    id: 'ABILITY_HIGHER_RANK',
    src: 'src/abilities.cc:8220',
    onOffensiveMultiplier: (ctx) => {
      if (ctx.movePriority > 0) MUL(ctx, 1.2)
    },
  },
]
