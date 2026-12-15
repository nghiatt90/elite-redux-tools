"""Test for tools/c-engine/cbridge_score.py over hand-written per-game records.

Run: python3 -I tools/c-engine/tests/test_cbridge_score.py
"""
import json
import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
CENGINE = os.path.dirname(HERE)
sys.path.insert(0, CENGINE)

import cbridge_score  # noqa: E402


def _write(d, fi, config, g, **rec):
    base = dict(fight=fi, trainer="TRAINER_SIDNEY", kind="attack", config=config, game=g, seed=1,
                level=80, result="win", clean=True, wall=1.5)
    base.update(rec)
    with open(os.path.join(d, "f%d_%s_g%03d.json" % (fi, config, g)), "w") as f:
        json.dump(base, f)


def _fixture(d, n):
    path = os.path.join(d, "fixture.json")
    fights = [{"trainer": "TRAINER_SIDNEY", "kind": "attack"},
              {"trainer": "TRAINER_PHOEBE", "kind": "defense"},
              {"trainer": "TRAINER_GLACIA", "kind": "attack"}][:n]
    with open(path, "w") as f:
        json.dump({"fights": fights}, f)
    return path


def test_two_fights_mixed_records():
    with tempfile.TemporaryDirectory() as d:
        # fight 0: 7 clean wins, 3 clean losses, 1 unclean win -> 7/10 = 0.7, pass with need 10
        for g in range(1, 8):
            _write(d, 0, "ga", g, result="win", clean=True)
        for g in range(8, 11):
            _write(d, 0, "ga", g, result="loss", clean=True)
        _write(d, 0, "ga", 11, result="win", clean=False)
        # fight 1: 9 clean wins, need 10 -> fail despite 100%
        for g in range(1, 10):
            _write(d, 1, "ga", g, result="win", clean=True)
        # another config in the same dir must be ignored
        _write(d, 0, "role", 1, result="loss", clean=True)
        _write(d, 0, "expectimax", 1, result="loss", clean=True)

        out = cbridge_score.score(d, "ga", need=10, pass_rate=0.7)
        assert out["total"] == 2
        assert out["passed"] == 1
        f0, f1 = out["fights"]
        assert f0["fight"] == 0
        assert f0["games"] == 11
        assert f0["clean"] == 10
        assert f0["wins"] == 7
        assert f0["win_rate"] == 0.7
        assert f0["wilson"] == list(cbridge_score.wilson(7, 10))
        assert f0["level"] == 80
        assert f0["pass"] is True
        assert abs(f0["wall"] - 11 * 1.5) < 1e-9
        assert f1["fight"] == 1
        assert f1["games"] == 9 and f1["clean"] == 9 and f1["wins"] == 9
        assert f1["pass"] is False
        assert out["wall_seconds"] == sum(f["wall"] for f in out["fights"])


def test_fixture_adds_missing_fight():
    with tempfile.TemporaryDirectory() as d:
        for g in range(1, 8):
            _write(d, 0, "ga", g, result="win", clean=True)
        for g in range(8, 11):
            _write(d, 0, "ga", g, result="loss", clean=True)
        for g in range(1, 10):
            _write(d, 1, "ga", g, result="win", clean=True)
        fixture = _fixture(d, 3)

        out = cbridge_score.score(d, "ga", fixture=fixture, need=10, pass_rate=0.7)
        assert out["total"] == 3
        assert out["passed"] == 1
        f2 = out["fights"][2]
        assert f2["fight"] == 2
        assert f2["missing"] is True
        assert f2["games"] == 0 and f2["clean"] == 0 and f2["wins"] == 0
        assert f2["pass"] is False
        assert f2["trainer"] == "TRAINER_GLACIA"
        assert f2["kind"] == "attack"
        assert f2["level"] is None
        assert out["fights"][1]["trainer"] == "TRAINER_PHOEBE"


def test_wilson_verbatim():
    assert cbridge_score.wilson(0, 0) == (0.0, 0.0)
    assert tuple(round(x, 6) for x in cbridge_score.wilson(7, 10)) == (0.396773, 0.892211)


def test_no_absolute_home_path():
    text = open(os.path.join(CENGINE, "cbridge_score.py")).read()
    assert "/home/" not in text
    assert "import cbridge" not in text


if __name__ == "__main__":
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print("PASS", name)
    print("OK")
