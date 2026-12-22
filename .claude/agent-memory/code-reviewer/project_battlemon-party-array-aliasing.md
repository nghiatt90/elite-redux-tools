---
name: battlemon-party-array-aliasing
description: battler.mon.moves/pp alias the party slot's arrays (toBattleMon), so "write both copies" tests on fresh sessions can't catch a one-copy write; one-mon parties hide switch handling
metadata:
  type: project
---

`toBattleMon` (driver/battleFormat.ts ~258) passes `moves`/`pp` by reference, and `cloneSession`'s single structuredClone keeps the aliasing. Only Transform (moveEffects.ts:7106, moves) and switch-out (turn.ts:2274, pp) unalias them. So on a fresh `createSession`+`beginTurn` position, "write only the party copy" is an equivalent mutant (measured on sbv2a 18fd0cb, 2026-12-15: all tests passed).

Also measured there: tests built with a one-mon player party (`playerOne`) have no SWITCH choices, so a "switches excluded" rule is untested; and a Disable-rewrite mutant survived because the remaining legal move outvalued the phantom.

Closed for movePlyValues in 9d69e13 (tests f/g/h; each fails on its mutant, re-measured 2026-12-15). A battler-only write is probably still an equivalent mutant there (reasoned, not run: one-ply valuation reads battler.mon).

**Why:** spec-level "both copies" / "exclude switches" requirements look tested but aren't.
**How to apply:** when a test claims to cover a both-copies write, check it unaliases (`b.mon.moves = [...b.mon.moves]`) first; when it claims switch exclusion, check the party has a live bench mon. Run the mutation, don't infer. See [[tests-must-fail-on-old-code]].
