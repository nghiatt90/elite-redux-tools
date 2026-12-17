/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// Cycle pl1218e: `createTeamLayer` built its `genes` object key by key and never
// copied `sacrificeFallback`, so the gene was always `undefined` inside the
// layer and could never be switched off through the layer, the GA genome or
// `CBRIDGE_GENES`. Every `TeamGenes` key must survive the layer construction.
import { describe, expect, it } from 'vitest'

import type { TeamGenes } from './driver/teamBench'
import { DEFAULT_TEAM_GENES } from './driver/teamGenes'
import { createTeamLayer } from './driver/teamFactory'
import type { RoleName } from './driver/rolePolicy'

const ROLES: RoleName[] = ['attacker', 'attacker']

/** One non-default value per `TeamGenes` key. A key missing from this table
 * fails the completeness test below, so a future gene added to `TeamGenes`
 * without a non-default row is caught here rather than silently untested. */
const NON_DEFAULT: Partial<TeamGenes> = {
  purposeOrder: [...DEFAULT_TEAM_GENES.purposeOrder].reverse(),
  purposeFlags: { ...DEFAULT_TEAM_GENES.purposeFlags, sacrifice: false },
  switchInSafety: 35,
  otherMoveKoRisk: 0.3,
  sacrificePriority: [5, 4, 3, 2, 1, 0],
  sacrificeFallback: false,
  entryAbilitySkipsPreserve: false,
}

describe('cycle pl1218e - createTeamLayer keeps every TeamGenes key', () => {
  it('has a non-default value for every key of DEFAULT_TEAM_GENES', () => {
    expect(Object.keys(DEFAULT_TEAM_GENES).sort()).toEqual(Object.keys(NON_DEFAULT).sort())
  })

  it.each(Object.keys(DEFAULT_TEAM_GENES) as (keyof TeamGenes)[])(
    'keeps a non-default %s through the layer',
    (key) => {
      const value = NON_DEFAULT[key]
      expect(value).toBeDefined()
      const layer = createTeamLayer({ roles: ROLES, genes: { [key]: value } })
      expect(layer.genes[key]).toEqual(value)
    },
  )

  it('defaults every gene to DEFAULT_TEAM_GENES when no genes are passed', () => {
    const layer = createTeamLayer({ roles: ROLES })
    expect(layer.genes).toEqual(DEFAULT_TEAM_GENES)
  })

  it('defaults sacrificeFallback to true when genes omit it', () => {
    const layer = createTeamLayer({ roles: ROLES, genes: { switchInSafety: 35 } })
    expect(layer.genes.sacrificeFallback).toBe(DEFAULT_TEAM_GENES.sacrificeFallback)
  })
})
