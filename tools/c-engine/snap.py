"""C-engine battle state snapshots: read the full battle state from RAM into JSON, and a per-frame polled `advance` that
stops between turns (the frame where gBattleMainFunc == HandleBattleEvents, i.e. before the AI scores the turn) and logs
what happened during a turn.

Struct layouts come from c_layout.json (DWARF of the built ELF, see clayout.py), symbol addresses from syms_map.json.
"""
import json, os, struct, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
os.environ.setdefault("ER_HARNESS", "harness3")   # harness2.c + `runto`, see DIFF-HARNESS.md
from paths import ER_HOME, REPO, HERE
from eng import Eng, A, SYM, ROM, S, KA, KB, KDOWN, KUP, MOVECUR, HARN, pack_team, write_events, LEVEL, REV_S, REV_M
import team as T
from build2 import FIGHTS, ordered_team, TRAINER_ID, ABIL
import clayout as CL

REV_I = {v: k for k, v in T.ITEMS.items()}
REV_A = {v: k for k, v in ABIL.items()}
REV_N = {v: k for k, v in T.NATURES.items()}
TYPES = ["NORMAL", "FIGHTING", "FLYING", "POISON", "GROUND", "ROCK", "BUG", "GHOST", "STEEL", "MYSTERY", "FIRE", "WATER", "GRASS",
         "ELECTRIC", "PSYCHIC", "ICE", "DRAGON", "DARK", "FAIRY", "STELLAR"]

# BattleEvent::id -> the BATTLE_EVENT_* spelling state.ts's BattleEventEntry.id holds (battleEvents.ts).
# Transcribed from include/constants/battle_events.h; _battle_event_names() re-parses the pinned upstream
# header when it is on disk, so the table cannot drift from the C the ROM was built from.
_BATTLE_EVENTS_FALLBACK = {
    1: "BATTLE_EVENT_STEADY_OFFENSE", 2: "BATTLE_EVENT_STEADY_DEFENSE", 3: "BATTLE_EVENT_STEADY_SPECIAL",
    4: "BATTLE_EVENT_STEADY_SPDEF", 5: "BATTLE_EVENT_STEADY_SPEED", 6: "BATTLE_EVENT_STEADY_ACCURACY",
    7: "BATTLE_EVENT_STEADY_CRIT", 8: "BATTLE_EVENT_POSTURE_OFFENSE", 9: "BATTLE_EVENT_POSTURE_DEFENSE",
    10: "BATTLE_EVENT_POSTURE_SPECIAL", 11: "BATTLE_EVENT_POSTURE_SPDEF", 12: "BATTLE_EVENT_POSTURE_SPEED",
    13: "BATTLE_EVENT_POSTURE_ACCURACY", 14: "BATTLE_EVENT_POSTURE_CRIT", 30: "BATTLE_EVENT_LAST_PARALYZED",
    31: "BATTLE_EVENT_LAST_BURNED", 32: "BATTLE_EVENT_LAST_SLEEP", 33: "BATTLE_EVENT_LAST_FROSTBITE",
    34: "BATTLE_EVENT_LAST_BLEED", 35: "BATTLE_EVENT_LAST_POISONED", 36: "BATTLE_EVENT_LAST_TOXIC",
    50: "BATTLE_EVENT_ONKILLNS_CURSE", 51: "BATTLE_EVENT_ONKILLNS_LEECHSEED", 70: "BATTLE_EVENT_ELECTRIC_SURGE",
    71: "BATTLE_EVENT_PSYCHIC_SURGE", 72: "BATTLE_EVENT_GRASSY_SURGE", 73: "BATTLE_EVENT_MISTY_SURGE",
    80: "BATTLE_EVENT_RAIN", 81: "BATTLE_EVENT_SUN", 100: "BATTLE_EVENT_LAST_STAND",
    101: "BATTLE_EVENT_SUBSTITUTE", 120: "BATTLE_EVENT_ONSTAY_LEECH_SEED", 121: "BATTLE_EVENT_ONSTAY_FORESIGHT",
    122: "BATTLE_EVENT_ONSTAY_MAGNET_RISE", 140: "BATTLE_EVENT_ONSWITCH_MAT_BLOCK",
    160: "BATTLE_EVENT_PERMA_HEAL_BLOCK", 161: "BATTLE_EVENT_PERMA_NIGHTMARE", 162: "BATTLE_EVENT_PERMA_SMACKDOWN",
    163: "BATTLE_EVENT_PERMA_WIDE_GUARD", 164: "BATTLE_EVENT_PERMA_STICKY_WEB", 180: "BATTLE_EVENT_ONDS_COPY_STATS",
    200: "BATTLE_EVENT_STEALTH_ROCK", 201: "BATTLE_EVENT_TOXIC_SPIKES", 202: "BATTLE_EVENT_SPIKES",
    203: "BATTLE_EVENT_STICKY_WEB", 204: "BATTLE_EVENT_EMBARGO", 205: "BATTLE_EVENT_TAILWIND",
    206: "BATTLE_EVENT_REFLECT", 207: "BATTLE_EVENT_LIGHTSCREEN", 208: "BATTLE_EVENT_AURORAVEIL",
    209: "BATTLE_EVENT_LUCKY_CHANT", 210: "BATTLE_EVENT_QUICK_GUARD", 230: "BATTLE_EVENT_NO_PROTECT",
    231: "BATTLE_EVENT_EVIOLITE", 232: "BATTLE_EVENT_EXTRA_ABILITIES_1", 233: "BATTLE_EVENT_EXTRA_ABILITIES_2",
    234: "BATTLE_EVENT_EXTRA_ABILITIES_3", 235: "BATTLE_EVENT_LAST_STAND_STAGES", 255: "BATTLE_EVENT_TENSE_BATTLE",
}


def _battle_event_names():
    """Numeric BattleEvent id -> BATTLE_EVENT_* name, from the pinned upstream header when present."""
    import re
    names = dict(_BATTLE_EVENTS_FALLBACK)
    for path in (os.path.join(REPO, "pipeline/.upstream/eliteredux-source/include/constants/battle_events.h"),
                 os.path.join(ER_HOME, "prev/eliteredux-source/include/constants/battle_events.h")):
        try:
            text = open(path).read()
        except OSError:
            continue
        for m in re.finditer(r"#define\s+(BATTLE_EVENT_\w+)\s+(\d+)", text):
            i = int(m.group(2))
            if i and m.group(1) != "BATTLE_EVENT_MAX_NUMBER":   # 0 is NONE; MAX_NUMBER aliases 255 (TENSE_BATTLE)
                names[i] = m.group(1)
        break
    return names


BEV = _battle_event_names()

SZ = {k: CL.size_of(k) for k in CL.layout()}
G = {n: A(n) for n in """gBattleMons gStatuses3 gStatuses4 gVolatileStructs gRoundStructs gTurnStructs gSideStatuses gSideTimers
gFaintedMonCount gFieldStatuses gFieldTimers gBattleWeather gWishFutureKnock gBattleStruct gBattleResources gBattleResults
gBattlerPartyIndexes gPlayerParty gEnemyParty gLastMoves gLastChosenMove gLastResultingMoves gLastLandedMoves gLastHitByType gLastHitBy gTakenDmg
gTakenDmgByBattler gLastPrintedMoves gLockedMoves gLastUsedMove gAbsentBattlerFlags gBattlersCount gBattleTypeFlags gBattleOutcome
gRngValue gHitMarker gQueuedAttackCount gQueuedExtraAttackData gQueuedSwitchCount gQueuedSwitchData gProcessingExtraAttacks
gBattleEvents gCurrBattleEvent gLastBattleEvent gChosenActionByBattler gChosenMoveByBattler gBattleCommunication gSaveBlock2Ptr
gBattlerByTurnOrder gActionsByTurnOrder gCurrentTurnActionNumber gCurrentActionFuncId gBattlerAttacker gBattlerTarget gCurrentMove
gIsCriticalHit gHpDealt gMoveResultFlags gBattleMainFunc gBattlerControllerFuncs gMain gTransformedPersonalities gBattleMonForms""".split()}
F_HBE = A("HandleBattleEvents") | 1
F_RTAF = A("RunTurnActionsFunctions") | 1
F_TURNSEL = A("HandleTurnActionSelectionState") | 1
F_BTP = A("BattleTurnPassed") | 1
F_ECB = A("HandleEndTurn_ContinueBattle") | 1
F_ACTION = A("HandleInputChooseActionPlayer") | 1
F_MOVE = A("HandleInputChooseMove") | 1
F_BMCB2 = A("BattleMainCB2") | 1
F_PMCB2 = A("CB2_UpdatePartyMenu") | 1
CB2 = G["gMain"] + 4
B_ACTION_USE_MOVE, B_ACTION_SWITCH = 0, 2


def mv(i):
    return REV_M.get(i) if i else None


def it(i):
    return REV_I.get(i) if i else None


def ab(i):
    return REV_A.get(i) if i else None


def sp(i):
    """SpeciesEnum -> SPECIES_* id (eng.REV_S, the same table the party/mon readers use)."""
    return REV_S.get(i) if i else None


def tp(i):
    """A C type constant -> the bare type name state.ts uses (TYPE_NORMAL = 0 -> 'NORMAL').
    Unlike the id helpers, 0 is a real type, not a sentinel."""
    return TYPES[i] if isinstance(i, int) and 0 <= i < len(TYPES) else i


def ev(i):
    """BattleEvent id -> BATTLE_EVENT_* name (state.ts BattleEventEntry.id is a string)."""
    return BEV.get(i) if i else None


def rd(e, a, n):
    return e.blob(a, n)


def arr(b, fmt, n, off=0):
    s = struct.calcsize("<" + fmt)
    return [struct.unpack_from("<" + fmt, b, off + i * s)[0] for i in range(n)]


GBASE = A("gBaseStats")
_GR = {}


def gender(e, species, personality):
    """GetGenderFromSpeciesAndPersonality (src/pokemon.c:1297-1309), genderRatio read from the ROM's gBaseStats."""
    if species not in _GR:
        _GR[species] = e.r8(GBASE + species * SZ["BaseStats"] + CL.layout()["BaseStats"]["fields"]["genderRatio"]["off"])
    gr = _GR[species]
    if gr in (0, 254, 255):
        return {0: "MALE", 254: "FEMALE", 255: "GENDERLESS"}[gr]
    sylveon = 1 if (REV_S.get(species) or "").startswith("SPECIES_SYLVEON") else 0   # GET_BASE_SPECIES_ID(species) == SPECIES_SYLVEON
    return "FEMALE" if gr > ((personality + sylveon) & 0xFF) else "MALE"


def read_raw(e):
    """Everything as raw decoded C structs (numbers), keyed by C global name."""
    r = {}
    nb = 4
    bm = rd(e, G["gBattleMons"], nb * SZ["BattlePokemon"])
    r["gBattleMons"] = [CL.decode("BattlePokemon", bm, i * SZ["BattlePokemon"]) for i in range(nb)]
    r["gStatuses3"] = arr(rd(e, G["gStatuses3"], 16), "I", 4)
    r["gStatuses4"] = arr(rd(e, G["gStatuses4"], 16), "I", 4)
    for g, st in (("gVolatileStructs", "VolatileStruct"), ("gRoundStructs", "RoundStruct"), ("gTurnStructs", "TurnStruct")):
        b = rd(e, G[g], nb * SZ[st])
        r[g] = [CL.decode(st, b, i * SZ[st]) for i in range(nb)]
    r["gSideStatuses"] = arr(rd(e, G["gSideStatuses"], 8), "I", 2)
    b = rd(e, G["gSideTimers"], 2 * SZ["SideTimer"])
    r["gSideTimers"] = [CL.decode("SideTimer", b, i * SZ["SideTimer"]) for i in range(2)]
    r["gFaintedMonCount"] = list(rd(e, G["gFaintedMonCount"], 2))
    r["gFieldStatuses"] = e.r32(G["gFieldStatuses"])
    r["gFieldTimers"] = CL.decode("FieldTimer", rd(e, G["gFieldTimers"], SZ["FieldTimer"]))
    r["gBattleWeather"] = e.r16(G["gBattleWeather"])
    r["gWishFutureKnock"] = CL.decode("WishFutureKnock", rd(e, G["gWishFutureKnock"], SZ["WishFutureKnock"]))
    bs = e.r32(G["gBattleStruct"])
    r["gBattleStruct"] = CL.decode("BattleStruct", rd(e, bs, SZ["BattleStruct"]))
    res = e.r32(G["gBattleResources"])
    resb = rd(e, res, 32)
    flags_p, ai_p, hist_p = struct.unpack_from("<I", resb, 4)[0], struct.unpack_from("<I", resb, 20)[0], struct.unpack_from("<I", resb, 28)[0]
    r["resourceFlags"] = arr(rd(e, flags_p, 16), "I", 4)
    r["ai"] = CL.decode("AI_ThinkingStruct", rd(e, ai_p, SZ["AI_ThinkingStruct"]))
    r["battleHistory"] = CL.decode("BattleHistory", rd(e, hist_p, SZ["BattleHistory"]))
    r["gBattleResults"] = CL.decode("BattleResults", rd(e, G["gBattleResults"], SZ["BattleResults"]))
    r["gBattlerPartyIndexes"] = arr(rd(e, G["gBattlerPartyIndexes"], 8), "H", 4)
    for g in ("gPlayerParty", "gEnemyParty"):
        b = rd(e, G[g], 6 * SZ["Pokemon"])
        r[g] = [CL.decode("Pokemon", b, i * SZ["Pokemon"]) for i in range(6)]
    for g in ("gLastMoves", "gLastChosenMove", "gLastResultingMoves", "gLastLandedMoves", "gLastHitByType", "gLastPrintedMoves", "gLockedMoves", "gChosenMoveByBattler"):
        r[g] = arr(rd(e, G[g], 8), "H", 4)
    for g in ("gLastHitBy", "gTakenDmgByBattler", "gChosenActionByBattler", "gBattleMonForms"):
        r[g] = list(rd(e, G[g], 4))
    r["gTakenDmg"] = arr(rd(e, G["gTakenDmg"], 16), "i", 4)
    r["gTransformedPersonalities"] = arr(rd(e, G["gTransformedPersonalities"], 16), "I", 4)
    r["gLastUsedMove"] = e.r16(G["gLastUsedMove"])
    for g in ("gAbsentBattlerFlags", "gBattlersCount", "gBattleOutcome", "gQueuedAttackCount", "gQueuedSwitchCount", "gProcessingExtraAttacks",
              "gCurrBattleEvent", "gLastBattleEvent"):
        r[g] = e.r8(G[g])
    for g in ("gBattleTypeFlags", "gRngValue", "gHitMarker", "gBattleMainFunc"):
        r[g] = e.r32(G[g])
    b = rd(e, G["gQueuedExtraAttackData"], 5 * SZ["ExtraAttackActionStruct"])
    r["gQueuedExtraAttackData"] = [CL.decode("ExtraAttackActionStruct", b, i * SZ["ExtraAttackActionStruct"]) for i in range(5)]
    b = rd(e, G["gQueuedSwitchData"], 5 * SZ["ExtraSwitchActionStruct"])
    r["gQueuedSwitchData"] = [CL.decode("ExtraSwitchActionStruct", b, i * SZ["ExtraSwitchActionStruct"]) for i in range(5)]
    b = rd(e, G["gBattleEvents"], 16 * SZ["BattleEvent"])
    r["gBattleEvents"] = [CL.decode("BattleEvent", b, i * SZ["BattleEvent"]) for i in range(16)]
    r["gBattleCommunication"] = list(rd(e, G["gBattleCommunication"], 8))
    sb2 = e.r32(G["gSaveBlock2Ptr"])
    r["difficulty"] = e.r8(sb2 + 0xC89) >> 4      # SaveBlock2.gameDifficulty (high nibble of +0xC89, see handoff)
    r["genderB"] = [gender(e, m["species"], m["personality"]) if m["species"] else None for m in r["gBattleMons"]]
    r["genderP"] = [[gender(e, p["box.species"], p["box.personality"]) if p["box.species"] else None for p in r[g]] for g in ("gPlayerParty", "gEnemyParty")]
    return r


def party_mon(p):
    """struct Pokemon (unencrypted bitfields in ER) -> named fields."""
    if not p["box.species"]:
        return None
    return dict(species=REV_S.get(p["box.species"]), speciesNum=p["box.species"], hp=p["hp"], maxHp=p["maxHP"], level=p["level"],
                moves=[mv(p["box.move%d" % k]) for k in (1, 2, 3, 4)], pp=p["pp"], item=it(p["box.heldItem"]), abilityNum=p["box.abilityNum"],
                stats=dict(atk=p["attack"], def_=p["defense"], spe=p["speed"], spatk=p["spAttack"], spdef=p["spDefense"]),
                nature=REV_N.get(p["box.nature"]), hpType=tp(p["box.hpType"]), speedDown=p["box.speedDown"], status1=p["status"],
                personality=p["box.personality"],
                evs=dict(hp=p["box.hpEV"], atk=p["box.attackEV"], def_=p["box.defenseEV"], spe=p["box.speedEV"], spatk=p["box.spAttackEV"],
                         spdef=p["box.spDefenseEV"]))


def battle_mon(m):
    return dict(species=REV_S.get(m["species"]), speciesNum=m["species"], abilityNum=m["abilityNum"],
                stats=dict(atk=m["attack"], def_=m["defense"], spe=m["speed"], spatk=m["spAttack"], spdef=m["spDefense"]),
                moves=[mv(x) for x in m["moves"]], pp=m["pp"], hp=m["hp"], maxHp=m["maxHP"], item=it(m["item"]), statStages=m["statStages"],
                types=[TYPES[t] if t < len(TYPES) else t for t in (m["type1"], m["type2"], m["type3"])], level=m["level"],
                nature=REV_N.get(m["nature"]), hpType=tp(m["hpType"]), speedDown=m["speedDown"], abilities=[ab(x) for x in m["abilities"]],
                extraAbilities=[ab(x) for x in m["extraAbilities"]], status1=m["status1"], status2=m["status2"], personality=m["personality"])


def to_dump(r):
    """Named, TS-oriented view of the raw state. Field names follow web/src/engine/sim/state.ts where a TS field exists."""
    bs = r["gBattleStruct"]
    nb = r["gBattlersCount"]
    battlers = []
    for b in range(nb):
        side = b & 1
        pi = r["gBattlerPartyIndexes"][b]
        v = dict(r["gVolatileStructs"][b])      # copy: resolve the move/ability ids below (the raw struct is left intact)
        v["disabledMove"] = mv(v["disabledMove"])     # u16 disabledMove (battle.h:93)
        v["encoredMove"] = mv(v["encoredMove"])       # u16 encoredMove (battle.h:94)
        v["wrapAbility"] = ab(v["wrapAbility"])       # AbilityEnum wrapAbility (battle.h:95)
        rd_ = dict(r["gRoundStructs"][b])
        rd_["protectMove"] = mv(rd_["protectMove"])   # MoveEnum protectMove (battle.h:167)
        tn = dict(r["gTurnStructs"][b])
        tn["parentalBondTrigger"] = ab(tn["parentalBondTrigger"])   # AbilityEnum-ish u16 (battle.h:213)
        tn["flungItem"] = it(tn["flungItem"])                       # u16 item (battle.h:214)
        tn["redirectedAbility"] = ab(tn["redirectedAbility"])       # u16 ability (battle.h:215)
        tn["sturdyAbility"] = ab(tn["sturdyAbility"])               # AbilityEnum (battle.h:216)
        battlers.append(dict(
            id=b, partyIndex=pi, mon=dict(battle_mon(r["gBattleMons"][b]), gender=r["genderB"][b]), statuses3=r["gStatuses3"][b], statuses4=r["gStatuses4"][b],
            volatiles=v, round=rd_, turn=tn,
            lastMove=mv(r["gLastMoves"][b]), lastChosenMove=mv(r["gLastChosenMove"][b]), lastResultingMove=mv(r["gLastResultingMoves"][b]), lastLandedMove=mv(r["gLastLandedMoves"][b]),
            lastHitByType=tp(r["gLastHitByType"][b]), lastHitBy=r["gLastHitBy"][b], takenDmg=r["gTakenDmg"][b], takenDmgBy=r["gTakenDmgByBattler"][b],
            lastPrintedMove=mv(r["gLastPrintedMoves"][b]), choicedMove=mv(bs["choicedMove"][b]),
            monToSwitchIntoId=bs["monToSwitchIntoId"][b], aiMonToSwitchIntoId=bs["AI_monToSwitchIntoId"][b], sameMoveTurns=bs["sameMoveTurns"][b],
            usedHeldItem=it(bs["usedHeldItems"][pi][side]) if pi < 6 else None, ateBerry=bool(bs["ateBerry"][side] & (1 << pi)) if pi < 6 else False,
            changedItem=it(bs["changedItems"][b]), resourceFlags=r["resourceFlags"][b],
            roostTypes=[tp(x) for x in bs["roostTypes"][b]],   # u8 roostTypes[4][3]: C type constants -> bare names
            transformedPersonality=r["gTransformedPersonalities"][b]))
    ill = bs["illusion"]   # struct Illusion[4] (8 bytes each: on, set, broken, partyId, mon*) decoded as hex strings by clayout
    for b in range(nb):
        raw = bytes.fromhex(ill[b])
        battlers[b]["illusion"] = dict(on=bool(raw[0]), set=bool(raw[1]), broken=bool(raw[2]), partyId=raw[3])
    sides = []
    for s in range(2):
        party = r["gPlayerParty"] if s == 0 else r["gEnemyParty"]
        sides.append(dict(statuses=r["gSideStatuses"][s], timers=r["gSideTimers"][s], faintedCount=r["gFaintedMonCount"][s],
                          timesDamaged=[bs["timesDamaged"][p][s] for p in range(6)], ateBerry=bs["ateBerry"][s],
                          party=[dict(pm, gender=r["genderP"][s][i]) if pm else None for i, pm in enumerate(party_mon(p) for p in party)]))
    w = r["gWishFutureKnock"]
    field = dict(statuses=r["gFieldStatuses"], weather=r["gBattleWeather"], timers=r["gFieldTimers"], weatherDuration=w["weatherDuration"],
                 wishCounter=w["wishCounter"], wishPartyId=w["wishPartyId"], futureSightCounter=w["futureSightCounter"],
                 futureSightMove=[mv(x) for x in w["futureSightMove"]], futureSightPower=w["futureSightPower"],
                 futureSightAttacker=w["futureSightAttacker"])
    h = r["battleHistory"]
    hist = dict(itemEffects=h["itemEffects"], usedMoves=[[mv(x) for x in row] for row in h["usedMoves"]],
                moveHistory=[[mv(x) for x in row] for row in h["moveHistory"]], moveHistoryIndex=h["moveHistoryIndex"],
                trainerItems=[it(x) for x in h["trainerItems"]], itemsNo=h["itemsNo"])
    # gBattleStruct->mega.* species fields are raw u16 SpeciesEnum ids; MegaEvolutionState holds SPECIES_* names.
    mega_species = {"evolvedSpecies", "primalRevertedSpecies", "playerEvolvedSpecies", "playerPrimalRevertedSpecies", "playerBaseSpecies"}
    mega = {k[5:]: v for k, v in bs.items() if k.startswith("mega.")}
    for k in mega:
        if k not in mega_species:
            continue
        mega[k] = [sp(x) for x in mega[k]] if isinstance(mega[k], list) else sp(mega[k])
    qa = [dict(ability=ab(q["ability"]), move=mv(q["move"]), movePower=q["movePower"], attacker=q["attacker"], target=q["target"],
               movePos=q["movePos"], prankster=bool(q["prankster"]), falseSwipe=bool(q["falseSwipe"]))
          for q in r["gQueuedExtraAttackData"][1:1 + r["gQueuedAttackCount"]]]
    qs = [dict(ability=ab(q["ability.id"]), setAbilityState=bool(q["ability.setAbilityState"]), switchingBattler=q["switchingBattler"],
               sourceBattler=q["sourceBattler"], cause=q["cause"], script=q["script"])
          for q in r["gQueuedSwitchData"][1:1 + r["gQueuedSwitchCount"]]]
    glob = dict(
        battleOutcome=r["gBattleOutcome"], battlersCount=nb, absentBattlerFlags=r["gAbsentBattlerFlags"], field_91=bs["field_91"],
        battleTypeFlags=r["gBattleTypeFlags"], aiFlags=r["ai"]["aiFlags"], aiSwitchMon=r["ai"]["switchMon"], difficulty=r["difficulty"],
        turnCount=r["gBattleResults"]["battleTurnCounter"], statStageCheckState=bs["statStageCheckState"],
        statChangesToCheck=bs["statChangesToCheck"], lastUsedMove=mv(r["gLastUsedMove"]), lastTakenMove=[mv(x) for x in bs["lastTakenMove"]],
        lastTakenMoveFrom=[[mv(x) for x in row] for row in bs["lastTakenMoveFrom"]], chosenMovePositions=bs["chosenMovePositions"],
        moveTarget=bs["moveTarget"], wrappedMove=[mv(x) for x in bs["wrappedMove"]], lockedMoves=[mv(x) for x in r["gLockedMoves"]],
        wrappedBy=bs["wrappedBy"], queuedExtraAttacks=qa, queuedSwitches=qs, processingExtraAttacks=bool(r["gProcessingExtraAttacks"]),
        hitMarker=r["gHitMarker"], mega=mega, singleUseAbility=bs["singleuseability"], stickyWebUser=bs["stickyWebUser"],
        lastMoveFailed=bs["lastMoveFailed"],
        battleEvents=[dict(id=ev(x["id"]), data0=x["data0"], data1=x["data1"]) for x in r["gBattleEvents"] if x["id"]],
        currentBattleEvent=r["gCurrBattleEvent"], lastBattleEvent=ev(r["gLastBattleEvent"]), battleEventsDone=bs["battleEventDone"],
        rng=r["gRngValue"], mainFunc=r["gBattleMainFunc"], battleCommunication=r["gBattleCommunication"],
        aiScoreLast=r["ai"]["score"], aiMoveOrAction=bs["aiMoveOrAction"])
    return dict(battlers=battlers, sides=sides, field=field, battleHistory=hist, glob=glob)


def snapshot(e):
    return to_dump(read_raw(e))


# ---------------------------------------------------------------- per-frame polled advance
P_LO = G["gBattlersCount"]                       # 0x201c484: one blob covers the turn globals and gBattleMons
P_LEN = G["gHitMarker"] + 4 - P_LO
P_MF = G["gBattleMainFunc"]                      # 0x3002020: gBattleMainFunc .. gBattlerControllerFuncs[3]
P_MFLEN = G["gBattlerControllerFuncs"] + 16 - P_MF


def poll(e, nframes=1):
    pre = ("frames %d\n" % nframes) if nframes else ""
    out = e.cmd(pre + "rblob %x %d\nrblob %x %d\nrblob %x 12\nr32 %x" % (P_LO, P_LEN, P_MF, P_MFLEN, G["gBattleCommunication"], CB2))
    b = bytes.fromhex(out[0])
    m = bytes.fromhex(out[1])
    c = bytes.fromhex(out[2])
    cb2 = int(out[3].split(": ")[1], 16)

    def u8(a):
        return b[a - P_LO]

    def u16(a):
        return struct.unpack_from("<H", b, a - P_LO)[0]

    bm = G["gBattleMons"]
    hp = [u16(bm + i * 104 + 0x36) for i in range(4)]
    sp = [u16(bm + i * 104 + 0x14) for i in range(4)]
    return dict(
        mf=struct.unpack_from("<I", m, 0)[0], ctrl0=struct.unpack_from("<I", m, G["gBattlerControllerFuncs"] - P_MF)[0], cb2=cb2,
        ctrl=[struct.unpack_from("<I", m, G["gBattlerControllerFuncs"] - P_MF + 4 * i)[0] for i in range(4)],
        outcome=c[G["gBattleOutcome"] - G["gBattleCommunication"]], comm=list(c[:4]),
        hp=hp, species=sp, bpi=[u16(G["gBattlerPartyIndexes"] + 2 * i) for i in range(4)],
        actions=[u8(G["gActionsByTurnOrder"] + i) for i in range(4)], order=[u8(G["gBattlerByTurnOrder"] + i) for i in range(4)],
        can=u8(G["gCurrentTurnActionNumber"]), afid=u8(G["gCurrentActionFuncId"]), attacker=u8(G["gBattlerAttacker"]),
        target=u8(G["gBattlerTarget"]), move=u16(G["gCurrentMove"]), crit=u8(G["gIsCriticalHit"]), nb=u8(G["gBattlersCount"]),
        mrf=struct.unpack_from("<I", b, G["gMoveResultFlags"] - P_LO)[0],
        chosenAct=[u8(G["gChosenActionByBattler"] + i) for i in range(4)], chosenMove=[u16(G["gChosenMoveByBattler"] + 2 * i) for i in range(4)],
        stat=[list(b[bm + i * 104 + 60 - P_LO: bm + i * 104 + 68 - P_LO]) for i in range(4)],
        status1=[struct.unpack_from("<I", b, bm + i * 104 + 8 - P_LO)[0] for i in range(4)])


def polled_advance(e, maxf=6000, stop_between_turns=True, log=None):
    """Same stop conditions and key presses as harness2's `advance`, plus code 5 = between turns (gBattleMainFunc ==
    HandleBattleEvents, before the next turn's AI scoring). `log(frame_index, poll_dict)` is called once per frame, before
    that frame runs. Returns (code, frames)."""
    keys = 0
    idle = 0
    f = 0
    code = 4
    p = poll(e, 0)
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
        if stop_between_turns and p["mf"] == F_HBE:
            # The frame boundary can fall inside the main-loop iteration that set gBattleMainFunc (TryDoEventsBeforeFirstTurn
            # sets it before GetAiLogicData, whose AI_CalcDamage -> SetBattlerData blanks the player's moves/item while it runs,
            # and the game is CPU-bound there, never halting). Step the CPU to the entry of HandleBattleEvents: that iteration
            # is finished and nothing of the next turn has run.
            o = e.cmd("runto %x 50000000" % F_HBE)
            p = poll(e, 0)
            code = 5 if ("hit" in o[0] and p["mf"] == F_HBE) else 6
            break
        if log:
            log(f, p)
        idle = idle + 1 if p["mf"] == F_TURNSEL else 0
        k = 1 if ((f % 8) < 3 and (p["mf"] != F_TURNSEL or idle > 40)) else 0
        if k != keys:
            e.cmd("keys %x" % k)
            keys = k
        p = poll(e, 1)
        f += 1
    if keys:
        e.cmd("keys 0")
    return code, f


def start_to_turn1(e, fight, seed, level=None, difficulty=2, events=None):
    """start_fight, but stop at the first between-turns point (before turn 1's AI) instead of the action prompt."""
    level = LEVEL if level is None else level
    tm = ordered_team(fight)
    e.cmd("loadfile " + S + "/built_patched/boot.state")
    e.init_pick()
    e.set_pref([])
    blob = pack_team(tm, level, TRAINER_ID[fight["trainer"]], difficulty, seed)
    e.cmd("wblob %x %s" % (HARN, blob.hex()))
    if events is not None:
        write_events(e, events)
    e.cmd("w32 %x 1" % HARN)
    code, f = polled_advance(e, 8000)
    return code, f, tm


def save(e, d, out):
    """<out>.state = mGBA state at the between-turns point, <out>.json = the dump."""
    e.cmd("savefile %s.state" % out)
    json.dump(d, open(out + ".json", "w"), indent=1)


if __name__ == "__main__":
    # snap.py <fights comma-separated> [seed] [out dir]: turn-1 snapshot per fight -> <out dir>/f<fight>_t1.{state,json}
    fights = [int(x) for x in sys.argv[1].split(",")]
    seed = int(sys.argv[2]) if len(sys.argv) > 2 else 7000
    outdir = sys.argv[3] if len(sys.argv) > 3 else ER_HOME + "/diff/states"
    for fi in fights:
        e = Eng()
        code, f, tm = start_to_turn1(e, FIGHTS[fi], seed)
        d = snapshot(e)
        d["meta"] = dict(fight=fi, trainer=FIGHTS[fi]["trainer"], seed=seed, code=code, frames=f, turn=1, partyOrder=[m["species"] for m in tm])
        save(e, d, "%s/f%d_t1" % (outdir, fi))
        print(fi, FIGHTS[fi]["trainer"], "code", code, "frames", f, [b["mon"]["species"] for b in d["battlers"]], flush=True)
        e.close()
