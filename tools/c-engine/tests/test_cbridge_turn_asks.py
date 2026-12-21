"""Tests for one policy turn ask per real battle turn in tools/c-engine/cbridge.py.

Run: python3 -I tools/c-engine/tests/test_cbridge_turn_asks.py

No ROM: Game is built without __init__, run_frames is scripted, snapshot is
monkeypatched and ask is a recorder.
"""
import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
CENGINE = os.path.dirname(HERE)
sys.path.insert(0, CENGINE)

import cbridge  # noqa: E402


def stop_ev():
    return dict(seq=[], sends=[], hp=[])


def make_game(e=None, run_frames=None, ask=None):
    g = cbridge.Game.__new__(cbridge.Game)
    g.e = e if e is not None else FakeE()
    g.fi, g.config, g.g = 0, "role", 1
    g.stage, g.carry, g.seed = 0, None, 1
    g.dump_turns = set()
    g.tenure = 0
    g.unmapped = {}
    g.c = dict(fallback=0, rejected=0, harnessPicked=0, noPrompt=0, hang=0, chooseMismatch=0, nullChoice=0, struggle=0)
    g.turns = []
    g.bridge_ms = 0.0
    g.stages = 1
    g.start_reply = None
    g._pending = None
    if run_frames is not None:
        g.run_frames = run_frames
    if ask is not None:
        g.ask = ask
    return g


class FakeE:
    def __init__(self, pis=(0,)):
        self.pis = list(pis)
        self.cmds = []

    def cmd(self, line):
        self.cmds.append(line)
        return []

    def r16(self, addr):
        return self.pis.pop(0) if len(self.pis) > 1 else self.pis[0]


def record_ask(asks, turn_choice=None, replace_slot=0):
    def ask(o):
        asks.append(o)
        if o["type"] == "turn":
            return dict(turn_choice if turn_choice is not None else {"kind": "move", "slot": 0})
        if o["type"] == "replace":
            return {"slot": replace_slot}
        if o["type"] == "dump":
            return {}
        raise AssertionError(o)
    return ask


def with_snapshots(snaps):
    it = iter(snaps)
    old = cbridge.snapshot
    cbridge.snapshot = lambda e: next(it)
    return old, it


def test_same_turn_stops_ask_once_with_last_snapshot():
    snaps = [dict(id=i, glob=dict(turnCount=3)) for i in range(3)]
    asks = []
    stops = [(5, stop_ev()), (5, stop_ev()), (0, stop_ev())]
    g = make_game(run_frames=lambda choice, hold=0, maxf=12000: stops.pop(0), ask=record_ask(asks))
    old, it = with_snapshots(snaps)
    try:
        code, ev, ch, event_stops, last_pi, next_snap = g.collect_turn_stops(1, stop_ev(), None, [])
    finally:
        cbridge.snapshot = old
    assert code == 0, code
    assert event_stops == 2, event_stops
    assert [a["type"] for a in asks] == ["turn"], asks
    assert asks[0]["turn"] == 1
    assert asks[0]["snap"] is snaps[2], asks[0]["snap"]
    assert ch == {"kind": "move", "slot": 0}
    assert next(it, None) is None   # exactly one snapshot per code-5 stop
    assert isinstance(last_pi, int)


def test_turn_counter_change_asks_twice_and_counts_no_prompt():
    snaps = [dict(id="t1", glob=dict(turnCount=1)), dict(id="t2", glob=dict(turnCount=2))]
    asks = []
    stops = [(5, stop_ev()), (0, stop_ev())]
    g = make_game(run_frames=lambda choice, hold=0, maxf=12000: stops.pop(0), ask=record_ask(asks))
    old, it = with_snapshots(snaps)
    try:
        # Mimic play_stage's loop across the two real turns.
        code, ev, ch, event_stops, last_pi, next_snap = g.collect_turn_stops(1, stop_ev(), None, [])
        if code != 0:
            g.c["noPrompt"] += 1
        assert code == 5, code
        assert event_stops == 0, event_stops
        assert next_snap is snaps[1], next_snap
        code, ev, ch, event_stops, last_pi, next_snap = g.collect_turn_stops(
            2, ev, last_pi, [], snap=next_snap)
    finally:
        cbridge.snapshot = old
    assert code == 0, code
    assert [a["type"] for a in asks] == ["turn", "turn"], asks
    assert [a["turn"] for a in asks] == [1, 2]
    assert [a["snap"] for a in asks] == snaps
    assert g.c["noPrompt"] == 1, g.c
    assert next(it, None) is None


def test_no_events_still_asks_after_frames_before_prompt():
    snaps = [dict(id="only", glob=dict(turnCount=0))]
    asks = []
    order = []

    def run_frames(choice, hold=0, maxf=12000):
        order.append("run_frames")
        return 0, stop_ev()

    def ask(o):
        order.append("ask:" + o["type"])
        return record_ask(asks)(o)

    g = make_game(run_frames=run_frames, ask=ask)
    old, it = with_snapshots(snaps)
    try:
        code, ev, ch, event_stops, last_pi, next_snap = g.collect_turn_stops(1, stop_ev(), None, [])
    finally:
        cbridge.snapshot = old
    assert code == 0
    assert event_stops == 0
    assert order == ["run_frames", "ask:turn"], order
    assert [a["type"] for a in asks] == ["turn"], asks


def test_tenure_evaluated_once_on_last_pending_stop():
    snaps = [dict(id=0, glob=dict(turnCount=5)), dict(id=1, glob=dict(turnCount=5))]
    asks = []
    stops = [(5, stop_ev()), (0, stop_ev())]
    g = make_game(e=FakeE(pis=(0, 1)),
                  run_frames=lambda choice, hold=0, maxf=12000: stops.pop(0), ask=record_ask(asks))
    old, it = with_snapshots(snaps)
    try:
        g.tenure = 0
        code, ev, ch, event_stops, last_pi, next_snap = g.collect_turn_stops(
            2, stop_ev(), 0, [])
    finally:
        cbridge.snapshot = old
    assert code == 0
    assert event_stops == 1
    assert g.tenure == 1, g.tenure
    assert asks[0]["tenure"] == 1
    assert last_pi == 1, last_pi


class ChooseMonE:
    """Fake engine that changes pick_count after one frame and hits HarnessChooseMon."""

    def __init__(self):
        self.cmds = []
        self.picks = 0
        self.pick = 0xFF

    def cmd(self, line):
        self.cmds.append(line)
        return ["hit"] if line.startswith("runto") else []

    def pick_count(self):
        return self.picks

    def last_pick(self):
        return self.pick

    def set_pick(self, slot):
        self.pick = slot

    def r16(self, addr):
        return 0

    def bmon(self, idx):
        return {"hp": 100}


def test_choose_mon_while_pending_sends_turn_before_replace_once():
    asks = []
    order = []

    def ask(o):
        order.append(o["type"])
        asks.append(o)
        if o["type"] == "turn":
            return {"kind": "move", "slot": 1}
        if o["type"] == "replace":
            return {"slot": 2}
        raise AssertionError(o)

    e = ChooseMonE()
    g = make_game(e=e, ask=ask)

    def frame(mf, ctrl0):
        return dict(outcome=0, cb2=0, ctrl0=ctrl0, mf=mf, attacker=0, move=0, hp=[100, 100, 0, 0],
                    species=[1, 2, 0, 0], crit=0, mrf=0)

    polls = [frame(0, 0), frame(0, 0), frame(cbridge.F_TURNSEL, cbridge.F_ACTION)]

    def fake_poll(eng, nframes=1):
        if nframes:
            if len(polls) == 2:      # the first frame poll reveals the choose-mon call
                e.picks = 1
        return polls.pop(0)

    snaps = [dict(id="pending", glob=dict(turnCount=0)), dict(id="replace", glob=dict(turnCount=0))]
    old_poll, old_snap = cbridge.poll, cbridge.snapshot
    cbridge.poll = fake_poll
    cbridge.snapshot = (lambda it=iter(snaps): lambda eng: next(it))()
    try:
        code, ev, ch, event_stops, last_pi, next_snap = g.collect_turn_stops(1, stop_ev(), None, [])
    finally:
        cbridge.poll = old_poll
        cbridge.snapshot = old_snap
    assert code == 0, code
    assert order == ["turn", "replace"], order
    assert [a["type"] for a in asks] == ["turn", "replace"], asks
    assert asks[0]["snap"] is snaps[0], asks[0]["snap"]
    assert ch == {"kind": "move", "slot": 1}, ch


class StageE:
    def __init__(self):
        self.cmds = []

    def cmd(self, line):
        self.cmds.append(line)
        return []

    def init_pick(self):
        pass

    def set_pref(self, p):
        pass

    def r8(self, addr):
        if addr == cbridge.OUTCOME:
            return 1
        return 0

    def r16(self, addr):
        return 0

    def tap(self, *args):
        pass

    def close(self):
        pass


def run_stage(stops, snaps):
    """Play one stage on fakes; stops is the list of run_frames results after the initial one."""
    asks = []
    script = list(stops)
    g = make_game(e=StageE(), run_frames=lambda choice, hold=0, maxf=12000: script.pop(0),
                  ask=record_ask(asks))
    old = {name: getattr(cbridge, name) for name in
           ("FIGHTS", "ordered_team", "pack_team", "write_events", "TRAINER_ID", "decode_party", "OUTDIR", "snapshot")}
    it = iter(snaps)
    try:
        cbridge.FIGHTS = {0: {"trainer": "TRAINER_X", "kind": "attack"}}
        cbridge.ordered_team = lambda fight: [{"species": "SPECIES_X"}]
        cbridge.pack_team = lambda *a, **k: b"\0"
        cbridge.write_events = lambda e, events: None
        cbridge.TRAINER_ID = {"TRAINER_X": 0}
        cbridge.decode_party = lambda e, base=None: []
        cbridge.snapshot = lambda e: next(it)
        with tempfile.TemporaryDirectory() as d:
            cbridge.OUTDIR = d
            out = g.play_stage({"level": 80, "lead": 0, "team": ["SPECIES_X"]})
    finally:
        for name, val in old.items():
            setattr(cbridge, name, val)
    return g, out, asks


def test_play_stage_same_turn_event_stops_recorded_once():
    snaps = [dict(id=i, glob=dict(turnCount=0)) for i in range(3)]
    g, out, asks = run_stage(
        [(5, stop_ev()), (5, stop_ev()), (5, stop_ev()), (0, stop_ev()), (1, stop_ev())], snaps)
    assert out["result"] == "win", out
    assert [a["type"] for a in asks] == ["turn"], asks
    assert asks[0]["turn"] == 1
    assert asks[0]["snap"] is snaps[2]
    assert len(g.turns) == 1, g.turns
    assert g.turns[0]["eventStops"] == 2, g.turns[0]
    assert g.turns[0]["turn"] == 1
    assert g.c["noPrompt"] == 0, g.c


def test_play_stage_counter_change_sets_no_prompt_record():
    snaps = [dict(id="t1", glob=dict(turnCount=1)), dict(id="t2", glob=dict(turnCount=2))]
    g, out, asks = run_stage(
        [(5, stop_ev()), (5, stop_ev()), (0, stop_ev()), (1, stop_ev())], snaps)
    assert out["result"] == "win", out
    assert [(a["type"], a["turn"]) for a in asks] == [("turn", 1), ("turn", 2)]
    assert [a["snap"] for a in asks] == snaps
    assert g.c["noPrompt"] == 1, g.c
    assert g.turns[0]["noPrompt"] is True and g.turns[0]["code"] == 5, g.turns[0]
    assert g.turns[0]["eventStops"] == 0
    assert "noPrompt" not in g.turns[1], g.turns[1]


if __name__ == "__main__":
    for name, fn in sorted(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
            print("PASS", name)
    print("OK")
