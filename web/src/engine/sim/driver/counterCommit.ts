/** The mon the `counter` purpose switched in, committed to the foe party slot
 * it was brought in against. MODEL CHOICE (owner, 2026-12-17): the mon the
 * counter purpose brought in for a foe has committed to that foe, so the
 * sacrifice purpose may not switch it straight back out while the same two
 * battlers face each other. */
export interface CounterCommit {
  ourSlot: number
  theirSlot: number
}

/** Whether a recorded counter commit still holds for the current pair of active
 * party slots: the counter's switch-in is active against the same foe. */
export function counterCommitHolds(
  commit: CounterCommit | null,
  ourSlot: number,
  theirSlot: number,
): boolean {
  return commit !== null && commit.ourSlot === ourSlot && commit.theirSlot === theirSlot
}
