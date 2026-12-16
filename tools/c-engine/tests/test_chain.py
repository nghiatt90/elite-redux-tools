"""Tests for heal-free chain play in tools/c-engine/cbridge.py (play_chain, stage seeds).

Run: python3 -I tools/c-engine/tests/test_chain.py

Uses a monkeypatched fake Game class with scripted per-stage results, so no ROM
or Node bridge is needed.
"""
import json
import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
CENGINE = os.path.dirname(HERE)
sys.path.insert(0, CENGINE)

import cbridge  # noqa: E402


def slots(hp, status):
    return [dict(hp=h, status=s) for h, s in zip(hp, status)]


def stage_rec(result, hp, status, turns=4, clean=True, **extra):
    r = dict(fight=0, trainer="TRAINER_GRUNT_SPACE_CENTER_5", kind="attack", config="role", game=1, stage=0,
             seed=1, lead=0, level=80, expectimax=None, result=result, turns=turns, wall=1.5, bridge_s=0.2,
             counters=dict(fallback=0, rejected=0), clean=clean, ours=[], oursStatus=[],
             oursSlots=slots(hp, status), foe=[], unmapped={})
    r.update(extra)
    return r


class FakeBridge:
    def ask(self, o):
        raise AssertionError("fake Game must not ask the real bridge: %r" % (o,))

    def close(self):
        pass


class ScriptedGame:
    total = 3
    script = []
    calls = []

    def __init__(self, bridge, fi, config, g, dump_turns=(), stage=0, carry=None):
        self.fi, self.config, self.g = fi, config, g
        self.stage = stage
        self.carry = carry
        self.stages = ScriptedGame.total
        ScriptedGame.calls.append(dict(stage=stage, carry=carry))

    def play(self):
        return dict(ScriptedGame.script[self.stage])


def run_chain(script, total=3):
    old_game, old_bridge, old_out = cbridge.Game, cbridge.Bridge, cbridge.OUTDIR
    try:
        ScriptedGame.total = total
        ScriptedGame.script = script
        ScriptedGame.calls = []
        cbridge.Game = ScriptedGame
        cbridge.Bridge = FakeBridge
        with tempfile.TemporaryDirectory() as d:
            cbridge.OUTDIR = d
            out = cbridge.play_chain(0, "role", 1)
            files = sorted(os.listdir(d))
            combined = None
            name = "f0_role_g001.json"
            if name in files:
                combined = json.load(open(os.path.join(d, name)))
        return out, list(ScriptedGame.calls), files, combined
    finally:
        cbridge.Game = old_game
        cbridge.Bridge = old_bridge
        cbridge.OUTDIR = old_out


def test_stage_seed_keeps_stage0_and_mixes_later_stages():
    for g, fi in ((1, 0), (7, 3), (10, 5)):
        base = cbridge.seed_of(g, fi)
        assert cbridge.stage_seed(g, fi, 0) == base
        s1 = cbridge.stage_seed(g, fi, 1)
        s2 = cbridge.stage_seed(g, fi, 2)
        assert s1 != base, (g, fi)
        assert s2 != base and s2 != s1, (g, fi)
        assert cbridge.stage_seed(g, fi, 1) == s1


def test_all_three_stages_win_and_carry_flows_stage_to_stage():
    hp0, st0 = [0, 104, 0, 0, 96, 502], [0, 8, 0, 0, 0, 64]
    hp1, st1 = [0, 0, 0, 0, 40, 502], [0, 0, 0, 0, 0, 64]
    hp2, st2 = [0, 0, 0, 0, 12, 400], [0, 0, 0, 0, 0, 64]
    script = [
        stage_rec("win", hp0, st0, turns=5, seed=11, turnLog=[{"turn": 1}]),
        stage_rec("win", hp1, st1, turns=7, seed=22),
        stage_rec("win", hp2, st2, turns=3, seed=33),
    ]
    out, calls, files, combined = run_chain(script)
    assert out["result"] == "win", out
    assert out["stageReached"] == 2, out
    assert len(out["stages"]) == 3, out
    assert [s["result"] for s in out["stages"]] == ["win", "win", "win"]
    assert all("turnLog" not in s for s in out["stages"]), out["stages"]
    assert [c["stage"] for c in calls] == [0, 1, 2], calls
    assert calls[0]["carry"] is None, calls
    assert calls[1]["carry"] == {"hp": hp0, "status": st0}, calls[1]
    assert calls[2]["carry"] == {"hp": hp1, "status": st1}, calls[2]
    assert out["turns"] == 5 + 7 + 3, out
    assert out["seed"] == 11, out
    # Combined record keeps the existing file name; no per-stage files come from the fake Game.
    assert files == ["f0_role_g001.json"], files
    assert combined["result"] == "win" and len(combined["stages"]) == 3, combined


def test_stops_at_first_loss_and_reports_it():
    hp0, st0 = [10, 20, 0, 0, 0, 0], [0, 8, 0, 0, 0, 0]
    script = [
        stage_rec("win", hp0, st0, turns=4),
        stage_rec("loss", [0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0], turns=6),
        stage_rec("win", [1, 2, 3, 4, 5, 6], [0] * 6, turns=1),
    ]
    out, calls, files, combined = run_chain(script)
    assert out["result"] == "loss", out
    assert out["stageReached"] == 1, out
    assert [c["stage"] for c in calls] == [0, 1], calls
    assert [s["result"] for s in out["stages"]] == ["win", "loss"]
    assert calls[1]["carry"] == {"hp": hp0, "status": st0}, calls[1]
    assert out["turns"] == 4 + 6, out
    assert files == ["f0_role_g001.json"], files
    assert combined["result"] == "loss" and len(combined["stages"]) == 2, combined


def test_third_stage_loss_loses_the_chain():
    hp0, st0 = [10, 20, 0, 0, 0, 0], [0, 8, 0, 0, 0, 0]
    hp1, st1 = [5, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0]
    script = [
        stage_rec("win", hp0, st0),
        stage_rec("win", hp1, st1),
        stage_rec("loss", [0] * 6, [0] * 6),
    ]
    out, calls, _, _ = run_chain(script)
    assert out["result"] == "loss", out
    assert out["stageReached"] == 2, out
    assert [c["stage"] for c in calls] == [0, 1, 2], calls
    assert calls[2]["carry"] == {"hp": hp1, "status": st1}, calls[2]
    assert [s["result"] for s in out["stages"]] == ["win", "win", "loss"]


def test_first_stage_loss_plays_no_later_stage():
    script = [
        stage_rec("loss", [0] * 6, [0] * 6),
        stage_rec("win", [1] * 6, [0] * 6),
        stage_rec("win", [1] * 6, [0] * 6),
    ]
    out, calls, _, _ = run_chain(script)
    assert out["result"] == "loss", out
    assert out["stageReached"] == 0, out
    assert [c["stage"] for c in calls] == [0], calls
    assert len(out["stages"]) == 1, out


def test_non_win_result_is_reported_verbatim():
    hp0, st0 = [10, 20, 0, 0, 0, 0], [0, 8, 0, 0, 0, 0]
    script = [
        stage_rec("win", hp0, st0),
        stage_rec("hang", [1] * 6, [0] * 6),
        stage_rec("win", [1] * 6, [0] * 6),
    ]
    out, calls, _, _ = run_chain(script)
    assert out["result"] == "hang", out
    assert out["stageReached"] == 1, out
    assert [c["stage"] for c in calls] == [0, 1], calls


def test_clean_requires_every_played_stage_clean():
    hp0, st0 = [10, 20, 0, 0, 0, 0], [0, 8, 0, 0, 0, 0]
    script = [
        stage_rec("win", hp0, st0, clean=True),
        stage_rec("win", [1] * 6, [0] * 6, clean=False),
        stage_rec("win", [1] * 6, [0] * 6, clean=True),
    ]
    out, _, _, _ = run_chain(script)
    assert out["result"] == "win", out
    assert out["clean"] is False, out


if __name__ == "__main__":
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print("PASS", name)
    print("OK")
