"""oob_cantargetfaint.py -- measure what CanTargetFaintAi's out-of-bounds read returns.

Vikunja 511 / group G3.  Background: docs/battle-sim/c-vs-ts-triage.md and OOB-CANTARGETFAINT.md.

`CanTargetFaintAi` (battle_ai_util.c:955-968) does

    AI_DATA->simulatedDmg[battlerDef][battlerAtk][moves[i]]

The third subscript is a MOVE ID (1..1031), not the move SLOT (0..3), so the read
leaves `s32 simulatedDmg[4][4][4]` (struct offset 44, 256 bytes):
    address = AI_DATA + 44 + 4*(battlerDef*16 + battlerAtk*4 + moveId).

The between-turns saved state is the AI's scoring state: `BattleTurnPassed`
calls `GetAiLogicData()` (battle_main.c:3526) and only then sets
`gBattleMainFunc = HandleBattleEvents` (:3527), where snap.py's polled_advance
stops.  The script snapshots that state, then advances to the player action
prompt (running the AI scoring and completing any forced switch the state was
sitting in front of) and measures that state; it records whether the bytes at
offsets >= 44 were identical at the raw snapshot.

For every state it records the real C return of `CanTargetFaintAi(0,1)` /
`CanTargetFaintAi(1,0)` (harness `call`) and, for every move slot, the computed
address, the 32-bit value read, gBattleMons[target].hp, the C predicate outcome
and the heap region the read landed in.

Usage:
  LD_LIBRARY_PATH=$ER_C_ENGINE_HOME/lib ER_LEVEL=80 \
    python3 -I tools/c-engine/oob_cantargetfaint.py [--procs 4] [--fresh 0,1]

Raw dumps go to $ER_C_ENGINE_HOME/diff/b3/, never into the repo.
"""
import argparse, json, os, struct, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
os.environ.setdefault("ER_LEVEL", "80")
from paths import ER_HOME
from snap import Eng, A, start_to_turn1
from eng import BMONS
import team as T

REV_M = {v: k for k, v in T.MOVES.items()}
CSYM = A("CanTargetFaintAi")
G_RES = A("gBattleResources")
G_BMONS = A("gBattleMons")
G_COUNT = A("gBattlersCount")
# AiLogicData field offsets from `ptype /o struct AiLogicData` (built ELF)
SIM_OFF, SIM_N = 44, 64              # s32 simulatedDmg[4][4][4]
EFF_OFF, EFF_N = 300, 64             # u8  effectiveness[4][4][4]
LIM_OFF = 364                        # u8  moveLimitations[4]
AI_SIZE = 368                        # sizeof(struct AiLogicData)
HDR = 16                             # AllocInternal header, see OOB-CANTARGETFAINT.md
BH = dict(itemEffects=(0, 4), usedMoves=(4, 32), moveHistory=(36, 24),
          moveHistoryIndex=(60, 4), trainerItems=(64, 8), itemsNo=(72, 1))
READ_LEN = 4600                      # max move id 1031 -> offset 108+4*1031 = 4232


def move_name(mid):
    return REV_M.get(mid) or ("MOVE_%d" % mid)


def classify(off):
    """Name the memory region a 32-bit read `off` bytes past AiLogicData hits."""
    if off < SIM_OFF:
        return "AiLogicData head", None
    if off < SIM_OFF + SIM_N * 4:
        idx = (off - SIM_OFF) // 4
        d, a, m = idx // 16, (idx // 4) % 4, idx % 4
        return "simulatedDmg[%d][%d][%d]" % (d, a, m), dict(filled=(d == 1 and a == 0))
    if off < EFF_OFF + EFF_N:
        i = off - EFF_OFF
        return "effectiveness %d..%d" % (i, i + 3), None
    if off < LIM_OFF + 4:
        return "moveLimitations @%d" % (off - LIM_OFF), None
    # Deterministic allocation chain, battle_util2.c:15-36:
    # aiData -> battleHistory -> gLinkBattleSendBuffer[0x1000] ->
    # gLinkBattleRecvBuffer[0x1000] -> gUnknown_0202305C[0x2000] ->
    # gBattleAnimBgTilemapBuffer[0x1000].  Every payload is preceded by a
    # 16-byte AllocInternal header {magic/flag, size, prev*, next*}.
    regions = [
        (AI_SIZE, HDR, "malloc header(battleHistory)"),
        (AI_SIZE + HDR, 76, "battleHistory payload"),
        (AI_SIZE + HDR + 76, HDR, "malloc header(linkSend)"),
        (AI_SIZE + HDR + 76 + HDR, 0x1000, "gLinkBattleSendBuffer"),
        (AI_SIZE + HDR + 76 + HDR + 0x1000, HDR, "malloc header(linkRecv)"),
        (AI_SIZE + HDR + 76 + HDR + 0x1000 + HDR, 0x1000, "gLinkBattleRecvBuffer"),
        (AI_SIZE + HDR + 76 + HDR + 0x1000 + HDR + 0x1000, HDR, "malloc header(gUnknown_0202305C)"),
        (AI_SIZE + HDR + 76 + HDR + 0x1000 + HDR + 0x1000 + HDR, 0x2000, "gUnknown_0202305C"),
        (AI_SIZE + HDR + 76 + HDR + 0x1000 + HDR + 0x1000 + HDR + 0x2000, HDR, "malloc header(animTilemap)"),
        (AI_SIZE + HDR + 76 + HDR + 0x1000 + HDR + 0x1000 + HDR + 0x2000 + HDR, 0x1000, "gBattleAnimBgTilemapBuffer"),
    ]
    for start, size, name in regions:
        if start <= off < start + size:
            extra = None
            if name.startswith("malloc header"):
                wi = (off - start) // 4
                extra = dict(word=("magic", "size", "prev", "next")[wi])
            elif name == "battleHistory payload":
                rel = off - start
                for f, (o, n) in BH.items():
                    if o <= rel < o + n:
                        extra = dict(field=f, rel=rel - o)
                        break
            return "%s @+%d" % (name, off - start), extra
    return "beyond-dumped-heap", None


def ptrs(e):
    res = e.r32(G_RES)
    return dict(res=res, ai=e.r32(res + 20), aiData=e.r32(res + 24), battleHistory=e.r32(res + 28))


def mon(e, b):
    blob = e.blob(G_BMONS + b * 104, 104)
    u16 = lambda o: struct.unpack_from("<H", blob, o)[0]
    return dict(species=u16(0x14), hp=u16(0x36), maxHp=u16(0x38), level=blob[0x4B],
                moves=list(struct.unpack_from("<4H", blob, 0x20)))


def ccall(e, a, b):
    return int(e.cmd("call %x %d %d" % (CSYM, a, b))[0].split("r0=")[1].split()[0], 16)


def read_state(e):
    p = ptrs(e)
    nb = e.r8(G_COUNT)
    mons = [mon(e, b) for b in range(max(nb, 2))]
    ai_flags = e.r32(p["ai"] + 12)
    blob = e.blob(p["aiData"], READ_LEN)
    sim = list(struct.unpack_from("<64i", blob, SIM_OFF))
    eff = list(blob[EFF_OFF:EFF_OFF + EFF_N])
    lim = list(blob[LIM_OFF:LIM_OFF + 4])
    return p, nb, mons, ai_flags, blob, sim, eff, lim


def predicate_rows(blob, mons, lim, sim, base):
    r32 = lambda off: struct.unpack_from("<i", blob, off)[0]
    ru32 = lambda off: struct.unpack_from("<I", blob, off)[0]
    out = {}
    for owner, target, tag in ((0, 1, "player_moves_vs_ai"), (1, 0, "ai_moves_vs_player")):
        hp = mons[target]["hp"]
        unusable = lim[owner]
        rows = []
        for slot, mid in enumerate(mons[owner]["moves"]):
            off = SIM_OFF + 4 * (owner * 16 + target * 4 + mid)
            region, detail = classify(off)
            val = r32(off)
            valid = mid != 0 and mid != 0xFFFF
            cond = bool(valid and not (unusable & (1 << slot)) and val >= hp)
            rows.append(dict(slot=slot, moveId=mid, move=move_name(mid), offset=off,
                             addr="0x%08x" % (base + off), value=val, valueHex="0x%08x" % ru32(off),
                             hp=hp, valid=valid, limited=bool(unusable & (1 << slot)),
                             compareTrue=cond, region=region, detail=detail))
        out[tag] = rows
        out[tag + "_computed"] = any(r["compareTrue"] for r in rows)
        intd = any(mid != 0 and mid != 0xFFFF and not (unusable & (1 << slot))
                   and sim[(owner * 16 + target * 4 + slot)] >= hp
                   for slot, mid in enumerate(mons[owner]["moves"]))
        out[tag + "_slotIndexCache"] = intd
    return out


def measure(e, meta):
    """Snapshot the saved state, advance to the player action prompt (this runs
    the AI scoring, and completes any forced switch the between-turns state was
    sitting in front of), then measure the real scoring state."""
    p0, nb0, mons0, flags0, blob0, sim0, eff0, lim0 = read_state(e)
    code, frames = e.advance(6000)
    p, nb, mons, ai_flags, blob, sim, eff, lim = read_state(e)
    ad = p["aiData"]
    call01 = ccall(e, 0, 1)
    call10 = ccall(e, 1, 0)
    call01b = ccall(e, 0, 1)

    # predicate at the raw snapshot (no call: calls would have had to run before advance)
    snap = predicate_rows(blob0, mons0, lim0, sim0, p0["aiData"])
    post = predicate_rows(blob, mons, lim, sim, ad)

    first_diff = next((i for i in range(SIM_OFF, READ_LEN) if blob0[i] != blob[i]), None)
    rec = dict(meta)
    rec.update(aiData="0x%08x" % ad, ai="0x%08x" % p["ai"], battleHistory="0x%08x" % p["battleHistory"],
               battlersCount=nb, aiFlags="0x%08x" % ai_flags, aiFlagCheckFoe=bool(ai_flags & (1 << 16)),
               moveLimitations=lim, mon0=mons[0], mon1=mons[1],
               simulatedDmg=sim, effectiveness=eff,
               cResultCanTargetFaintAi_0_1=call01, cResultCanTargetFaintAi_1_0=call10,
               cResultRepeat_0_1=call01b,
               advance_code=code, advance_frames=frames,
               heap=dict(
                   bh_header=[struct.unpack_from("<I", blob, AI_SIZE + 4 * i)[0] for i in range(4)],
                   ls_header=[struct.unpack_from("<I", blob, AI_SIZE + HDR + 76 + 4 * i)[0] for i in range(4)],
                   bh_payload=blob[AI_SIZE + HDR:AI_SIZE + HDR + 76].hex(),
                   link_send_all_zero=all(b == 0 for b in blob[AI_SIZE + HDR + 76 + HDR:AI_SIZE + HDR + 76 + HDR + 0x1000]),
               ),
               snapshot=dict(mon0=mons0[0], mon1=mons0[1], moveLimitations=lim0,
                             player_moves_vs_ai_computed=snap["player_moves_vs_ai_computed"],
                             ai_moves_vs_player_computed=snap["ai_moves_vs_player_computed"],
                             region_identical=first_diff is None, first_diff=first_diff,
                             full_identical=blob0 == blob, mons_identical=mons0 == mons))
    rec.update(post)
    return rec


def worker(job):
    kind, payload = job
    e = Eng()
    try:
        if kind == "measure":
            e.cmd("loadfile " + payload["path"])
            return ("measure", measure(e, payload["meta"]))
        from build2 import FIGHTS
        fight, seed = payload
        code, f, tm = start_to_turn1(e, FIGHTS[fight], seed)
        meta = dict(base="fresh_f%d_t1" % fight, fight=fight, turn=1, seed=seed, tag="fresh_turn1",
                    origin="fresh", code=code, frames=f)
        return ("measure", measure(e, meta))
    finally:
        e.close()


def run(jobs, procs, label):
    out = []
    if procs > 1:
        from multiprocessing import Pool
        with Pool(procs) as pool:
            for kind, r in pool.imap_unordered(worker, jobs):
                out.append((kind, r))
                print(label, "done", r.get("base"), flush=True)
    else:
        for j in jobs:
            kind, r = worker(j)
            out.append((kind, r))
            print(label, "done", r.get("base"), flush=True)
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--manifest", default=ER_HOME + "/diff/states/manifest.json")
    ap.add_argument("--out", default=ER_HOME + "/diff/b3")
    ap.add_argument("--procs", type=int, default=4)
    ap.add_argument("--fresh", default="0,1", help="fights to start from turn 1 ('' to skip)")
    ap.add_argument("--only", default="")
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)

    man = json.load(open(args.manifest))
    states = man["states"]
    if args.only:
        want = set(x.strip() for x in args.only.split(","))
        states = [s for s in states if s["base"] in want]
    base_jobs = []
    for s in states:
        path = os.path.join(os.path.dirname(args.manifest), s["file"].replace(".json", ".state"))
        meta = dict(base=s["base"], fight=s["fight"], turn=s["turn"], seed=s["seed"], tag=s["tag"],
                    origin=s.get("origin"))
        base_jobs.append(dict(path=path, meta=meta))
    fresh = [int(x) for x in args.fresh.split(",") if x.strip()] if args.fresh else []

    jobs = [("measure", j) for j in base_jobs] + [("fresh", (fi, 7000)) for fi in fresh]
    res = [r for k, r in run(jobs, args.procs, "measure")]
    res.sort(key=lambda r: (r.get("fight", -1), r.get("turn", 0), r.get("base", "")))
    out = os.path.join(args.out, "oob_cantargetfaint.jsonl")
    with open(out, "w") as f:
        for r in res:
            f.write(json.dumps(r) + "\n")
    lines = []
    for r in res:
        for tag, ck in (("player_moves_vs_ai", "cResultCanTargetFaintAi_0_1"),
                        ("ai_moves_vs_player", "cResultCanTargetFaintAi_1_0")):
            for row in r[tag]:
                lines.append("%-24s %-20s slot%d %-26s off=%4d val=%12d hp=%3d cond=%-5s comp=%-5s call=%d %s" % (
                    r["base"], tag, row["slot"], row["move"], row["offset"], row["value"], row["hp"],
                    row["compareTrue"], r[tag + "_computed"], r[ck], row["region"]))
    with open(os.path.join(args.out, "oob_cantargetfaint_table.txt"), "w") as f:
        f.write("\n".join(lines) + "\n")
    print(label_ok("measure", len(res), out))


def label_ok(label, n, out):
    return "%s: %d records -> %s" % (label, n, out)


if __name__ == "__main__":
    main()
