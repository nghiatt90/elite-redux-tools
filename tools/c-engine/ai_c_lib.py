import sys, struct
import os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from paths import ER_HOME, REPO
from eng import *

GBR = A("gBattleResources")
GBS = A("gBattleStruct")
GCHM = A("gChosenMoveByBattler")


def final_scores(e):
    off = e.r32(A("gHarnessOffAiFinal"))
    base = e.r32(GBS) + off + (1 * 4 + 0) * 4
    sc = list(struct.unpack("<4b", e.blob(base, 4)))
    aip = struct.unpack("<I", e.blob(e.r32(GBR) + 20, 4))[0]
    flags = struct.unpack("<I", e.blob(aip + 12, 4))[0]
    return sc, flags
