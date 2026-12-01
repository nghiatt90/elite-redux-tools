"""diffturn_c.py <snap-base> <n> <seedbase> <procs> [out]

Distributional one-turn runner, C side (Vikunja 508 / A3).

Loads the saved between-turns battle state <snap-base>.state (e.g. f0_t1), reseeds
gRngValue per run, picks the player's move slot the way conf.py does, runs exactly
one turn to the next between-turns stop (or battle end / forced-switch party menu)
with snap.py's polled_advance, then writes one JSONL line per run:

    {"slot": k, "seed": s, "stop": code, "first": battlerId|null,
     "foeMove": "MOVE_X"|"SWITCH"|"NONE",
     "sentIn": {"slot": partyIndex, "species": "SPECIES_X"}|null,
     "snapshot": <snap.py snapshot()>}

`sentIn` records the party slot (by species) the harness sent in after a faint
this turn: HarnessChooseMon answers from gHarnessPick.pref, which
policy.set_bench_pref fills. It is null when the active party slot did not
change.

`first` and `foeMove` are measured live during the turn (gBattlerAttacker /
gCurrentMove / gChosenMoveByBattler / gChosenActionByBattler): the post-turn dump
does not carry the turn order, so the compare needs one scalar both engines emit
the same way.

snap.py sets ER_HARNESS=harness3 by default (harness2.c + `runto`); this module
imports from snap, so it inherits that.
"""
import json, os, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
os.environ.setdefault("ER_LEVEL", "80")

from paths import ER_HOME
from snap import Eng, A, snapshot, polled_advance, REV_M
from policy import pick_slot, set_bench_pref
from eng import KA, BPI
from multiprocessing import Pool

RNG = A("gRngValue")
B_ACTION_SWITCH = 2
S = ER_HOME

# One harness process per worker: `loadfile` resets all battle state each run, so
# there is no need to pay process startup per run.
_ENG = None


def eng():
    global _ENG
    if _ENG is None:
        _ENG = Eng()
    return _ENG


def seed_for(seedbase, i, stride):
    """The gRngValue written for run `i`.

    `stride` exists because the C reseeds gRngValue and then advances it once per
    frame until the damage roll; the number of frames depends on which move slot
    the player picks (menu navigation). With stride 1 (the historical schedule)
    the seeds differ by 1, and the upper 16 bits of the LCG output after a fixed
    number of steps move very little between consecutive seeds, so one slot's
    damage rolls collapse onto a handful of values (e.g. f1_t3 slot 2). A larger
    odd stride spreads the sampled seeds. The TS side reads the same env so both
    engines still see the same seed list.
    """
    return seedbase + i * stride


def turn_move_is_tracked(mov, chosen, locked):
    """Is `mov` one of this turn's real actions? A locked move (gLockedMoves)
    is used without ever being written to gChosenMoveByBattler, so it must be
    accepted explicitly; otherwise `first` (the seq's first battler) misses a
    foe that acted through the lock and reports the player or NONE."""
    return bool(mov) and (mov == chosen[0] or mov == chosen[1] or mov == locked[0] or mov == locked[1])


def foe_move_label(chosen_foe, locked_foe, foe_switch):
    """Which move the foe used this turn: its chosen move, else its locked move."""
    if foe_switch:
        return "SWITCH"
    move = chosen_foe or locked_foe
    if move:
        return REV_M.get(move) or ("MOVE_%d" % move)
    return "NONE"


def run_one(args):
    base, seed, slot = args
    e = eng()
    stop = dict(chosen=[0, 0, 0, 0], foeSwitch=False, armed=False, seq=[])
    rec = dict(slot=slot, seed=seed, stop=None, first=None, foeMove=None, snapshot=None, sentIn=None)
    try:
        e.cmd("loadfile " + base + ".state")
        # Reseed: the C ROM advances gRngValue every frame, so this is the only
        # handle that makes one run differ from another. It must be written AFTER
        # loadfile and BEFORE the AI scores turn 1 (which happens after the
        # player's action prompt, see snap.polled_advance's between-turns note).
        e.cmd("w32 %x %x" % (RNG, seed))
        code0, _ = e.advance(6000)
        if code0 != 0:
            rec["stop"] = "no-action-prompt:%d" % code0
            rec["snapshot"] = snapshot(e)
            return rec
        # Deterministic forced-switch answer ordering (HarnessChooseMon, README).
        # Remember the active party slot so a send-out this turn is visible.
        cur_before = e.r16(BPI)
        # gLockedMoves[battler] holds the move a battler is forced to continue
        # (a two-turn move's second turn, Outrage, ...). Such a move is never
        # written into gChosenMoveByBattler, so a foe mid-lock reports foeMove
        # NONE and its attack is missed by the `chosen`-based seq filter. Read
        # both slots here and count them as this turn's actions.
        locked = [e.r16(A("gLockedMoves") + 2 * i) for i in (0, 1)]
        set_bench_pref(e)
        e.tap(KA, 3, 6)
        e.cmd("frames 14")
        pick_slot(e, slot)
        e.tap(KA, 3, 4)
        e.cmd("frames 6")

        def log(_fr, p):
            ch = p["chosenMove"]
            if not stop["chosen"][0] and ch[0]:
                stop["armed"] = True
            for i in (0, 1):
                if ch[i]:
                    stop["chosen"][i] = ch[i]
            # gChosenActionByBattler[1] == B_ACTION_SWITCH only once the AI scored
            if stop["armed"] and p["chosenAct"][1] == B_ACTION_SWITCH:
                stop["foeSwitch"] = True
            ba, mov = p["attacker"], p["move"]
            if turn_move_is_tracked(mov, stop["chosen"], locked):
                if not stop["seq"] or stop["seq"][-1] != (ba, mov):
                    stop["seq"].append((ba, mov))

        code, frames = polled_advance(e, 8000, stop_between_turns=True, log=log)
        rec["stop"] = code
        rec["frames"] = frames
        if stop["seq"]:
            rec["first"] = stop["seq"][0][0]
        rec["foeMove"] = foe_move_label(stop["chosen"][1], locked[1], stop["foeSwitch"])
        rec["snapshot"] = snap = snapshot(e)
        # Which party slot (by species) the harness sent in after a faint this
        # turn. HarnessChooseMon answers from gHarnessPick.pref (policy.py's
        # set_bench_pref), so this is the C choice the TS side must reproduce.
        try:
            cur_after = e.r16(BPI)
            if cur_after != cur_before:
                cparty = ((snap.get("sides") or [{}])[0].get("party") or [])
                if 0 <= cur_after < len(cparty):
                    rec["sentIn"] = {"slot": cur_after, "species": cparty[cur_after].get("species")}
        except Exception:
            pass
        return rec
    except Exception as ex:  # a dead harness must not kill the whole pool
        rec["stop"] = "error:%r" % (ex,)
        try:
            rec["snapshot"] = snapshot(e)
        except Exception:
            rec["snapshot"] = None
        return rec


def main(argv):
    if len(argv) < 5:
        print(__doc__.strip().splitlines()[0])
        print("usage: diffturn_c.py <snap-base> <n> <seedbase> <procs> [out]")
        return 2
    base = argv[1]
    n = int(argv[2])
    seedbase = int(argv[3])
    procs = max(1, min(4, int(argv[4])))
    slots = [int(x) for x in os.environ.get("SLOTS", "0,1,2,3").split(",") if x.strip()]
    stride = int(os.environ.get("SEEDSTRIDE", "1"))
    outdir = S + "/diff/turn"
    os.makedirs(outdir, exist_ok=True)
    tag = os.path.basename(base)
    out = argv[5] if len(argv) > 5 else "%s/%s.raw.jsonl" % (outdir, tag)
    jobs = [(base, seed_for(seedbase, i, stride), slot) for slot in slots for i in range(n)]
    t0 = time.time()
    with open(out, "w") as f:
        with Pool(procs) as pool:
            for rec in pool.imap_unordered(run_one, jobs, chunksize=1):
                f.write(json.dumps(rec) + "\n")
                f.flush()
    dt = time.time() - t0
    stops = {}
    try:
        for line in open(out):
            r = json.loads(line)
            stops[str(r.get("stop"))] = stops.get(str(r.get("stop")), 0) + 1
    except Exception:
        pass
    print("diffturn_c: %d runs (%d slots x %d), %d procs, %.1fs -> %s" % (len(jobs), len(slots), n, procs, dt, out))
    print("  stops:", stops)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
