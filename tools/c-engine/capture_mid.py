"""capture_mid.py <fights> [max_battles] [max_turns] [procs] [out dir]

Play a fight's C battle with the harness's own player policy (policy.set_bench_pref +
pick_slot, exactly the selection diffturn_c.py makes for one turn) and save a
between-turns snapshot every time the state shows a MECHANIC not seen yet in this
fight. Each save is snap.save()'s pair: <base>.state (mGBA state) + <base>.json
(snap.py's dump), named f<fight>_t<turn>_<tag>.

Mechanics are detected from the dump alone (snap.py's named view): weather, terrain,
stat stages, status1, the volatiles (confusion, Leech Seed, Substitute, a lock, Encore,
Protect), a hazard, a faint + replacement, a Mega/primal mon, an AI switch, low HP and a
late-game board. A fight stops once TARGET_TAGS distinct mechanics are saved or the
battle budget is spent.

Usage: python3 -I capture_mid.py 0,1,2,3,4,5 12 20 4
Writes /home/nghiatruong/er-c-engine/diff/states/manifest.json.
"""
import json, os, random, re, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
os.environ.setdefault("ER_LEVEL", "80")

from paths import ER_HOME, REPO
import snap
from snap import Eng, snapshot, save, start_to_turn1, poll, REV_M, F_TURNSEL, F_ACTION, F_MOVE, F_PMCB2, F_BMCB2
from policy import pick_slot, set_bench_pref, forced_switch
from eng import KA, KB
from build2 import FIGHTS, MOVJ
from multiprocessing import Pool

STATES = ER_HOME + "/diff/states"
TARGET_TAGS = 10

# --- constants (web/src/engine/sim/constants.ts, include/constants/battle.h) ---
STATUS1_BURN, STATUS1_PARALYSIS, STATUS1_POISON, STATUS1_TOXIC_POISON = 1 << 4, 1 << 6, 1 << 3, 1 << 7
STATUS1_FREEZE, STATUS1_FROSTBITE, STATUS1_BLEED, STATUS1_SLEEP = 1 << 5, 1 << 12, 1 << 13, 0x7
STATUS2_CONFUSION, STATUS2_MULTIPLETURNS, STATUS2_SUBSTITUTE = 0x7, 1 << 12, 1 << 24
STATUS3_LEECHSEED = 1 << 2
WEATHER_MASK = 0x3FFF                                   # WEATHER_ANY
TERRAIN_MASK = 0x40C0                                   # STATUS_FIELD_{GRASSY,MISTY,ELECTRIC,PSYCHIC,TOXIC}_TERRAIN
HAZARD_MASK = (1 << 2) | (1 << 4) | (1 << 13) | (1 << 14)   # STICKY_WEB | SPIKES | TOXIC_SPIKES | STEALTH_ROCK

STATUS_NAMES = [("BURN", STATUS1_BURN), ("PARALYSIS", STATUS1_PARALYSIS), ("POISON", STATUS1_POISON),
                ("TOXIC", STATUS1_TOXIC_POISON), ("FREEZE", STATUS1_FREEZE), ("FROSTBITE", STATUS1_FROSTBITE),
                ("BLEED", STATUS1_BLEED), ("SLEEP", STATUS1_SLEEP)]

# Mechanics in priority order: the first NEW one names the file. Distinct volatiles each
# count separately, so one battle can contribute several different-looking states.
# `protect` is deliberately absent: gRoundStructs[i].protectMove is cleared by the
# end-of-turn TurnValuesCleanUp(FALSE) (battle_main.c:3492 -> :4490 ZERO(gRoundStructs[i]))
# before the between-turns point, so it is only observable mid-turn, not in these saves.
# The field is still named by snap.py and mapped by the bridge.
ORDER = ["mega", "weather", "terrain", "hazard", "substitute", "leech_seed", "confusion", "encore", "lock",
         "faint_replacement", "ai_switch", "status", "stat_stage", "low_hp", "late_game"]


def _active(d):
    return [b for b in d.get("battlers") or [] if (b.get("mon") or {}).get("species")]


def _fainted_count(d):
    n = 0
    for side in d.get("sides") or []:
        for p in side.get("party") or []:
            if p and p.get("hp", 0) <= 0:
                n += 1
    return n


def detect(d, prev_foe_index):
    """Mechanics visible in one between-turns dump -> (set of tags, detail dict)."""
    tags, detail = set(), {}
    active = _active(d)

    # weather / terrain
    w = (d.get("field") or {}).get("weather", 0) or 0
    if w & WEATHER_MASK:
        tags.add("weather")
        detail["weather"] = hex(w)
    fstat = (d.get("field") or {}).get("statuses", 0) or 0
    ftimer = (d.get("field") or {}).get("timers") or {}
    if fstat & TERRAIN_MASK or ftimer.get("terrainTimer", 0):
        tags.add("terrain")
        detail["terrain"] = hex(fstat & TERRAIN_MASK)

    # hazards / screens on either side
    for side in d.get("sides") or []:
        if (side.get("statuses", 0) or 0) & HAZARD_MASK:
            tags.add("hazard")
            detail["hazard"] = hex(side.get("statuses", 0) & HAZARD_MASK)
    # Mega / primal reversion (alreadyEvolved bit, evolved/primal base-species record, or party bitmask)
    mega = (d.get("glob") or {}).get("mega") or {}
    if (any(mega.get("alreadyEvolved") or []) or any(mega.get("evolvedSpecies") or [])
            or any(mega.get("primalRevertedSpecies") or []) or any(mega.get("evolvedPartyIds") or [])
            or any(mega.get("primalRevertedPartyIds") or [])):
        tags.add("mega")
        detail["mega"] = {"evolvedSpecies": mega.get("evolvedSpecies"), "primalRevertedSpecies": mega.get("primalRevertedSpecies")}

    statuses = []
    for b in active:
        mon = b.get("mon") or {}
        vol = b.get("volatiles") or {}
        rnd = b.get("round") or {}
        s1 = mon.get("status1", 0) or 0
        s2 = mon.get("status2", 0) or 0
        s3 = b.get("statuses3", 0) or 0
        if s1:
            tags.add("status")
            statuses.extend([name for name, bit in STATUS_NAMES if s1 & bit])
        if s2 & STATUS2_CONFUSION:
            tags.add("confusion")
        if s2 & STATUS2_MULTIPLETURNS or any(x for x in (d.get("glob") or {}).get("lockedMoves") or []):
            tags.add("lock")
        if s2 & STATUS2_SUBSTITUTE or (vol.get("substituteHP", 0) or 0) > 0:
            tags.add("substitute")
        if s3 & STATUS3_LEECHSEED:
            tags.add("leech_seed")
        if (vol.get("encoreTimer", 0) or 0) > 0 or vol.get("encoredMove"):
            tags.add("encore")
        if rnd.get("protectMove"):
            tags.add("protect")
            detail["protect"] = rnd.get("protectMove")
        stages = mon.get("statStages") or []
        if any(v != 6 for v in stages[1:8]):
            tags.add("stat_stage")
            detail["statStages"] = stages
        hp, mhp = mon.get("hp", 0) or 0, mon.get("maxHp", 0) or 0
        if mhp and 0 < hp and hp * 4 < mhp:
            tags.add("low_hp")
            detail["lowHp"] = "%s %d/%d" % (mon.get("species"), hp, mhp)
    if statuses:
        detail["status1"] = sorted(set(statuses))

    if _fainted_count(d) >= 1:
        tags.add("faint_replacement")
        detail["fainted"] = _fainted_count(d)
    if _fainted_count(d) >= 3:
        tags.add("late_game")
    # The AI's lead/active slot only changes between captures when it switched (or was replaced).
    foe = (d.get("battlers") or [])
    if len(foe) > 1 and prev_foe_index is not None and foe[1].get("partyIndex") != prev_foe_index:
        tags.add("ai_switch")
        detail["foePartyIndex"] = "%s -> %s" % (prev_foe_index, foe[1].get("partyIndex"))
    return tags, detail


# move effect -> the mechanic tag it can create (used to steer slot choices toward tags
# the fight has not covered yet; derived from EFFECT_SETS above).
STATUS_EFFECT_HINTS = ("BURN", "PARALYZE", "POISON", "SLEEP", "FROST", "BLEED", "TOXIC")


def effect_tags(effect):
    tags = {tag for tag, effects in EFFECT_SETS.items() if effect in effects}
    if any(h in effect for h in STATUS_EFFECT_HINTS):
        tags.add("status")
    return tags


def choose_slot(e, turn, rng, missing):
    me = e.bmon(0)
    valid = [k for k in range(4) if me["moves"][k] and me["pp"][k] > 0]
    if not valid:
        valid = [k for k in range(4) if me["moves"][k]] or [0]
    # 80% of the time prefer a move that can produce a mechanic still missing from this fight.
    if missing and rng.random() < 0.8:
        wanted = []
        for k in valid:
            move_id = REV_M.get(me["moves"][k])
            effect = str(MOVJ.get(move_id, {}).get("effect")) if move_id else ""
            gain = effect_tags(effect) & missing
            if gain:
                wanted.append((len(gain), k))
        if wanted:
            wanted.sort(reverse=True)
            return wanted[0][1]
    return rng.choice(valid)


def poll_between(e, maxf=8000, armed=True):
    """Frame loop like snap.polled_advance, but stops on the frame boundary where
    gBattleMainFunc has just become HandleTurnActionSelectionState (code 5). For the
    E4 fights a trainer-slide battle script runs inside BattleTurnPassed's frame, so
    the HBE boundary snap.polled_advance looks for is never observed after turn 1;
    the first TURN_SEL boundary is the same pre-AI-scoring point and is observable.

    `armed=True` means the caller just submitted an action; a TURN_SEL boundary that
    is not an action/move prompt is the next between-turns stop."""
    idle = 0
    f = 0
    keys = 0
    code = 4
    p = poll(e, 0)
    if armed and p["mf"] == F_TURNSEL and p["ctrl0"] not in (F_ACTION, F_MOVE):
        return 5, 0
    prev = p["mf"]
    while f < maxf:
        if p["outcome"] != 0 and p["cb2"] != F_BMCB2:
            code = 1
            break
        if p["cb2"] == F_PMCB2:
            code = 2
            break
        if p["ctrl0"] == F_ACTION and p["mf"] == F_TURNSEL:
            code = 0
            break
        if p["ctrl0"] == F_MOVE and p["mf"] == F_TURNSEL:
            code = 3
            break
        if p["mf"] == F_TURNSEL and prev != F_TURNSEL:
            code = 5
            break
        idle = idle + 1 if p["mf"] == F_TURNSEL else 0
        k = 1 if ((f % 8) < 3 and (p["mf"] != F_TURNSEL or idle > 40)) else 0
        if k != keys:
            e.cmd("keys %x" % k)
            keys = k
        prev = p["mf"]
        p = poll(e, 1)
        f += 1
    if keys:
        e.cmd("keys 0")
    return code, f


def play_turn(e, slot):
    """diffturn_c.py's one-turn sequence (prompt -> set_bench_pref + pick_slot), then run
    to the first TURN_SEL boundary. Handles a forced-switch party menu (code 2) and a
    rejected action (code 3) in between."""
    code, frames = e.advance(6000)              # between-turns -> player action prompt
    if code != 0:
        return code, frames
    set_bench_pref(e)
    e.tap(KA, 3, 6)
    e.cmd("frames 14")
    pick_slot(e, slot)
    e.tap(KA, 3, 4)
    e.cmd("frames 6")
    c2, f2 = poll_between(e, 8000, armed=True)
    frames += f2
    for _ in range(8):
        if c2 == 2:                              # a mon fainted: the harness answers the send-out
            forced_switch(e, e.bmon(1)["species"])
            c2, f = poll_between(e, 8000, armed=True)
            frames += f
            continue
        if c2 == 3:                              # action rejected: back out and retry a valid slot
            e.tap(KB, 3, 10)
            c3, f = e.advance(4000)
            frames += f
            if c3 != 0:
                c2 = c3
                continue
            me = e.bmon(0)
            valid = [k for k in range(4) if me["moves"][k] and me["pp"][k] > 0] or [0]
            set_bench_pref(e)
            e.tap(KA, 3, 6)
            e.cmd("frames 14")
            pick_slot(e, valid[0])
            e.tap(KA, 3, 4)
            e.cmd("frames 6")
            c2, f = poll_between(e, 8000, armed=True)
            frames += f
            continue
        break
    return c2, frames


def capture_fight(args):
    fi, max_battles, max_turns, seedbase = args
    fight = FIGHTS[fi]
    candidates = candidate_tags(fi)
    e = Eng()
    covered, states = set(), []
    battle_seeds = []
    try:
        for bi in range(max_battles):
            if len(covered) >= TARGET_TAGS or candidates <= covered:
                break
            seed = seedbase + bi
            battle_seeds.append(seed)
            code, frames, tm = start_to_turn1(e, fight, seed)
            if code != 5:
                continue
            rng = random.Random(seed ^ 0x5EED)
            turn, slots, prev_foe = 1, [], None
            while turn <= max_turns and len(covered) < TARGET_TAGS and not candidates <= covered:
                d = snapshot(e)
                tags, detail = detect(d, prev_foe)
                new = [t for t in ORDER if t in tags and t not in covered]
                if new:
                    tag = new[0]
                    base = "%s/f%d_t%d_%s" % (STATES, fi, turn, tag)
                    d["meta"] = dict(fight=fi, trainer=fight["trainer"], seed=seed, code=code, frames=frames, turn=turn,
                                     partyOrder=[m["species"] for m in tm], tag=tag, slots=list(slots),
                                     mechanics=sorted(tags), detail=detail)
                    save(e, d, base)
                    covered.update(new)
                    states.append(dict(base=os.path.basename(base), file=os.path.basename(base) + ".json", fight=fi,
                                       seed=seed, turn=turn, slots=list(slots), tag=tag, origin="capture",
                                       mechanics=sorted(tags), detail=detail))
                if len(d["battlers"]) > 1:
                    prev_foe = d["battlers"][1].get("partyIndex")
                if len(covered) >= TARGET_TAGS or candidates <= covered:
                    break
                slot = choose_slot(e, turn, rng, candidates - covered)
                slots.append(slot)
                code, fr = play_turn(e, slot)
                frames += fr
                if code != 5:
                    break
                turn += 1
    finally:
        e.close()
    return dict(fight=fi, trainer=fight["trainer"], kind=fight.get("kind"), states=states,
                covered=sorted(covered), candidates=sorted(candidates),
                missing=[t for t in ORDER if t not in covered], battles=battle_seeds)


# --- "could this fight even produce the mechanic?" -------------------------
# Best-effort: scans the two parties' moves (effect names in data/v2.65beta/moves.json)
# and abilities. A missing mechanic with no source is reported as "cannot occur".
EFFECT_SETS = {
    "weather": {"EFFECT_RAIN_DANCE", "EFFECT_SUNNY_DAY", "EFFECT_SANDSTORM", "EFFECT_HAIL", "EFFECT_RAIN_HIT",
                "EFFECT_SANDSTORM_HIT", "EFFECT_SNOWSCAPE", "EFFECT_CHILLY_RECEPTION"},
    "terrain": {"EFFECT_ELECTRIC_TERRAIN", "EFFECT_GRASSY_TERRAIN", "EFFECT_MISTY_TERRAIN", "EFFECT_PSYCHIC_TERRAIN",
                "EFFECT_TOXIC_TERRAIN", "EFFECT_GRASSY_TERRAIN_HIT", "EFFECT_FAIRY_TERRAIN_HIT"},
    "hazard": {"EFFECT_SPIKES", "EFFECT_STEALTH_ROCK", "EFFECT_TOXIC_SPIKES", "EFFECT_STICKY_WEB"},
    "substitute": {"EFFECT_SUBSTITUTE"},
    "leech_seed": {"EFFECT_LEECH_SEED", "EFFECT_LEECH_SEED_HIT"},
    "encore": {"EFFECT_ENCORE"},
    "confusion": {"EFFECT_CONFUSE", "EFFECT_CONFUSE_HIT"},
    "lock": {"EFFECT_RAMPAGE", "EFFECT_ROLLOUT", "EFFECT_UPROAR"},
    "protect": {"EFFECT_PROTECT"},
}
ABILITY_HINTS = {
    "weather": ("DRIZZLE", "DROUGHT", "SAND_STREAM", "SNOW_WARNING", "SNOW_SONG", "ORICHALCUM", "DESOLATE", "PRIMORDIAL"),
    "terrain": ("_SURGE", "TERRAIN"),
    "confusion": ("CONFUS",),
    "hazard": ("SPIKES", "STICKY"),
}


ALWAYS_TAGS = {"faint_replacement", "ai_switch", "low_hp", "late_game", "mega", "stat_stage"}


def candidate_tags(fi):
    """Mechanics this fight can plausibly produce, from the two parties' moves/abilities.
    Used to stop a capture run once everything reachable is covered instead of spending
    the full battle budget on a mechanic that cannot occur."""
    moves, abilities = _party_moves_abilities(fi)
    effects = {str(MOVJ[m].get("effect")) for m in moves if m in MOVJ}
    tags = set(ALWAYS_TAGS)
    for tag, effect_set in EFFECT_SETS.items():
        if effects & effect_set:
            tags.add(tag)
    if any(any(h in effect for h in STATUS_EFFECT_HINTS) for effect in effects):
        tags.add("status")
    for tag, hints in ABILITY_HINTS.items():
        if any(h in ability for ability in abilities for h in hints):
            tags.add(tag)
    return tags & set(ORDER)


def _party_moves_abilities(fi):
    fight = FIGHTS[fi]
    mons = list(fight["team"])
    try:
        trainers = json.load(open(REPO + "/data/v2.65beta/trainers.json"))
        tr = next(t for t in trainers if t["id"] == fight["trainer"])
        mons += tr.get("parties", {}).get("elite", [])
    except Exception:
        pass
    moves, abilities = set(), set()
    for m in mons:
        moves.update(m.get("moves") or [])
        if m.get("ability"):
            abilities.add(m["ability"])
    return moves, abilities


def explain(missing, fi):
    from build2 import MOVJ
    moves, abilities = _party_moves_abilities(fi)
    effects = {str(MOVJ[m].get("effect")) for m in moves if m in MOVJ}
    reasons = {}
    for tag in missing:
        if tag in ("ai_switch", "faint_replacement", "low_hp", "late_game", "mega"):
            if tag == "mega":
                reasons[tag] = "not observed in the battle budget (reported; a Mega/primal source exists in the fight data)"
            else:
                reasons[tag] = "not observed in the battle budget (mechanic is always available in a singles battle)"
            continue
        if tag == "status" or tag == "stat_stage":
            reasons[tag] = "not observed in the battle budget"
            continue
        want_effects = EFFECT_SETS.get(tag)
        hints = ABILITY_HINTS.get(tag, ())
        has_effect = bool(effects & want_effects) if want_effects else False
        has_ability = any(h in a for a in abilities for h in hints)
        if want_effects and not has_effect and not has_ability:
            reasons[tag] = "cannot occur: no move or ability in either party can set it"
        else:
            reasons[tag] = "not observed in the battle budget (a move/ability source exists)"
    return reasons


def main(argv):
    global STATES
    if len(argv) < 2:
        print(__doc__.strip().splitlines()[0])
        print("usage: capture_mid.py <fights> [max_battles] [max_turns] [procs] [outdir]")
        return 2
    fights = [int(x) for x in argv[1].split(",") if x.strip()]
    max_battles = int(argv[2]) if len(argv) > 2 else 40
    max_turns = int(argv[3]) if len(argv) > 3 else 20
    procs = max(1, min(4, int(argv[4]) if len(argv) > 4 else 4))
    outdir = argv[5] if len(argv) > 5 else STATES
    STATES = outdir
    os.makedirs(STATES, exist_ok=True)
    seedbase = 9000
    t0 = time.time()
    jobs = [(fi, max_battles, max_turns, seedbase + fi * 100) for fi in fights]
    results = []
    if procs == 1:
        results = [capture_fight(j) for j in jobs]
    else:
        with Pool(procs) as pool:
            results = list(pool.imap_unordered(capture_fight, jobs))
    results.sort(key=lambda r: r["fight"])
    manifest = dict(generated=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), target_tags=TARGET_TAGS,
                    max_battles=max_battles, max_turns=max_turns, states=[], fights={})
    for r in results:
        manifest["states"].extend(r["states"])
        manifest["fights"][str(r["fight"])] = dict(trainer=r["trainer"], kind=r["kind"], battles=len(r["battles"]),
                                                   seeds=r["battles"], mechanicsReachable=r["candidates"],
                                                   mechanicsCovered=r["covered"],
                                                   mechanicsMissing=explain(r["missing"], r["fight"]))
    # Also list the pre-existing turn-1 snapshots (captured by snap.py, no slot sequence).
    for name in sorted(os.listdir(STATES)):
        m = re.match(r"^f(\d+)_t1\.json$", name)
        if not m:
            continue
        d = json.load(open(STATES + "/" + name))
        tags, detail = detect(d, None)
        manifest["states"].append(dict(base=name[:-5], file=name, fight=int(m.group(1)),
                                       seed=(d.get("meta") or {}).get("seed"), turn=1, slots=[], tag="turn1",
                                       origin="turn1", mechanics=sorted(tags), detail=detail))
    manifest["states"].sort(key=lambda s: (s["fight"], s["turn"], s["tag"]))
    with open(STATES + "/manifest.json", "w") as f:
        json.dump(manifest, f, indent=1)
    for r in results:
        print("f%d %-18s states=%d battles=%d covered=%s" % (r["fight"], r["trainer"], len(r["states"]), len(r["battles"]), ",".join(r["covered"])), flush=True)
    print("capture_mid: %d states, %.1fs -> %s/manifest.json" % (len(manifest["states"]), time.time() - t0, STATES), flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
