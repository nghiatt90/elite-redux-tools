"""Tests for tools/c-engine HP/status carry-in (gHarnessCarry) and the harness_entry.patch hunk counts.

Run: python3 -I tools/c-engine/tests/test_carry.py
"""
import os
import re
import struct
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
CENGINE = os.path.dirname(HERE)
sys.path.insert(0, CENGINE)

import eng  # noqa: E402
import policy  # noqa: E402


class FakeE:
    def __init__(self, blob=b""):
        self.lines = []
        self._blob = blob

    def cmd(self, line):
        self.lines.append(line)
        return []

    def blob(self, base, n):
        return self._blob[:n]


def test_pack_carry():
    hp = [10, 20, 0, 0, 0, 0]
    status = [0, 8, 0, 0, 0, 0]
    blob = eng.pack_carry(hp, status)
    assert len(blob) == 40, len(blob)
    vals = struct.unpack("<I6I6H", blob)
    assert vals[0] == 1
    assert list(vals[1:7]) == status
    assert list(vals[7:13]) == hp
    # Short parties are padded with 0.
    padded = struct.unpack("<I6I6H", eng.pack_carry([1, 2], [3]))
    assert padded == (1, 3, 0, 0, 0, 0, 0, 1, 2, 0, 0, 0, 0)
    # A 7-entry list is rejected.
    try:
        eng.pack_carry([0] * 7, [0] * 6)
        assert False, "expected AssertionError"
    except AssertionError:
        pass


def test_write_carry_missing_symbol():
    old = eng.HCARRY
    try:
        eng.HCARRY = None
        try:
            eng.write_carry(FakeE(), [0] * 6, [0] * 6)
            assert False, "expected RuntimeError"
        except RuntimeError as ex:
            assert str(ex) == "gHarnessCarry missing: rebuild the ROM (tools/c-engine/README.md)", str(ex)
    finally:
        eng.HCARRY = old


def test_write_carry_single_wblob():
    old = eng.HCARRY
    addr = 0x020278AC
    try:
        eng.HCARRY = addr
        e = FakeE()
        hp, status = [10, 20, 0, 0, 0, 0], [0, 8, 0, 0, 0, 0]
        eng.write_carry(e, hp, status)
        assert len(e.lines) == 1, e.lines
        parts = e.lines[0].split()
        assert parts[0] == "wblob", parts
        assert parts[1] == "%x" % addr, parts
        assert bytes.fromhex(parts[2]) == eng.pack_carry(hp, status)
    finally:
        eng.HCARRY = old


def _check_hunks(patch_text):
    lines = patch_text.splitlines()
    i = 0
    hunks = 0
    while i < len(lines):
        m = re.match(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@", lines[i])
        if not m:
            i += 1
            continue
        old_count = int(m.group(2)) if m.group(2) is not None else 1
        new_count = int(m.group(4)) if m.group(4) is not None else 1
        i += 1
        old_seen = new_seen = 0
        while i < len(lines) and not lines[i].startswith("@@ ") and not lines[i].startswith("diff --git "):
            line = lines[i]
            if line.startswith("+"):
                new_seen += 1
            elif line.startswith("-"):
                old_seen += 1
            elif line.startswith(" ") or line == "":
                old_seen += 1
                new_seen += 1
            # "\ No newline at end of file" counts for neither side
            i += 1
        assert old_seen == old_count, (hunks, old_seen, old_count, lines[i - 1])
        assert new_seen == new_count, (hunks, new_seen, new_count, lines[i - 1])
        hunks += 1
    return hunks


def test_harness_patch():
    text = open(os.path.join(CENGINE, "harness_entry.patch")).read()
    assert "gHarnessCarry" in text
    assert "FLAG_SYS_DISABLE_AUTOHEAL" in text
    assert "struct HarnessCarry" in text
    assert _check_hunks(text) >= 6


def test_decode_party_status_offset():
    blob = bytearray(6 * eng.MONSZ)
    statuses = [8, 64, 128, 16, 32, 0]
    for i in range(6):
        m = i * eng.MONSZ
        struct.pack_into("<H", blob, m + 16, 10 + i)          # species in w4 low half (offset 16)
        struct.pack_into("<I", blob, m + 56, statuses[i])     # struct Pokemon status (pokemon.h:133)
        struct.pack_into("<HH", blob, m + 62, 30 + i, 40 + i) # hp, maxHP
    out = policy.decode_party(FakeE(bytes(blob)))
    assert len(out) == 6
    for i, p in enumerate(out):
        assert p["status"] == statuses[i], (i, p)
        assert p["species"] == 10 + i
        assert p["hp"] == 30 + i
        assert p["mhp"] == 40 + i


if __name__ == "__main__":
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print("PASS", name)
    print("OK")
