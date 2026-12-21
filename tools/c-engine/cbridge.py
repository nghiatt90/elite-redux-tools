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
import eng
from eng import BPI, MOVECUR, ENEMY, OUTCOME, write_carry, write_events

ACTCUR = A("gActionSelectionCursor")
CHOOSE = A("HarnessChooseMon")
OUTDIR = os.environ.get("CBRIDGE_OUT", S + "/cbridge-runs")


def _turn_count(snap):
    """The battle's own turn counter from a snapshot (glob.turnCount, snap.py gBattleResults.battleTurnCounter)."""
    return snap["glob"]["turnCount"]


def seed_of(g, fi):
    """gRngValue seed per game: splitmix32 of the game number (cplay3.mjs seedOf), consecutive LCG seeds are correlated."""
    m = 0xffffffff
    z = (g * 0x9e3779b9 + fi * 7919) & m
    z = ((z ^ (z >> 16)) * 0x85ebca6b) & m
    z = ((z ^ (z >> 13)) * 0xc2b2ae35) & m
    return ((z ^ (z >> 16)) | 1) & m


def stage_seed(g, fi, stage):
    """Seed per chain stage: stage 0 keeps seed_of(g, fi) exactly (non-chain results unchanged), later stages mix in k."""
    s = seed_of(g, fi)
    if stage == 0:
        return s
    m = 0xffffffff
    z = (s + stage * 0x9e3779b9) & m
    z = ((z ^ (z >> 16)) * 0x85ebca6b) & m
    z = ((z ^ (z >> 13)) * 0xc2b2ae35) & m
    return ((z ^ (z >> 16)) | 1) & m


def unsupported_env(start):
    """Fight-environment features the live ROM harness cannot set."""
    problems = []
    effects = start.get("startFieldEffects") or []
    if effects:
        names = ", ".join("%s %s" % (e.get("effectType"), e.get("fieldId")) for e in effects)
        problems.append("start field effects (%s)" % names)
    if start.get("inverseBattle"):
        problems.append("inverse battle")
    if start.get("double") or start.get("format") in ("double", "tag", "multi"):
        problems.append("double/tag/multi battle")
    return problems


class Bridge:
    """The Node bridge server: one JSON request per line, one JSON response per line."""

    def __init__(self):
        server = os.path.join(os.environ.get("CBRIDGE_DIST") or os.path.join(REPO, "web/dist-solver"),
                              "cEngineBridgeServer.mjs")
        self.p = subprocess.Popen(["node", server], cwd=REPO, stdin=subprocess.PIPE,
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
    def __init__(self, bridge, fi, config, g, dump_turns=(), stage=0, carry=None):
        self.e = Eng()
        self.b = bridge
        self.fi, self.config, self.g = fi, config, g
        self.stage = stage
        self.carry = carry      # optional {"hp": [...6], "status": [...6]} in packed-team party slot order
        self.seed = stage_seed(g, fi, stage)
        self.dump_turns = set(dump_turns)
        self.tenure = 0
        self.unmapped = {}
        self.c = dict(fallback=0, rejected=0, harnessPicked=0, noPrompt=0, hang=0, chooseMismatch=0, nullChoice=0, struggle=0)
        self.turns = []
        self.bridge_ms = 0.0
        self.stages = 1
        self.start_reply = None
        self._pending = None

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
                        pending = getattr(self, "_pending", None)
                        if pending is not None:
                            self._pending_turn_choice(pending)   # bridge expects the turn ask before replace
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
                ev["seq"].append([key[0], REV_M.get(key[1]), p["hp"][0], p["hp"][1], p["species"][0], p["species"][1], p["mrf"]])
            elif ev["seq"]:
                ev["seq"][-1][6] |= p["mrf"]
            h = [p["hp"][0], p["hp"][1], REV_S.get(p["species"][0]), REV_S.get(p["species"][1]), p["crit"]]
            if not ev["hp"] or ev["hp"][-1][:4] != h[:4]:
                ev["hp"].append(h)
        if keys:
            e.cmd("keys 0")
        ev["frames"] = f
        return code, ev

    def _pending_turn_choice(self, pending):
        """Ask the turn decision for a pending stop once; later callers reuse the stored choice."""
        if pending["choice"] is not None:
            return pending["choice"]
        if not pending["tenure_done"]:
            pi = pending["pi"]
            if pending["last_pi"] is not None and pi != pending["last_pi"] and not pending["sends"]:
                self.tenure += 1
            pending["last_pi"] = pi
            pending["tenure_done"] = True
        snap = pending["snap"]
        if pending["turn"] in self.dump_turns:
            d = self.ask(dict(type="dump", snap=snap))
            pending["dumps"].append(dict(turn=pending["turn"], snap=snap, **d))
        ch = self.ask(dict(type="turn", turn=pending["turn"], tenure=self.tenure, snap=snap))
        ch.pop("unmapped", None)
        pending["choice"] = ch
        return ch

    def collect_turn_stops(self, turn, ev, last_pi, dumps, snap=None):
        """Handle one real turn's code == 5 stop(s).

        Take a snapshot at the current stop but do not ask yet; run frames until a stop is not part
        of the same turn (code != 5, or a code == 5 with a different battle turn counter), replacing
        the pending snapshot on each same-turn stop. Then ask the turn decision once on the last
        pending snapshot (unless run_frames needed it first for a replacement request). Returns
        (code, ev, ch, eventStops, last_pi, next_snap); next_snap is a snapshot already taken for a
        following code == 5 stop with a new turn counter, else None.
        """
        e = self.e
        if snap is None:
            snap = snapshot(e)
        pending = dict(turn=turn, snap=snap, eventStops=0, choice=None, dumps=dumps,
                       last_pi=last_pi, pi=e.r16(BPI), sends=bool(ev["sends"]), tenure_done=False)
        self._pending = pending
        next_snap = None
        try:
            while True:
                code, ev = self.run_frames(None)
                if code != 5:
                    break
                s = snapshot(e)
                if _turn_count(s) != _turn_count(pending["snap"]):
                    next_snap = s
                    break
                pending["snap"] = s
                pending["pi"] = e.r16(BPI)
                pending["eventStops"] += 1
                pending["sends"] = pending["sends"] or bool(ev["sends"])
            ch = self._pending_turn_choice(pending)
            return code, ev, ch, pending["eventStops"], pending["last_pi"], next_snap
        finally:
            self._pending = None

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

    def check_env(self, start):
        """Refuse a fight whose environment the live ROM cannot apply."""
        problems = unsupported_env(start)
        if problems:
            raise RuntimeError(
                "C runner cannot play fight %d (%s): the live ROM cannot set %s"
                % (self.fi, start.get("trainer", FIGHTS[self.fi].get("trainer")), ", ".join(problems))
            )

    def begin(self):
        """Send the start request for this stage and remember how many stages the fight has."""
        start = self.ask(dict(type="start", fight=self.fi, config=self.config, seed=self.seed, stage=self.stage))
        self.check_env(start)
        self.start_reply = start
        self.stages = start.get("stages", 1)
        return start

    def play(self):
        """Play this stage; a chain fight started at stage 0 plays the whole chain."""
        start = self.begin()
        if self.stages > 1 and eng.HCARRY is None:
            raise RuntimeError("chain fight %d has %d stages but the ROM lacks gHarnessCarry: rebuild the ROM (tools/c-engine/README.md)" % (self.fi, self.stages))
        if self.stage == 0 and self.stages > 1 and not getattr(self, "_chain", False):
            return play_chain(self.fi, self.config, self.g, self.dump_turns, bridge=self.b, first_game=self, first_start=start)
        return self.play_stage(start)

    def play_stage(self, start):
        e = self.e
        t0 = time.perf_counter()
        self.check_env(start)
        level = start["level"]
        trainer = start.get("trainer", FIGHTS[self.fi]["trainer"])
        fight = dict(FIGHTS[self.fi], lead=start["lead"])
        team = ordered_team(fight)
        assert [m["species"] for m in team] == start["team"], (team, start)
        written_events = start.get("battleEvents") or []
        e.cmd("loadfile " + S + "/built_patched/boot.state")
        e.init_pick()
        e.set_pref([])
        e.cmd("wblob %x %s" % (HARN, pack_team(team, level, TRAINER_ID[trainer], 2, self.seed).hex()))
        write_events(e, written_events)
        if self.carry is not None:
            write_carry(e, self.carry["hp"], self.carry["status"])
        e.cmd("w32 %x 1" % HARN)
        code, ev = self.run_frames(None)
        res = None
        turn = 0
        last_pi = None
        dumps = []
        next_snap = None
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
            code, ev, ch, event_stops, last_pi, next_snap = self.collect_turn_stops(
                turn, ev, last_pi, dumps, snap=next_snap)
            rec = dict(turn=turn, choice=ch, eventStops=event_stops)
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
        out = dict(fight=self.fi, trainer=trainer, kind=FIGHTS[self.fi]["kind"], config=self.config, game=self.g, stage=self.stage,
                   seed=self.seed, lead=start["lead"], level=level, expectimax=start.get("expectimax"), env=written_events, result=res, turns=turn, wall=round(time.perf_counter() - t0, 2),
                   bridge_s=round(self.bridge_ms / 1000, 2), counters=self.c,
                   clean=res in ("win", "loss") and not any(v for k, v in self.c.items() if k not in ("noPrompt", "struggle")),
                   ours=[[REV_S.get(p["species"]), p["hp"], p["mhp"]] for p in mine if p["species"]],
                   oursStatus=[p["status"] for p in mine if p["species"]],
                   oursSlots=[dict(hp=p["hp"], status=p["status"]) for p in mine],
                   foe=[[REV_S.get(p["species"]), p["hp"], p["mhp"]] for p in foe if p["species"]],
                   unmapped=self.unmapped)
        os.makedirs(OUTDIR, exist_ok=True)
        name = "%s/f%d_%s_g%03d" % (OUTDIR, self.fi, self.config, self.g)
        if self.stages > 1:
            name += "_s%d" % self.stage
        json.dump(dict(out, turnLog=self.turns), open(name + ".json", "w"))
        if dumps:
            json.dump(dumps, open(name + ".dumps.json", "w"))
        return out


def _stage_count(game, rec):
    for n in (getattr(game, "stages", None), rec.get("stages"),
              (getattr(game, "start_reply", None) or {}).get("stages") if isinstance(getattr(game, "start_reply", None), dict) else None,
              (getattr(game, "start", None) or {}).get("stages") if isinstance(getattr(game, "start", None), dict) else None):
        if isinstance(n, int) and n >= 1:
            return n
    return 1


def play_chain(fi, config, g, dump_turns=(), bridge=None, first_game=None, first_start=None):
    """Play a heal-free chain stage by stage on one Bridge, carrying each stage's HP/status.

    Stage k's carry is stage k-1's oursSlots hp/status in the same packed-team party slot order; play stops
    at the first non-win result. Returns one combined record: result is "win" only when every stage won,
    else the first non-win stage's result, plus the per-stage records (no turnLog), stageReached (0-based
    index of the last stage played) and summed turns/wall. Per-stage turn logs are written as
    f<fi>_<config>_g<g>_s<k>.json; the combined record keeps the existing f<fi>_<config>_g<g>.json name.
    """
    b = bridge if bridge is not None else Bridge()
    records = []
    carry = None
    stage = 0
    total = 1
    while True:
        if stage == 0 and first_game is not None:
            game = first_game
            game._chain = True
            last = game.play_stage(first_start) if first_start is not None else game.play()
        else:
            game = Game(b, fi, config, g, dump_turns, stage=stage, carry=carry)
            game._chain = True
            last = game.play()
        total = _stage_count(game, last)
        records.append({k: v for k, v in last.items() if k != "turnLog"})
        if last.get("result") != "win" or stage + 1 >= total:
            break
        slots = last.get("oursSlots") or []
        carry = {"hp": [s["hp"] for s in slots], "status": [s["status"] for s in slots]}
        stage += 1
    first_non_win = next((r for r in records if r.get("result") != "win"), None)
    if first_non_win is None and len(records) == total:
        result = "win"
    else:
        result = (first_non_win or records[-1]).get("result")
    combined = dict(records[-1])
    combined["result"] = result
    combined["stages"] = [dict(r) for r in records]
    combined["stageReached"] = stage
    combined["turns"] = sum(int(r.get("turns", 0) or 0) for r in records)
    combined["wall"] = round(sum(float(r.get("wall", 0) or 0) for r in records), 2)
    combined["bridge_s"] = round(sum(float(r.get("bridge_s", 0) or 0) for r in records), 2)
    combined["clean"] = all(r.get("clean") is True for r in records)
    counters = {}
    for r in records:
        for k, v in (r.get("counters") or {}).items():
            counters[k] = counters.get(k, 0) + (v or 0)
    combined["counters"] = counters
    unmapped = {}
    for r in records:
        unmapped.update(r.get("unmapped") or {})
    combined["unmapped"] = unmapped
    combined["seed"] = records[0].get("seed", combined.get("seed"))
    combined["trainer"] = records[0].get("trainer", combined.get("trainer"))
    combined["env"] = [ev for r in records for ev in (r.get("env") or [])]
    os.makedirs(OUTDIR, exist_ok=True)
    name = "%s/f%d_%s_g%03d" % (OUTDIR, fi, config, g)
    json.dump(combined, open(name + ".json", "w"))
    return combined


def play(fi, config, g, dump_turns=()):
    b = Bridge()
    try:
        game = Game(b, fi, config, g, dump_turns)
        start = game.begin()
        if start.get("stages", 1) > 1:
            return play_chain(fi, config, g, dump_turns, bridge=b, first_game=game, first_start=start)
        return game.play_stage(start)
    finally:
        b.close()


if __name__ == "__main__":
    fi, config, g = int(sys.argv[1]), sys.argv[2], int(sys.argv[3])
    dt = [int(x) for x in sys.argv[4].split(",")] if len(sys.argv) > 4 and sys.argv[4] else []
    r = play(fi, config, g, dt)
    r.pop("unmapped")
    print(json.dumps(r))
