"""Tests for tools/c-engine/cbridge_pick.py over tmp_path fixtures and a fake C runner.

Run: python3 -I -m pytest tools/c-engine/tests/test_cbridge_pick.py -q
(or from pipeline/: uv run --directory pipeline --extra dev pytest ../tools/c-engine/tests/test_cbridge_pick.py -q)
"""
import json
import os
import subprocess
import sys

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
CENGINE = os.path.dirname(HERE)
sys.path.insert(0, CENGINE)

import cbridge_pick  # noqa: E402


def _fight(trainer, kind, tag):
    return {"trainer": trainer, "kind": kind, "lead": 0, "team": [tag]}


def _write_fixture(path, fights, source="src"):
    with open(path, "w") as f:
        json.dump({"source": source, "fights": fights}, f)
    return str(path)


def _fake_runner(spec, calls=None):
    """spec[(fight, candidate)] = [(result, clean), ...] for consecutive games."""
    calls = calls if calls is not None else []

    def run_batch(fight, config, games, first, procs, fixture_path, outdir, log_path):
        calls.append(dict(fight=fight, config=config, games=games, first=first, procs=procs,
                          fixture_path=fixture_path, outdir=outdir, log_path=log_path))
        base = os.path.basename(outdir)
        fi_s, ck_s = base.split("_c")
        fi, ck = int(fi_s[1:]), int(ck_s)
        outcomes = spec[(fi, ck)]
        assert len(outcomes) >= games, (fi, ck, outcomes)
        for j in range(games):
            g = first + j
            result, clean = outcomes[j]
            rec = {"fight": fi, "config": config, "game": g, "result": result, "clean": clean}
            path = os.path.join(outdir, "f%d_%s_g%03d.json" % (fi, config, g))
            with open(path, "w") as f:
                json.dump(rec, f)

    return run_batch, calls


def test_fight_zero_copied_and_winning_candidate_picked(tmp_path):
    common = _fight("TRAINER_SIDNEY", "attack", "common")
    a = _write_fixture(tmp_path / "a.json", [common, _fight("TRAINER_PHOEBE", "attack", "a")], source="A")
    b = _write_fixture(tmp_path / "b.json", [common, _fight("TRAINER_PHOEBE", "attack", "b")], source="B")
    spec = {
        (1, 0): [("win", True)] * 3 + [("loss", True)] * 2,
        (1, 1): [("win", True)] * 5,
    }
    runner, calls = _fake_runner(spec)
    workdir = str(tmp_path / "work")

    out, report = cbridge_pick.pick([a, b], None, 5, 1, 2, "role", workdir, run_batch=runner)

    assert [c["fight"] for c in calls] == [1, 1]
    assert [(c["fixture_path"], os.path.basename(c["outdir"])) for c in calls] == [
        (os.path.abspath(a), "f1_c0"), (os.path.abspath(b), "f1_c1")]
    assert all(c["config"] == "role" and c["games"] == 5 and c["first"] == 1 and c["procs"] == 2 for c in calls)

    assert len(report) == 2
    r0, r1 = report
    assert r0["fight"] == 0 and r0["trainer"] == "TRAINER_SIDNEY" and r0["kind"] == "attack"
    assert r0["evaluated"] is False
    assert r0["picked"] == 0
    assert r0["scores"] == []
    assert r1["fight"] == 1 and r1["evaluated"] is True
    assert r1["picked"] == 1
    assert r1["scores"] == [
        {"candidate": 0, "wins": 3, "clean": 5},
        {"candidate": 1, "wins": 5, "clean": 5},
    ]

    assert out["source"] == "A+cbridge_pick"
    assert out["fights"][0] == common
    assert out["fights"][1] == _fight("TRAINER_PHOEBE", "attack", "b")


def test_ties_break_on_clean_then_lower_index(tmp_path):
    fights = [_fight("TRAINER_GLACIA", "stall", "base")]
    a = _write_fixture(tmp_path / "a.json", fights)
    b = _write_fixture(tmp_path / "b.json", [_fight("TRAINER_GLACIA", "stall", "b")])
    c = _write_fixture(tmp_path / "c.json", [_fight("TRAINER_GLACIA", "stall", "c")])
    # All three have 5 wins. a has only 3 clean records, b and c have 6; b wins the index tie.
    spec = {
        (0, 0): [("win", True), ("win", False), ("win", False), ("win", False),
                 ("win", True), ("loss", True)],
        (0, 1): [("win", True)] * 5 + [("loss", True)],
        (0, 2): [("win", True)] * 5 + [("loss", True)],
    }
    runner, _ = _fake_runner(spec)

    out, report = cbridge_pick.pick([a, b, c], [0], 6, 1, 2, "role", str(tmp_path / "work"), run_batch=runner)

    assert report[0]["picked"] == 1
    assert report[0]["scores"] == [
        {"candidate": 0, "wins": 5, "clean": 3},
        {"candidate": 1, "wins": 5, "clean": 6},
        {"candidate": 2, "wins": 5, "clean": 6},
    ]
    assert out["fights"][0] == _fight("TRAINER_GLACIA", "stall", "b")
    assert out["source"] == "src+cbridge_pick"


def test_trainer_mismatch_exits_2(tmp_path, capsys):
    a = _write_fixture(tmp_path / "a.json", [
        _fight("TRAINER_SIDNEY", "attack", "a0"),
        _fight("TRAINER_PHOEBE", "attack", "a1"),
    ])
    b = _write_fixture(tmp_path / "b.json", [
        _fight("TRAINER_SIDNEY", "attack", "b0"),
        _fight("TRAINER_DRAKE", "attack", "b1"),
    ])
    with pytest.raises(SystemExit) as ei:
        cbridge_pick.pick([a, b], None, 1, 1, 1, "role", str(tmp_path / "work"))
    assert ei.value.code == 2
    err = capsys.readouterr().err
    assert "fight 1" in err and "TRAINER_PHOEBE" in err and "TRAINER_DRAKE" in err

    # Same exit status from the CLI.
    proc = subprocess.run([sys.executable, "-I", os.path.join(CENGINE, "cbridge_pick.py"),
                           "--fixtures", a, b, "--out", str(tmp_path / "out.json"),
                           "--report", str(tmp_path / "report.json"), "--workdir", str(tmp_path / "work")],
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    assert proc.returncode == 2, proc.stderr
    assert "fight 1" in proc.stderr


def test_kind_and_count_mismatches_exit_2(tmp_path, capsys):
    a = _write_fixture(tmp_path / "a.json", [_fight("TRAINER_SIDNEY", "attack", "a0")])
    b = _write_fixture(tmp_path / "b.json", [_fight("TRAINER_SIDNEY", "stall", "b0")])
    with pytest.raises(SystemExit) as ei:
        cbridge_pick.pick([a, b], None, 1, 1, 1, "role", str(tmp_path / "work"))
    assert ei.value.code == 2
    assert "kind" in capsys.readouterr().err

    c = _write_fixture(tmp_path / "c.json", [_fight("TRAINER_SIDNEY", "attack", "c0"),
                                             _fight("TRAINER_PHOEBE", "attack", "c1")])
    with pytest.raises(SystemExit) as ei:
        cbridge_pick.pick([a, c], None, 1, 1, 1, "role", str(tmp_path / "work"))
    assert ei.value.code == 2
    assert "2 fights" in capsys.readouterr().err


def test_fights_option_restricts_evaluation_and_copies_rest_from_first(tmp_path):
    a_fights = [_fight("TRAINER_SIDNEY", "attack", "a0"),
                _fight("TRAINER_PHOEBE", "attack", "a1"),
                _fight("TRAINER_GLACIA", "attack", "a2")]
    b_fights = [_fight("TRAINER_SIDNEY", "attack", "b0"),
                _fight("TRAINER_PHOEBE", "attack", "b1"),
                _fight("TRAINER_GLACIA", "attack", "b2")]
    a = _write_fixture(tmp_path / "a.json", a_fights, source="S")
    b = _write_fixture(tmp_path / "b.json", b_fights, source="T")
    spec = {
        (1, 0): [("win", True), ("loss", True), ("loss", True), ("loss", True)],
        (1, 1): [("win", True), ("win", True), ("win", True), ("loss", True)],
    }
    runner, calls = _fake_runner(spec)
    out_path = tmp_path / "picked.json"
    report_path = tmp_path / "report.json"

    cbridge_pick.main(["--fixtures", a, b, "--out", str(out_path), "--report", str(report_path),
                       "--workdir", str(tmp_path / "work"), "--games", "4", "--first", "1",
                       "--procs", "2", "--fights", "1", "--config", "role"], run_batch=runner)

    assert [(c["fight"], os.path.basename(c["outdir"])) for c in calls] == [(1, "f1_c0"), (1, "f1_c1")]
    with open(out_path) as f:
        out = json.load(f)
    with open(report_path) as f:
        report = json.load(f)
    assert out["fights"][0] == a_fights[0]
    assert out["fights"][1] == b_fights[1]
    assert out["fights"][2] == a_fights[2]
    assert out["source"] == "S+cbridge_pick"
    assert [r["fight"] for r in report] == [1]
    assert report[0]["picked"] == 1 and report[0]["evaluated"] is True


def test_dedupe_keeps_first_occurrence_and_skips_duplicate_runs(tmp_path):
    fights_a = [_fight("TRAINER_STEVEN", "attack", "same")]
    fights_b = [_fight("TRAINER_STEVEN", "attack", "other")]
    a = _write_fixture(tmp_path / "a.json", fights_a)
    b = _write_fixture(tmp_path / "b.json", fights_b)
    c = _write_fixture(tmp_path / "c.json", fights_a)  # duplicate of a
    # Candidate 0 and 1 tie on wins/clean; duplicate candidate 2 must not be run or win on index.
    spec = {
        (0, 0): [("win", True)] * 2 + [("loss", True)],
        (0, 1): [("win", True)] * 2 + [("loss", True)],
    }
    runner, calls = _fake_runner(spec)

    out, report = cbridge_pick.pick([a, b, c], None, 3, 1, 1, "role",
                                    str(tmp_path / "work"), run_batch=runner)

    assert [os.path.basename(c["outdir"]) for c in calls] == ["f0_c0", "f0_c1"]
    assert report[0]["picked"] == 0
    assert report[0]["scores"] == [
        {"candidate": 0, "wins": 2, "clean": 3},
        {"candidate": 1, "wins": 2, "clean": 3},
    ]
    assert out["fights"][0] == fights_a[0]
