/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'

import { buildPlayerParty, type PlayerMonSpec } from './driver/buildParty'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { DEFAULT_SAFETY_PCT, readPredictions } from './driver/rolePolicy'
import { beginTurn, createSession, type BattleSession } from './driver/session'
import { acceptableSwitchIn, preserveSlotFor } from './driver/teamBench'
import { ruleEntryAbility } from './driver/teamEntry'
import { createTeamLayer } from './driver/teamFactory'
import { DEFAULT_TEAM_GENES } from './driver/teamGenes'
import { createRandomSource } from './rng'

const data = loadSimData()

const foeMon = (
  species: string,
  moves: string[],
  overrides: Partial<TrainerMonData> = {},
): TrainerMonData => ({
  species,
  item: 'ITEM_NONE',
  nature: 'NATURE_HARDY',
  ability: 'ABILITY_GUTS',
  evs: { hp: 0, atk: 0, def: 0, spatk: 0, spdef: 0, spe: 0 },
  moves,
  ironPill: false,
  hiddenPowerType: 'TYPE_NORMAL',
  ...overrides,
})

const opponent = (mons: TrainerMonData[]): TrainerData => ({
  ...data.trainersById.get('TRAINER_SAWYER_1')!,
  noSwitching: true,
  parties: { ace: mons, elite: mons, hell: mons },
})

const OUR_AZUMARILL: PlayerMonSpec = {
  species: 'SPECIES_AZUMARILL',
  level: 50,
  moves: ['MOVE_TACKLE'],
}
// Sunflora's innate ABILITY_DROUGHT sets sun on entry; bulky enough that
// Lapras's Surf stays under the 20% switch-in safety line without sun.
const OUR_SUNFLORA: PlayerMonSpec = {
  species: 'SPECIES_SUNFLORA',
  level: 50,
  nature: 'NATURE_CALM',
  evs: { hp: 252, spdef: 252 },
  moves: ['MOVE_TACKLE'],
}
const OUR_PIDGEOT: PlayerMonSpec = {
  species: 'SPECIES_PIDGEOT',
  level: 50,
  moves: ['MOVE_TACKLE'],
}

function buildSession(party: PlayerMonSpec[]): BattleSession {
  return createSession({
    data,
    playerParty: buildPlayerParty(party, 50, data),
    opponentTrainer: opponent([
      foeMon('SPECIES_WAILMER', ['MOVE_SURF'], { ability: 'ABILITY_LIQUID_VOICE' }),
    ]),
    rng: createRandomSource(1),
  })
}

describe('cycle pl1218y: entryAbility skips the preserve member', () => {
  it('skips the preserve Sunflora by default; the gene off restores the switch', () => {
    const s = buildSession([OUR_AZUMARILL, OUR_SUNFLORA])
    beginTurn(s)
    expect(preserveSlotFor(s, DEFAULT_TEAM_GENES)).toBe(1)

    const view = readPredictions(s, DEFAULT_SAFETY_PCT)
    expect(view.predictedMoveId).toBe('MOVE_SURF')
    const scored = acceptableSwitchIn(s, 1, ['MOVE_SURF'], DEFAULT_TEAM_GENES)
    expect(scored).not.toBeNull()
    expect(scored!.incomingFraction).toBeLessThanOrEqual(DEFAULT_TEAM_GENES.switchInSafety / 100)

    // Today's behaviour: with the gene off, Drought makes Sunflora the pick.
    const geneOff = ruleEntryAbility(s, view, {
      ...DEFAULT_TEAM_GENES,
      entryAbilitySkipsPreserve: false,
    })
    expect(geneOff).not.toBeNull()
    expect(geneOff!.switchTo).toBe(1)

    // Default genes: slot 1 is the preserve member, so it is skipped.
    expect(ruleEntryAbility(s, view, DEFAULT_TEAM_GENES)).toBeNull()
  })

  it('a non-preserve weather setter is still considered', () => {
    const s = buildSession([OUR_AZUMARILL, OUR_SUNFLORA, OUR_PIDGEOT])
    beginTurn(s)
    expect(preserveSlotFor(s, DEFAULT_TEAM_GENES)).toBe(2)

    const view = readPredictions(s, DEFAULT_SAFETY_PCT)
    expect(view.predictedMoveId).toBe('MOVE_SURF')
    const choice = ruleEntryAbility(s, view, DEFAULT_TEAM_GENES)
    expect(choice).not.toBeNull()
    expect(choice!.switchTo).toBe(1)
  })

  it('the factory threads the gene and defaults it to true', () => {
    const off = createTeamLayer({
      roles: ['attacker', 'attacker'],
      genes: { entryAbilitySkipsPreserve: false },
    })
    expect(off.genes.entryAbilitySkipsPreserve).toBe(false)
    const on = createTeamLayer({ roles: ['attacker', 'attacker'] })
    expect(on.genes.entryAbilitySkipsPreserve).toBe(true)
  })
})
