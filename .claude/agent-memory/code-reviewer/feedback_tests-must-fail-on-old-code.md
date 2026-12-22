---
name: tests-must-fail-on-old-code
description: Driver-written "fix" tests often pass on the pre-fix code (degenerate species, synthetic tables into a trivial comparator); check each would have failed before the change
metadata:
  type: feedback
---

For every test a fix commit adds, ask: would this have failed on the parent commit? In f1ccf8f (F2 set builder) two of three new tests would not: (3) used Wynaut (no damaging moves, so the old fallback also took recovery) and Starmie-Mega (gate fails both ways); (2) fed hand-made tables to `passesWeatherGate`, whose body never changed; the fix lived at the call site.

**Why:** autonomous driver merges with review off; tests passing is the only check, so a non-discriminating test hides an unverified fix.

**How to apply:** trace each new test against the old code path by hand (or run it at the parent when exports allow). A test of a fix must hit the line that changed. Workers often bundle several must-fail cases in one `it` (sbv2-U's (g)): the first failing assert masks the rest, so copy the cases into a scratch split file in the parent worktree and run each separately (vitest skips type checks, so new optional fields don't break the old-tree run). Related: [[derived-authority-is-not-authority]].

Spec-written escape clauses also hide mutants: sbv2b (6f3c0d7) test (a) allowed `kStar === 0 || meanLoss[kStar] < 0`, so flipping the loss sign passed (kStar moved to the most valuable slot, whose loss went negative); and `chosenCounts[0] === 0` alone let "hook fires before the policy with null choice" pass. Look for one-sided or disjunctive assertions and plant the sign flip / zero-fill mutant against them.
