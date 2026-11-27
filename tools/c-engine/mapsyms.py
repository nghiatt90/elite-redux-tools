import subprocess, json, sys
import os
R = os.path.dirname(os.path.abspath(__file__)) + "/"
TCBIN = os.environ.get("ER_TOOLCHAIN", os.path.expanduser("~/toolchains/arm-gnu-toolchain-13.3.rel1-x86_64-arm-none-eabi")) + "/bin/arm-none-eabi-nm"
elf = sys.argv[1]
out = subprocess.run([TCBIN, elf], capture_output=True, text=True).stdout
syms = {}
dup = set()
for l in out.splitlines():
    p = l.split()
    if len(p) == 3 and p[1] in "TtDdBbRrWwVv":
        a = int(p[0], 16)
        if p[2] in syms and syms[p[2]] != a:
            dup.add(p[2])
        syms[p[2]] = a
outp = sys.argv[2] if len(sys.argv) > 2 else R + "syms_map.json"
json.dump({k: hex(v) for k, v in syms.items() if k not in dup}, open(outp, "w"), indent=0, sort_keys=True)
print(len(syms), "dups", len(dup))
want = "gMain gBattleMons gBattlerControllerFuncs gBattleMainFunc gBattleOutcome gMoveSelectionCursor gRngValue gSaveBlock2Ptr gPlayerParty gEnemyParty gPlayerPartyCount gBattleTypeFlags gTrainerBattleOpponent_A gBattlerPartyIndexes gPartyMenu CB2_InitBattle SetMainCallback2 ScriptGiveMon SetMonData GetMonData CalculateMonStatsMaster HandleInputChooseAction HandleInputChooseMove HandleTurnActionSelectionState BattleMainCB2 CB2_ReturnToField ZeroMonData".split()
for w in want:
    print(w, hex(syms[w]) if w in syms else None, "(dup)" if w in dup else "")
