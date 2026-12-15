"""End-to-end run solver driver: fixture -> leads -> sets -> roles -> pick.

    python3 -I tools/c-engine/solve_run.py --species S1,S2,S3,S4,S5,S6 --workdir DIR
        [--dist web/dist-solver] [--chunks 5] [--games 10] [--seed-offset 1000]
        [--procs 5] [--stages fixture,leads,sets,roles,pick] [--node node]

Each stage writes into DIR; a stage whose output file already exists is
skipped. Stages 2-4 split the input fixture's fights across chunks and run the
chunk CLIs in parallel, then merge the reported fights back into a deep copy of
the input fixture. Per-stage wall seconds are merged into DIR/timings.json and
DIR/summary.json is written after pick when DIR/pick-report.json exists.

All command execution goes through run(cmd, log_path), which returns a
Popen-like handle; tests replace it with a fake runner.
"""
import argparse
import copy
import json
import os
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
CB_PICK = os.path.join(HERE, "cbridge_pick.py")

STAGES = ("fixture", "leads", "sets", "roles", "pick")

OUTPUTS = {
    "fixture": "fixture.json",
    "leads": "fixture-leads.json",
    "sets": "fixture-sets.json",
    "roles": "fixture-roles.json",
    "pick": "fixture-picked.json",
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


def run(cmd, log_path):
    """Start cmd with stdout+stderr going to log_path; return a Popen-like handle."""
    os.makedirs(os.path.dirname(os.path.abspath(log_path)), exist_ok=True)
    log = open(log_path, "wb")
    proc = subprocess.Popen(cmd, stdout=log, stderr=subprocess.STDOUT)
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


def chunk_fights(n, chunks):
    """Split 0..n-1 into `chunks` round-robin lists: c, c+chunks, ... < n."""
    return [[i for i in range(n) if i % chunks == c] for c in range(chunks)]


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

    n = len(inp.get("fights", []))
    stage_dir = os.path.join(workdir, stage)
    os.makedirs(stage_dir, exist_ok=True)

    started = []
    for c, fight_list in enumerate(chunk_fights(n, args.chunks)):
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
    rc = _wait(run(cmd, log_path))
    if rc != 0:
        _fail_log(log_path)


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

    fights = []
    passes = 0
    for row in report:
        picked = row["picked"]
        scores = row.get("scores") or []
        match = next((s for s in scores if s.get("candidate") == picked), None)
        wins = match["wins"] if match is not None else 0
        clean = match["clean"] if match is not None else 0
        passed = clean >= 10 and wins >= 0.7 * clean
        fights.append({
            "fight": row["fight"],
            "trainer": row.get("trainer"),
            "kind": row.get("kind"),
            "wins": wins,
            "clean": clean,
            "pass": passed,
        })
        if passed:
            passes += 1

    summary = {
        "fights": fights,
        "passes": passes,
        "total": len(fights),
        "timings": timings,
    }
    _write_json(os.path.join(workdir, "summary.json"), summary)
    print("passes %d/%d" % (passes, len(fights)))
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
    ap.add_argument("--chunks", type=int, default=5)
    ap.add_argument("--games", type=int, default=10)
    ap.add_argument("--seed-offset", type=int, default=1000)
    ap.add_argument("--procs", type=int, default=5)
    ap.add_argument("--stages", default="fixture,leads,sets,roles,pick")
    ap.add_argument("--node", default="node")
    args = ap.parse_args(argv)
    if args.chunks < 1:
        ap.error("--chunks must be >= 1")
    return args


def main(argv=None):
    args = parse_args(argv)
    workdir = args.workdir
    os.makedirs(workdir, exist_ok=True)
    stages = parse_stages(args.stages)

    for stage in stages:
        out_path = os.path.join(workdir, OUTPUTS[stage])
        if os.path.exists(out_path):
            print("skip %s (exists)" % stage)
            if stage == "pick":
                _write_summary(workdir)
            continue

        t0 = time.monotonic()
        if stage == "fixture":
            _run_fixture(args, workdir)
        elif stage in CHUNKED:
            _run_chunked(stage, args, workdir)
        else:
            _run_pick(args, workdir)
        elapsed = round(time.monotonic() - t0, 3)
        _update_timings(workdir, stage, elapsed)
        print("%s %ss" % (stage, elapsed))
        if stage == "pick":
            _write_summary(workdir)
    return 0


if __name__ == "__main__":
    main()
