import sys, os, json, collections, bisect, subprocess
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from paths import ER_HOME

# usage: frame_profile_report.py <fight> [top]. Reads frame_profile_f<fight>.jsonl (written by frame_profile.py).
# Category rules are approximate and keyed on names, see the table below.
fi = int(sys.argv[1])
top = int(sys.argv[2]) if len(sys.argv) > 2 else 20
tc = os.environ.get("ER_TOOLCHAIN", os.path.expanduser("~/toolchains/arm-gnu-toolchain-13.3.rel1-x86_64-arm-none-eabi")) + "/bin/arm-none-eabi-nm"
nmout = subprocess.run([tc, "-n", ER_HOME + "/built_patched/pokeemerald_modern.elf"], capture_output=True, text=True).stdout
SYMS = [(int(p[0], 16), p[2]) for p in (l.split() for l in nmout.splitlines()) if len(p) == 3 and p[1] in "TtWw"]
ADDRS = [s[0] for s in SYMS]


def name(n):
    if n.startswith("0x"):
        v = int(n, 16) & ~1
        i = bisect.bisect_right(ADDRS, v) - 1
        return SYMS[i][1] if v == SYMS[i][0] else n
    return n


TEXT_OPS = {"printstring", "printselectionstring", "printfromtable", "printselectionstringfromtable", "waitmessage", "resultmessage", "critmessage",
            "multihitresultmessage", "pause"}
ANIM_OPS = {"attackanimation", "waitanimation", "healthbarupdate", "effectivenesssound", "playanimation", "playanimation2", "dofaintanimation", "waitstate",
            "playse", "playfaintcry", "faintifabilitynotdamp", "jumpifnexttargetvalid"}


def category(c0, c1, op):
    for c in (c0, c1):
        if c.startswith("CompleteOnHealthbarDone"):
            return "anim: HP bar drain"
        if c.startswith("CompleteOnFinishedBattleAnimation") or c.startswith("DoHitAnimBlinkSpriteEffect"):
            return "anim: move / hit animation"
        if c.startswith("SwitchIn_") or c.startswith("FreeMonSpriteAfterFaintAnim") or c.startswith("EndDrawPartyStatusSummary"):
            return "anim: switch-in / faint"
        if c.startswith("CompleteOnInactiveTextPrinter"):
            return "text: printer wait"
    if op in TEXT_OPS:
        return "text: script print/wait message (%s)" % op if op in ("waitmessage", "pause") else "text: script print message"
    if op in ANIM_OPS:
        return "anim: script wait (%s)" % op
    if op != "-":
        return "logic: script command"
    return "logic/idle: turn-action functions, controllers idle"


rows = [json.loads(l) for l in open("%s/frame_profile_f%d.jsonl" % (ER_HOME, fi))]
tot = sum(r["battle_frames"] for r in rows)
adv = sum(r["battle_advance_frames"] for r in rows)
turns = sum(r["turns"] for r in rows)
print("fight", fi, "battles", len(rows), "turns", turns, "frames", tot, "per turn %.0f" % (tot / turns), "advance frames", adv,
      "scripted input frames", tot - adv, "(%.0f per turn, %.1f%% of frames)" % ((tot - adv) / turns, 100.0 * (tot - adv) / tot))
cat = collections.Counter()
opc = collections.Counter()
agg = collections.Counter()
for r in rows:
    for k, v in r["hist"]:
        cb2, mf, c0, c1, held, op, ex, af = k
        c0, c1 = name(c0), name(c1)
        cat[category(c0, c1, op)] += v
        if op != "-":
            opc[op] += v
        agg[(mf, c0, c1, op, ex, af)] += v
print("by category (share of advance frames; the scripted input frames are separate):")
for k, v in cat.most_common():
    print("  %6d %5.1f%%  %s" % (v, 100.0 * v / adv, k))
print("script opcode at the current instruction while the script is running (top):")
for k, v in opc.most_common(top):
    print("  %6d %5.1f%%  %s" % (v, 100.0 * v / adv, k))
print("idle bucket (RunTurnActionsFunctions, controllers idle) by (execFlags!=0, gCurrentActionFuncId):")
idle = collections.Counter()
for (mf, c0, c1, op, ex, af), v in agg.items():
    if op == "-" and category(c0, c1, op).startswith("logic/idle"):
        idle[(mf, ex, af)] += v
for k, v in idle.most_common(10):
    print("  %6d %5.1f%%  %s" % (v, 100.0 * v / adv, k))
