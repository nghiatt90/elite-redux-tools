/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { describe, expect, it } from 'vitest'
import { STATUS1_BURN } from '../constants'
import { createRandomSource } from '../rng'
import type { BattleState } from '../state'
import { buildPlayerParty, type PlayerMonSpec } from './buildParty'
import { playExpectimaxBattle } from './expectimax'
import { loadSimData } from './loadSimData'
import { defaultPlayerPolicy, runBattle } from './runBattle'
import { createSession } from './session'

const data = loadSimData()

// TRAINER_MAY_ROUTE_103_TORCHIC (elite) is the two-mon fight the other driver tests
// use: Mudkip then Goomy. Neither KOs the leads below within the two turns these
// tests run.
const WEAK_FIGHT = 'TRAINER_MAY_ROUTE_103_TORCHIC'

const GARCHOMP: PlayerMonSpec = {
  species: 'SPECIES_GARCHOMP',
  level: 50,
  nature: 'NATURE_JOLLY',
  evs: { atk: 252, spe: 252, hp: 4 },
  moves: ['MOVE_DRAGON_CLAW', 'MOVE_EARTHQUAKE', 'MOVE_POISON_JAB', 'MOVE_SWORDS_DANCE'],
}

const BLISSEY: PlayerMonSpec = {
  species: 'SPECIES_BLISSEY',
  level: 50,
  nature: 'NATURE_BOLD',
  evs: { hp: 252, def: 252, spdef: 4 },
  moves: ['MOVE_SEISMIC_TOSS', 'MOVE_SOFT_BOILED', 'MOVE_TOXIC', 'MOVE_THUNDER_WAVE'],
}

// ENDTURN_ORBS (battle_util.c:6252-6288) burns HOLD_EFFECT_FLAME_ORB's holder at the
// end of the turn with no accuracy or ability roll, so the burn is deterministic and
// the number of turns does not matter. Blissey cannot be used: its innates make
// CanBeBurned false.
const GARCHOMP_BURN_ORB: PlayerMonSpec = { ...GARCHOMP, item: 'ITEM_FLAME_ORB' }

const trainer = (id: string) => data.trainersById.get(id)!

const session = (playerParty: ReturnType<typeof buildPlayerParty>, leadIndex?: number) =>
  createSession({
    data,
    playerParty,
    opponentTrainer: trainer(WEAK_FIGHT),
    rng: createRandomSource(5),
    leadIndex,
  })

describe('cycle d31b: the default lead is the first living party mon', () => {
  it('starts battler 0 from slot 1 when slot 0 has fainted', () => {
    const party = buildPlayerParty([GARCHOMP, BLISSEY], 50, data)
    party[0].hp = 0
    const s = session(party)
    // SetBattlePartyIds (battle_controllers.c:625-642) takes the first slot that
    // passes IsValidForBattle (:607-613: a species, no egg, HP not 0).
    expect(s.state.battlers[0]!.partyIndex).toBe(1)
    expect(s.state.battlers[0]!.mon.speciesId).toBe('SPECIES_BLISSEY')
  })

  it('starts battler 0 from slot 0 when both mons are alive', () => {
    const party = buildPlayerParty([GARCHOMP, BLISSEY], 50, data)
    const s = session(party)
    expect(s.state.battlers[0]!.partyIndex).toBe(0)
    expect(s.state.battlers[0]!.mon.speciesId).toBe('SPECIES_GARCHOMP')
  })

  it('still rejects an explicitly chosen fainted lead', () => {
    const party = buildPlayerParty([GARCHOMP, BLISSEY], 50, data)
    party[0].hp = 0
    expect(() => session(party, 0)).toThrow(/fainted/)
  })
})

describe('cycle d31b: finalParty reports the mon still on the field', () => {
  it('runBattle reports the lead burn that only the battler carries', () => {
    const party = buildPlayerParty([GARCHOMP_BURN_ORB, BLISSEY], 50, data)
    let lastState: BattleState | null = null
    const result = runBattle({
      data,
      playerParty: party,
      opponentTrainer: trainer(WEAK_FIGHT),
      rng: createRandomSource(7),
      maxTurns: 2,
      playerPolicy: (state) => {
        lastState = state
        return defaultPlayerPolicy(state, data)
      },
    })
    expect(result.error).toBeUndefined()
    expect(lastState).not.toBeNull()
    // The orb writes battler.mon.status1 only; the party slot gets status1 on
    // switch-out and on Rest (turn.ts switchBattlerOut / moveEffects.ts), so the raw
    // slot is the negative case for the helper.
    expect(lastState!.battlers[0]!.mon.status1).toBe(STATUS1_BURN)
    expect(lastState!.sides[0].party[0].status1).toBe(0)
    expect(result.finalParty![0].status1).toBe(STATUS1_BURN)
    // PP also lives only on the battler while the mon stays on the field.
    expect(result.finalParty![0].pp).toEqual(lastState!.battlers[0]!.mon.pp)
    expect(result.finalParty![0].itemId).toBe('ITEM_FLAME_ORB')
    expect(result.finalParty![0].hp).toBe(lastState!.battlers[0]!.mon.hp)
  })

  it('playExpectimaxBattle reports the same lead burn', () => {
    // One mon, so no replacement can take the field and battlers[0] is still the
    // burned lead at the end (the expectimax policy switches a two-mon party out).
    const party = buildPlayerParty([GARCHOMP_BURN_ORB], 50, data)
    const result = playExpectimaxBattle({
      data,
      playerParty: party,
      opponentTrainer: trainer(WEAK_FIGHT),
      tier: 'elite',
      seed: 7,
      maxTurns: 2,
    })
    expect(result.finalActive.mon.status1).toBe(STATUS1_BURN)
    expect(result.finalParty[0].status1).toBe(STATUS1_BURN)
  })

  it('leaves a benched mon’s slot unchanged', () => {
    const party = buildPlayerParty([GARCHOMP_BURN_ORB, BLISSEY], 50, data)
    const result = runBattle({
      data,
      playerParty: party,
      opponentTrainer: trainer(WEAK_FIGHT),
      rng: createRandomSource(7),
      maxTurns: 2,
    })
    expect(result.error).toBeUndefined()
    // Blissey never left the bench: no field values are copied into slot 1.
    expect(result.finalParty![1].hp).toBe(party[1].hp)
    expect(result.finalParty![1].status1).toBe(party[1].status1)
    expect(result.finalParty![1].pp).toEqual(party[1].pp)
    expect(result.finalParty![1].itemId).toBe(party[1].itemId)
  })
})
