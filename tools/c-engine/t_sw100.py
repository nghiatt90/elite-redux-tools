"""100 voluntary switch decisions in a row (plus whatever forced switches follow), no hang. Prints per-case counters."""
import sys, os, time, random
os.environ["ER_LEVEL"] = "80"
import os; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from paths import ER_HOME, REPO
from policy import *

rng = random.Random(5)
stats = dict(switch_ok=0, switch_illegal=0, hang=0, faint_on_entry=0, forced=0, menu_opened=0, choice_lead_switch=0, battles=0)
t0 = time.time()
fi = int(sys.argv[1]) if len(sys.argv) > 1 else 0
n_target = int(sys.argv[2]) if len(sys.argv) > 2 else 100
game = 0
while stats["switch_ok"] < n_target and game < 40:
    game += 1
    e = Eng()
    code, f, tm = start_fight(e, FIGHTS[fi], 900 + game)
    stats["battles"] += 1
    turns = 0
    while code in (0,) and turns < 60 and stats["switch_ok"] < n_target:
        mine = decode_party(e)
        cur = e.r16(BPI)
        bench = [p for p in mine if p["species"] and p["hp"] > 0 and p["i"] != cur]
        me = e.bmon(0)
        if bench and turns % 2 == 0:
            tgt = rng.choice(bench)["i"]
            was_choice = me["item"] in (T.ITEMS["ITEM_CHOICE_SCARF"], T.ITEMS["ITEM_CHOICE_BAND"])
            tspec = [p for p in mine if p["i"] == tgt][0]["species"]
            pc0 = e.pick_count()
            r = run_switch(e, tgt)
            if r is None:
                stats["switch_illegal"] += 1
                code = 0
            else:
                stats["switch_ok"] += 1
                code = r[0]
                after = decode_party(e)
                if any(p["species"] == tspec and p["hp"] == 0 for p in after):
                    stats["faint_on_entry"] += 1
                if was_choice:
                    stats["choice_lead_switch"] += 1
        else:
            # attack with a random legal move
            names = [k for k in range(4) if me["moves"][k] and me["pp"][k] > 0]
            r = run_move(e, rng.choice(names))
            code = r[0] if r else 4
            if r and r[0] == 3:
                e.tap(KB, 3, 10)
                code, _ = e.advance(3000)
        turns += 1
        if code == 2:
            stats["menu_opened"] += 1
            break
    if code == 4:
        stats["hang"] += 1
        e.cmd("savefile sw100_hang_%d.state" % game)
    stats["forced"] += e.pick_count()
    e.close()
print(stats, "games", game, "wall %.0fs" % (time.time() - t0))
