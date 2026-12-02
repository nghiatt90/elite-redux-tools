// The BattleHistory writers behind the AI's move knowledge, ported word for
// word from src/battle_ai_util.c:482-499. `usedMoves` is the per-slot reveal
// mask SetBattlerData blanked until now; `moveHistory` is the ring buffer
// FindMoveUsedXTurnsAgo reads (battle_ai_util.c:2141). Move ids stay strings
// here with `null` for the C's MOVE_NONE (state.ts's BattleHistoryState doc).
import { AI_MOVE_HISTORY_COUNT, MAX_MON_MOVES } from '../constants'
import type { BattleState } from '../state'

/**
 * RecordLastUsedMoveBy, battle_ai_util.c:482-487:
 *
 *   u8* index = &BATTLE_HISTORY->moveHistoryIndex[battlerId];
 *   if (++(*index) >= AI_MOVE_HISTORY_COUNT) *index = 0;
 *   BATTLE_HISTORY->moveHistory[battlerId][*index] = move;
 *
 * The PRE-increment is the C's: the first recorded move lands in slot 1, then
 * 2, then wraps to 0 -- `moveHistoryIndex` is the slot of the newest entry,
 * not the next free one.
 */
export function recordLastUsedMoveBy(state: BattleState, battlerId: number, move: string | null): void {
  // The sim spells MOVE_NONE as null (state.ts); accept the literal name too and
  // store the null form, since BattleHistoryState's arrays are `string | null`.
  const recorded = move === 'MOVE_NONE' ? null : move
  const index = state.battleHistory.moveHistoryIndex[battlerId]
  if (index === undefined) return
  let next = index + 1
  if (next >= AI_MOVE_HISTORY_COUNT) next = 0
  state.battleHistory.moveHistoryIndex[battlerId] = next
  const row = state.battleHistory.moveHistory[battlerId]
  if (row) row[next] = recorded
}

/**
 * RecordKnownMove, battle_ai_util.c:489-499:
 *
 *   for (i = 0; i < MAX_MON_MOVES; i++) {
 *       if (BATTLE_HISTORY->usedMoves[battlerId][i] == move) break;
 *       if (BATTLE_HISTORY->usedMoves[battlerId][i] == MOVE_NONE) {
 *           BATTLE_HISTORY->usedMoves[battlerId][i] = move;
 *           break;
 *       }
 *   }
 *
 * A repeat is not added, a fifth distinct move is dropped (the loop just ends),
 * and a MOVE_NONE record writes nothing visible -- the empty-slot check is the
 * same comparison, so slot 0 breaks on the first pass. No special-case for
 * either; that is what the C does. `move` of MOVE_UNSET (the C's 0xFFFF) is
 * recorded like any other id, as written.
 */
export function recordKnownMove(state: BattleState, battlerId: number, move: string | null): void {
  // MOVE_NONE is null in the sim; the literal name is accepted and compared as
  // the empty slot too, so it writes nothing visible (the C's `== MOVE_NONE`).
  const recorded = move === 'MOVE_NONE' ? null : move
  const used = state.battleHistory.usedMoves[battlerId]
  if (!used) return
  for (let i = 0; i < MAX_MON_MOVES; i++) {
    if (used[i] === recorded) break
    if (used[i] === null) {
      used[i] = recorded
      break
    }
  }
}
