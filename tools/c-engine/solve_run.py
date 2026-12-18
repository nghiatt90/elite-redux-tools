"""End-to-end run solver driver: fixture -> leads -> sets -> roles -> pick -> playbook.

    python3 -I tools/c-engine/solve_run.py --species S1,S2,S3,S4,S5,S6 --workdir DIR
        [--dist web/dist-solver] [--chunks 5] [--games 10] [--seed-offset 1000]
        [--procs 5] [--stages fixture,leads,sets,roles,pick,playbook] [--node node]
        [--include-doubles] [--distill-train-games N] [--distill-train-seed-offset K]
        [--distill-dagger-rounds N]

Each stage writes into DIR; a stage whose output file already exists is
skipped. Stages 2-4 split the input fixture's fights across chunks and run the
chunk CLIs in parallel, then merge the reported fights back into a deep copy of
the input fixture. Per-stage wall seconds are merged into DIR/timings.json and
DIR/summary.json is written after pick and after playbook when
DIR/pick-report.json exists.

The playbook stage distils a decision tree from the picked fixture, plays it on
the C engine for every fight, and scores it into DIR/score-playbook.json.

All command execution goes through run(cmd, log_path, env=None), which returns a
Popen-like handle; tests replace it with a fake runner.
"""
import argparse
import copy
import json
import os
import shutil
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

import rom_check  # noqa: E402
from cbridge_pick import LEAGUE_TRAINERS, league_violations  # noqa: E402

CB_PICK = os.path.join(HERE, "cbridge_pick.py")
CB_BATCH = os.path.join(HERE, "cbridge_batch.py")
CB_SCORE = os.path.join(HERE, "cbridge_score.py")

STAGES = ("fixture", "leads", "sets", "roles", "pick", "playbook")

OUTPUTS = {
    "fixture": "fixture.json",
    "leads": "fixture-leads.json",
    "sets": "fixture-sets.json",
    "roles": "fixture-roles.json",
    "pick": "fixture-picked.json",
    "playbook": "score-playbook.json",
}

# stage -> (chunk CLI file name, input fixture name, output fixture name)
CHUNKED = {
    "leads": ("searchFixtureLeadsCli.mjs", "fixture.json", "fixture-leads.json"),
    "sets": ("searchFixtureSetsCli.mjs", "fixture-leads.json", "fixture-sets.json"),
    "roles": ("searchFixtureRolesCli.mjs", "fixture-sets.json", "fixture-roles.json"),
}


class _Process:
    """Popen-like handle that closes its log file when waited on."""

    def __init__(self, proc, log):
        self._proc = proc
        self._log = log

    def wait(self):
        try:
            return self._proc.wait()
        finally:
            self._log.close()


def run(cmd, log_path, env=None):
    """Start cmd with stdout+stderr going to log_path; return a Popen-like handle.

    When env is given it is merged over os.environ for the child only.
    """
    os.makedirs(os.path.dirname(os.path.abspath(log_path)), exist_ok=True)
    log = open(log_path, "wb")
    child_env = None
    if env is not None:
        child_env = dict(os.environ)
        child_env.update(env)
    proc = subprocess.Popen(cmd, stdout=log, stderr=subprocess.STDOUT, env=child_env)
    return _Process(proc, log)


def _wait(handle):
    """Return the exit code from a Popen-like handle or a plain rc int."""
    if isinstance(handle, int):
        return handle
    return handle.wait()


def _missing(path):
    print("missing %s: run npm --prefix web run solver:build" % path, file=sys.stderr)
    raise SystemExit(1)


def _check_cli(path):
    if not os.path.exists(path):
        _missing(path)


def _fail_log(log_path):
    print(log_path, file=sys.stderr)
    raise SystemExit(1)


# Stages whose subprocesses drive the C engine (cbridge_pick.py / cbridge_batch.py).
C_STAGES = ("pick", "playbook")


def _missing_harness_symbols():
    with open(rom_check.DEFAULT_PATCH) as f:
        patch_text = f.read()
    with open(rom_check.DEFAULT_SYMS) as f:
        syms = json.load(f)
    return rom_check.missing(patch_text, syms)


def _needs_new_rom(args):
    if getattr(args, "include_deferred", False):
        return True
    for name, value in vars(args).items():
        if ("chain" in name or "double" in name) and value:
            return True
    return False


def _check_rom(args):
    missing = _missing_harness_symbols()
    if not missing:
        return
    print(rom_check.stale_message(missing), file=sys.stderr)
    if not _needs_new_rom(args):
        return
    wait = getattr(args, "rom_wait", 0)
    if wait <= 0:
        raise SystemExit(2)
    for minute in range(1, wait + 1):
        time.sleep(60)
        if not _missing_harness_symbols():
            print("rom fresh after %d min" % minute)
            return
    raise SystemExit(2)


def chunk_fights(fights, chunks):
    """Split fight indices into `chunks` chunks, keeping league fights together.

    League fights (Elite Four + Champion) all go into chunk 0, which holds only
    league fights. Non-league fights are distributed round-robin over chunks
    1..chunks-1 in ascending fight index. With no league fights, all fights are
    round-robin over all `chunks` chunks. `chunks == 1` returns every fight in
    one chunk.
    """
    n = len(fights)
    if chunks == 1:
        return [list(range(n))]
    league = [i for i, fight in enumerate(fights)
              if fight.get("trainer") in LEAGUE_TRAINERS]
    if not league:
        return [[i for i in range(n) if i % chunks == c] for c in range(chunks)]
    buckets = [[] for _ in range(chunks)]
    buckets[0] = league
    non_league = [i for i, fight in enumerate(fights)
                  if fight.get("trainer") not in LEAGUE_TRAINERS]
    for pos, i in enumerate(non_league):
        buckets[1 + pos % (chunks - 1)].append(i)
    return buckets


def _write_json(path, obj):
    parent = os.path.dirname(os.path.abspath(path))
    if parent:
        os.makedirs(parent, exist_ok=True)
    with open(path, "w") as f:
        json.dump(obj, f, indent=2)


def _update_timings(workdir, stage, seconds):
    path = os.path.join(workdir, "timings.json")
    timings = {}
    if os.path.exists(path):
        with open(path) as f:
            timings = json.load(f)
    timings[stage] = seconds
    _write_json(path, timings)
    return timings


def _run_fixture(args, workdir):
    cli = os.path.join(args.dist, "runFixtureCli.mjs")
    _check_cli(cli)
    out_path = os.path.join(workdir, "fixture.json")
    log_path = os.path.join(workdir, "fixture.log")
    cmd = [args.node, cli, "--species", args.species, "--out", out_path]
    if args.include_deferred:
        cmd.append("--include-deferred")
    if args.include_doubles:
        cmd.append("--include-doubles")
    rc = _wait(run(cmd, log_path))
    if rc != 0:
        _fail_log(log_path)


def _run_chunked(stage, args, workdir):
    cli_name, in_name, out_name = CHUNKED[stage]
    cli = os.path.join(args.dist, cli_name)
    _check_cli(cli)

    in_path = os.path.join(workdir, in_name)
    with open(in_path) as f:
        inp = json.load(f)

    stage_dir = os.path.join(workdir, stage)
    os.makedirs(stage_dir, exist_ok=True)

    started = []
    for c, fight_list in enumerate(chunk_fights(inp.get("fights", []), args.chunks)):
        if not fight_list:
            continue
        fix_path = os.path.join(stage_dir, "fix_%d.json" % c)
        rep_path = os.path.join(stage_dir, "rep_%d.json" % c)
        log_path = os.path.join(stage_dir, "log_%d.txt" % c)
        cmd = [
            args.node,
            cli,
            "--fixture",
            in_path,
            "--out",
            fix_path,
            "--report",
            rep_path,
            "--games",
            str(args.games),
            "--fights",
            ",".join(str(i) for i in fight_list),
            "--seed-offset",
            str(args.seed_offset),
        ]
        handle = run(cmd, log_path)
        started.append((fix_path, rep_path, log_path, handle))

    failed_log = None
    for fix_path, rep_path, log_path, handle in started:
        rc = _wait(handle)
        if rc != 0 and failed_log is None:
            failed_log = log_path
    if failed_log is not None:
        _fail_log(failed_log)

    # searchFixtureLeadsCli.ts:131 writes result.fixture, and
    # searchFixtureLeads.ts:55,79-82 applies the chosen lead to that fixture, so
    # --out already holds the fixture with the chosen lead applied.
    out = copy.deepcopy(inp)
    for fix_path, rep_path, _, _ in started:
        with open(rep_path) as f:
            report = json.load(f)
        with open(fix_path) as f:
            fix = json.load(f)
        for row in report:
            i = int(row["fight"])
            out["fights"][i] = fix["fights"][i]

    out["source"] = (out.get("source") or "") + "+%s games=%d seed-offset=%d" % (
        stage, args.games, args.seed_offset)
    violations = league_violations(out)
    if violations:
        for violation in violations:
            print("league move lock violation in %s: %s" % (out_name, violation),
                  file=sys.stderr)
        _write_json(os.path.join(workdir, out_name + ".violating.json"), out)
        raise SystemExit(1)
    _write_json(os.path.join(workdir, out_name), out)


def _run_pick(args, workdir):
    log_path = os.path.join(workdir, "pick.log")
    cmd = [
        "python3",
        "-I",
        CB_PICK,
        "--fixtures",
        os.path.join(workdir, "fixture-leads.json"),
        os.path.join(workdir, "fixture-sets.json"),
        os.path.join(workdir, "fixture-roles.json"),
        "--out",
        os.path.join(workdir, "fixture-picked.json"),
        "--report",
        os.path.join(workdir, "pick-report.json"),
        "--workdir",
        os.path.join(workdir, "c-pick"),
        "--games",
        str(args.games),
        "--procs",
        str(args.procs),
    ]
    rc = _wait(run(cmd, log_path, env={"CBRIDGE_DIST": os.path.abspath(args.dist)}))
    if rc != 0:
        _fail_log(log_path)


def pin_dist(dist, workdir):
    """Copy `dist` to <workdir>/dist-solver once and return its absolute path.

    A resumed run keeps the existing copy so every stage of a run sees the same
    bundle even if the source dist is rebuilt mid-run.
    """
    target = os.path.abspath(os.path.join(workdir, "dist-solver"))
    if os.path.exists(target):
        print("pinned dist: %s (reused)" % target)
        return target
    shutil.copytree(dist, target, dirs_exist_ok=True)
    print("pinned dist: %s" % target)
    return target


def _run_playbook(args, workdir):
    cli = os.path.join(args.dist, "distillPlaybookCli.mjs")
    _check_cli(cli)

    fixture_path = os.path.join(workdir, "fixture-picked.json")
    playbook_path = os.path.join(workdir, "playbook.json")
    distill_log = os.path.join(workdir, "playbook-distill.log")
    cmd = [
        args.node,
        cli,
        "--fixture",
        fixture_path,
        "--out",
        playbook_path,
        "--md",
        os.path.join(workdir, "playbook.md"),
        "--games",
        str(args.games),
        "--seed-offset",
        str(args.seed_offset),
    ]
    if args.distill_train_games is not None:
        cmd.extend(["--train-games", str(args.distill_train_games)])
    if args.distill_train_seed_offset is not None:
        cmd.extend(["--train-seed-offset", str(args.distill_train_seed_offset)])
    if args.distill_dagger_rounds is not None:
        cmd.extend(["--dagger-rounds", str(args.distill_dagger_rounds)])
    rc = _wait(run(cmd, distill_log))
    if rc != 0:
        _fail_log(distill_log)

    with open(fixture_path) as f:
        fixture = json.load(f)
    c_dir = os.path.join(workdir, "c-playbook")
    env = {
        "CBRIDGE_FIXTURE": os.path.abspath(fixture_path),
        "CBRIDGE_PLAYBOOK": os.path.abspath(playbook_path),
        "CBRIDGE_OUT": os.path.abspath(c_dir),
        "CBRIDGE_DIST": os.path.abspath(args.dist),
    }
    for i in range(len(fixture.get("fights", []))):
        log_path = os.path.join(c_dir, "f%d.log" % i)
        cmd = [
            "python3",
            "-I",
            CB_BATCH,
            str(i),
            "playbook",
            str(args.games),
            "1",
            str(args.procs),
        ]
        rc = _wait(run(cmd, log_path, env=env))
        if rc != 0:
            print("playbook fight %d failed (exit %d): %s" % (i, rc, log_path))

    score_log = os.path.join(workdir, "playbook-score.log")
    cmd = [
        "python3",
        "-I",
        CB_SCORE,
        os.path.abspath(c_dir),
        "playbook",
        os.path.abspath(os.path.join(workdir, "score-playbook.json")),
        "--fixture",
        os.path.abspath(fixture_path),
    ]
    rc = _wait(run(cmd, score_log))
    if rc != 0:
        _fail_log(score_log)


def _write_summary(workdir):
    report_path = os.path.join(workdir, "pick-report.json")
    if not os.path.exists(report_path):
        return None
    with open(report_path) as f:
        report = json.load(f)
    timings_path = os.path.join(workdir, "timings.json")
    timings = {}
    if os.path.exists(timings_path):
        with open(timings_path) as f:
            timings = json.load(f)

    playbook_path = os.path.join(workdir, "score-playbook.json")
    playbook = None
    if os.path.exists(playbook_path):
        with open(playbook_path) as f:
            playbook = json.load(f)
    playbook_by_fight = {}
    playbook_passes = 0
    playbook_total = 0
    if playbook is not None:
        for row in playbook.get("fights", []):
            playbook_by_fight[int(row["fight"])] = row
            if row.get("pass") is True:
                playbook_passes += 1
        playbook_total = playbook.get("total", len(playbook_by_fight))

    fights = []
    passes = 0
    for row in report:
        picked = row["picked"]
        scores = row.get("scores") or []
        match = next((s for s in scores if s.get("candidate") == picked), None)
        wins = match["wins"] if match is not None else 0
        clean = match["clean"] if match is not None else 0
        passed = clean >= 10 and wins >= 0.7 * clean
        fight = {
            "fight": row["fight"],
            "trainer": row.get("trainer"),
            "kind": row.get("kind"),
            "wins": wins,
            "clean": clean,
            "pass": passed,
        }
        if playbook is not None:
            pb_row = playbook_by_fight.get(int(row["fight"]), {})
            fight["playbook_wins"] = pb_row.get("wins", 0)
            fight["playbook_clean"] = pb_row.get("clean", 0)
        fights.append(fight)
        if passed:
            passes += 1

    summary = {
        "fights": fights,
        "passes": passes,
        "total": len(fights),
        "timings": timings,
    }
    if playbook is not None:
        summary["playbook_passes"] = playbook_passes
    _write_json(os.path.join(workdir, "summary.json"), summary)
    print("passes %d/%d" % (passes, len(fights)))
    if playbook is not None:
        print("playbook passes %d/%d" % (playbook_passes, playbook_total))
    return summary


def parse_stages(raw):
    wanted = set()
    for part in raw.split(","):
        name = part.strip()
        if not name:
            continue
        if name not in STAGES:
            print("unknown stage: %s (choose from %s)" % (name, ",".join(STAGES)), file=sys.stderr)
            raise SystemExit(2)
        wanted.add(name)
    return [stage for stage in STAGES if stage in wanted]


def parse_args(argv=None):
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--species", required=True, help="comma-separated 6 species")
    ap.add_argument("--workdir", required=True)
    ap.add_argument("--dist", default="web/dist-solver")
    ap.add_argument("--pin-dist", action=argparse.BooleanOptionalAction, default=True,
                    help="copy --dist to <workdir>/dist-solver and point C stages at it")
    ap.add_argument("--chunks", type=int, default=5)
    ap.add_argument("--games", type=int, default=10)
    ap.add_argument("--seed-offset", type=int, default=1000)
    ap.add_argument("--procs", type=int, default=5)
    ap.add_argument("--stages", default="fixture,leads,sets,roles,pick,playbook")
    ap.add_argument("--node", default="node")
    ap.add_argument("--include-deferred", action="store_true",
                    help="forward --include-deferred to runFixtureCli")
    ap.add_argument("--include-doubles", action="store_true",
                    help="forward --include-doubles to runFixtureCli")
    ap.add_argument("--rom-wait", type=int, default=0,
                    help="minutes to wait for a ROM rebuild at the C stage")
    ap.add_argument("--distill-train-games", type=int, default=None,
                    help="forward --train-games to distillPlaybookCli")
    ap.add_argument("--distill-train-seed-offset", type=int, default=None,
                    help="forward --train-seed-offset to distillPlaybookCli")
    ap.add_argument("--distill-dagger-rounds", type=int, default=None,
                    help="forward --dagger-rounds to distillPlaybookCli")
    args = ap.parse_args(argv)
    if args.chunks < 1:
        ap.error("--chunks must be >= 1")
    if args.distill_dagger_rounds is not None and args.distill_dagger_rounds < 0:
        ap.error("--distill-dagger-rounds must be >= 0")
    return args


def main(argv=None):
    args = parse_args(argv)
    workdir = args.workdir
    os.makedirs(workdir, exist_ok=True)
    if args.pin_dist:
        args.dist = pin_dist(args.dist, workdir)
    stages = parse_stages(args.stages)
    rom_checked = False

    for stage in stages:
        out_path = os.path.join(workdir, OUTPUTS[stage])
        if os.path.exists(out_path):
            print("skip %s (exists)" % stage)
            if stage in ("pick", "playbook"):
                _write_summary(workdir)
            continue

        if stage in C_STAGES and not rom_checked:
            _check_rom(args)
            rom_checked = True

        t0 = time.monotonic()
        if stage == "fixture":
            _run_fixture(args, workdir)
        elif stage in CHUNKED:
            _run_chunked(stage, args, workdir)
        elif stage == "pick":
            _run_pick(args, workdir)
        else:
            _run_playbook(args, workdir)
        elapsed = round(time.monotonic() - t0, 3)
        _update_timings(workdir, stage, elapsed)
        print("%s %ss" % (stage, elapsed))
        if stage in ("pick", "playbook"):
            _write_summary(workdir)
    return 0


if __name__ == "__main__":
    main()
