import sys, os
import os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from paths import ER_HOME, REPO
import subprocess, sys, time, re, os

S = ER_HOME

CTRL = 0x03002080      # gBattlerControllerFuncs[0]
MAINF = 0x03002020     # gBattleMainFunc
CB2 = 0x03003424       # gMain.callback2
OUTCOME = 0x0201c908
MOVECUR = 0x0201cb1c
BMONS = 0x0201c50c
RNG = 0x03004308
ACTION_FN = 0x0805c421
TURNSEL_FN = 0x0808dfad
BATTLEMAIN_CB2 = 0x0808a939


class H:
    def __init__(self):
        self.p = subprocess.Popen([S + "/harness2", S + "/er.gba"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1)

    def cmd(self, line):
        self.p.stdin.write(line + "\necho @@\n")
        self.p.stdin.flush()
        out = []
        while True:
            l = self.p.stdout.readline()
            if l.strip() == "@@":
                return out
            if l == "":
                raise RuntimeError("harness died")
            out.append(l.rstrip())

    def r32(self, a):
        o = self.cmd("r32 %x" % a)
        return int(o[0].split(": ")[1], 16)

    def r16(self, a):
        o = self.cmd("r16 %x" % a)
        return int(o[0].split(": ")[1], 16)

    def r8(self, a):
        o = self.cmd("r8 %x" % a)
        return int(o[0].split(": ")[1], 16)

    def close(self):
        self.p.stdin.write("quit\n")
        self.p.stdin.flush()
        self.p.wait()


A, B, RIGHT, LEFT, UP, DOWN = 1, 2, 0x10, 0x20, 0x40, 0x80


def setup(h, trainer, species, level, seed=None):
    h.cmd("loadfile prev/st_room.state")
    h.cmd("frames 5")
    h.cmd("call 081f893c %x %x 0 0" % (species, level))
    h.cmd("w32 0201c3f4 8")
    h.cmd("w16 0201cbce %x" % trainer)
    h.cmd("w32 03003428 0818484d")
    if seed is not None:
        h.cmd("w32 %x %x" % (RNG, seed))
    h.cmd("call 08168b10 080892bd 0 0 0")


def at_prompt(h):
    return h.r32(CTRL) == ACTION_FN and h.r32(MAINF) == TURNSEL_FN


def battle_over(h):
    return h.r8(OUTCOME) != 0 and h.r32(CB2) != BATTLEMAIN_CB2


def advance_to_prompt(h, maxtaps=400):
    """mash A through text until the action prompt (returns 'prompt'), or the battle ends ('over')."""
    for i in range(maxtaps):
        if battle_over(h):
            return "over"
        h.cmd("frames 6")
        if at_prompt(h):
            return "prompt"
        h.cmd("tap 1 3 4")
    return "timeout"


def choose_move(h, slot):
    h.cmd("tap 1 4 20")  # Fight
    h.cmd("frames 20")
    cur = h.r8(MOVECUR)
    # slot layout: 0 TL 1 TR 2 BL 3 BR
    cx, cy = cur & 1, cur >> 1
    tx, ty = slot & 1, slot >> 1
    if cx != tx:
        h.cmd("tap %x 4 8" % (RIGHT if tx else LEFT))
    if cy != ty:
        h.cmd("tap %x 4 8" % (DOWN if ty else UP))
    h.cmd("tap 1 4 10")


if __name__ == "__main__":
    t0 = time.time()
    h = H()
    setup(h, 2, 0x175, 50)
    print("setup", time.time() - t0)
    r = advance_to_prompt(h)
    print("1st prompt:", r, "t=", time.time() - t0)
    h.cmd("shot x1.ppm")
    h.cmd("tap 1 4 20")
    h.cmd("frames 20")
    print("move-menu ctrl fn", hex(h.r32(CTRL)), "cursor", h.r8(MOVECUR))
    h.cmd("shot x2.ppm")
    h.close()
