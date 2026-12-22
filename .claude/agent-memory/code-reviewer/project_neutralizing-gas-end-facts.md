---
name: neutralizing-gas-end-facts
description: Settled C facts for Neutralizing Gas end/re-trigger and the recurring "faint at HP write vs tryfaintmon" ordering defect in the TS sim (reviewed 9b1a531, 2026-12-10)
metadata:
  type: project
---

Settled C facts (eliteredux-source at pinned SHA):
- Only writer of `gFieldTimers.neutralizingGas = FALSE` is VARIOUS_TRY_END_NEUTRALIZING_GAS (battle_script_commands.c:7982-7996), called only from the faint scripts (battle_scripts_1.s:6890, 6909), BEFORE cleareffectsonfaint. Switch-out never ends it.
- NG is `.unsuppressable = TRUE` (abilities.cc:3526), so the REQUIRE(BattlerHasAbility(..., FALSE)) passes while the flag is on.
- BattleScriptCall stack order: NeutralizingGasExits runs first, then switch-ins fastest-first. VARIOUS_SWITCHIN_ABILITIES REQUIREs alive (:7088). SortBattlersExcept (battle_main.c:4349) sorts dead battlers too.
- Cmd_tryfaintmon order: onRevive scan (:3186-3197), gFaintedMonCount++ (:3233), Destiny Bond/Grudge BattleScriptCall (:3244-3263, these run BEFORE the faint script), then the faint script.
- NG activation IS wired (switchInAbility.ts activateNeutralizingGas; battle start + switchIn.ts). "create.ts:332 never sets it" is stale.

Recurring defect: TS `applyDamage` without deferFaintClear runs the whole faint script at the HP write. Wrong wherever the C puts work between datahpupdate and tryfaintmon: Memento (stat drops :6117-6139; verified Clear Body wrongly blocks the drops), Final Gambit (seteffectwithchance :1663), Steel Beam (:89), Leech Seed (:7504). Weezing and Galarian Weezing learn Memento.

Status 2026-12-11 (F8 7921eeb, reviewed): Memento, Final Gambit and Steel Beam now defer and flush (attacker before target block, turn.ts ~5604); applyDamage counts/latches before NG end and threads `unmodelled`. Still open, out of scope: Leech Seed, Destiny Bond's NG end before secondaries (turn.ts ~5449). FG/SB have no tests. The Glacia-stall Weezing has no Memento, so for the trial only the reorder and notes matter.

**Why:** an autonomous driver merged F3 with review off; these gaps survived.
**How to apply:** for any faint-ordering change, list every applyDamage caller and check the C script for commands between the HP write and tryfaintmon. See [[derived-authority-is-not-authority]].
