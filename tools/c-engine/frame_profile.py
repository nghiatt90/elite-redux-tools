import sys, os, json, time, random, collections
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from paths import ER_HOME, REPO
os.environ.setdefault("ER_LEVEL", "80")
os.environ["NOSW"] = "1"
import policy as P
from policy import *

# Per-frame state sampling of a random-policy battle. The harness's own `advance` (the frame loop between prompts) is replaced
# by a Python re-implementation with identical stop conditions and key presses, which reads the callback state every frame:
# gMain.callback2, gBattleMainFunc, gBattlerControllerFuncs[0] and [1]. Frames outside `advance` (menu taps, fixed waits) are
# counted by frame-counter deltas and reported as scripted input frames.
REV = {}
for k, v in SYM.items():
    REV.setdefault(int(v, 16) | 1, k)
    REV.setdefault(int(v, 16), k)


def nm(a):
    return REV.get(a, "0x%08x" % a)


import re
BSI = A("gBattlescriptCurrInstr")
EXECF = A("gBattleControllerExecFlags")
ACTF = A("gCurrentActionFuncId")
SCRIPT_FNS = {A("RunBattleScriptCommands") | 1, A("RunBattleScriptCommands_PopCallbacksStack") | 1}
RTAF = A("RunTurnActionsFunctions") | 1
OPNAMES = {}
for line in open(os.environ.get("ER_UPSTREAM_SRC", REPO + "/pipeline/.upstream/eliteredux-source") + "/src/battle_script_commands.c").read().split("gBattleScriptingCommandsTable[])(void) = {")[1].split("};")[0].splitlines():
    m = re.match(r"\s*Cmd_(\w+),\s*// 0x([0-9A-Fa-f]+)", line)
    if m:
        OPNAMES[int(m.group(2), 16)] = m.group(1)
HIST = collections.Counter()
ADV_FRAMES = [0]
_stop = {}


def sampled_advance(self, maxf=4000):
    cfg = (CTRL, ACTION_FN, MAINF, TURNSEL_FN, CB2, BM_CB2, INIT_CB2, OUTCOME, MOVE_FN, PM_CB2)
    code = 4
    idle = 0
    keys = 0
    f = 0
    while f < maxf:
        cb2 = self.r32(cfg[4])
        ctrl = self.r32(cfg[0])
        mf = self.r32(cfg[2])
        if self.r8(cfg[7]) != 0 and cb2 != cfg[5]:
            code = 1
            break
        if cb2 == cfg[9]:
            code = 2
            break
        if ctrl == cfg[1] and mf == cfg[3]:
            code = 0
            break
        if ctrl == cfg[8] and mf == cfg[3]:
            code = 3
            break
        idle = idle + 1 if mf == cfg[3] else 0
        k = 1 if ((f % 8) < 3 and (mf != cfg[3] or idle > 40)) else 0
        if k != keys:
            self.cmd("keys %x" % k)
            keys = k
        ctrl1 = self.r32(cfg[0] + 4)
        ex = 1 if self.r32(EXECF) else 0
        af = self.r8(ACTF)
        op = "-"
        # HandleAction_RunBattleScript (action 10, B_ACTION_EXEC_SCRIPT) runs the same script loop under RunTurnActionsFunctions
        if mf in SCRIPT_FNS or (mf == RTAF and af == 10):
            op = OPNAMES.get(self.r8(self.r32(BSI)), "op?")
        HIST[(nm(cb2), nm(mf), nm(ctrl), nm(ctrl1), k, op, ex, af)] += 1
        self.cmd("frames 1")
        f += 1
    self.cmd("keys 0")
    ADV_FRAMES[0] += f
    return code, f


Eng.advance = sampled_advance


def frames_now(e):
    return int(e.cmd("time")[0].split()[1])



if __name__ == "__main__":
    fi = int(sys.argv[1])
    nb = int(sys.argv[2])
    seed0 = int(sys.argv[3])
    tot_frames = 0
    turns_total = 0
    for b in range(nb):
        seed = seed0 + b
        rng = random.Random(seed ^ 0x9e3779b9)
        P.LAST.clear()
        P.LAST["pref_override"] = [0]
        e = Eng()
        f0 = frames_now(e)
        a0 = ADV_FRAMES[0]
        code, f, tm = start_fight(e, FIGHTS[fi], seed, None)
        setup_adv = ADV_FRAMES[0] - a0
        setup_total = frames_now(e) - f0
        fb = frames_now(e)
        ab = ADV_FRAMES[0]
        # drop the setup histogram so the report is battle-only
        HIST.clear()
        turns = 0
        while code != 1 and turns < 100:
            me = e.bmon(0)
            opts = [k for k in range(4) if me["moves"][k] and me["pp"][k] > 0] or [0]
            r = run_move(e, rng.choice(opts))
            if r is None or r[0] == 3:
                e.tap(KB, 3, 10)
                continue
            code = r[0]
            turns += 1
        battle_total = frames_now(e) - fb
        battle_adv = ADV_FRAMES[0] - ab
        e.close()
        rec = dict(fight=fi, seed=seed, turns=turns, setup_frames=setup_total, setup_advance_frames=setup_adv, battle_frames=battle_total,
                   battle_advance_frames=battle_adv, scripted_frames=battle_total - battle_adv,
                   hist=[[list(k[:4]) + list(k[4:]), v] for k, v in HIST.most_common()])
        with open("%s/frame_profile_f%d.jsonl" % (ER_HOME, fi), "a") as fo:
            fo.write(json.dumps(rec) + "\n")
        print(fi, seed, "turns", turns, "frames", battle_total, "advance", battle_adv, "scripted", battle_total - battle_adv, flush=True)
