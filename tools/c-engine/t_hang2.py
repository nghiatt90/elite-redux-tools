import sys, os, subprocess
os.environ["ER_LEVEL"] = "80"
import os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from paths import ER_HOME, REPO
from policy import *

ELF = S + "/built_patched/pokeemerald_modern.elf"


def name(a):
    if a == 0:
        return "-"
    o = subprocess.run(["arm-none-eabi-addr2line", "-f", "-e", ELF, hex(a & ~1)], capture_output=True, text=True).stdout.split("\n")[0]
    return o


st = sys.argv[1]
e = Eng()
e.cmd("loadfile " + st)
print("cb2", name(e.r32(CB2)), "cb1", name(e.r32(GMAIN)), "ctrl", name(e.r32(CTRL)), "mainfunc", name(e.r32(MAINF)))
gt = A("gTasks")
b = e.blob(gt, 16 * 40)
for i in range(16):
    t = b[i * 40:(i + 1) * 40]
    f, = struct.unpack_from("<I", t, 0)
    if t[4]:
        print("task", i, name(f), "prio", t[7], "data", struct.unpack_from("<16h", t, 8)[:8])
print("gPaletteFade", e.blob(A("gPaletteFade"), 16).hex(), "partymenu", e.blob(A("gPartyMenu"), 16).hex())
print("gPartyMenuUseExitCallback", e.r8(A("gPartyMenuUseExitCallback")), "gSelectedMonPartyId", e.r8(A("gSelectedMonPartyId")))
print("vblank cb", name(e.r32(GMAIN + 12)), "gMain.state", e.r8(GMAIN + 0x438))
print("DISPCNT", hex(e.r16(0x04000000)))
e.close()
