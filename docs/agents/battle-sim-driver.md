# Battle-sim cycle driver

Battle-sim cycles run through an external driver, not one long session (a single
session's context fills within a few cycles). Read `.omc/team-pilot/README.md` before
queueing, unblocking or restarting.

## How a cycle runs

`.omc/team-pilot/drive.sh` runs one cycle at a time:

1. Takes the top To-Do task of the Vikunja project "Battle sim" (id 6).
2. `dispatch` hands the task description to a cheaper worker (agy or DeepSeek) in an
   isolated worktree.
3. `validate.sh` runs tsc, the full suite, the build and both sim audits and prints one
   PASS/FAIL line.
4. A fresh `claude -p` reviews the diff against the C.
5. The shell fast-forwards and pushes `battle-sim`.

## Writing a task description

Nothing researches a task after it is queued, so its description must be complete. A
worker's worktree holds the tracked files plus a copy of `pipeline/.upstream/` and nothing
from `.omc/`: task descriptions use repo-relative paths, workers never run
`git push/merge/reset/checkout/commit`, and run `npx tsc -b web` plus their own test file
only.

## Judging gaps and fixes

Audit counts are lower bounds (they only count notes the sim raises) and a name appearing
in the code is not proof of a port, so read the code and the C before claiming a gap or a
fix.

## While it runs

Keep the main checkout clean: any change outside `.omc/`, `.memsearch/` and `.claude/agent-memory/` stops the driver
(`.omc/team-pilot/drive.sh`, `guard`). That includes untracked files and a local commit not on
`origin/battle-sim`. Stage new files outside the repo (a session's `$CLAUDE_JOB_DIR/tmp`, or `~/er-c-engine/`),
run scratch tests in a `git worktree`, and land repo files through a driver task. Stop it with `touch .omc/team-pilot/STOP`.

`/team` remains for ad-hoc multi-agent work. `.claude/agents/plan-reviewer.md`,
`implementer.md` and `code-reviewer.md` are deprecated reference only.
