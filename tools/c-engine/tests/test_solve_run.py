"""Tests for tools/c-engine/solve_run.py with a fake stage runner.

Run: python3 -I -m pytest tools/c-engine/tests/test_solve_run.py -q
No node and no C engine are needed: the fake runner writes the fixture/report
files each CLI or cbridge_pick.py is expected to write.
"""
import copy
import json
import os
import sys

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
CENGINE = os.path.dirname(HERE)
sys.path.insert(0, CENGINE)

import solve_run  # noqa: E402


class _Handle:
    def __init__(self, rc):
        self._rc = rc

    def wait(self):
        return self._rc


def _flags(cmd):
    out = {}
    i = 0
    while i < len(cmd):
        tok = cmd[i]
        if tok.startswith("--"):
            name = tok[2:]
            if i + 1 < len(cmd) and not cmd[i + 1].startswith("--"):
                out[name] = cmd[i + 1]
                i += 2
                continue
        i += 1
    return out


def _script_of(cmd):
    for tok in cmd:
        base = os.path.basename(tok)
        if base in (
            "runFixtureCli.mjs",
            "searchFixtureLeadsCli.mjs",
            "searchFixtureSetsCli.mjs",
            "searchFixtureRolesCli.mjs",
            "distillPlaybookCli.mjs",
            "cbridge_pick.py",
            "cbridge_batch.py",
            "cbridge_score.py",
        ):
            return base
    return ""


def _write(path, obj):
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w") as f:
        json.dump(obj, f, indent=2)


class FakeRunner:
    def __init__(self, n_fights=3, omit_report=(), fail=None, pick_report=None,
                 playbook_score=None, mutate=None):
        self.n_fights = n_fights
        self.omit_report = set(omit_report)
        self.fail = fail
        self.pick_report = pick_report
        self.playbook_score = playbook_score
        self.mutate = mutate
        self.calls = []
        self.fix_outputs = {}

    def __call__(self, cmd, log_path, env=None):
        flags = _flags(cmd)
        script = _script_of(cmd)
        self.calls.append({"cmd": list(cmd), "log": log_path, "script": script,
                           "flags": flags, "env": env})
        os.makedirs(os.path.dirname(os.path.abspath(log_path)), exist_ok=True)
        with open(log_path, "w") as f:
            f.write("fake %s\n" % script)

        if self.fail is not None:
            rc = self.fail(cmd, flags, script, log_path)
            if rc:
                return _Handle(rc)

        if script == "runFixtureCli.mjs":
            fights = [
                {
                    "trainer": "TRAINER_%d" % i,
                    "kind": "attack",
                    "lead": 0,
                    "team": [{"species": "SPECIES_%d" % i, "role": "attacker"}],
                }
                for i in range(self.n_fights)
            ]
            _write(flags["out"], {"source": "fixture", "fights": fights})
        elif script.startswith("searchFixture"):
            with open(flags["fixture"]) as f:
                inp = json.load(f)
            stage = script[len("searchFixture"):-len("Cli.mjs")].lower()
            fights = [int(x) for x in flags["fights"].split(",")]
            fix = copy.deepcopy(inp)
            for i in fights:
                changed = copy.deepcopy(inp["fights"][i])
                changed["lead"] = changed.get("lead", 0) + 1
                changed["fake_stage"] = stage
                if self.mutate is not None:
                    self.mutate(stage, i, changed)
                fix["fights"][i] = changed
            self.fix_outputs[flags["out"]] = fix
            _write(flags["out"], fix)
            report = [
                {
                    "fight": i,
                    "trainer": inp["fights"][i].get("trainer"),
                    "kind": inp["fights"][i].get("kind"),
                }
                for i in fights
                if i not in self.omit_report
            ]
            _write(flags["report"], report)
        elif script == "cbridge_pick.py":
            with open(flags["fixtures"]) as f:
                inp = json.load(f)
            out = copy.deepcopy(inp)
            out["source"] = (out.get("source") or "") + "+cbridge_pick"
            _write(flags["out"], out)
            if self.pick_report is not None:
                report = self.pick_report
            else:
                report = [
                    {
                        "fight": i,
                        "trainer": fight.get("trainer"),
                        "kind": fight.get("kind"),
                        "evaluated": True,
                        "picked": 0,
                        "scores": [{"candidate": 0, "wins": 7, "clean": 10}],
                    }
                    for i, fight in enumerate(inp.get("fights", []))
                ]
            _write(flags["report"], report)
        elif script == "distillPlaybookCli.mjs":
            _write(flags["out"], {"source": "playbook", "fights": []})
        elif script == "cbridge_score.py":
            if self.playbook_score is not None:
                _write(cmd[5], self.playbook_score)
        return _Handle(0)


def _fixture(path, fights, source="base"):
    _write(path, {"source": source, "fights": fights})
    return path


def _fight(i):
    return {"trainer": "TRAINER_%d" % i, "kind": "attack", "lead": 0,
            "team": [{"species": "SPECIES_%d" % i, "role": "attacker"}]}


def _dummy(dist, names):
    dist.mkdir(parents=True, exist_ok=True)
    for name in names:
        (dist / name).write_text("// fake CLI\n")


def _use_runner(monkeypatch, runner):
    monkeypatch.setattr(solve_run, "run", runner)


def test_chunk_split_7_into_3_and_2_into_5(tmp_path, monkeypatch):
    assert solve_run.chunk_fights([_fight(i) for i in range(7)], 3) == [[0, 3, 6], [1, 4], [2, 5]]
    assert [c for c in solve_run.chunk_fights([_fight(i) for i in range(2)], 5) if c] == [[0], [1]]

    dist = tmp_path / "dist"
    _dummy(dist, ["searchFixtureLeadsCli.mjs"])

    work = tmp_path / "work7"
    work.mkdir()
    _fixture(work / "fixture.json", [_fight(i) for i in range(7)])
    runner7 = FakeRunner()
    _use_runner(monkeypatch, runner7)
    solve_run.main(["--species", "S1,S2,S3,S4,S5,S6", "--workdir", str(work),
                    "--dist", str(dist), "--chunks", "3", "--stages", "leads"])
    leads7 = [c for c in runner7.calls if c["script"] == "searchFixtureLeadsCli.mjs"]
    assert [c["flags"]["fights"] for c in leads7] == ["0,3,6", "1,4", "2,5"]

    work2 = tmp_path / "work2"
    work2.mkdir()
    _fixture(work2 / "fixture.json", [_fight(i) for i in range(2)])
    runner2 = FakeRunner()
    _use_runner(monkeypatch, runner2)
    solve_run.main(["--species", "S1,S2,S3,S4,S5,S6", "--workdir", str(work2),
                    "--dist", str(dist), "--chunks", "5", "--stages", "leads"])
    leads2 = [c for c in runner2.calls if c["script"] == "searchFixtureLeadsCli.mjs"]
    assert len(leads2) == 2
    assert [c["flags"]["fights"] for c in leads2] == ["0", "1"]


def test_chunk_fights_keeps_league_fights_in_chunk_zero():
    league_trainers = [
        "TRAINER_SIDNEY", "TRAINER_PHOEBE", "TRAINER_GLACIA",
        "TRAINER_DRAKE", "TRAINER_STEVEN",
    ]
    fights = [_fight(i) for i in range(34)]
    league_indices = [27, 30, 31, 32, 33]
    for i, trainer in zip(league_indices, league_trainers):
        fights[i]["trainer"] = trainer

    chunks = solve_run.chunk_fights(fights, 5)
    assert len(chunks) == 5
    assert chunks[0] == league_indices
    non_league = [i for chunk in chunks[1:] for i in chunk]
    assert sorted(non_league) == [i for i in range(34) if i not in league_indices]

    assert solve_run.chunk_fights(fights, 1) == [list(range(34))]
    only_league = [fights[i] for i in league_indices]
    assert solve_run.chunk_fights(only_league, 5) == [[0, 1, 2, 3, 4], [], [], [], []]


def test_run_chunked_fails_fast_on_league_lock_violation(tmp_path, monkeypatch, capsys):
    dist = tmp_path / "dist"
    _dummy(dist, ["searchFixtureLeadsCli.mjs"])
    work = tmp_path / "work"
    work.mkdir()
    fights = []
    for i, trainer in enumerate(("TRAINER_SIDNEY", "TRAINER_STEVEN")):
        fight = _fight(i)
        fight["trainer"] = trainer
        fight["team"] = [{
            "species": "SPECIES_JUMPLUFF",
            "role": "attacker",
            "moves": ["MOVE_SPLASH"],
        }]
        fights.append(fight)
    _fixture(work / "fixture.json", fights)

    def mutate(stage, i, fight):
        if stage == "leads":
            fight["team"][0]["moves"] = ["MOVE_A"] if i == 0 else ["MOVE_B"]

    runner = FakeRunner(mutate=mutate)
    _use_runner(monkeypatch, runner)
    with pytest.raises(SystemExit) as ei:
        solve_run.main(["--species", "S1,S2,S3,S4,S5,S6", "--workdir", str(work),
                        "--dist", str(dist), "--chunks", "2", "--stages", "leads"])
    assert ei.value.code == 1

    out_path = work / "fixture-leads.json"
    violating_path = work / "fixture-leads.json.violating.json"
    assert not out_path.exists()
    assert violating_path.exists()
    with open(violating_path) as f:
        merged = json.load(f)
    assert merged["fights"][0]["team"][0]["moves"] == ["MOVE_A"]
    assert merged["fights"][1]["team"][0]["moves"] == ["MOVE_B"]
    err = capsys.readouterr().err
    assert "SPECIES_JUMPLUFF" in err


def test_merge_uses_reported_fights_and_suffixes_source(tmp_path, monkeypatch, capsys):
    dist = tmp_path / "dist"
    _dummy(dist, ["searchFixtureLeadsCli.mjs"])
    work = tmp_path / "work"
    work.mkdir()
    fights = [_fight(i) for i in range(3)]
    _fixture(work / "fixture.json", fights, source="base")
    _write(str(work / "timings.json"), {"fixture": 1.25})

    # Chunk 0 gets fights [0, 2] but reports only fight 0; fight 2's fix output
    # must be ignored because the report does not name it.
    runner = FakeRunner(omit_report={2})
    _use_runner(monkeypatch, runner)
    solve_run.main(["--species", "S1,S2,S3,S4,S5,S6", "--workdir", str(work),
                    "--dist", str(dist), "--chunks", "2", "--games", "4",
                    "--seed-offset", "77", "--stages", "leads"])

    with open(work / "fixture-leads.json") as f:
        merged = json.load(f)
    fix0_path = str(work / "leads" / "fix_0.json")
    fix1_path = str(work / "leads" / "fix_1.json")
    fix0 = runner.fix_outputs[fix0_path]
    fix1 = runner.fix_outputs[fix1_path]
    rep0 = json.load(open(work / "leads" / "rep_0.json"))
    rep1 = json.load(open(work / "leads" / "rep_1.json"))
    assert [r["fight"] for r in rep0] == [0]
    assert [r["fight"] for r in rep1] == [1]
    assert merged["fights"][0] == fix0["fights"][0]
    assert merged["fights"][1] == fix1["fights"][1]
    assert merged["fights"][2] == fights[2]
    assert merged["fights"][2] != fix0["fights"][2]
    assert merged["source"] == "base+leads games=4 seed-offset=77"

    with open(work / "timings.json") as f:
        timings = json.load(f)
    assert timings["fixture"] == 1.25
    assert isinstance(timings["leads"], float) and timings["leads"] >= 0.0
    out = capsys.readouterr().out
    assert any(line.startswith("leads ") and line.endswith("s") for line in out.splitlines())


def test_resume_skips_existing_fixture_and_leads(tmp_path, monkeypatch, capsys):
    work = tmp_path / "work"
    work.mkdir()
    # fixture.json and fixture-leads.json pre-written; leads skipped so its CLI
    # need not exist in dist.
    fights = [_fight(i) for i in range(2)]
    _fixture(work / "fixture.json", fights, source="base")
    _write(str(work / "fixture-leads.json"), {"source": "base+leads", "fights": fights})
    _write(str(work / "timings.json"), {"fixture": 1.5, "leads": 2.5})
    dist = tmp_path / "dist"
    _dummy(dist, ["searchFixtureSetsCli.mjs", "searchFixtureRolesCli.mjs",
                  "distillPlaybookCli.mjs"])

    runner = FakeRunner()
    _use_runner(monkeypatch, runner)
    solve_run.main(["--species", "S1,S2,S3,S4,S5,S6", "--workdir", str(work),
                    "--dist", str(dist), "--chunks", "1"])

    scripts = [c["script"] for c in runner.calls]
    assert "runFixtureCli.mjs" not in scripts
    assert "searchFixtureLeadsCli.mjs" not in scripts
    assert "searchFixtureSetsCli.mjs" in scripts
    assert "searchFixtureRolesCli.mjs" in scripts
    assert "cbridge_pick.py" in scripts

    out = capsys.readouterr().out
    assert "skip fixture (exists)" in out
    assert "skip leads (exists)" in out

    with open(work / "timings.json") as f:
        timings = json.load(f)
    assert timings["fixture"] == 1.5
    assert timings["leads"] == 2.5
    for stage in ("sets", "roles", "pick", "playbook"):
        assert isinstance(timings[stage], float) and timings[stage] >= 0.0
    assert (work / "fixture-picked.json").exists()
    assert (work / "summary.json").exists()


def test_failed_chunk_exits_1_and_stops_later_stages(tmp_path, monkeypatch, capsys):
    work = tmp_path / "work"
    work.mkdir()
    _fixture(work / "fixture.json", [_fight(i) for i in range(4)])
    dist = tmp_path / "dist"
    _dummy(dist, [
        "searchFixtureLeadsCli.mjs",
        "searchFixtureSetsCli.mjs",
        "searchFixtureRolesCli.mjs",
    ])

    def fail(cmd, flags, script, log_path):
        if script == "searchFixtureLeadsCli.mjs" and os.path.basename(flags["out"]) == "fix_1.json":
            return 1
        return 0

    runner = FakeRunner(fail=fail)
    _use_runner(monkeypatch, runner)
    with pytest.raises(SystemExit) as ei:
        solve_run.main(["--species", "S1,S2,S3,S4,S5,S6", "--workdir", str(work),
                        "--dist", str(dist), "--chunks", "2", "--stages",
                        "leads,sets,roles,pick"])
    assert ei.value.code == 1
    err = capsys.readouterr().err
    expected_log = str(work / "leads" / "log_1.txt")
    assert expected_log in err
    assert not (work / "fixture-leads.json").exists()
    assert not (work / "timings.json").exists()
    scripts = [c["script"] for c in runner.calls]
    assert "searchFixtureSetsCli.mjs" not in scripts
    assert "searchFixtureRolesCli.mjs" not in scripts
    assert "cbridge_pick.py" not in scripts


def test_summary_uses_picked_score_and_pass_thresholds(tmp_path, monkeypatch, capsys):
    work = tmp_path / "work"
    work.mkdir()
    _write(str(work / "fixture-picked.json"), {"source": "picked", "fights": []})
    report = [
        {
            "fight": 0, "trainer": "TRAINER_A", "kind": "attack",
            "evaluated": True, "picked": 1,
            "scores": [
                {"candidate": 0, "wins": 3, "clean": 9},
                {"candidate": 1, "wins": 7, "clean": 10},
            ],
        },
        {
            "fight": 1, "trainer": "TRAINER_B", "kind": "stall",
            "evaluated": True, "picked": 0,
            "scores": [{"candidate": 0, "wins": 6, "clean": 10}],
        },
        {
            "fight": 2, "trainer": "TRAINER_C", "kind": "attack",
            "evaluated": True, "picked": 0,
            "scores": [{"candidate": 0, "wins": 7, "clean": 9}],
        },
    ]
    _write(str(work / "pick-report.json"), report)
    _write(str(work / "timings.json"), {"fixture": 1.25, "leads": 2.5})

    runner = FakeRunner()
    _use_runner(monkeypatch, runner)
    solve_run.main(["--species", "S1,S2,S3,S4,S5,S6", "--workdir", str(work),
                    "--dist", str(tmp_path / "dist"), "--no-pin-dist", "--stages", "pick"])

    assert runner.calls == []
    out = capsys.readouterr().out
    assert "skip pick (exists)" in out
    assert "passes 1/3" in out

    with open(work / "summary.json") as f:
        summary = json.load(f)
    assert summary["passes"] == 1
    assert summary["total"] == 3
    assert summary["timings"] == {"fixture": 1.25, "leads": 2.5}
    assert summary["fights"] == [
        {"fight": 0, "trainer": "TRAINER_A", "kind": "attack",
         "wins": 7, "clean": 10, "pass": True},
        {"fight": 1, "trainer": "TRAINER_B", "kind": "stall",
         "wins": 6, "clean": 10, "pass": False},
        {"fight": 2, "trainer": "TRAINER_C", "kind": "attack",
         "wins": 7, "clean": 9, "pass": False},
    ]


def test_missing_cli_exits_1_with_build_message(tmp_path, monkeypatch, capsys):
    dist = tmp_path / "dist"
    dist.mkdir()
    work = tmp_path / "work"
    work.mkdir()
    runner = FakeRunner()
    _use_runner(monkeypatch, runner)

    with pytest.raises(SystemExit) as ei:
        solve_run.main(["--species", "S1,S2,S3,S4,S5,S6", "--workdir", str(work),
                        "--dist", str(dist)])
    assert ei.value.code == 1
    err = capsys.readouterr().err
    expected = "missing %s: run npm --prefix web run solver:build" % (
        work / "dist-solver" / "runFixtureCli.mjs")
    assert expected in err
    assert runner.calls == []

    # A skipped fixture stage does not check its CLI; leads does check its own.
    _fixture(work / "fixture.json", [_fight(0)])
    with pytest.raises(SystemExit) as ei:
        solve_run.main(["--species", "S1,S2,S3,S4,S5,S6", "--workdir", str(work),
                        "--dist", str(dist), "--stages", "leads"])
    assert ei.value.code == 1
    err = capsys.readouterr().err
    expected = "missing %s: run npm --prefix web run solver:build" % (
        work / "dist-solver" / "searchFixtureLeadsCli.mjs")
    assert expected in err
    assert runner.calls == []


def test_playbook_stage_distills_runs_fights_and_scores(tmp_path, monkeypatch, capsys):
    work = tmp_path / "work"
    work.mkdir()
    fights = [_fight(0), _fight(1)]
    _fixture(work / "fixture-picked.json", fights, source="picked")
    _write(str(work / "pick-report.json"), [
        {
            "fight": i, "trainer": f["trainer"], "kind": f["kind"],
            "evaluated": True, "picked": 0,
            "scores": [{"candidate": 0, "wins": 7, "clean": 10}],
        }
        for i, f in enumerate(fights)
    ])
    dist = tmp_path / "dist"
    _dummy(dist, ["distillPlaybookCli.mjs"])
    playbook_score = {
        "config": "playbook", "need": 10, "pass_rate": 0.7, "total": 2, "passed": 1,
        "fights": [
            {"fight": 0, "trainer": "TRAINER_0", "kind": "attack",
             "games": 10, "clean": 10, "wins": 7, "pass": True},
            {"fight": 1, "trainer": "TRAINER_1", "kind": "attack",
             "games": 10, "clean": 10, "wins": 2, "pass": False},
        ],
    }
    runner = FakeRunner(playbook_score=playbook_score)
    _use_runner(monkeypatch, runner)
    solve_run.main(["--species", "S1,S2,S3,S4,S5,S6", "--workdir", str(work),
                    "--dist", str(dist), "--games", "4", "--seed-offset", "55",
                    "--procs", "2", "--stages", "playbook"])

    assert [c["script"] for c in runner.calls] == [
        "distillPlaybookCli.mjs", "cbridge_batch.py", "cbridge_batch.py",
        "cbridge_score.py",
    ]

    distill = runner.calls[0]
    pinned = work / "dist-solver"
    assert distill["cmd"] == [
        "node", str(pinned / "distillPlaybookCli.mjs"),
        "--fixture", str(work / "fixture-picked.json"),
        "--out", str(work / "playbook.json"),
        "--md", str(work / "playbook.md"),
        "--games", "4",
        "--seed-offset", "55",
    ]
    assert distill["log"] == str(work / "playbook-distill.log")

    for i, call in enumerate(runner.calls[1:3]):
        assert call["cmd"] == [
            "python3", "-I", os.path.join(CENGINE, "cbridge_batch.py"),
            str(i), "playbook", "4", "1", "2",
        ]
        assert call["log"] == str(work / "c-playbook" / ("f%d.log" % i))
        assert call["env"] == {
            "CBRIDGE_FIXTURE": os.path.abspath(work / "fixture-picked.json"),
            "CBRIDGE_PLAYBOOK": os.path.abspath(work / "playbook.json"),
            "CBRIDGE_OUT": os.path.abspath(work / "c-playbook"),
            "CBRIDGE_DIST": os.path.abspath(pinned),
        }

    score_call = runner.calls[3]
    assert score_call["cmd"] == [
        "python3", "-I", os.path.join(CENGINE, "cbridge_score.py"),
        os.path.abspath(work / "c-playbook"), "playbook",
        os.path.abspath(work / "score-playbook.json"),
        "--fixture", os.path.abspath(work / "fixture-picked.json"),
    ]
    assert score_call["log"] == str(work / "playbook-score.log")

    with open(work / "summary.json") as f:
        summary = json.load(f)
    assert summary["playbook_passes"] == 1
    assert summary["fights"][0]["playbook_wins"] == 7
    assert summary["fights"][0]["playbook_clean"] == 10
    assert summary["fights"][1]["playbook_wins"] == 2
    assert summary["fights"][1]["playbook_clean"] == 10
    with open(work / "timings.json") as f:
        timings = json.load(f)
    assert isinstance(timings["playbook"], float) and timings["playbook"] >= 0.0

    out = capsys.readouterr().out
    lines = out.splitlines()
    assert "passes 2/2" in lines
    assert "playbook passes 1/2" in lines
    assert lines.index("passes 2/2") < lines.index("playbook passes 1/2")


def test_playbook_stage_forwards_distill_train_seeds(tmp_path, monkeypatch):
    dist = tmp_path / "dist"
    _dummy(dist, ["distillPlaybookCli.mjs"])

    def run_stage(work, extra):
        work.mkdir()
        _fixture(work / "fixture-picked.json", [_fight(0)], source="picked")
        runner = FakeRunner()
        _use_runner(monkeypatch, runner)
        solve_run.main(["--species", "S1,S2,S3,S4,S5,S6", "--workdir", str(work),
                        "--dist", str(dist), "--games", "4", "--seed-offset", "55",
                        "--stages", "playbook"] + extra)
        distill = next(c for c in runner.calls if c["script"] == "distillPlaybookCli.mjs")
        return distill

    with_flags = run_stage(
        tmp_path / "with",
        ["--distill-train-games", "30", "--distill-train-seed-offset", "50000"],
    )
    joined = " ".join(with_flags["cmd"])
    assert "--train-games 30" in joined
    assert "--train-seed-offset 50000" in joined

    without_flags = run_stage(tmp_path / "without", [])
    plain = " ".join(without_flags["cmd"])
    assert "--train-games" not in plain
    assert "--train-seed-offset" not in plain


def test_playbook_stage_forwards_distill_dagger_rounds(tmp_path, monkeypatch):
    dist = tmp_path / "dist"
    _dummy(dist, ["distillPlaybookCli.mjs"])

    def run_stage(work, extra):
        work.mkdir()
        _fixture(work / "fixture-picked.json", [_fight(0)], source="picked")
        runner = FakeRunner()
        _use_runner(monkeypatch, runner)
        solve_run.main(["--species", "S1,S2,S3,S4,S5,S6", "--workdir", str(work),
                        "--dist", str(dist), "--games", "4", "--seed-offset", "55",
                        "--stages", "playbook"] + extra)
        return next(c for c in runner.calls if c["script"] == "distillPlaybookCli.mjs")

    with_flag = run_stage(tmp_path / "with", ["--distill-dagger-rounds", "2"])
    assert "--dagger-rounds 2" in " ".join(with_flag["cmd"])
    assert "--dagger-rounds" not in " ".join(run_stage(tmp_path / "without", [])["cmd"])


def test_distill_dagger_rounds_negative_rejected():
    with pytest.raises(SystemExit):
        solve_run.parse_args(["--species", "S1,S2,S3,S4,S5,S6",
                              "--workdir", "W", "--distill-dagger-rounds", "-1"])


def test_playbook_stage_skipped_when_score_exists(tmp_path, monkeypatch, capsys):
    work = tmp_path / "work"
    work.mkdir()
    _write(str(work / "score-playbook.json"), {
        "config": "playbook", "total": 0, "passed": 0, "fights": [],
    })
    dist = tmp_path / "dist"
    dist.mkdir()
    runner = FakeRunner()
    _use_runner(monkeypatch, runner)
    solve_run.main(["--species", "S1,S2,S3,S4,S5,S6", "--workdir", str(work),
                    "--dist", str(dist), "--stages", "playbook"])
    assert runner.calls == []
    out = capsys.readouterr().out
    assert "skip playbook (exists)" in out


def test_fixture_stage_forwards_include_deferred(tmp_path, monkeypatch):
    dist = tmp_path / "dist"
    _dummy(dist, ["runFixtureCli.mjs"])
    work = tmp_path / "work"
    work.mkdir()
    runner = FakeRunner()
    _use_runner(monkeypatch, runner)
    solve_run.main(["--species", "S1,S2,S3,S4,S5,S6", "--workdir", str(work),
                    "--dist", str(dist), "--stages", "fixture",
                    "--include-deferred"])

    fixture_calls = [c for c in runner.calls if c["script"] == "runFixtureCli.mjs"]
    assert len(fixture_calls) == 1
    assert "--include-deferred" in fixture_calls[0]["cmd"]


def test_fixture_stage_omits_include_deferred_by_default(tmp_path, monkeypatch):
    dist = tmp_path / "dist"
    _dummy(dist, ["runFixtureCli.mjs"])
    work = tmp_path / "work"
    work.mkdir()
    runner = FakeRunner()
    _use_runner(monkeypatch, runner)
    solve_run.main(["--species", "S1,S2,S3,S4,S5,S6", "--workdir", str(work),
                    "--dist", str(dist), "--stages", "fixture"])

    fixture_calls = [c for c in runner.calls if c["script"] == "runFixtureCli.mjs"]
    assert len(fixture_calls) == 1
    assert "--include-deferred" not in fixture_calls[0]["cmd"]



def test_fixture_stage_forwards_include_doubles(tmp_path, monkeypatch):
    dist = tmp_path / "dist"
    _dummy(dist, ["runFixtureCli.mjs"])
    work = tmp_path / "work"
    work.mkdir()
    runner = FakeRunner()
    _use_runner(monkeypatch, runner)
    solve_run.main(["--species", "S1,S2,S3,S4,S5,S6", "--workdir", str(work),
                    "--dist", str(dist), "--stages", "fixture",
                    "--include-doubles"])

    fixture_calls = [c for c in runner.calls if c["script"] == "runFixtureCli.mjs"]
    assert len(fixture_calls) == 1
    assert "--include-doubles" in fixture_calls[0]["cmd"]


def test_fixture_stage_omits_include_doubles_by_default(tmp_path, monkeypatch):
    dist = tmp_path / "dist"
    _dummy(dist, ["runFixtureCli.mjs"])
    work = tmp_path / "work"
    work.mkdir()
    runner = FakeRunner()
    _use_runner(monkeypatch, runner)
    solve_run.main(["--species", "S1,S2,S3,S4,S5,S6", "--workdir", str(work),
                    "--dist", str(dist), "--stages", "fixture"])

    fixture_calls = [c for c in runner.calls if c["script"] == "runFixtureCli.mjs"]
    assert len(fixture_calls) == 1
    assert "--include-doubles" not in fixture_calls[0]["cmd"]


def test_needs_new_rom_for_include_doubles():
    import argparse
    ns = argparse.Namespace(include_doubles=True, include_deferred=False)
    assert solve_run._needs_new_rom(ns) is True


def _rom_args(*extra):
    return solve_run.parse_args(["--species", "S1,S2,S3,S4,S5,S6",
                                 "--workdir", "W"] + list(extra))


def test_check_rom_rom_wait_returns_when_symbols_appear(monkeypatch, capsys):
    args = _rom_args("--include-deferred", "--rom-wait", "3")
    results = iter([["gHarnessCarry"], ["gHarnessCarry"], []])
    missing_calls = []
    sleeps = []

    def fake_missing():
        missing_calls.append(1)
        return next(results)

    monkeypatch.setattr(solve_run, "_missing_harness_symbols", fake_missing)
    monkeypatch.setattr(solve_run.time, "sleep", sleeps.append)

    assert solve_run._check_rom(args) is None
    assert sleeps == [60, 60]
    assert len(missing_calls) == 3
    captured = capsys.readouterr()
    assert captured.out.strip() == "rom fresh after 2 min"
    assert captured.err.count("ROM STALE") == 1


def test_check_rom_rom_wait_exits_2_when_still_stale(monkeypatch, capsys):
    args = _rom_args("--include-deferred", "--rom-wait", "2")
    missing_calls = []
    sleeps = []

    def fake_missing():
        missing_calls.append(1)
        return ["gHarnessCarry"]

    monkeypatch.setattr(solve_run, "_missing_harness_symbols", fake_missing)
    monkeypatch.setattr(solve_run.time, "sleep", sleeps.append)

    with pytest.raises(SystemExit) as ei:
        solve_run._check_rom(args)
    assert ei.value.code == 2
    assert sleeps == [60, 60]
    assert len(missing_calls) == 3
    captured = capsys.readouterr()
    assert captured.out == ""
    assert captured.err.count("ROM STALE") == 1


def test_check_rom_without_rom_wait_exits_2_immediately(monkeypatch, capsys):
    args = _rom_args("--include-deferred")
    assert args.rom_wait == 0
    missing_calls = []
    sleeps = []

    def fake_missing():
        missing_calls.append(1)
        return ["gHarnessCarry"]

    monkeypatch.setattr(solve_run, "_missing_harness_symbols", fake_missing)
    monkeypatch.setattr(solve_run.time, "sleep", sleeps.append)

    with pytest.raises(SystemExit) as ei:
        solve_run._check_rom(args)
    assert ei.value.code == 2
    assert sleeps == []
    assert len(missing_calls) == 1
    captured = capsys.readouterr()
    assert captured.err.count("ROM STALE") == 1


def test_check_rom_bare_namespace_without_rom_wait_exits_2(monkeypatch):
    import argparse
    args = argparse.Namespace(include_deferred=True, include_doubles=False)
    sleeps = []
    monkeypatch.setattr(solve_run, "_missing_harness_symbols",
                        lambda: ["gHarnessCarry"])
    monkeypatch.setattr(solve_run.time, "sleep", sleeps.append)

    with pytest.raises(SystemExit) as ei:
        solve_run._check_rom(args)
    assert ei.value.code == 2
    assert sleeps == []


def test_check_rom_warn_only_path_ignores_rom_wait(monkeypatch, capsys):
    args = _rom_args("--rom-wait", "5")
    assert solve_run._needs_new_rom(args) is False
    missing_calls = []
    sleeps = []

    def fake_missing():
        missing_calls.append(1)
        return ["gHarnessCarry"]

    monkeypatch.setattr(solve_run, "_missing_harness_symbols", fake_missing)
    monkeypatch.setattr(solve_run.time, "sleep", sleeps.append)

    assert solve_run._check_rom(args) is None
    assert sleeps == []
    assert len(missing_calls) == 1
    captured = capsys.readouterr()
    assert captured.out == ""
    assert captured.err.count("ROM STALE") == 1
