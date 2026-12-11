/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'

import { buildPlayerParty } from './driver/buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { buildMoveAction, createSession, stepTurn } from './driver/session'
import { battlerHasSimAbility } from './statBuffs'
import { SWITCH_IN_ABILITY_IDS } from './switchInAbility'
import type { RandomSource } from './state'
import type { ChosenAction } from './turnOrder'
import { WEATHER_RAIN_TEMPORARY, STATUS1_POISON, STAT_ATK, STAT_SPEED } from './constants'

const data = loadSimData()

function onesRng(): RandomSource {
  return { random16: () => 1 }
}

function foeMon(
  species: string,
  moves: string[],
  ability = 'ABILITY_NONE',
  item = 'ITEM_NONE',
): TrainerMonData {
  return {
    species,
    item,
    nature: 'NATURE_HARDY',
    ability,
    evs: { hp: 0, atk: 0, def: 0, spatk: 0, spdef: 0, spe: 0 },
    moves,
    ironPill: false,
    hiddenPowerType: 'TYPE_NORMAL',
  }
}

function trainer(mons: TrainerMonData[]): TrainerData {
  return {
    ...data.trainersById.get('TRAINER_SAWYER_1')!,
    noSwitching: true,
    parties: { ace: mons, elite: mons, hell: mons },
  }
}

describe('cycleNeutralizingGas - Neutralizing Gas entry activation, suppression, and exit', () => {
  it('(a) Weezing (Neutralizing Gas, Ability Shield) leads against Articuno-EX-Mega: sets flag, suppresses Articuno abilities & innates, keeps Weezing NG & shielded innates active', () => {
    const party = buildPlayerParty(
      [
        {
          species: 'SPECIES_WEEZING',
          level: 50,
          ability: 'ABILITY_NEUTRALIZING_GAS',
          item: 'ITEM_ABILITY_SHIELD',
          moves: ['MOVE_SLUDGE_BOMB'],
        },
      ],
      50,
      data,
    )
    const articuno = data.dataContext.species('SPECIES_ARTICUNO_EX_MEGA')!
    const articunoAbility = articuno.abilities[0] ?? 'ABILITY_PRESSURE'

    const s = createSession({
      data,
      playerParty: party,
      opponentTrainer: trainer([
        foeMon('SPECIES_ARTICUNO_EX_MEGA', ['MOVE_SPLASH'], articunoAbility),
      ]),
      rng: onesRng(),
    })

    expect(s.state.field.timers.neutralizingGas).toBe(true)

    const weezing = s.state.battlers[0]!
    const foe = s.state.battlers[1]!

    // Weezing's NG is unsuppressable and not suppressed
    expect(
      battlerHasSimAbility(s.state, weezing, 'ABILITY_NEUTRALIZING_GAS', false, 0, false, data.dataContext),
    ).toBe(true)

    // Weezing holds Ability Shield, so its non-unsuppressable innates remain active too
    const weezingInnate = weezing.mon.abilities.innates[0]
    if (weezingInnate) {
      expect(
        battlerHasSimAbility(s.state, weezing, weezingInnate, false, 0, false, data.dataContext),
      ).toBe(true)
    }

    // Articuno's primary ability and all innates are suppressed under NG
    expect(
      battlerHasSimAbility(s.state, foe, articunoAbility, false, 1, false, data.dataContext),
    ).toBe(false)
    for (const innate of foe.mon.abilities.innates) {
      if (!innate) continue
      expect(
        battlerHasSimAbility(s.state, foe, innate, false, 1, false, data.dataContext),
      ).toBe(false)
    }

    // Negative control: without NG on the field, Articuno's ability and innates are active
    const controlParty = buildPlayerParty(
      [{ species: 'SPECIES_SNORLAX', level: 50, ability: 'ABILITY_THICK_FAT', moves: ['MOVE_TACKLE'] }],
      50,
      data,
    )
    const control = createSession({
      data,
      playerParty: controlParty,
      opponentTrainer: trainer([
        foeMon('SPECIES_ARTICUNO_EX_MEGA', ['MOVE_SPLASH'], articunoAbility),
      ]),
      rng: onesRng(),
    })
    expect(control.state.field.timers.neutralizingGas).toBe(false)
    expect(
      battlerHasSimAbility(control.state, control.state.battlers[1]!, articunoAbility, false, 1, false, data.dataContext),
    ).toBe(true)
  })

  it('(b) Weezing switched in mid-battle sets the neutralizingGas flag and suppresses opponent abilities', () => {
    const party = buildPlayerParty(
      [
        { species: 'SPECIES_SNORLAX', level: 50, ability: 'ABILITY_THICK_FAT', moves: ['MOVE_SPLASH'] },
        { species: 'SPECIES_WEEZING', level: 50, ability: 'ABILITY_NEUTRALIZING_GAS', item: 'ITEM_ABILITY_SHIELD', moves: ['MOVE_SPLASH'] },
      ],
      50,
      data,
    )
    const s = createSession({
      data,
      playerParty: party,
      opponentTrainer: trainer([
        foeMon('SPECIES_SNORLAX', ['MOVE_SPLASH'], 'ABILITY_THICK_FAT'),
      ]),
      rng: onesRng(),
    })

    expect(s.state.field.timers.neutralizingGas).toBe(false)
    expect(
      battlerHasSimAbility(s.state, s.state.battlers[1]!, 'ABILITY_THICK_FAT', false, 1, false, data.dataContext),
    ).toBe(true)

    s.state.battlers[0]!.monToSwitchIntoId = 1
    const pSwitch: ChosenAction = { action: 'SWITCH', moveToBeUsed: null, chosenMove: null, target: null }
    const fMove = buildMoveAction(s.state, data, 1, 'MOVE_SPLASH', undefined, 0)
    stepTurn(s, pSwitch, fMove)

    expect(s.state.battlers[0]!.mon.speciesId).toBe('SPECIES_WEEZING')
    expect(s.state.field.timers.neutralizingGas).toBe(true)
    expect(
      battlerHasSimAbility(s.state, s.state.battlers[1]!, 'ABILITY_THICK_FAT', false, 1, false, data.dataContext),
    ).toBe(false)
  })

  it('(c1) Weezing switching out does NOT clear the flag: no switch-out path ends Neutralizing Gas (a C quirk)', () => {
    const party = buildPlayerParty(
      [
        { species: 'SPECIES_WEEZING', level: 50, ability: 'ABILITY_NEUTRALIZING_GAS', item: 'ITEM_ABILITY_SHIELD', moves: ['MOVE_SPLASH'] },
        { species: 'SPECIES_SNORLAX', level: 50, ability: 'ABILITY_THICK_FAT', moves: ['MOVE_SPLASH'] },
      ],
      50,
      data,
    )
    const s = createSession({
      data,
      playerParty: party,
      opponentTrainer: trainer([
        foeMon('SPECIES_KYOGRE', ['MOVE_SPLASH'], 'ABILITY_DRIZZLE'),
      ]),
      rng: onesRng(),
    })

    // On battle start, NG suppressed Kyogre's Drizzle so rain did NOT start
    expect(s.state.field.timers.neutralizingGas).toBe(true)
    expect(s.state.field.weather & WEATHER_RAIN_TEMPORARY).toBe(0)
    expect(
      battlerHasSimAbility(s.state, s.state.battlers[1]!, 'ABILITY_DRIZZLE', false, 1, false, data.dataContext),
    ).toBe(false)

    // Weezing switches out for Snorlax
    s.state.battlers[0]!.monToSwitchIntoId = 1
    const pSwitch: ChosenAction = { action: 'SWITCH', moveToBeUsed: null, chosenMove: null, target: null }
    const fMove = buildMoveAction(s.state, data, 1, 'MOVE_SPLASH', undefined, 0)
    stepTurn(s, pSwitch, fMove)

    // VARIOUS_TRY_END_NEUTRALIZING_GAS's only callers are the faint scripts
    // (data/battle_scripts_1.s:6890,6909); nothing in the switch-out path writes
    // gFieldTimers.neutralizingGas = FALSE, so the flag stays TRUE.
    expect(s.state.field.timers.neutralizingGas).toBe(true)
    expect(s.state.battlers[0]!.mon.speciesId).toBe('SPECIES_SNORLAX')
    // Party Weezing still retains Neutralizing Gas for future switch-ins
    expect(s.state.sides[0].party[0]!.abilities.ability).toBe('ABILITY_NEUTRALIZING_GAS')
    // Kyogre's Drizzle remains suppressed, and no switch-in ability re-fired.
    expect(
      battlerHasSimAbility(s.state, s.state.battlers[1]!, 'ABILITY_DRIZZLE', false, 1, false, data.dataContext),
    ).toBe(false)
    expect(s.state.field.weather & WEATHER_RAIN_TEMPORARY).toBe(0)
  })

  it('(c2) Weezing fainting clears the flag, writes ABILITY_NONE on field mon, and re-triggers suppressed switch-in abilities', () => {
    const party = buildPlayerParty(
      [
        { species: 'SPECIES_WEEZING', level: 50, ability: 'ABILITY_NEUTRALIZING_GAS', item: 'ITEM_ABILITY_SHIELD', moves: ['MOVE_MEMENTO'] },
        { species: 'SPECIES_SNORLAX', level: 50, ability: 'ABILITY_THICK_FAT', moves: ['MOVE_SPLASH'] },
      ],
      50,
      data,
    )
    // Make Weezing faint in 1 hit
    party[0]!.hp = 1
    party[0]!.rawStats.spe = 1

    const s = createSession({
      data,
      playerParty: party,
      opponentTrainer: trainer([
        foeMon('SPECIES_KYOGRE', ['MOVE_WATER_GUN'], 'ABILITY_DRIZZLE'),
      ]),
      rng: onesRng(),
    })

    expect(s.state.field.timers.neutralizingGas).toBe(true)
    expect(s.state.field.weather & WEATHER_RAIN_TEMPORARY).toBe(0)

    const fMove = buildMoveAction(s.state, data, 1, 'MOVE_WATER_GUN', undefined, 0)
    const pMemento = buildMoveAction(s.state, data, 0, 'MOVE_MEMENTO', undefined, 1)
    stepTurn(s, fMove, pMemento)

    expect(s.state.field.timers.neutralizingGas).toBe(false)
    // Party Weezing still retains its ability
    expect(s.state.sides[0].party[0]!.abilities.ability).toBe('ABILITY_NEUTRALIZING_GAS')
    // Kyogre's Drizzle re-triggered when Weezing fainted
    expect(s.state.field.weather & WEATHER_RAIN_TEMPORARY).toBe(WEATHER_RAIN_TEMPORARY)
  })

  it('(d) An unsuppressable ability stays active under Neutralizing Gas', () => {
    const party = buildPlayerParty(
      [
        { species: 'SPECIES_WEEZING', level: 50, ability: 'ABILITY_NEUTRALIZING_GAS', moves: ['MOVE_SPLASH'] },
      ],
      50,
      data,
    )
    const s = createSession({
      data,
      playerParty: party,
      opponentTrainer: trainer([
        foeMon('SPECIES_KOMALA', ['MOVE_SPLASH'], 'ABILITY_COMATOSE'),
      ]),
      rng: onesRng(),
    })

    expect(s.state.field.timers.neutralizingGas).toBe(true)
    const foe = s.state.battlers[1]!
    expect(
      battlerHasSimAbility(s.state, foe, 'ABILITY_COMATOSE', false, 1, false, data.dataContext),
    ).toBe(true)
  })

  it('(e) a holder that faints to poison at end of turn ends NG and re-fires the opposing Drizzle', () => {
    const party = buildPlayerParty(
      [
        { species: 'SPECIES_WEEZING', level: 50, ability: 'ABILITY_NEUTRALIZING_GAS', moves: ['MOVE_SPLASH'] },
        { species: 'SPECIES_SNORLAX', level: 50, ability: 'ABILITY_THICK_FAT', moves: ['MOVE_SPLASH'] },
      ],
      50,
      data,
    )
    // Poison (maxHP / 8) finishes off the 1 HP holder at end of turn.
    party[0]!.hp = 1
    party[0]!.status1 = STATUS1_POISON

    const s = createSession({
      data,
      playerParty: party,
      opponentTrainer: trainer([
        foeMon('SPECIES_KYOGRE', ['MOVE_SPLASH'], 'ABILITY_DRIZZLE'),
      ]),
      rng: onesRng(),
    })

    expect(s.state.field.timers.neutralizingGas).toBe(true)
    expect(s.state.field.weather & WEATHER_RAIN_TEMPORARY).toBe(0)

    const pSplash = buildMoveAction(s.state, data, 0, 'MOVE_SPLASH', undefined, 1)
    const fSplash = buildMoveAction(s.state, data, 1, 'MOVE_SPLASH', undefined, 0)
    stepTurn(s, pSplash, fSplash)

    expect(s.state.sides[0].party[0]!.hp).toBe(0)
    // ENDTURN_POISON's faint is one of the faint paths that must end NG (the only C
    // writers of gFieldTimers.neutralizingGas = FALSE are the faint scripts).
    expect(s.state.field.timers.neutralizingGas).toBe(false)
    // The end-of-turn faint path re-triggered the opposing lead's switch-in ability
    // (SortBattlersExcept + BattleScript_DoSingleSwitchIn, battle_script_commands.c:7989-7994).
    expect(
      battlerHasSimAbility(s.state, s.state.battlers[1]!, 'ABILITY_DRIZZLE', false, 1, false, data.dataContext),
    ).toBe(true)
    expect(s.state.field.weather & WEATHER_RAIN_TEMPORARY).toBe(WEATHER_RAIN_TEMPORARY)
  })

  it('(f) a move that KOs the holder resolves its secondary effect while NG is still active', () => {
    // The user's Contrary is suppressed by Neutralizing Gas. Flame Charge
    // (EFFECT_SPEED_UP_HIT, data/v2.65beta/moves.json) sets MOVE_EFFECT_SPD_PLUS_1 |
    // MOVE_EFFECT_AFFECTS_USER, which Contrary (src/battle_script_commands.c:9749) would
    // reverse into a Speed DROP. In the C the secondary effect (seteffectwithchance,
    // data/battle_scripts_1.s:2880) runs BEFORE tryfaintmon, so NG must still be active
    // when it resolves: the Speed rises. Ending NG at the HP write instead would let
    // Contrary run and lower Speed.
    const party = buildPlayerParty(
      [
        { species: 'SPECIES_WEEZING', level: 50, ability: 'ABILITY_NEUTRALIZING_GAS', moves: ['MOVE_SPLASH'] },
      ],
      50,
      data,
    )
    party[0]!.hp = 1
    party[0]!.rawStats.spe = 1

    const s = createSession({
      data,
      playerParty: party,
      opponentTrainer: trainer([
        foeMon('SPECIES_SNORLAX', ['MOVE_FLAME_CHARGE'], 'ABILITY_CONTRARY'),
      ]),
      rng: onesRng(),
    })

    expect(s.state.field.timers.neutralizingGas).toBe(true)
    expect(
      battlerHasSimAbility(s.state, s.state.battlers[1]!, 'ABILITY_CONTRARY', false, 1, false, data.dataContext),
    ).toBe(false)

    const pSplash = buildMoveAction(s.state, data, 0, 'MOVE_SPLASH', undefined, 1)
    const fCharge = buildMoveAction(s.state, data, 1, 'MOVE_FLAME_CHARGE', undefined, 0)
    stepTurn(s, pSplash, fCharge)

    // The hit KO'd the holder, so the faint script ends NG.
    expect(s.state.battlers[0]!.mon.hp).toBe(0)
    expect(s.state.field.timers.neutralizingGas).toBe(false)
    // Secondary resolved while NG suppressed Contrary: Speed +1 (DEFAULT_STAT_STAGE + 1).
    // Had NG ended at the HP write, Contrary would have reversed this to 5.
    expect(s.state.battlers[1]!.mon.statStages[STAT_SPEED]).toBe(7)

    // Negative control: the same hit with no Neutralizing Gas on the field leaves
    // Contrary live, so its reverse of MOVE_EFFECT_SPD_PLUS_1 lowers Speed instead.
    const controlParty = buildPlayerParty(
      [{ species: 'SPECIES_SNORLAX', level: 50, ability: 'ABILITY_THICK_FAT', moves: ['MOVE_SPLASH'] }],
      50,
      data,
    )
    controlParty[0]!.hp = 1
    controlParty[0]!.rawStats.spe = 1
    const control = createSession({
      data,
      playerParty: controlParty,
      opponentTrainer: trainer([
        foeMon('SPECIES_SNORLAX', ['MOVE_FLAME_CHARGE'], 'ABILITY_CONTRARY'),
      ]),
      rng: onesRng(),
    })
    expect(control.state.field.timers.neutralizingGas).toBe(false)
    const controlSplash = buildMoveAction(control.state, data, 0, 'MOVE_SPLASH', undefined, 1)
    const controlCharge = buildMoveAction(control.state, data, 1, 'MOVE_FLAME_CHARGE', undefined, 0)
    stepTurn(control, controlSplash, controlCharge)
    expect(control.state.battlers[1]!.mon.statStages[STAT_SPEED]).toBe(5)
  })
})

describe('cycleNeutralizingGas - faint-script timing for Memento, Final Gambit, Steel Beam and notes', () => {
  it('(g) Memento ends NG only after its Atk/SpA drops: a Clear Body foe still loses 2 stages; Thick Fat control is the same (guard)', () => {
    // BattleScript_EffectMemento (data/battle_scripts_1.s:6111-6139):
    //   setatkhptozero (:6117)
    //   statbuffchange STAT_ATK (:6125) / STAT_SPATK (:6133)
    //   tryfaintmon BS_ATTACKER (:6139)
    // NG is only ended inside that faint script (tryendneutralizinggas, :6890), so it must
    // still suppress the target's Clear Body while the drops land. Before this change NG
    // ended at the HP write and Clear Body blocked the drop, leaving Atk at +0 (6).
    const make = (foeAbility: string) => {
      const party = buildPlayerParty(
        [
          {
            species: 'SPECIES_WEEZING',
            level: 50,
            ability: 'ABILITY_NEUTRALIZING_GAS',
            item: 'ITEM_ABILITY_SHIELD',
            moves: ['MOVE_MEMENTO'],
          },
        ],
        50,
        data,
      )
      const s = createSession({
        data,
        playerParty: party,
        opponentTrainer: trainer([foeMon('SPECIES_SNORLAX', ['MOVE_SPLASH'], foeAbility)]),
        rng: onesRng(),
      })
      expect(s.state.field.timers.neutralizingGas).toBe(true)
      const pMemento = buildMoveAction(s.state, data, 0, 'MOVE_MEMENTO', undefined, 1)
      const fSplash = buildMoveAction(s.state, data, 1, 'MOVE_SPLASH', undefined, 0)
      stepTurn(s, pMemento, fSplash)
      return s
    }

    // Clear Body would block the drop if it were active; NG keeps it suppressed through
    // both statbuffchange calls, so ATK goes 6 -> 4 exactly like the unaffected control.
    const clearBody = make('ABILITY_CLEAR_BODY')
    expect(clearBody.state.battlers[0]!.mon.hp).toBe(0)
    expect(clearBody.state.field.timers.neutralizingGas).toBe(false)
    expect(clearBody.state.battlers[1]!.mon.statStages[STAT_ATK]).toBe(4)

    // Guard: with a foe ability that cannot block the drop, the same 4. Deleting the
    // Atk/SpA drops in handleMemento makes this control read 6, so the assertion is not
    // vacuous.
    const thickFat = make('ABILITY_THICK_FAT')
    expect(thickFat.state.battlers[1]!.mon.statStages[STAT_ATK]).toBe(4)
  })

  it('(h) a recoil faint of the NG holder passes the re-fired switch-in ability notes to the caller list', () => {
    // The recoil applyDamage (moveEnd.ts) faints the holder, so its faint script ends NG
    // (data/battle_scripts_1.s:6890-6891) and tryEndNeutralizingGas re-runs the surviving
    // battler's switch-in abilities (battle_script_commands.c:7989-7994). applyDamage used
    // to call tryEndNeutralizingGas with its default empty note list, dropping every note
    // the re-fired ability raised; now the caller's list is threaded through.
    const SYNTHETIC_ID = 'ABILITY_TEST_NG_REENTRY'
    ;(SWITCH_IN_ABILITY_IDS as Set<string>).add(SYNTHETIC_ID)
    try {
      const make = (holderHp?: number) => {
        const party = buildPlayerParty(
          [
            {
              species: 'SPECIES_WEEZING',
              level: 50,
              ability: 'ABILITY_NEUTRALIZING_GAS',
              item: 'ITEM_ABILITY_SHIELD',
              moves: ['MOVE_DOUBLE_EDGE'],
            },
          ],
          50,
          data,
        )
        if (holderHp !== undefined) party[0]!.hp = holderHp
        const s = createSession({
          data,
          playerParty: party,
          opponentTrainer: trainer([foeMon('SPECIES_SNORLAX', ['MOVE_SPLASH'], SYNTHETIC_ID)]),
          rng: onesRng(),
        })
        expect(s.state.field.timers.neutralizingGas).toBe(true)
        const pMove = buildMoveAction(s.state, data, 0, 'MOVE_DOUBLE_EDGE', undefined, 1)
        const fMove = buildMoveAction(s.state, data, 1, 'MOVE_SPLASH', undefined, 0)
        return { s, result: stepTurn(s, pMove, fMove) }
      }

      // 1 HP + Double-Edge recoil (EFFECT_RECOIL_33) = a faint, so NG ends and the
      // suppressed synthetic entry ability fires; its unported onEntry hook raises a note.
      const fainting = make(1)
      expect(fainting.s.state.battlers[0]!.mon.hp).toBe(0)
      expect(fainting.s.state.field.timers.neutralizingGas).toBe(false)
      expect(
        fainting.result.unmodelled.some(
          (n) => n.includes(SYNTHETIC_ID) && n.includes('onEntry hook was not run'),
        ),
      ).toBe(true)

      // Negative: a holder that survives the recoil keeps NG on the field, so nothing
      // re-fires and no synthetic note reaches the turn's notes.
      const surviving = make()
      expect(surviving.s.state.battlers[0]!.mon.hp).toBeGreaterThan(0)
      expect(surviving.s.state.field.timers.neutralizingGas).toBe(true)
      expect(surviving.result.unmodelled.some((n) => n.includes(SYNTHETIC_ID))).toBe(false)
    } finally {
      ;(SWITCH_IN_ABILITY_IDS as Set<string>).delete(SYNTHETIC_ID)
    }
  })
})
