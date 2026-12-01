"""b1_sweep.py -- full C-vs-TS state diff sweep and whole-battle comparison.

Vikunja 510 / B1. Hosts the per-turn distributional diff over every captured
between-turns state, its N=200 confirmation pass, and the whole-battle random
policy comparison. All output goes under $ER_C_ENGINE_HOME/diff/b1/ (never the
repo); only this script and the doc are tracked.

Commands
  stability            C-vs-C reseed check on three mid-battle states from
                       different fights (two seed bases, N=100 each). Exits
                       non-zero if a compare SUMMARY diverges or a state's C
                       runs do not vary across seeds.
  sweep [--ts-only] [--force] [--start N --count M]
                       Per-turn diff over every state in
                       diff/states/manifest.json plus f0_t1..f5_t1. Per state:
                       C N=100 x 4 slots (diffturn_c.py) -> convert
                       (diffturn.test.ts CIN) -> TS N=100 x 4 slots -> compare
                       (diffturn_compare.py). Slots the TS run marks
                       legal:false are removed from both sides before the
                       compare. Resumable: a state whose compare.txt exists is
                       skipped (use --force to rerun). --ts-only reuses the raw
                       and converted C files and reruns only the TS side and the
                       compare. --start/--count select a slice so a long sweep
                       can be run in foreground chunks; results merge into
                       sweep_summary.json.
  confirm [--ts-only] [--start N --count M]
                       For every state whose sweep compare has a DIVERGE line,
                       rerun C and TS at N=200 with fresh seed bases; a
                       divergence is confirmed only if the same (slot, feature)
                       is flagged again. Also resumable through each state's
                       confirm/compare.txt.
  battle [--force] [--fights 0,1,...]
                       Whole-battle comparison per fight 0..5: the speed
                       bench's random-move policy on both engines (C N=100,
                       TS N=200). Records outcome, turns and foe mons
                       remaining per battle; prints win rate + Wilson 95%,
                       cap rate, turns mean/median, a KS test on turns and
                       mean foe mons remaining per fight.
  all [--ts-only]      stability -> sweep -> confirm -> battle.

Seed bases are a different 10k-wide range per state and per pass, so a confirm
run never shares a seed with the sweep.
"""
import json
import math
import os
import re
import shutil
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
ER_HOME = os.environ.get("ER_C_ENGINE_HOME", os.path.expanduser("~/er-c-engine"))
STATES = os.path.join(ER_HOME, "diff", "states")
B1 = os.path.join(ER_HOME, "diff", "b1")
PY = sys.executable
NPROC = 4
TS_ROOT = os.path.join(REPO, "tools", "c-engine", "ts")
VITEST_CFG = os.path.join(TS_ROOT, "vitest.config.mjs")
NPM = shutil.which("npm") or "npm"
LEVEL = "80"

sys.path.insert(0, HERE)
import diffturn_compare as DC  # noqa: E402  (load/features/ks_2samp/diverge rule)


# ---------------------------------------------------------------- subprocess
def _c_env(slots):
    env = dict(os.environ)
    lib = os.path.join(ER_HOME, "lib")
    env["LD_LIBRARY_PATH"] = lib + ((":" + env["LD_LIBRARY_PATH"]) if env.get("LD_LIBRARY_PATH") else "")
    env["ER_LEVEL"] = LEVEL
    env["SLOTS"] = ",".join(str(s) for s in slots)
    return env


def _ts_env(**kw):
    env = dict(os.environ)
    env["REPO_ROOT"] = REPO
    env["ER_C_ENGINE_HOME"] = ER_HOME
    for k, v in kw.items():
        env[k] = str(v)
    return env


def _run(cmd, env, timeout=7200):
    t0 = time.time()
    try:
        p = subprocess.run(cmd, env=env, cwd=REPO, capture_output=True, text=True, timeout=timeout)
        return p.returncode, p.stdout, p.stderr, time.time() - t0
    except subprocess.TimeoutExpired as ex:
        return 124, (ex.stdout or ""), "timeout after %ss" % timeout, time.time() - t0


def run_c(state, n, seedbase, slots, out):
    os.makedirs(os.path.dirname(out), exist_ok=True)
    cmd = [PY, "-I", os.path.join(HERE, "diffturn_c.py"), os.path.join(STATES, state),
           str(n), str(seedbase), str(NPROC), out]
    return _run(cmd, _c_env(slots))


def run_convert(state, cin, cout):
    cmd = [NPM, "--prefix", os.path.join(REPO, "web"), "exec", "--", "vitest", "run",
           "--config", VITEST_CFG, "--root", TS_ROOT, "diffturn"]
    return _run(cmd, _ts_env(SNAP=state, CIN=cin, COUT=cout))


def run_ts(state, n, seedbase, slots, out):
    os.makedirs(os.path.dirname(out), exist_ok=True)
    cmd = [NPM, "--prefix", os.path.join(REPO, "web"), "exec", "--", "vitest", "run",
           "--config", VITEST_CFG, "--root", TS_ROOT, "diffturn"]
    return _run(cmd, _ts_env(SNAP=state, N=n, SEEDBASE=seedbase,
                             SLOTS=",".join(str(s) for s in slots), OUT=out))


def run_compare(a, b, out):
    os.makedirs(os.path.dirname(out), exist_ok=True)
    rc, so, se, dt = _run([PY, "-I", os.path.join(HERE, "diffturn_compare.py"), a, b], dict(os.environ))
    with open(out, "w") as f:
        f.write(so)
        if se.strip():
            f.write("\n# stderr:\n" + se)
    return rc, so, se, dt


def run_speed_ts(fight, n, seedbase, out):
    os.makedirs(os.path.dirname(out), exist_ok=True)
    cmd = [NPM, "--prefix", os.path.join(REPO, "web"), "exec", "--", "vitest", "run",
           "--config", VITEST_CFG, "--root", TS_ROOT, "speed"]
    return _run(cmd, _ts_env(FIGHT=fight, N=n, NDEC=0, K=4, SEEDBASE=seedbase, MAXTURNS=100, OUT=out))


# ---------------------------------------------------------------- jsonl helpers
def _lines(path):
    with open(path) as f:
        for line in f:
            line = line.strip()
            if line:
                yield json.loads(line)


def legal_slots(path):
    """Slots whose every TS run in `path` has legal != false. diffturn.test.ts
    writes `legal` on TS run lines only; a slot is either legal for every run
    (the initial snapshot fixes which move sits in it) or for none."""
    seen, illegal = set(), set()
    for rec in _lines(path):
        if rec.get("kind") == "run":
            seen.add(rec["slot"])
            if rec.get("legal") is False:
                illegal.add(rec["slot"])
    return sorted(seen - illegal), sorted(illegal)


def filter_slots(src, dst, slots):
    keep = set(slots)
    n = 0
    with open(dst, "w") as out:
        with open(src) as f:
            for line in f:
                if not line.strip():
                    continue
                rec = json.loads(line)
                if rec.get("kind") == "pre":
                    out.write(line if line.endswith("\n") else line + "\n")
                elif rec.get("kind") == "run" and rec.get("slot") in keep:
                    out.write(line if line.endswith("\n") else line + "\n")
                    n += 1
    return n


def diverge_set(compare_text):
    """Parse the DIVERGE lines of a diffturn_compare output into
    {(slot, feature): {slot, feature, c, ts, note, z, ks_p}}."""
    out = {}
    for line in compare_text.splitlines():
        if not line.startswith("DIVERGE "):
            continue
        # diffturn_compare prints "feature=%-18s C:"; the feature field is padded,
        # so a 18-char name (playerSpeciesAfter) leaves only the literal single
        # space before C:. Match the whole line instead of splitting on two spaces.
        # The trailing note can itself contain parentheses (status labels such as
        # TOXIC_POISON|TOXIC_TURN(2) appear in z-worst=...), so the note group is
        # the greedy tail between the last "  (" and the final ")".
        m = re.match(r"DIVERGE\s+slot=(\d+)\s+feature=(\S+)\s+C:(\{.*\})\s+TS:(\{.*\})\s+\((.*)\)\s*$", line)
        if not m:
            continue
        slot, feature = int(m.group(1)), m.group(2)
        note = m.group(5)
        try:
            cval = json.loads(m.group(3))
            tsval = json.loads(m.group(4))
        except Exception:
            cval, tsval = m.group(3), m.group(4)
        z = ks_p = None
        mz = re.search(r"z-worst=\S+\s+([+-][\d.]+)", note)
        if mz:
            z = float(mz.group(1))
        mk = re.search(r"KS p=([\d.eE+-]+)", note)
        if mk:
            ks_p = float(mk.group(1))
        out[(slot, feature)] = dict(slot=slot, feature=feature, c=cval, ts=tsval, note=note, z=z, ks_p=ks_p)
    return out


def summary_counts(compare_text):
    m = re.search(r"SUMMARY\s+features=(\d+)\s+pass=(\d+)\s+diverge=(\d+)", compare_text)
    if not m:
        return dict(features=0, passed=0, diverged=0)
    return dict(features=int(m.group(1)), passed=int(m.group(2)), diverged=int(m.group(3)))


# ---------------------------------------------------------------- state set
def load_states():
    """Every manifest entry plus f0_t1..f5_t1, keyed by base name, sorted by
    (fight, turn, tag, base) so the seed range a state gets is stable."""
    manifest = json.load(open(os.path.join(STATES, "manifest.json")))
    states = {s["base"]: dict(s) for s in manifest["states"]}
    for fi in range(6):
        base = "f%d_t1" % fi
        if base in states:
            continue
        d = json.load(open(os.path.join(STATES, base + ".json")))
        states[base] = dict(base=base, file=base + ".json", fight=fi,
                            seed=(d.get("meta") or {}).get("seed"), turn=1, slots=[],
                            tag="turn1", origin="turn1", mechanics=[], detail={})
    return sorted(states.values(), key=lambda s: (s["fight"], s["turn"], s["tag"], s["base"]))


def seed_bases(idx):
    return dict(sweep_c=1_000_000 + idx * 10_000, sweep_ts=2_000_000 + idx * 10_000,
                confirm_c=3_000_000 + idx * 10_000, confirm_ts=4_000_000 + idx * 10_000)


def state_dir(base):
    d = os.path.join(B1, "states", base)
    os.makedirs(d, exist_ok=True)
    return d


def _write_log(d, name, rc, so, se, dt):
    with open(os.path.join(d, name), "w") as f:
        f.write("rc=%d wall=%.1fs\n" % (rc, dt))
        f.write(so or "")
        if se:
            f.write("\n[stderr]\n" + se)


def _raw_errors(path):
    """Count raw C lines that did not produce a snapshot (harness error)."""
    if not os.path.exists(path):
        return 0, []
    bad = 0
    details = []
    for rec in _lines(path):
        if not rec.get("snapshot"):
            bad += 1
            if len(details) < 5:
                details.append(str(rec.get("stop")))
    return bad, details


# ---------------------------------------------------------------- sweep
def sweep_state(st, idx, ts_only=False, legal_only=False, force=False):
    """Run (or resume) the N=100 sweep for one state. Returns a dict with the
    compare text and the per-state bookkeeping."""
    base = st["base"]
    d = state_dir(base)
    raw = os.path.join(d, "c.raw.jsonl")
    cjson = os.path.join(d, "c.jsonl")
    tsjson = os.path.join(d, "ts.jsonl")
    cmp_txt = os.path.join(d, "compare.txt")
    rec = dict(base=base, fight=st["fight"], turn=st["turn"], tag=st["tag"],
               mechanics=st.get("mechanics") or [], errors=[], resume=False,
               legal=[], illegal=[], c_runs=0, ts_runs=0)
    seeds = seed_bases(idx)
    suffix = "_tsonly" if ts_only else ""

    if os.path.exists(cmp_txt) and not force and not ts_only:
        rec["resume"] = True
        slots_path = os.path.join(d, "slots.json")
        if os.path.exists(slots_path):
            sl = json.load(open(slots_path))
            rec["legal"], rec["illegal"] = sl.get("legal", []), sl.get("illegal", [])
        raw_bad, raw_details = _raw_errors(raw)
        if raw_bad:
            rec["errors"].append("C raw has %d snapshotless lines %s" % (raw_bad, raw_details))
        return rec

    # C side (skipped in --ts-only mode; reuse the raw + converted files).
    if not ts_only:
        if legal_only:
            # The TS legality set fixes which slots are worth running on the C
            # side too, so run TS first (cheap) and restrict C to legal slots.
            rc, so, se, dt = run_ts(base, 100, seeds["sweep_ts"], [0, 1, 2, 3], tsjson)
            _write_log(d, "ts.log", rc, so, se, dt)
            if rc != 0:
                rec["errors"].append("TS sweep failed rc=%d (before C legal-only)" % rc)
                return rec
            legal, illegal = legal_slots(tsjson)
            slots = legal or [0, 1, 2, 3]
        else:
            slots = [0, 1, 2, 3]
        rc, so, se, dt = run_c(base, 100, seeds["sweep_c"], slots, raw)
        _write_log(d, "c.log", rc, so, se, dt)
        if rc != 0:
            rec["errors"].append("C sweep failed rc=%d: %s" % (rc, (se or so).strip().splitlines()[-1:] or ""))
            return rec
        rc, so, se, dt = run_convert(base, raw, cjson)
        _write_log(d, "convert.log", rc, so, se, dt)
        if rc != 0 or not os.path.exists(cjson):
            rec["errors"].append("convert failed rc=%d: %s" % (rc, (se or so).strip().splitlines()[-1:] or ""))
            return rec
    else:
        if not os.path.exists(cjson):
            if not os.path.exists(raw):
                rec["errors"].append("--ts-only: no c.raw.jsonl or c.jsonl to reuse")
                return rec
            rc, so, se, dt = run_convert(base, raw, cjson)
            _write_log(d, "convert.log", rc, so, se, dt)
            if rc != 0 or not os.path.exists(cjson):
                rec["errors"].append("--ts-only convert failed rc=%d" % rc)
                return rec

    # TS side. In the legal-only path it already ran above and this reuses it.
    if not (legal_only and not ts_only and os.path.exists(tsjson)):
        rc, so, se, dt = run_ts(base, 100, seeds["sweep_ts"], [0, 1, 2, 3], tsjson)
        _write_log(d, "ts.log", rc, so, se, dt)
        if rc != 0 or not os.path.exists(tsjson):
            rec["errors"].append("TS sweep failed rc=%d: %s" % (rc, (se or so).strip().splitlines()[-1:] or ""))
            return rec

    legal, illegal = legal_slots(tsjson)
    rec["legal"], rec["illegal"] = legal, illegal
    json.dump(dict(state=base, legal=legal, illegal=illegal,
                   c_slots=(slots if not ts_only else None), ts_only=ts_only),
              open(os.path.join(d, "slots.json"), "w"), indent=1)

    fc = filter_slots(cjson, os.path.join(d, "cmp_c.jsonl"), legal)
    ft = filter_slots(tsjson, os.path.join(d, "cmp_ts.jsonl"), legal)
    rec["c_runs"], rec["ts_runs"] = fc, ft
    if fc == 0 or ft == 0:
        rec["errors"].append("no comparable runs after legality filter (c=%d ts=%d)" % (fc, ft))
    rc, so, se, dt = run_compare(os.path.join(d, "cmp_c.jsonl"), os.path.join(d, "cmp_ts.jsonl"), cmp_txt)
    _write_log(d, "compare.log", rc, so, se, dt)
    raw_bad, raw_details = _raw_errors(raw)
    if raw_bad:
        rec["errors"].append("C raw has %d snapshotless lines %s" % (raw_bad, raw_details))
    return rec


def confirm_state(st, idx, ts_only=False):
    """For a state whose sweep flagged DIVERGE lines, rerun C and TS at N=200
    with fresh seed bases and keep only the (slot, feature) pairs flagged by
    both runs."""
    base = st["base"]
    d = os.path.join(B1, "states", base)
    sweep_txt = open(os.path.join(d, "compare.txt")).read()
    flagged = diverge_set(sweep_txt)
    out = dict(base=base, flagged=len(flagged), confirmed=0, rows=[], confirm_rows={},
               unconfirmed=[], errors=[])
    if not flagged:
        return out
    cd = os.path.join(d, "confirm")
    os.makedirs(cd, exist_ok=True)
    seeds = seed_bases(idx)
    raw = os.path.join(cd, "c.raw.jsonl")
    cjson = os.path.join(cd, "c.jsonl")
    tsjson = os.path.join(cd, "ts.jsonl")
    cmp_txt = os.path.join(cd, "compare.txt")

    if os.path.exists(cmp_txt) and not ts_only:
        conf_txt = open(cmp_txt).read()
    else:
        # C side (reused in --ts-only mode). Restrict to the slots the sweep
        # compare actually tested; illegal slots are excluded either way.
        sl = {}
        sl_path = os.path.join(d, "slots.json")
        if os.path.exists(sl_path):
            sl = json.load(open(sl_path))
        slots = sl.get("legal") or [0, 1, 2, 3]
        if not ts_only:
            rc, so, se, dt = run_c(base, 200, seeds["confirm_c"], slots, raw)
            _write_log(cd, "c.log", rc, so, se, dt)
            if rc != 0:
                out["errors"].append("C confirm failed rc=%d" % rc)
                return out
            rc, so, se, dt = run_convert(base, raw, cjson)
            _write_log(cd, "convert.log", rc, so, se, dt)
            if rc != 0 or not os.path.exists(cjson):
                out["errors"].append("confirm convert failed rc=%d" % rc)
                return out
        elif not os.path.exists(cjson):
            if not os.path.exists(raw):
                out["errors"].append("--ts-only: no confirm C files to reuse")
                return out
            rc, so, se, dt = run_convert(base, raw, cjson)
            _write_log(cd, "convert.log", rc, so, se, dt)
            if rc != 0:
                out["errors"].append("--ts-only confirm convert failed rc=%d" % rc)
                return out

        rc, so, se, dt = run_ts(base, 200, seeds["confirm_ts"], [0, 1, 2, 3], tsjson)
        _write_log(cd, "ts.log", rc, so, se, dt)
        if rc != 0 or not os.path.exists(tsjson):
            out["errors"].append("TS confirm failed rc=%d" % rc)
            return out
        legal, _ = legal_slots(tsjson)
        filter_slots(cjson, os.path.join(cd, "cmp_c.jsonl"), legal)
        filter_slots(tsjson, os.path.join(cd, "cmp_ts.jsonl"), legal)
        rc, so, se, dt = run_compare(os.path.join(cd, "cmp_c.jsonl"), os.path.join(cd, "cmp_ts.jsonl"), cmp_txt)
        _write_log(cd, "compare.log", rc, so, se, dt)
        conf_txt = so

    conf = diverge_set(conf_txt)
    confirmed = {k: v for k, v in conf.items() if k in flagged}
    out["confirmed"] = len(confirmed)
    out["confirm_rows"] = list(confirmed.values())
    out["unconfirmed"] = [dict(slot=k[0], feature=k[1], sweep=flagged[k]) for k in sorted(flagged)
                          if k not in confirmed]
    # Keep the sweep view alongside the confirming one for the doc.
    for k, v in confirmed.items():
        v = dict(v)
        v["sweep"] = flagged[k]
        out["rows"].append(v)
    json.dump(dict(base=base, flagged=len(flagged), confirmed=len(confirmed),
                   rows=out["rows"], unconfirmed=out["unconfirmed"],
                   errors=out["errors"]),
              open(os.path.join(cd, "summary.json"), "w"), indent=1)
    return out


def _slice(states, argv):
    start, count = 0, len(states)
    for i, a in enumerate(argv):
        if a == "--start" and i + 1 < len(argv):
            start = int(argv[i + 1])
        if a == "--count" and i + 1 < len(argv):
            count = int(argv[i + 1])
    return start, count


def _summary_path():
    return os.path.join(B1, "sweep_summary.json")


def _load_summary():
    data = {}
    if os.path.exists(_summary_path()):
        try:
            old = json.load(open(_summary_path()))
            if isinstance(old, dict):
                data = old
            elif isinstance(old, list):
                data = {r["base"]: r for r in old}
        except Exception:
            data = {}
    return data


def _save_summary(data):
    json.dump(data, open(_summary_path(), "w"), indent=1)


def cmd_sweep(argv):
    ts_only = "--ts-only" in argv
    force = "--force" in argv
    states = load_states()
    start, count = _slice(states, argv)

    # Time probe, first pass only: measure C throughput on one state and print
    # the expected total for every state still needing work.
    need = [i for i, s in enumerate(states)
            if not (os.path.exists(os.path.join(B1, "states", s["base"], "compare.txt"))
                    and not force and not ts_only)]
    legal_only = False
    if need and not ts_only and start == 0:
        probe_state = states[need[0]]["base"]
        probe = os.path.join(B1, "probe_c.jsonl")
        # N=25 per slot (100 runs) amortises the process-pool startup; at N=10
        # the fixed startup dominated and inflated the estimate ~6x.
        rc, so, se, dt = run_c(probe_state, 25, 777_777, [0, 1, 2, 3], probe)
        if rc == 0 and dt > 0:
            tput = 100.0 / dt
            sweep_runs = len(need) * 400
            est = sweep_runs / tput
            # Rough confirm allowance: every state flags and confirms at N=200
            # (800 runs), the worst case.
            est_confirm = len(need) * 800 / tput
            print("PROBE  %s: 100 C runs in %.1fs (%.2f runs/s, 4 procs) -> "
                  "sweep ~%.1f min, worst-case confirm ~%.1f min, total ~%.1f h"
                  % (probe_state, dt, tput, est / 60, est_confirm / 60, (est + est_confirm) / 3600), flush=True)
            if est + est_confirm > 4 * 3600:
                legal_only = True
                print("PROBE  estimate exceeds 4 h -> running only slots legal on both sides", flush=True)
        else:
            print("PROBE  failed rc=%d: %s" % (rc, (se or so).strip()[-300:]), flush=True)

    results = []
    for i in range(start, min(start + count, len(states))):
        st = states[i]
        t0 = time.time()
        rec = sweep_state(st, i, ts_only=ts_only, legal_only=legal_only, force=force)
        rec["wall_s"] = round(time.time() - t0, 1)
        data = _load_summary()
        prev = data.get(rec["base"], {})
        prev.update(rec)
        data[rec["base"]] = prev
        _save_summary(data)
        results.append(prev)
        print("STATE %-24s f%d t%-2d legal=%s%s %s (%.1fs)"
              % (st["base"], st["fight"], st["turn"], rec["legal"],
                 (" illegal=" + str(rec["illegal"])) if rec["illegal"] else "",
                 ("ERRORS:" + ";".join(rec["errors"])) if rec["errors"] else "", rec["wall_s"]), flush=True)
    print("SWEEP CHUNK states %d..%d of %d" % (start, min(start + count, len(states)) - 1, len(states)), flush=True)
    return 0


def cmd_confirm(argv):
    ts_only = "--ts-only" in argv
    states = load_states()
    start, count = _slice(states, argv)
    ran = 0
    for i in range(start, min(start + count, len(states))):
        st = states[i]
        cmp_txt = os.path.join(B1, "states", st["base"], "compare.txt")
        if not os.path.exists(cmp_txt):
            continue
        t0 = time.time()
        conf = confirm_state(st, i, ts_only=ts_only)
        data = _load_summary()
        rec = data.get(st["base"], dict(base=st["base"], fight=st["fight"], turn=st["turn"], tag=st["tag"]))
        rec.update(sweep_flagged=conf["flagged"], confirmed=conf["confirmed"],
                   confirmed_rows=conf["rows"], unconfirmed=conf["unconfirmed"])
        rec["errors"] = list(rec.get("errors") or []) + conf.get("errors", [])
        rec["confirm_wall_s"] = round(time.time() - t0, 1)
        data[st["base"]] = rec
        _save_summary(data)
        ran += 1
        print("CONFIRM %-24s flagged=%-2d confirmed=%-2d %s (%.1fs)"
              % (st["base"], conf["flagged"], conf["confirmed"],
                 ("ERRORS:" + ";".join(conf["errors"])) if conf["errors"] else "", rec["confirm_wall_s"]), flush=True)
    print("CONFIRM CHUNK ran=%d of states %d..%d" % (ran, start, min(start + count, len(states)) - 1), flush=True)
    return 0


# ---------------------------------------------------------------- stability
STABILITY_PICKS = ["f1_t6_late_game", "f3_t6_ai_switch", "f5_t12_hazard"]  # three fights


def cmd_stability(argv):
    outdir = os.path.join(B1, "stability")
    os.makedirs(outdir, exist_ok=True)
    picks = [a for a in argv[2:] if not a.startswith("-")] or STABILITY_PICKS
    ok = True
    for i, base in enumerate(picks):
        a_raw = os.path.join(outdir, base + ".a.raw.jsonl")
        b_raw = os.path.join(outdir, base + ".b.raw.jsonl")
        a_c = os.path.join(outdir, base + ".a.c.jsonl")
        b_c = os.path.join(outdir, base + ".b.c.jsonl")
        cmp_txt = os.path.join(outdir, base + ".compare.txt")
        # Two independent seed ranges; distinct from every sweep/confirm range.
        rc1, so1, se1, dt1 = run_c(base, 100, 5_000_000 + i * 1000, [0, 1, 2, 3], a_raw)
        rc2, so2, se2, dt2 = run_c(base, 100, 6_000_000 + i * 1000, [0, 1, 2, 3], b_raw)
        if rc1 != 0 or rc2 != 0:
            print("STABILITY %s: C failed rc=%d/%d %s" % (base, rc1, rc2, (se1 or se2).strip()[-200:]), flush=True)
            ok = False
            continue
        rc, so, se, dt = run_convert(base, a_raw, a_c)
        if rc != 0 or not os.path.exists(a_c):
            print("STABILITY %s: convert A failed rc=%d" % (base, rc), flush=True)
            ok = False
            continue
        rc, so, se, dt = run_convert(base, b_raw, b_c)
        if rc != 0 or not os.path.exists(b_c):
            print("STABILITY %s: convert B failed rc=%d" % (base, rc), flush=True)
            ok = False
            continue
        rc, so, se, dt = run_compare(a_c, b_c, cmp_txt)
        txt = open(cmp_txt).read()
        for line in txt.splitlines():
            if line.startswith("SUMMARY"):
                print("STABILITY %s  %s" % (base, line), flush=True)
        cnt = summary_counts(txt)
        # Distinct damage values *within a (slot, feature) series* across both
        # seed bases. A state where every run is identical has no RNG-dependent
        # outcome and cannot show that the reseed takes effect; unioning
        # playerDmg and foeDmg would hide that behind their distinct constants.
        series = {}
        for tag, path in (("a", a_c), ("b", b_c)):
            pre, runs = DC.load(path)
            for r in runs:
                f = DC.features(pre, r)
                for k in ("playerDmg", "foeDmg"):
                    if f.get(k) is not None:
                        series.setdefault((r["slot"], k), set()).add(f[k])
        varying = {key: sorted(v) for key, v in series.items() if len(v) > 1}
        allvals = sorted({v for vs in series.values() for v in vs})
        print("STABILITY %s  damage series that vary across seeds=%d/%d; values=%s"
              % (base, len(varying), len(series), allvals[:12]), flush=True)
        if cnt["diverged"] > 0:
            print("STABILITY %s  FAIL: compare diverged (reseed changes the distribution)" % base, flush=True)
            ok = False
        if not varying:
            print("STABILITY %s  FAIL: no (slot, damage) series differs across seeds" % base, flush=True)
            ok = False
    print("STABILITY TOTAL %s" % ("PASS" if ok else "FAIL"), flush=True)
    return 0 if ok else 1


# ---------------------------------------------------------------- whole battle
def _c_outcome(r):
    return {"win": "win", "loss": "loss", "turncap": "cap"}.get(r.get("result"), r.get("result"))


def _ts_outcome(r):
    return {"WON": "win", "LOST": "loss", "DREW": "draw", "MAX_TURNS": "cap"}.get(r.get("outcome"), r.get("outcome"))


def _median(x):
    y = sorted(x)
    return y[len(y) // 2] if y else None


def _opt(argv, name, default=None):
    for i, a in enumerate(argv):
        if a == name and i + 1 < len(argv):
            return argv[i + 1]
    return default


def cmd_battle(argv):
    force = "--force" in argv
    fights = [int(x) for x in _opt(argv, "--fights", "0,1,2,3,4,5").split(",") if x.strip()]
    lib = os.path.join(ER_HOME, "lib")
    os.environ["LD_LIBRARY_PATH"] = lib + ((":" + os.environ["LD_LIBRARY_PATH"]) if os.environ.get("LD_LIBRARY_PATH") else "")
    os.environ.setdefault("ER_LEVEL", LEVEL)

    import bench_c  # noqa: E402  (same random-move policy as the speed bench)
    from batch import wilson  # noqa: E402
    from diffturn_compare import ks_2samp  # noqa: E402
    from multiprocessing import Pool  # noqa: E402

    bdir = os.path.join(B1, "battle")
    os.makedirs(bdir, exist_ok=True)
    spath = os.path.join(bdir, "summary.json")
    summary = {}
    if os.path.exists(spath):
        try:
            summary = json.load(open(spath))
        except Exception:
            summary = {}
    for fi in fights:
        cpath = os.path.join(bdir, "c_f%d.jsonl" % fi)
        cbase = 7_000_000 + fi * 10_000
        have = sum(1 for l in open(cpath) if l.strip()) if os.path.exists(cpath) else 0
        if force or have < 100:
            t0 = time.time()
            jobs = [(fi, cbase + i, 0) for i in range(100)]
            with open(cpath, "w") as f:
                with Pool(NPROC) as pool:
                    for r in pool.imap_unordered(bench_c.job, jobs, chunksize=1):
                        f.write(json.dumps(r) + "\n")
                        f.flush()
            print("BATTLE f%d C done in %.1fs" % (fi, time.time() - t0), flush=True)
        crows = [json.loads(l) for l in open(cpath) if l.strip()]
        cbat = [dict(outcome=_c_outcome(r), turns=r.get("turns"), foe_alive=r.get("foe_alive"),
                     raw=r.get("result")) for r in crows]

        tspath = os.path.join(bdir, "ts_f%d.json" % fi)
        tbase = 8_000_000 + fi * 10_000
        if force or not os.path.exists(tspath):
            rc, so, se, dt = run_speed_ts(fi, 200, tbase, tspath)
            with open(os.path.join(bdir, "ts_f%d.log" % fi), "w") as f:
                f.write("rc=%d wall=%.1fs\n" % (rc, dt))
                f.write(so or "")
                f.write(se or "")
            if rc != 0 or not os.path.exists(tspath):
                summary[str(fi)] = dict(error="TS speed failed rc=%d: %s" % (rc, (se or so).strip()[-300:]))
                print("BATTLE f%d ERROR %s" % (fi, summary[str(fi)]["error"]), flush=True)
                continue
        ts = json.load(open(tspath))
        tsbat = [dict(outcome=_ts_outcome(b), turns=b.get("turns"), foe_alive=b.get("foeAlive"),
                      ms=b.get("ms"), seed=b.get("seed")) for b in ts.get("battles", [])]

        def stats(rows):
            n = len(rows)
            wins = sum(1 for r in rows if r["outcome"] == "win")
            caps = sum(1 for r in rows if r["outcome"] == "cap")
            turns = [r["turns"] for r in rows if isinstance(r.get("turns"), (int, float))]
            foe = [r["foe_alive"] for r in rows if r.get("foe_alive") is not None]
            lo, hi = wilson(wins, n)
            return dict(n=n, wins=wins, win_rate=round(wins / n, 4) if n else None,
                        wilson=[round(lo, 3), round(hi, 3)], caps=caps,
                        cap_rate=round(caps / n, 4) if n else None,
                        turns_mean=round(sum(turns) / len(turns), 2) if turns else None,
                        turns_median=_median(turns),
                        foe_mean=round(sum(foe) / len(foe), 2) if foe else None,
                        outcomes={k: sum(1 for r in rows if r["outcome"] == k) for k in sorted({r["outcome"] for r in rows})})

        cs, ts_ = stats(cbat), stats(tsbat)
        cturns = [r["turns"] for r in cbat if isinstance(r.get("turns"), (int, float))]
        tturns = [r["turns"] for r in tsbat if isinstance(r.get("turns"), (int, float))]
        if cturns and tturns:
            ks_p, ks_d = ks_2samp(cturns, tturns)
        else:
            ks_p, ks_d = None, None
        overlap = (cs["wilson"][0] <= ts_["wilson"][1] and ts_["wilson"][0] <= cs["wilson"][1])
        passed = bool(overlap and ks_p is not None and ks_p >= 0.001)
        rec = dict(fight=fi, c=cs, ts=ts_, ks_p=ks_p, ks_d=ks_d,
                   win_intervals_overlap=overlap, turn_ks_pass=(ks_p is not None and ks_p >= 0.001),
                   pass_=passed)
        summary[str(fi)] = rec
        json.dump(dict(c=cbat, ts=tsbat, summary=rec), open(os.path.join(bdir, "battle_f%d.json" % fi), "w"), indent=1)
        print("BATTLE f%d %s: C n=%d win=%.3f [%.3f,%.3f] cap=%.3f turns_mean=%.2f med=%s foe=%.2f | "
              "TS n=%d win=%.3f [%.3f,%.3f] cap=%.3f turns_mean=%.2f med=%s foe=%.2f | "
              "KS p=%.3g overlap=%s PASS=%s"
              % (fi, ts.get("trainer", "?"), cs["n"], cs["win_rate"], cs["wilson"][0], cs["wilson"][1],
                 cs["cap_rate"], cs["turns_mean"], cs["turns_median"], cs["foe_mean"],
                 ts_["n"], ts_["win_rate"], ts_["wilson"][0], ts_["wilson"][1], ts_["cap_rate"],
                 ts_["turns_mean"], ts_["turns_median"], ts_["foe_mean"],
                 ks_p if ks_p is not None else -1, overlap, passed), flush=True)
    json.dump(summary, open(spath, "w"), indent=1)
    return 0


# ---------------------------------------------------------------- main
def main(argv):
    if len(argv) < 2:
        print(__doc__.strip().splitlines()[0])
        print("usage: b1_sweep.py {stability|sweep|confirm|battle|all} [--ts-only] [--force] [--start N --count M]")
        return 2
    cmd = argv[1]
    os.makedirs(B1, exist_ok=True)
    if cmd == "stability":
        return cmd_stability(argv)
    if cmd == "sweep":
        return cmd_sweep(argv)
    if cmd == "confirm":
        return cmd_confirm(argv)
    if cmd == "battle":
        return cmd_battle(argv)
    if cmd == "all":
        if "--ts-only" not in argv:
            rc = cmd_stability(argv)
            if rc != 0:
                return rc
        rc = cmd_sweep(argv)
        if rc != 0:
            return rc
        rc = cmd_confirm(argv)
        if rc != 0:
            return rc
        return cmd_battle(argv)
    print("unknown command: %s" % cmd)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))
