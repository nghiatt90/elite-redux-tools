/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'

import type { PlayerMonSpec } from './driver/buildParty'
import { loadSimData } from './driver/loadSimData'
import { scoreFoesForSpec } from './driver/setBuilder'
import { EV_TEMPLATES } from './driver/solver'
import { scoreFoeTableForEntryField } from './driver/trialSolve'

const data = loadSimData()

// Steven's foe lead (Mewtwo) sets Psychic Terrain on battle start, so a Psychic
// move deals more when the table keeps the battle-start pass.
const SPEC: PlayerMonSpec = {
  species: 'SPECIES_KINGDRA_MEGA',
  ability: 'ABILITY_SWIFT_SWIM',
  nature: 'NATURE_MODEST',
  evs: EV_TEMPLATES.spaSpe,
  item: 'ITEM_LIFE_ORB',
  moves: ['MOVE_PSYCHIC', null, null, null],
}

describe('tfg: foe-table entry field', () => {
  it('scores only the foe lead under the battle-start field', () => {
    const defaultFoes = scoreFoesForSpec(data, 'TRAINER_STEVEN', SPEC)
    const skipFoes = scoreFoesForSpec(data, 'TRAINER_STEVEN', SPEC, {
      skipBattleStartPass: true,
    })
    const table = scoreFoeTableForEntryField(data, 'TRAINER_STEVEN', SPEC)

    expect(table.length).toBe(defaultFoes.length)

    // Foe 0 is the lead that really starts under Psychic Terrain, so its entry
    // is exactly the default call's.
    expect(table[0]).toEqual(defaultFoes[0])

    // Foes 1+ switch in after the field is gone, so their entries are exactly
    // the skip call's.
    for (let j = 1; j < table.length; j++) expect(table[j]).toEqual(skipFoes[j])

    // Negative: the field changes a later foe, so the merged table cannot be
    // the default table throughout, and foe 0 cannot be the skip entry.
    const foe1Default = defaultFoes[1]!.moves['MOVE_PSYCHIC']!.minPct
    const foe1Skip = skipFoes[1]!.moves['MOVE_PSYCHIC']!.minPct
    expect(foe1Skip).toBeLessThan(foe1Default)
    expect(table[1]!.moves['MOVE_PSYCHIC']!.minPct).toBe(foe1Skip)
    expect(table[0]!.moves['MOVE_PSYCHIC']!.minPct).not.toBe(skipFoes[0]!.moves['MOVE_PSYCHIC']!.minPct)
  })
})
