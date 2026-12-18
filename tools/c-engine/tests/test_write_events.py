"""Tests for writing battle events into game memory (eng.write_events).

Run: python3 -I tools/c-engine/tests/test_write_events.py
"""
import os
import struct
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
CENGINE = os.path.dirname(HERE)
sys.path.insert(0, HERE)
sys.path.insert(0, CENGINE)

import eng  # noqa: E402
from test_carry import FakeE  # noqa: E402

FLANNERY_EVENTS = [
    {"event": "BATTLE_EVENT_STEADY_SPECIAL", "data0": None, "data1": None},
    {"event": "BATTLE_EVENT_LAST_TOXIC", "data0": 2, "data1": None},
    {"event": "BATTLE_EVENT_PERMA_HEAL_BLOCK", "data0": None, "data1": None},
    {"event": "BATTLE_EVENT_STEADY_ACCURACY", "data0": None, "data1": None},
    {"event": "BATTLE_EVENT_LAST_BURNED", "data0": 2, "data1": None},
    {"event": "BATTLE_EVENT_POSTURE_DEFENSE", "data0": None, "data1": None},
    {"event": "BATTLE_EVENT_ONDS_COPY_STATS", "data0": None, "data1": None},
    {"event": "BATTLE_EVENT_POSTURE_SPECIAL", "data0": None, "data1": None},
    {"event": "BATTLE_EVENT_TENSE_BATTLE", "data0": None, "data1": None},
]

# struct BattleEvent is 4 bytes: id u8, data0 bits 0-3 + data1 bits 4-7 of byte 1, 2 pad bytes.
EXPECTED_FLANNERY = bytes.fromhex(
    "03000000"  # STEADY_SPECIAL 3
    "24020000"  # LAST_TOXIC 36, data0 2
    "a0000000"  # PERMA_HEAL_BLOCK 160
    "06000000"  # STEADY_ACCURACY 6
    "1f020000"  # LAST_BURNED 31, data0 2
    "09000000"  # POSTURE_DEFENSE 9
    "b4000000"  # ONDS_COPY_STATS 180
    "0a000000"  # POSTURE_SPECIAL 10
    "ff000000"  # TENSE_BATTLE 255
)


def test_write_events_flannery_layout():
    e = FakeE()
    eng.write_events(e, FLANNERY_EVENTS)
    assert len(e.lines) == 2, e.lines
    blob_cmd = e.lines[0].split()
    assert blob_cmd[0] == "wblob", blob_cmd
    assert blob_cmd[1] == "%x" % eng.A("gBattleEvents"), blob_cmd
    blob = bytes.fromhex(blob_cmd[2])
    assert len(blob) == 4 * len(FLANNERY_EVENTS), len(blob)
    assert blob == EXPECTED_FLANNERY, blob.hex()
    # Negative: a different event payload does not produce the same bytes.
    assert blob != EXPECTED_FLANNERY[:-4] + bytes.fromhex("ff010000")
    count_cmd = e.lines[1].split()
    assert count_cmd[0] == "w8", count_cmd
    assert count_cmd[1] == "%x" % eng.A("gNbBattleEvents"), count_cmd
    assert count_cmd[2] == "9", count_cmd


def test_write_events_packs_data1_in_high_nibble():
    events = [
        {"event": "BATTLE_EVENT_LAST_STAND", "data0": 5, "data1": 5},
        {"event": "BATTLE_EVENT_LAST_BLEED", "data0": 2, "data1": None},
    ]
    e = FakeE()
    eng.write_events(e, events)
    blob = bytes.fromhex(e.lines[0].split()[2])
    assert len(blob) == 8
    # LAST_STAND id 100; byte 1 = 5 | (5 << 4) = 0x55. LAST_BLEED id 34; byte 1 = 0x02.
    assert blob == struct.pack("<BBxx", 100, 0x55) + struct.pack("<BBxx", 34, 0x02), blob.hex()
    assert e.lines[1].split()[2] == "2"


def test_write_events_more_than_sixteen_raises():
    events = [FLANNERY_EVENTS[0]] * 17
    e = FakeE()
    try:
        eng.write_events(e, events)
        assert False, "expected AssertionError"
    except AssertionError:
        pass
    assert e.lines == [], e.lines


def test_write_events_empty_writes_zero_count():
    e = FakeE()
    eng.write_events(e, [])
    assert len(e.lines) == 1, e.lines
    parts = e.lines[0].split()
    assert parts[0] == "w8" and parts[1] == "%x" % eng.A("gNbBattleEvents") and parts[2] == "0", parts


def test_c_runner_refuses_environment_it_cannot_set():
    import cbridge

    assert cbridge.unsupported_env({"battleEvents": FLANNERY_EVENTS}) == []
    assert cbridge.unsupported_env({"inverseBattle": True}) == ["inverse battle"]
    assert cbridge.unsupported_env({"double": True}) == ["double/tag/multi battle"]
    effects = [{"effectType": "BATTLE_FIELD_EFFECT_ROOM", "fieldId": "STATUS_FIELD_TRICK_ROOM"}]
    assert cbridge.unsupported_env({"startFieldEffects": effects}) == [
        "start field effects (BATTLE_FIELD_EFFECT_ROOM STATUS_FIELD_TRICK_ROOM)"
    ]


if __name__ == "__main__":
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print("PASS", name)
    print("OK")
