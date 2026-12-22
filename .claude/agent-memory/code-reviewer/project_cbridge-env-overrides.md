---
name: cbridge-env-overrides
description: Settled facts on CBRIDGE_LEAD / CBRIDGE_EXPECTIMAX (tra 3ddff2a, F5 1c0cab6) and the expectimax preserveSlot (trb 429d0b9); updated 2026-12-10.
metadata:
  type: project
---

- Lead override reaches the C party order: cbridge.py:189-191 rebuilds `ordered_team` from the start reply's `lead` and asserts the species order matches. `run_cell.sh` passes `""` on purpose to mean "fixture lead".
- Since F5 (1c0cab6) `CBRIDGE_EXPECTIMAX` is validated (unknown key, wrong type, slot outside 0-5 or outside the party all throw; server returns `{error}` and cbridge.py `ask()` raises, so it is loud). Negative preserveWeight/switchMargin still pass.
- F5 echoes `expectimax` in the start reply, but `~/er-c-engine/cbridge.py` (outside the repo) does NOT copy `start["expectimax"]` into its per-game record (`out` dict ~line 260), so C results still cannot be audited for config unless that line is added. The echo is also sent for `ga`/`role` configs, where expectimax is not played.
- preserveWeight: `preserveScore` treats undefined weight as off; `createHeuristicPlayerReplacement` defaults weight to 1, so `{preserveSlot:k}` with no weight = exclusion on, leaf off. `{slot:k, weight:0}` is now fully off. trialSolve always emits both keys (null/0 or k/1), so trial runs are safe.
- F9 (e2fd909, 2026-12-11): replacement default weight is now 0; numeric slot without weight and negative weight/margin throw; echo is null for ga/role. All createHeuristicPlayerReplacement callers checked: none relied on default 1 (trial always sends both keys).
- `~/er-c-engine/trial/mirror` is a copy built from a pinned COMMIT; check its COMMIT file against the commits under review before claiming a C check ran with them.
- trb removed the `if (!battler) return PARTY_SIZE` guard in createHeuristicPlayerReplacement (now throws); every chooseReplacement call site has a battler, so unreachable.

**Why:** these were the suspicions on the first two reviews; settled so they are not re-derived.
**How to apply:** when reviewing C checks, confirm the JSON fed to CBRIDGE_EXPECTIMAX is generated, carries both preserve keys, and that the mirror is rebuilt past the fix commits.
