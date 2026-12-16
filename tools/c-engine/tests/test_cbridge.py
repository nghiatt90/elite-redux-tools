"""Test for tools/c-engine/cbridge.py and cbridge_batch.py import paths and pure helpers.

Run: python3 -I tools/c-engine/tests/test_cbridge.py

Both scripts must import from tracked code under tools/c-engine with no absolute
home path. Running a battle needs a built ROM outside the repo, so this only
checks importability and the pure helpers (seed_of, wilson, FIGHTS).
"""
import importlib
import json
import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
CENGINE = os.path.dirname(HERE)
sys.path.insert(0, CENGINE)

import cbridge  # noqa: E402
import cbridge_batch  # noqa: E402


def test_seed_of():
    assert cbridge.seed_of(1, 0) == 2462723855
    assert cbridge.seed_of(7, 3) == 621907559
    assert cbridge.seed_of(10, 5) == 2047545223


def test_wilson():
    assert cbridge_batch.wilson(0, 0) == (0.0, 0.0)
    assert tuple(round(x, 6) for x in cbridge_batch.wilson(7, 10)) == (0.396773, 0.892211)
    assert tuple(round(x, 6) for x in cbridge_batch.wilson(10, 10)) == (0.72246, 1.0)


def test_fights():
    assert len(cbridge.FIGHTS) == 6


def test_fixture_env_override():
    old = os.environ.pop("CBRIDGE_FIXTURE", None)
    path = None
    try:
        reloaded = importlib.reload(cbridge)
        assert len(reloaded.FIGHTS) == 6
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as f:
            json.dump({"fights": [{"trainer": "TRAINER_SIDNEY"}, {"trainer": "TRAINER_PHOEBE"}]}, f)
            path = f.name
        os.environ["CBRIDGE_FIXTURE"] = path
        reloaded = importlib.reload(cbridge)
        assert len(reloaded.FIGHTS) == 2
    finally:
        if path is not None:
            os.unlink(path)
        if old is None:
            os.environ.pop("CBRIDGE_FIXTURE", None)
        else:
            os.environ["CBRIDGE_FIXTURE"] = old
        importlib.reload(cbridge)


def test_pack_team_uses_start_level():
    text = open(os.path.join(CENGINE, "cbridge.py")).read()
    assert "pack_team(team, 80" not in text
    assert 'level = start["level"]' in text
    assert "pack_team(team, level" in text


def test_job_error_names_exception_type():
    old_bridge = cbridge_batch.BRIDGE
    old_game = cbridge_batch.CB.Game

    class RaisingGame:
        def __init__(self, *args, **kwargs):
            raise KeyError(None)

    try:
        cbridge_batch.BRIDGE = None
        cbridge_batch.CB.Game = RaisingGame
        result = cbridge_batch.job((3, "role", 1))
        assert result["result"] == "error:KeyError: None", result
        assert result["clean"] is False
        assert result["fight"] == 3
        assert result["game"] == 1
    finally:
        cbridge_batch.BRIDGE = old_bridge
        cbridge_batch.CB.Game = old_game


def test_run_frames_move_result_flags():
    class FakeE:
        def __init__(self):
            self.cmds = []

        def cmd(self, text):
            self.cmds.append(text)
            return []

        def pick_count(self):
            return 0

    def frame(move, mrf, outcome=0):
        return dict(outcome=outcome, cb2=0, ctrl0=0, mf=0, attacker=0, move=move, hp=[100, 100, 0, 0],
                    species=[1, 2, 0, 0], crit=0, mrf=mrf)

    frames = [frame(0, 0), frame(5, 0), frame(5, 1, outcome=1)]
    calls = []

    def fake_poll(e, nframes=1):
        calls.append(nframes)
        return frames[len(calls) - 1]

    old = cbridge.poll
    try:
        cbridge.poll = fake_poll
        g = cbridge.Game.__new__(cbridge.Game)
        g.e = FakeE()
        g.c = dict(fallback=0, rejected=0, harnessPicked=0, noPrompt=0, hang=0, chooseMismatch=0, nullChoice=0, struggle=0)
        g.tenure = 0
        code, ev = g.run_frames(None)
    finally:
        cbridge.poll = old
    assert code == 1, code
    assert len(ev["seq"]) == 1, ev["seq"]
    assert ev["seq"][0] == [0, cbridge.REV_M.get(5), 100, 100, 1, 2, 1], ev["seq"][0]


def test_no_absolute_home_path():
    for name in ("cbridge.py", "cbridge_batch.py"):
        text = open(os.path.join(CENGINE, name)).read()
        assert "/home/" not in text, name


if __name__ == "__main__":
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print("PASS", name)
    print("OK")
