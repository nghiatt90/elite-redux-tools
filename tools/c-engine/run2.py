import sys, time
import os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from paths import ER_HOME, REPO
from team import *

BPI = 0x0201c488  # gBattlerPartyIndexes (u16 per battler)
INIT_CB2 = 0x080892bd


def set_opts(h, diff, scene_off=True, set_style=True):
    p = sb2_ptr(h) + 0xC89
    b = h.r8(p) & 0x01
    if set_style:
        b |= 0x02
    if scene_off:
        b |= 0x04
    h.cmd("w8 %x %x" % (p, b | (diff << 4)))


def alive(h, i):
    return getd(h, mon_addr(i), F["HP"]) > 0


def enemy_party(h):
    out = []
    for i in range(6):
        sp = getd(h, 0x02039ad0 + i * MONSZ, F["SPECIES"])
        if sp:
            out.append(sp)
    return out


def hp_pair(h, b):
    return h.r16(BMONS + b * 0x68 + 0x36), h.r16(BMONS + b * 0x68 + 0x38)


def handle_switch(h, log):
    cur = h.r16(BPI)
    tgt = next((i for i in range(6) if i != cur and getd(h, mon_addr(i), F["SPECIES"]) and alive(h, i)), None)
    if tgt is None:
        h.cmd("tap 1 3 10")
        return False
    h.cmd("frames 30")
    n = tgt - cur
    for _ in range(abs(n)):
        h.cmd("tap %x 3 8" % (DOWN if n > 0 else UP))
    h.cmd("tap 1 3 15")   # open submenu
    h.cmd("tap 1 3 30")   # Shift / Send out
    h.cmd("frames 60")
    log.append(("switch", cur, tgt, "now", h.r16(BPI)))
    return True


def play(h, policy, log, maxiter=3000):
    turns = 0
    for it in range(maxiter):
        cb2 = h.r32(CB2)
        out = h.r8(OUTCOME)
        if out != 0 and cb2 != BATTLEMAIN_CB2:
            return "over", turns
        if cb2 not in (BATTLEMAIN_CB2, INIT_CB2):
            handle_switch(h, log)
            continue
        h.cmd("frames 6")
        if at_prompt(h):
            slot = policy(h, turns)
            choose_move(h, slot)
            turns += 1
            continue
        h.cmd("tap 1 3 4")
    return "timeout", turns


if __name__ == "__main__":
    pass
