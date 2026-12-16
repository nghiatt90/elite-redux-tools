"""Test that tools/c-engine/snap.py poll() exposes battlers 0-3 (controller funcs, stat stages, status1).

Run: python3 -I tools/c-engine/tests/test_poll_doubles.py
"""
import os
import struct
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
CENGINE = os.path.dirname(HERE)
sys.path.insert(0, CENGINE)

from snap import poll, G, P_LO, P_LEN  # noqa: E402


class FakeE:
    def __init__(self):
        self.lines = []
        self.mem = {}

    def put32(self, addr, val):
        self.mem.update((addr + i, b) for i, b in enumerate(struct.pack("<I", val)))

    def put8(self, addr, val):
        self.mem[addr] = val

    def blob(self, addr, n):
        return bytes(self.mem.get(addr + i, 0) for i in range(n))

    def cmd(self, text):
        self.lines.append(text)
        out = []
        for line in text.splitlines():
            parts = line.split()
            if not parts:
                continue
            if parts[0] == "frames":
                continue
            if parts[0] == "rblob":
                addr, n = int(parts[1], 16), int(parts[2])
                data = self.blob(addr, n)
                assert len(data) == n, (addr, n, len(data))
                out.append(data.hex())
            elif parts[0] == "r32":
                addr = int(parts[1], 16)
                out.append("cb2: %08x" % struct.unpack("<I", self.blob(addr, 4))[0])
            else:
                raise AssertionError("unexpected command: %r" % line)
        return out


def test_poll_ctrl():
    e = FakeE()
    vals = [0x08011111, 0x08022222, 0x08033333, 0x08044444]
    for i, v in enumerate(vals):
        e.put32(G["gBattlerControllerFuncs"] + 4 * i, v)
    p = poll(e, 0)
    assert p["ctrl"] == vals, p["ctrl"]
    assert p["ctrl0"] == vals[0], p["ctrl0"]


def test_poll_battler23_status_and_stat():
    e = FakeE()
    bm = G["gBattleMons"]
    e.put32(bm + 3 * 104 + 8, 0x42)
    e.put8(bm + 2 * 104 + 60, 5)
    p = poll(e, 0)
    assert p["status1"][3] == 0x42, p["status1"]
    assert p["stat"][2][0] == 5, p["stat"]
    assert len(p["stat"]) == 4, len(p["stat"])
    assert len(p["status1"]) == 4, len(p["status1"])


def test_poll_move_result_flags():
    e = FakeE()
    e.put32(G["gMoveResultFlags"], 0x29)
    p = poll(e, 0)
    assert p["mrf"] == 0x29, p["mrf"]


def test_blob_covers_battler3():
    assert G["gBattleMons"] + 3 * 104 + 68 <= P_LO + P_LEN, (hex(G["gBattleMons"]), hex(P_LO), hex(P_LEN))


if __name__ == "__main__":
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print("PASS", name)
    print("OK")
