"""Tests for CBRIDGE_DIST in cbridge.py and dist pinning in solve_run.py.

Run: python3 -I -m pytest tools/c-engine/tests/test_dist_pin.py -q
"""
import os
import sys
import types

HERE = os.path.dirname(os.path.abspath(__file__))
CENGINE = os.path.dirname(HERE)
sys.path.insert(0, CENGINE)

import cbridge  # noqa: E402
import solve_run  # noqa: E402


def _capture_popen(calls):
    class _FakePopen:
        def __init__(self, argv, **kwargs):
            calls.append(list(argv))

    return _FakePopen


def test_bridge_uses_cbridge_dist_when_set(tmp_path, monkeypatch):
    dist = tmp_path / "pinned-dist"
    monkeypatch.setenv("CBRIDGE_DIST", str(dist))
    calls = []
    monkeypatch.setattr(cbridge.subprocess, "Popen", _capture_popen(calls))
    cbridge.Bridge()
    assert calls[0][1] == str(dist / "cEngineBridgeServer.mjs")


def test_bridge_defaults_to_web_dist_solver_when_unset(monkeypatch):
    monkeypatch.delenv("CBRIDGE_DIST", raising=False)
    calls = []
    monkeypatch.setattr(cbridge.subprocess, "Popen", _capture_popen(calls))
    cbridge.Bridge()
    assert calls[0][1].endswith(os.path.join("web", "dist-solver", "cEngineBridgeServer.mjs"))


def test_pin_dist_copies_once_and_reuses(tmp_path):
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "one.mjs").write_text("v1")
    workdir = tmp_path / "work"
    workdir.mkdir()

    pinned = solve_run.pin_dist(str(dist), str(workdir))
    expected = os.path.abspath(str(workdir / "dist-solver"))
    assert pinned == expected
    assert os.path.isabs(pinned)
    assert (workdir / "dist-solver" / "one.mjs").read_text() == "v1"

    (dist / "one.mjs").write_text("v2")
    assert solve_run.pin_dist(str(dist), str(workdir)) == expected
    assert (workdir / "dist-solver" / "one.mjs").read_text() == "v1"


def test_run_pick_passes_cbridge_dist(tmp_path, monkeypatch):
    calls = []

    class _Handle:
        def wait(self):
            return 0

    def fake_run(cmd, log_path, env=None):
        calls.append(dict(cmd=list(cmd), log=log_path, env=env))
        return _Handle()

    monkeypatch.setattr(solve_run, "run", fake_run)
    args = types.SimpleNamespace(
        dist=str(tmp_path / "dist-solver"), games=10, procs=5)
    solve_run._run_pick(args, str(tmp_path / "work"))
    assert calls[0]["env"]["CBRIDGE_DIST"] == os.path.abspath(args.dist)


def test_pin_dist_flag_default_on_and_can_disable(tmp_path):
    args = solve_run.parse_args(["--species", "S", "--workdir", str(tmp_path)])
    assert args.pin_dist is True
    args = solve_run.parse_args(["--species", "S", "--workdir", str(tmp_path), "--no-pin-dist"])
    assert args.pin_dist is False


def test_no_pin_dist_keeps_given_dist_and_copies_nothing(tmp_path, monkeypatch):
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "runFixtureCli.mjs").write_text("")
    work = tmp_path / "work"
    calls = []

    class _Handle:
        def wait(self):
            return 0

    def fake_run(cmd, log_path, env=None):
        calls.append(dict(cmd=list(cmd), env=env))
        return _Handle()

    monkeypatch.setattr(solve_run, "run", fake_run)
    solve_run.main(["--species", "S", "--workdir", str(work),
                    "--dist", str(dist), "--no-pin-dist", "--stages", "fixture"])
    assert not (work / "dist-solver").exists()
    assert calls[0]["cmd"][1] == str(dist / "runFixtureCli.mjs")
    assert calls[0]["env"] is None
