"""Play one battle on the real C engine with a TS player policy deciding every turn.

Each decision: stop at the between-turns point (entry of HandleBattleEvents), dump the battle memory with the repo's
tools/c-engine/snap.py `snapshot`, send it to the long-lived Node bridge (web/dist-solver/cEngineBridgeServer.mjs), which
rebuilds a fresh TS session from it and returns the policy's choice; the choice is then entered into the C game.
Every choose-a-Pokemon call (voluntary switch, pivot move, faint) is answered at the entry of HarnessChooseMon:
a policy switch / pivot uses the policy's slot, a faint asks the bridge for the replacement. Nothing is guessed.

Game-play logic is cplay_c.py (ga-live/cplay, 2026-12-04) with the Node side swapped for the in-repo bridge server.

  CBRIDGE_FIXTURE=<path> selects the fixture JSON (absolute, or relative to the repo root); unset reads
  docs/battle-sim/role-policy-test-fights.json. The fight's own level cap (the bridge's start "level") is used
  for the player team, and written to each out record as "level".

  python3 -I tools/c-engine/cbridge.py <fight index> <ga|role|expectimax> <game number> [dump turns, comma-separated]
"""
import json, os, struct, subprocess, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from paths import REPO
os.environ.setdefault("ER_LEVEL", "80")
from snap import (Eng, A, snapshot, poll, S, HARN, pack_team, ordered_team, TRAINER_ID, REV_M, REV_S, F_HBE, F_PMCB2, F_ACTION, F_MOVE,
                  F_TURNSEL, F_BMCB2, KA, KB, KDOWN, FIGHTS as SNAP_FIGHTS)

_FIXTURE = os.environ.get("CBRIDGE_FIXTURE")
FIGHTS = (json.load(open(_FIXTURE if os.path.isabs(_FIXTURE) else os.path.join(REPO, _FIXTURE)))["fights"]
          if _FIXTURE else SNAP_FIGHTS)
from policy import pick_slot, decode_party
from eng import BPI, MOVECUR, ENEMY, OUTCOME, write_carry

ACTCUR = A("gActionSelectionCursor")
CHOOSE = A("HarnessChooseMon")
OUTDIR = os.environ.get("CBRIDGE_OUT", S + "/cbridge-runs")


def seed_of(g, fi):
    """gRngValue seed per game: splitmix32 of the game number (cplay3.mjs seedOf), consecutive LCG seeds are correlated."""
    m = 0xffffffff
    z = (g * 0x9e3779b9 + fi * 7919) & m
    z = ((z ^ (z >> 16)) * 0x85ebca6b) & m
    z = ((z ^ (z >> 13)) * 0xc2b2ae35) & m
    return ((z ^ (z >> 16)) | 1) & m


class Bridge:
    """The Node bridge server: one JSON request per line, one JSON response per line."""

    def __init__(self):
        self.p = subprocess.Popen(["node", REPO + "/web/dist-solver/cEngineBridgeServer.mjs"], cwd=REPO, stdin=subprocess.PIPE,
                                  stdout=subprocess.PIPE, text=True, bufsize=1)

    def ask(self, o):
        self.p.stdin.write(json.dumps(o) + "\n")
        self.p.stdin.flush()
        l = self.p.stdout.readline()
        if not l:
            raise RuntimeError("bridge died")
        r = json.loads(l)
        if isinstance(r, dict) and "error" in r:
            raise RuntimeError("bridge: " + r["error"])
        return r

    def close(self):
        self.p.stdin.close()
        self.p.wait(timeout=10)


class Game:
    def __init__(self, bridge, fi, config, g, dump_turns=(), carry=None):
        self.e = Eng()
        self.b = bridge
        self.fi, self.config, self.g = fi, config, g
        self.carry = carry      # optional {"hp": [...6], "status": [...6]} in packed-team party slot order
        self.seed = seed_of(g, fi)
        self.dump_turns = set(dump_turns)
        self.tenure = 0
        self.unmapped = {}
        self.c = dict(fallback=0, rejected=0, harnessPicked=0, noPrompt=0, hang=0, chooseMismatch=0, nullChoice=0, struggle=0)
        self.turns = []
        self.bridge_ms = 0.0

    def ask(self, o):
        t = time.perf_counter()
        r = self.b.ask(o)
        self.bridge_ms += 1000 * (time.perf_counter() - t)
        for f in r.get("unmapped", []) if isinstance(r, dict) else []:
            self.unmapped[f["path"]] = f["reason"]
            print(json.dumps(dict(event="unmapped", fight=self.fi, config=self.config, game=self.g, path=f["path"], reason=f["reason"])),
                  file=sys.stderr)
        return r

    def run_frames(self, choice, hold=0, maxf=12000):
        """Advance to the next stop with snap.polled_advance's keys and stop conditions, answering choose-mon calls."""
        e = self.e
        keys = f = 0
        idle = 0
        ev = dict(seq=[], sends=[], hp=[])
        p = poll(e, 0)
        cnt = e.pick_count()
        left_hbe = p["mf"] != F_HBE
        code = 4
        while f < maxf:
            if p["outcome"] != 0 and p["cb2"] != F_BMCB2:
                code = 1
                break
            if p["cb2"] == F_PMCB2:
                code = 2
                break
            if f > 6 * bool(choice) and p["ctrl0"] == F_ACTION and p["mf"] == F_TURNSEL:
                code = 0
                break
            if f > 20 and p["ctrl0"] == F_MOVE and p["mf"] == F_TURNSEL:
                code = 3
                break
            if p["mf"] != F_HBE:
                left_hbe = True
            elif left_hbe:
                o = e.cmd("runto %x 5000000" % F_HBE)
                if "hit" not in o[0]:      # its entry was already passed inside the last frame: step back one frame
                    e.cmd("load 1")
                    o = e.cmd("runto %x 50000000" % F_HBE)
                code = 5 if "hit" in o[0] else 6
                break
            idle = idle + 1 if p["mf"] == F_TURNSEL else 0
            k = 1 if f < hold or ((f % 8) < 3 and (p["mf"] != F_TURNSEL or idle > 40)) else 0
            if k != keys:
                e.cmd("keys %x" % k)
                keys = k
            e.cmd("save 1")
            prev = p["mf"]
            p = poll(e, 1)
            f += 1
            # A slow BattleTurnPassed can set HandleBattleEvents and run it inside one frame: roll back and stop at its entry.
            if p["mf"] == F_TURNSEL and prev not in (F_TURNSEL, F_HBE):
                e.cmd("load 1")
                o = e.cmd("runto %x 50000000" % F_HBE)
                code = 5 if "hit" in o[0] else 6
                break
            c2 = e.pick_count()
            if c2 != cnt:
                e.cmd("load 1")
                o = e.cmd("runto %x 5000000" % CHOOSE)
                if "hit" not in o[0]:
                    self.c["harnessPicked"] += 1
                    e.cmd("load 1")
                    p = poll(e, 1)
                else:
                    cur = e.r16(BPI)
                    hp = e.bmon(0)["hp"]
                    if hp > 0 and choice and choice.get("switchTo") is not None and not ev["sends"]:
                        want, why = choice["switchTo"], "policy"
                    else:
                        want, why = self.ask(dict(type="replace", snap=snapshot(e)))["slot"], "replacement"
                    e.set_pick(want)
                    p = poll(e, 1)
                    got = e.last_pick()
                    if e.pick_count() == cnt:      # answered a frame later than the original run
                        p = poll(e, 1)
                        got = e.last_pick()
                    ev["sends"].append(dict(frm=cur, want=want, got=got, hp=hp, why=why))
                    if got != want:
                        self.c["chooseMismatch"] += 1
                    else:
                        self.tenure += 1
                cnt = e.pick_count()
            key = (p["attacker"], p["move"])
            if p["mf"] != F_TURNSEL and p["move"] and (not ev["seq"] or (ev["seq"][-1][0], ev["seq"][-1][1]) != (key[0], REV_M.get(key[1]))):
                ev["seq"].append([key[0], REV_M.get(key[1]), p["hp"][0], p["hp"][1], p["species"][0], p["species"][1]])
            h = [p["hp"][0], p["hp"][1], REV_S.get(p["species"][0]), REV_S.get(p["species"][1]), p["crit"]]
            if not ev["hp"] or ev["hp"][-1][:4] != h[:4]:
                ev["hp"].append(h)
        if keys:
            e.cmd("keys 0")
        ev["frames"] = f
        return code, ev

    def do_choice(self, ch):
        e = self.e
        e.cmd("frames 8")
        e.cmd("w8 %x 0" % ACTCUR)
        if ch["kind"] == "switch":
            e.tap(KDOWN, 3, 6)
            return
        e.tap(KA, 3, 6)
        if ch["slot"] < 0:      # Struggle: the game uses it by itself once FIGHT is chosen
            self.c["struggle"] += 1
            return
        e.cmd("frames 14")
        pick_slot(e, ch["slot"])
        if e.r8(MOVECUR) != ch["slot"]:
            self.c["fallback"] += 1
        e.tap(KA, 3, 4)
        e.cmd("frames 6")

    def play(self):
        e = self.e
        t0 = time.perf_counter()
        start = self.ask(dict(type="start", fight=self.fi, config=self.config, seed=self.seed))
        level = start["level"]
        fight = dict(FIGHTS[self.fi], lead=start["lead"])
        team = ordered_team(fight)
        assert [m["species"] for m in team] == start["team"], (team, start)
        e.cmd("loadfile " + S + "/built_patched/boot.state")
        e.init_pick()
        e.set_pref([])
        e.cmd("wblob %x %s" % (HARN, pack_team(team, level, TRAINER_ID[fight["trainer"]], 2, self.seed).hex()))
        if self.carry is not None:
            write_carry(e, self.carry["hp"], self.carry["status"])
        e.cmd("w32 %x 1" % HARN)
        code, ev = self.run_frames(None)
        res = None
        turn = 0
        last_pi = None
        dumps = []
        while True:
            if code == 1:
                o = e.r8(OUTCOME)
                res = {1: "win", 2: "loss"}.get(o, "other%d" % o)
                break
            if code != 5:
                res = "hang"
                self.c["hang"] += 1
                os.makedirs(OUTDIR, exist_ok=True)
                e.cmd("savefile %s/hang_f%d_%s_g%d.state" % (OUTDIR, self.fi, self.config, self.g))
                break
            turn += 1
            if turn > 200:
                res = "turncap"
                break
            pi = e.r16(BPI)
            if last_pi is not None and pi != last_pi and not ev["sends"]:
                self.tenure += 1       # switched in without a choose-mon call (Roar, Dragon Tail, Red Card ...)
            last_pi = pi
            snap = snapshot(e)
            if turn in self.dump_turns:
                d = self.ask(dict(type="dump", snap=snap))
                dumps.append(dict(turn=turn, snap=snap, **d))
            ch = self.ask(dict(type="turn", turn=turn, tenure=self.tenure, snap=snap))
            ch.pop("unmapped", None)
            rec = dict(turn=turn, choice=ch)
            code, ev = self.run_frames(None)
            if code != 0:       # the game never asked (recharge, locked move, or the mon is gone)
                self.c["noPrompt"] += 1
                rec.update(noPrompt=True, events=ev, code=code)
                self.turns.append(rec)
                continue
            if ch["kind"] == "none":
                self.c["nullChoice"] += 1
                self.c["fallback"] += 1
                ch = dict(kind="move", slot=0)
            self.do_choice(ch)
            code, ev = self.run_frames(ch, 3 * (ch["kind"] == "switch"))
            if code in (0, 3):
                self.c["rejected"] += 1
                rec["rejected"] = [code, ch]
                for k in range(4):
                    if code == 3:
                        e.tap(KB, 3, 12)
                        code, _ = self.run_frames(None)
                    if code != 0:
                        break
                    alt = dict(kind="move", slot=k)
                    self.c["fallback"] += 1
                    self.do_choice(alt)
                    code, ev = self.run_frames(alt)
                    rec["fallbackTo"] = k
                    if code not in (0, 3):
                        break
            rec.update(events=ev, code=code)
            self.turns.append(rec)
        mine, foe = decode_party(e), decode_party(e, ENEMY)
        e.close()
        out = dict(fight=self.fi, trainer=FIGHTS[self.fi]["trainer"], kind=FIGHTS[self.fi]["kind"], config=self.config, game=self.g,
                   seed=self.seed, lead=start["lead"], level=level, expectimax=start.get("expectimax"), result=res, turns=turn, wall=round(time.perf_counter() - t0, 2),
                   bridge_s=round(self.bridge_ms / 1000, 2), counters=self.c,
                   clean=res in ("win", "loss") and not any(v for k, v in self.c.items() if k not in ("noPrompt", "struggle")),
                   ours=[[REV_S.get(p["species"]), p["hp"], p["mhp"]] for p in mine if p["species"]],
                   oursStatus=[p["status"] for p in mine if p["species"]],
                   oursSlots=[dict(hp=p["hp"], status=p["status"]) for p in mine],
                   foe=[[REV_S.get(p["species"]), p["hp"], p["mhp"]] for p in foe if p["species"]],
                   unmapped=self.unmapped)
        os.makedirs(OUTDIR, exist_ok=True)
        name = "%s/f%d_%s_g%03d" % (OUTDIR, self.fi, self.config, self.g)
        json.dump(dict(out, turnLog=self.turns), open(name + ".json", "w"))
        if dumps:
            json.dump(dumps, open(name + ".dumps.json", "w"))
        return out


def play(fi, config, g, dump_turns=()):
    b = Bridge()
    try:
        return Game(b, fi, config, g, dump_turns).play()
    finally:
        b.close()


if __name__ == "__main__":
    fi, config, g = int(sys.argv[1]), sys.argv[2], int(sys.argv[3])
    dt = [int(x) for x in sys.argv[4].split(",")] if len(sys.argv) > 4 and sys.argv[4] else []
    r = play(fi, config, g, dt)
    r.pop("unmapped")
    print(json.dumps(r))
