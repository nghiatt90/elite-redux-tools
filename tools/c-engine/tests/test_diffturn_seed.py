"""Test for diffturn_c.py's SEEDSTRIDE schedule (B2 harness fix).

Run: python3 -I tools/c-engine/tests/test_diffturn_seed.py

The C side reseeds gRngValue and then burns a fixed number of frames before the
damage roll; the number of frames depends on the player's move slot. With the
historical consecutive seed schedule (stride 1) the LCG's upper 16 bits move too
little between seeds, so one slot's rolls collapse onto a few values (f1_t3 slot
2: post-turn HP only 64/73-75/82-84 over 200 runs). The fix spreads the seed
list; both engines must read the same env so the samples still line up.
"""
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))

import diffturn_c  # noqa: E402


def test_default_stride_is_historical_schedule():
    assert [diffturn_c.seed_for(1_000_000, i, 1) for i in range(4)] == [1_000_000, 1_000_001, 1_000_002, 1_000_003]


def test_stride_spreads_the_seeds():
    seeds = [diffturn_c.seed_for(4_000_000, i, 104729) for i in range(4)]
    assert len(set(seeds)) == 4
    assert any(b - a != 1 for a, b in zip(seeds, seeds[1:]))


def test_stride_env_is_read_by_both_sides():
    src = open(os.path.join(os.path.dirname(HERE), "diffturn_c.py")).read()
    assert 'os.environ.get("SEEDSTRIDE", "1")' in src
    ts = open(os.path.join(os.path.dirname(HERE), "ts", "diffturn.test.ts")).read()
    assert re.search(r"process\.env\.SEEDSTRIDE", ts), "diffturn.test.ts must honour SEEDSTRIDE"
    assert re.search(r"SEEDBASE \+ i \* SEEDSTRIDE", ts), "diffturn.test.ts must apply the stride to the run seed"


def test_locked_move_counts_as_a_turn_action():
    # chosen = [player move, foe chosen move]; locked = [player, foe]. A foe
    # mid-two-turn-move has no gChosenMoveByBattler entry, so the locked slot is
    # the only way `first` can see it acted.
    chosen, locked = [7, 0], [0, 5]
    assert diffturn_c.turn_move_is_tracked(5, chosen, locked)
    assert diffturn_c.turn_move_is_tracked(7, chosen, locked)
    assert not diffturn_c.turn_move_is_tracked(9, chosen, locked)
    assert not diffturn_c.turn_move_is_tracked(0, chosen, locked)


def test_foe_move_label_uses_the_locked_move_when_nothing_was_chosen():
    assert diffturn_c.foe_move_label(0, 5, False) == "MOVE_MEGA_PUNCH"
    assert diffturn_c.foe_move_label(7, 0, False) == diffturn_c.REV_M.get(7)
    assert diffturn_c.foe_move_label(0, 0, True) == "SWITCH"
    assert diffturn_c.foe_move_label(0, 0, False) == "NONE"


if __name__ == "__main__":
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print("PASS", name)
    print("ALL PASS")
