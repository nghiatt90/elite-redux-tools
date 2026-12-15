/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */

// Unit tests for the C-bridge party-order matcher. A C party shorter than
// PARTY_SIZE arrives with trailing empty slots (snap.py's party_mon returns
// None for species 0), e.g. a 2-mon trainer is [mon, mon, null, null, null,
// null]. computeSidePartyOrder must ignore those empties while still rejecting
// a real C mon that has no TS match.

import { describe, expect, it } from 'vitest'
import type { SideState } from '../../../web/src/engine/sim/state'
import { computeSidePartyOrder } from './bridge.ts'

/** TS side whose party mons carry `speciesId`, as speciesIdOfPartyMon reads it. */
function tsSide(species: string[]): SideState {
  return { party: species.map((speciesId) => ({ speciesId })) } as unknown as SideState
}

/** C side as snap.py writes it: `{ species: 'SPECIES_X' }` or `null`. */
function cSide(species: Array<string | null>): { party: Array<{ species: string } | null> } {
  return { party: species.map((s) => (s === null ? null : { species: s })) }
}

const NULLS = [null, null, null]

describe('computeSidePartyOrder: empty C party slots', () => {
  it('ignores trailing nulls for a 2-mon party in the same order', () => {
    const order = computeSidePartyOrder(
      tsSide(['SPECIES_GLOOM', 'SPECIES_LOKIX']),
      cSide(['SPECIES_GLOOM', 'SPECIES_LOKIX', ...NULLS]),
      1,
    )
    expect(order.newToOld).toEqual([0, 1])
  })

  it('ignores trailing nulls for a 2-mon party with the C order swapped', () => {
    const order = computeSidePartyOrder(
      tsSide(['SPECIES_GLOOM', 'SPECIES_LOKIX']),
      cSide(['SPECIES_LOKIX', 'SPECIES_GLOOM', ...NULLS]),
      1,
    )
    expect(order.newToOld).toEqual([1, 0])
  })

  it('ignores trailing nulls for a shuffled 3-mon party', () => {
    const order = computeSidePartyOrder(
      tsSide(['SPECIES_GLOOM', 'SPECIES_LOKIX', 'SPECIES_PIKACHU']),
      cSide(['SPECIES_PIKACHU', 'SPECIES_GLOOM', 'SPECIES_LOKIX', ...NULLS]),
      1,
    )
    expect(order.newToOld).toEqual([2, 0, 1])
  })

  it('still throws when a non-empty C mon has no TS match', () => {
    expect(() =>
      computeSidePartyOrder(
        tsSide(['SPECIES_GLOOM', 'SPECIES_LOKIX']),
        cSide(['SPECIES_GLOOM', 'SPECIES_PIKACHU', ...NULLS]),
        1,
      ),
    ).toThrow('bridge: side 1 C party[1] species SPECIES_PIKACHU has no TS party match (exact or base)')
  })

  it('keeps 6-mon parties unchanged: identity and one swap', () => {
    const six = [
      'SPECIES_GLOOM',
      'SPECIES_LOKIX',
      'SPECIES_PIKACHU',
      'SPECIES_ROTOM',
      'SPECIES_CHARIZARD',
      'SPECIES_PHANFERNAL',
    ]
    const identity = computeSidePartyOrder(tsSide(six), cSide(six), 1)
    expect(identity.newToOld).toEqual([0, 1, 2, 3, 4, 5])

    const swapped = computeSidePartyOrder(tsSide(six), cSide([six[0], six[2], six[1], ...six.slice(3)]), 1)
    expect(swapped.newToOld).toEqual([0, 2, 1, 3, 4, 5])
  })

  it('treats a non-string species C slot as empty at the tail', () => {
    const state = tsSide(['SPECIES_GLOOM', 'SPECIES_LOKIX'])
    const c = {
      party: [
        { species: 'SPECIES_GLOOM' },
        { species: 'SPECIES_LOKIX' },
        { species: 0 },
        null,
        null,
        null,
      ],
    }
    expect(computeSidePartyOrder(state, c, 1).newToOld).toEqual([0, 1])
  })

  it('appends TS mons the C party does not name after the C ones', () => {
    const order = computeSidePartyOrder(
      tsSide(['SPECIES_GLOOM', 'SPECIES_LOKIX', 'SPECIES_PIKACHU']),
      cSide(['SPECIES_GLOOM', 'SPECIES_LOKIX', ...NULLS]),
      1,
    )
    expect(order.newToOld).toEqual([0, 1, 2])
  })
})
