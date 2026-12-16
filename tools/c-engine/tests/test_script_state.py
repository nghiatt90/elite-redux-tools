"""Tests for tools/c-engine optional battle script state (gHarnessScript) and the harness_entry.patch hunk counts.

Run: python3 -I tools/c-engine/tests/test_script_state.py
"""
import os
import struct
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
CENGINE = os.path.dirname(HERE)
sys.path.insert(0, HERE)
sys.path.insert(0, CENGINE)

import eng  # noqa: E402
from test_carry import FakeE, _check_hunks  # noqa: E402


def test_pack_script():
    blob = eng.pack_script(0x1, 3, 0x7, 5, 1)
    assert len(blob) == 16, len(blob)
    vals = struct.unpack("<IIHHHBB", blob)
    assert vals == (1, 1, 3, 7, 5, 1, 0), vals
    # Negative: disabled/zero state does not match an enabled pack.
    assert struct.unpack("<IIHHHBB", b"\0" * 16) != vals
    assert struct.unpack("<IIHHHBB", blob)[0] == 1


def test_write_script_missing_symbol():
    old = eng.HSCRIPT
    try:
        eng.HSCRIPT = None
        try:
            eng.write_script(FakeE(), 0x1, 3, 0x7, 5, 1)
            assert False, "expected RuntimeError"
        except RuntimeError as ex:
            assert str(ex) == "gHarnessScript missing: rebuild the ROM (tools/c-engine/README.md)", str(ex)
    finally:
        eng.HSCRIPT = old


def test_write_script_single_wblob():
    old = eng.HSCRIPT
    addr = 0x020278B0
    try:
        eng.HSCRIPT = addr
        e = FakeE()
        eng.write_script(e, 0x1, 3, 0x7, 5, 1)
        assert len(e.lines) == 1, e.lines
        parts = e.lines[0].split()
        assert parts[0] == "wblob", parts
        assert parts[1] == "%x" % addr, parts
        assert bytes.fromhex(parts[2]) == eng.pack_script(0x1, 3, 0x7, 5, 1)
        # Negative: a different pack does not produce the same bytes.
        assert bytes.fromhex(parts[2]) != eng.pack_script(0x1, 3, 0x7, 5, 0)
    finally:
        eng.HSCRIPT = old


def test_reset_script_zeroes():
    old = eng.HSCRIPT
    addr = 0x020278B0
    try:
        eng.HSCRIPT = addr
        e = FakeE()
        eng.reset_script(e)
        assert len(e.lines) == 1, e.lines
        parts = e.lines[0].split()
        assert parts[0] == "wblob", parts
        assert parts[1] == "%x" % addr, parts
        assert bytes.fromhex(parts[2]) == b"\0" * 16, parts[2]
    finally:
        eng.HSCRIPT = old


def test_harness_patch():
    text = open(os.path.join(CENGINE, "harness_entry.patch")).read()
    assert "struct HarnessScript" in text
    assert "gHarnessScript" in text
    assert "FLAG_SYS_INVERSE_BATTLE" in text
    assert "RegisterBattleEvent(" in text
    assert _check_hunks(text) >= 6


if __name__ == "__main__":
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print("PASS", name)
    print("OK")
