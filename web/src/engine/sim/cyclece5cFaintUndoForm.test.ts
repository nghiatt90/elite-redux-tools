/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle ce5c: FaintClearSetData remainder 2 -- UndoFormChange on faint & resourceFlags clear
// (battle_main.c:2998, :3006; battle_util.c:8219-8233; pokemon.c:1036-1042).
import { describe, expect, it } from 'vitest'

import { calcHp, calcStat, DEFAULT_NATURE_STAT_TABLE } from '../stats'
import {
  B_SIDE_OPPONENT,
  B_SIDE_PLAYER,
  RESOURCE_FLAG_ROOST,
} from './constants'
import { buildPlayerParty } from './driver/buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { buildMoveAction, createSession, stepTurn, type BattleSession } from './driver/session'
import { undoFormChange } from './formChange'
import { gateInnates } from './innateGate'
import type { RandomSource } from './state'
import { UNDO_FORM_CHANGE_TABLE } from './undoFormChangeTable'

const data = loadSimData()

function onesRng(): RandomSource {
  return { random16: () => 1 }
}

function foeMon(species: string, ability: string, moves: string[], item = 'ITEM_NONE'): TrainerMonData {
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

function playerParty(moveIds: string[], count = 1, species = 'SPECIES_MUDKIP', item?: string) {
  const party = buildPlayerParty(
    Array.from({ length: count }, () => ({ species, level: 50, moves: moveIds, item })),
    50,
    data,
  )
  for (const slot of party) slot.abilities = { ability: null, innates: [null, null, null] }
  return party
}

function session(
  foeMons: TrainerMonData[],
  playerMoves: string[] = ['MOVE_TACKLE'],
  playerCount = 1,
  playerSpecies = 'SPECIES_MUDKIP',
  playerItem?: string,
): BattleSession {
  return createSession({
    data,
    playerParty: playerParty(playerMoves, playerCount, playerSpecies, playerItem),
    opponentTrainer: trainer(foeMons),
    rng: onesRng(),
  })
}

function setHp(s: BattleSession, battlerId: number, hp: number): void {
  const battler = s.state.battlers[battlerId]!
  battler.mon.hp = hp
  battler.mon.maxHp = Math.max(battler.mon.maxHp, hp)
  const slot = s.state.sides[battlerId & 1].party[battler.partyIndex]
  if (slot) {
    slot.hp = hp
    slot.maxHp = Math.max(slot.maxHp, hp)
  }
}

function expectedStatsFor(speciesId: string, level: number, nature: string) {
  const sp = data.dataContext.species(speciesId)!
  const t = DEFAULT_NATURE_STAT_TABLE
  return {
    rawStats: {
      atk: calcStat(sp.baseStats.atk, 31, 0, level, nature, 'atk', t),
      def: calcStat(sp.baseStats.def, 31, 0, level, nature, 'def', t),
      spatk: calcStat(sp.baseStats.spatk, 31, 0, level, nature, 'spatk', t),
      spdef: calcStat(sp.baseStats.spdef, 31, 0, level, nature, 'spdef', t),
      spe: calcStat(sp.baseStats.spe, 31, 0, level, nature, 'spe', t),
    },
    maxHp: calcHp(sp.baseStats.hp, 31, 0, level, false),
  }
}

describe('cyclece5c: FaintClearSetData UndoFormChange & resourceFlags', () => {
  it('1. foe-side faint reverts battle form party record to base species (battle_main.c:3006)', () => {
    const s = session([foeMon('SPECIES_AEGISLASH_BLADE', 'ABILITY_STANCE_CHANGE', ['MOVE_SPLASH'])], ['MOVE_SHADOW_BALL'])
    setHp(s, 1, 1)

    stepTurn(s, buildMoveAction(s.state, data, 0, 'MOVE_SHADOW_BALL'), buildMoveAction(s.state, data, 1, 'MOVE_SPLASH'))

    const partyMon = s.state.sides[B_SIDE_OPPONENT].party[0]!
    const baseData = data.dataContext.species('SPECIES_AEGISLASH')!
    const expected = expectedStatsFor('SPECIES_AEGISLASH', partyMon.level, partyMon.nature)

    expect(s.state.battlers[1]!.mon.hp).toBe(0)
    expect(partyMon.hp).toBe(0)
    expect(partyMon.speciesId).toBe('SPECIES_AEGISLASH')
    expect(partyMon.types).toEqual([
      baseData.types[0] ?? 'MYSTERY',
      baseData.types[1] ?? baseData.types[0] ?? 'MYSTERY',
      baseData.types[2] ?? 'MYSTERY',
    ])
    expect(partyMon.abilities).toEqual({
      ability: baseData.abilities[partyMon.abilityNum ?? 0] ?? baseData.abilities[0] ?? null,
      innates: gateInnates(
        [baseData.innates[0] ?? null, baseData.innates[1] ?? null, baseData.innates[2] ?? null],
        partyMon.level,
        s.state.tier,
      ),
    })
    expect(partyMon.rawStats).toEqual(expected.rawStats)
    expect(partyMon.maxHp).toBe(expected.maxHp)
  })

  it('2. player-side faint also reverts battle form party record (no side guard in battle_main.c:3006)', () => {
    const s = session(
      [foeMon('SPECIES_RHYDON', 'ABILITY_NONE', ['MOVE_EARTHQUAKE'])],
      ['MOVE_SPLASH'],
      1,
      'SPECIES_CASTFORM_SUNNY',
    )
    setHp(s, 0, 1)

    stepTurn(s, buildMoveAction(s.state, data, 0, 'MOVE_SPLASH'), buildMoveAction(s.state, data, 1, 'MOVE_EARTHQUAKE'))

    const partyMon = s.state.sides[B_SIDE_PLAYER].party[0]!
    const baseData = data.dataContext.species('SPECIES_CASTFORM')!
    expect(s.state.battlers[0]!.mon.hp).toBe(0)
    expect(partyMon.hp).toBe(0)
    expect(partyMon.speciesId).toBe('SPECIES_CASTFORM')
    expect(partyMon.types).toEqual([
      baseData.types[0] ?? 'MYSTERY',
      baseData.types[1] ?? baseData.types[0] ?? 'MYSTERY',
      baseData.types[2] ?? 'MYSTERY',
    ])
  })

  it('3. keepOnSwitch: true row ALSO reverts on faint (isSwitchingOut is false)', () => {
    const s = session([foeMon('SPECIES_MIMIKYU_BUSTED', 'ABILITY_DISGUISE', ['MOVE_SPLASH'])], ['MOVE_EARTHQUAKE'])
    setHp(s, 1, 1)

    stepTurn(s, buildMoveAction(s.state, data, 0, 'MOVE_EARTHQUAKE'), buildMoveAction(s.state, data, 1, 'MOVE_SPLASH'))

    const partyMon = s.state.sides[B_SIDE_OPPONENT].party[0]!
    expect(partyMon.hp).toBe(0)
    expect(partyMon.speciesId).toBe('SPECIES_MIMIKYU')
  })

  it('4. negative controls: surviving form keeps form, non-table species unchanged, fainted hp stays 0', () => {
    // Surviving form keeps its form
    const sSurvive = session([foeMon('SPECIES_MIMIKYU_BUSTED', 'ABILITY_DISGUISE', ['MOVE_SPLASH'])])
    setHp(sSurvive, 1, 500)
    stepTurn(
      sSurvive,
      buildMoveAction(sSurvive.state, data, 0, 'MOVE_SPLASH'),
      buildMoveAction(sSurvive.state, data, 1, 'MOVE_SPLASH'),
    )
    expect(sSurvive.state.battlers[1]!.mon.hp).toBeGreaterThan(0)
    expect(sSurvive.state.sides[B_SIDE_OPPONENT].party[0]!.speciesId).toBe('SPECIES_MIMIKYU_BUSTED')

    // Non-table species fainting changes nothing
    const sMagikarp = session([foeMon('SPECIES_MAGIKARP', 'ABILITY_NONE', ['MOVE_SPLASH'])])
    setHp(sMagikarp, 1, 1)
    stepTurn(
      sMagikarp,
      buildMoveAction(sMagikarp.state, data, 0, 'MOVE_TACKLE'),
      buildMoveAction(sMagikarp.state, data, 1, 'MOVE_SPLASH'),
    )
    expect(sMagikarp.state.sides[B_SIDE_OPPONENT].party[0]!.speciesId).toBe('SPECIES_MAGIKARP')
    expect(sMagikarp.state.sides[B_SIDE_OPPONENT].party[0]!.hp).toBe(0)

    // Fainted mon's hp stays 0
    const sFaintHp = session([foeMon('SPECIES_AEGISLASH_BLADE', 'ABILITY_STANCE_CHANGE', ['MOVE_SPLASH'])], ['MOVE_SHADOW_BALL'])
    setHp(sFaintHp, 1, 1)
    stepTurn(
      sFaintHp,
      buildMoveAction(sFaintHp.state, data, 0, 'MOVE_SHADOW_BALL'),
      buildMoveAction(sFaintHp.state, data, 1, 'MOVE_SPLASH'),
    )
    expect(sFaintHp.state.sides[B_SIDE_OPPONENT].party[0]!.hp).toBe(0)
  })

  it('5. undoFormChange with isSwitchingOut=true reverts keepOnSwitch=false and keeps keepOnSwitch=true', () => {
    const s = session([
      foeMon('SPECIES_CASTFORM_SUNNY', 'ABILITY_FORECAST', ['MOVE_SPLASH']),
      foeMon('SPECIES_MIMIKYU_BUSTED', 'ABILITY_DISGUISE', ['MOVE_SPLASH']),
    ])
    const castformHpBefore = s.state.sides[B_SIDE_OPPONENT].party[0]!.hp

    undoFormChange(s.state, B_SIDE_OPPONENT, 0, true, data.dataContext)
    undoFormChange(s.state, B_SIDE_OPPONENT, 1, true, data.dataContext)

    expect(s.state.sides[B_SIDE_OPPONENT].party[0]!.speciesId).toBe('SPECIES_CASTFORM')
    expect(s.state.sides[B_SIDE_OPPONENT].party[0]!.hp).toBe(castformHpBefore)
    expect(s.state.sides[B_SIDE_OPPONENT].party[1]!.speciesId).toBe('SPECIES_MIMIKYU_BUSTED')
  })

  it('6. resourceFlags cleared on faint for both sides, preserved when surviving (battle_main.c:2998)', () => {
    const NON_ROOST_FLAG = 0x4
    // Foe faints -> resourceFlags === 0
    const sFoeFaint = session([foeMon('SPECIES_MAGIKARP', 'ABILITY_NONE', ['MOVE_SPLASH'])])
    setHp(sFoeFaint, 1, 1)
    sFoeFaint.state.battlers[1]!.resourceFlags = RESOURCE_FLAG_ROOST | NON_ROOST_FLAG
    stepTurn(
      sFoeFaint,
      buildMoveAction(sFoeFaint.state, data, 0, 'MOVE_TACKLE'),
      buildMoveAction(sFoeFaint.state, data, 1, 'MOVE_SPLASH'),
    )
    expect(sFoeFaint.state.battlers[1]!.mon.hp).toBe(0)
    expect(sFoeFaint.state.battlers[1]!.resourceFlags).toBe(0)

    // Foe survives -> ENDTURN_ROOST clears RESOURCE_FLAG_ROOST, but non-Roost resourceFlags stays intact
    const sFoeSurvive = session([foeMon('SPECIES_RHYDON', 'ABILITY_NONE', ['MOVE_SPLASH'])])
    setHp(sFoeSurvive, 1, 500)
    sFoeSurvive.state.battlers[1]!.resourceFlags = RESOURCE_FLAG_ROOST | NON_ROOST_FLAG
    stepTurn(
      sFoeSurvive,
      buildMoveAction(sFoeSurvive.state, data, 0, 'MOVE_SPLASH'),
      buildMoveAction(sFoeSurvive.state, data, 1, 'MOVE_SPLASH'),
    )
    expect(sFoeSurvive.state.battlers[1]!.mon.hp).toBeGreaterThan(0)
    expect(sFoeSurvive.state.battlers[1]!.resourceFlags).toBe(NON_ROOST_FLAG)

    // Player faints -> resourceFlags === 0
    const sPlayerFaint = session([foeMon('SPECIES_RHYDON', 'ABILITY_NONE', ['MOVE_EARTHQUAKE'])])
    setHp(sPlayerFaint, 0, 1)
    sPlayerFaint.state.battlers[0]!.resourceFlags = RESOURCE_FLAG_ROOST | NON_ROOST_FLAG
    stepTurn(
      sPlayerFaint,
      buildMoveAction(sPlayerFaint.state, data, 0, 'MOVE_SPLASH'),
      buildMoveAction(sPlayerFaint.state, data, 1, 'MOVE_EARTHQUAKE'),
    )
    expect(sPlayerFaint.state.battlers[0]!.mon.hp).toBe(0)
    expect(sPlayerFaint.state.battlers[0]!.resourceFlags).toBe(0)
  })

  it('7. UNDO_FORM_CHANGE_TABLE has 34 rows and every target species exists in dataContext', () => {
    expect(UNDO_FORM_CHANGE_TABLE).toHaveLength(34)
    for (const [fromSpecies, toSpecies] of UNDO_FORM_CHANGE_TABLE) {
      expect(data.dataContext.species(fromSpecies), `${fromSpecies} missing`).toBeDefined()
      expect(data.dataContext.species(toSpecies), `${toSpecies} missing`).toBeDefined()
    }
  })
})
