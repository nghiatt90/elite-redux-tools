/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
// sbv2a: movePlyValues -- one-ply slot-swap values.
import { describe, expect, it } from 'vitest'

import { aiDamageRolls } from './ai/aiCalcDamage'
import { buildPlayerParty } from './driver/buildParty'
import type { PlayerMonSpec } from './driver/buildParty'
import { legalChoices, rankChoiceWithSamples, sampleOpponent, DEFAULT_EXPECTIMAX } from './driver/expectimax'
import { loadSimData, type TrainerData, type TrainerMonData } from './driver/loadSimData'
import { movePlyValues } from './driver/phantomValue'
import type { BattleSession } from './driver/session'
import { aiDamageDepsFor, beginTurn, cloneSession, createSession } from './driver/session'
import { createRandomSource } from './rng'

const data = loadSimData()
const SEED = 7

const mon = (species: string, moves: string[], overrides: Partial<TrainerMonData> = {}): TrainerMonData => ({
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

const parties = (mons: TrainerMonData[]) => ({ ace: mons, elite: mons, hell: mons })

const opponent = (mons: TrainerMonData[], overrides: Partial<TrainerData> = {}): TrainerData => ({
  ...data.trainersById.get('TRAINER_SAWYER_1')!,
  noSwitching: true,
  parties: parties(mons),
  ...overrides,
})

function session(playerMons: PlayerMonSpec[], foeMons: TrainerMonData[]): BattleSession {
  const s = createSession({
    data,
    playerParty: buildPlayerParty(playerMons, 50, data),
    opponentTrainer: opponent(foeMons),
    rng: createRandomSource(1),
  })
  beginTurn(s)
  return s
}

const playerOne = (moves: (string | null)[], extra: Partial<PlayerMonSpec> = {}): PlayerMonSpec[] => [
  { species: 'SPECIES_SNORLAX', level: 50, moves, ...extra },
]

const celebrateFoe = [mon('SPECIES_MACHAMP', ['MOVE_CELEBRATE'])]
const skarmory = [mon('SPECIES_SKARMORY', ['MOVE_CELEBRATE'], { ability: 'ABILITY_KEEN_EYE' })]

function handBuilt(s: BattleSession, slot: number, moveId: string | null): BattleSession {
  const v = cloneSession(s, SEED)
  const b = v.state.battlers[0]!
  const p = v.state.sides[0].party[b.partyIndex]!
  for (const m of [b.mon, p]) {
    m.moves[slot] = moveId
    m.pp[slot] = moveId === null ? 0 : 20
  }
  return v
}

function directValue(v: BattleSession, samples: ReturnType<typeof sampleOpponent>, only?: string): number {
  let best = -Infinity
  for (const c of legalChoices(v, 0)) {
    if (c.action.action !== 'USE_MOVE') continue
    if (only !== undefined && c.action.chosenMove?.id !== only) continue
    best = Math.max(best, rankChoiceWithSamples(v, 0, c, samples, DEFAULT_EXPECTIMAX))
  }
  return best
}

const legalIds = (v: BattleSession): (string | null)[] =>
  legalChoices(v, 0)
    .filter((c) => c.action.action === 'USE_MOVE')
    .map((c) => c.action.chosenMove?.id ?? null)

const run = (s: BattleSession, variants: { slot: number; moveId: string | null }[]) =>
  movePlyValues(s, s.data, 0, variants, { seed: SEED })

describe('sbv2a movePlyValues', () => {
  it('(a) writing the carried move back equals slot -1', () => {
    const moves = ['MOVE_BODY_SLAM', 'MOVE_EARTHQUAKE', 'MOVE_CELEBRATE']
    const s = session(playerOne(moves), celebrateFoe)
    const base = run(s, [{ slot: -1, moveId: null }])[0]
    moves.forEach((m, k) => {
      expect(run(s, [{ slot: k, moveId: m }])[0]).toBe(base)
    })
  })

  it('(b) a super-effective phantom beats a resisted carried move', () => {
    const s = session(playerOne(['MOVE_TACKLE']), skarmory)
    const deps = aiDamageDepsFor(s.data, s.state)
    const carried = aiDamageRolls(s.state, 'MOVE_TACKLE', 0, 1, deps)!
    const phantom = aiDamageRolls(s.state, 'MOVE_THUNDERBOLT', 0, 1, deps)!
    const foeHp = s.state.battlers[1]!.mon.hp
    expect(phantom.rolls[15]!).toBeGreaterThan(carried.rolls[15]!)
    expect(carried.rolls[15]!).toBeLessThan(foeHp)
    const [base, withPhantom] = run(s, [
      { slot: -1, moveId: null },
      { slot: 0, moveId: 'MOVE_THUNDERBOLT' },
    ])
    expect(withPhantom).toBeGreaterThan(base!)
  })

  it('(c) mask lowers the value and matches a hand-built variant', () => {
    const s = session(playerOne(['MOVE_BODY_SLAM', 'MOVE_CELEBRATE']), celebrateFoe)
    const samples = sampleOpponent(s, DEFAULT_EXPECTIMAX.samples, SEED)
    const [base, masked] = run(s, [
      { slot: -1, moveId: null },
      { slot: 0, moveId: null },
    ])
    expect(masked).toBeLessThan(base!)
    expect(masked).toBe(directValue(handBuilt(s, 0, null), samples))

    const one = session(playerOne(['MOVE_BODY_SLAM']), celebrateFoe)
    const oneSamples = sampleOpponent(one, DEFAULT_EXPECTIMAX.samples, SEED)
    const v = handBuilt(one, 0, null)
    expect(legalIds(v)).toEqual(['MOVE_STRUGGLE'])
    expect(run(one, [{ slot: 0, moveId: null }])[0]).toBe(directValue(v, oneSamples))
  })

  it('(d) does not mutate the session', () => {
    const s = session(playerOne(['MOVE_BODY_SLAM', 'MOVE_CELEBRATE']), celebrateFoe)
    const { rng: _rng, ...before } = s.state
    const snap = structuredClone(before)
    const b = s.state.battlers[0]!
    const p = s.state.sides[0].party[b.partyIndex]!
    const movesBefore = [[...b.mon.moves], [...p.moves]]
    const ppBefore = [[...b.mon.pp], [...p.pp]]
    run(s, [
      { slot: 0, moveId: 'MOVE_THUNDERBOLT' },
      { slot: 1, moveId: null },
    ])
    const { rng: _rng2, ...after } = s.state
    expect(after).toEqual(snap)
    expect([[...b.mon.moves], [...p.moves]]).toEqual(movesBefore)
    expect([[...b.mon.pp], [...p.pp]]).toEqual(ppBefore)
  })

  describe('(e) locks carry over', () => {
    const check = (s: BattleSession, slot: number, expectedIds: string[]) => {
      const samples = sampleOpponent(s, DEFAULT_EXPECTIMAX.samples, SEED)
      const v = handBuilt(s, slot, 'MOVE_THUNDERBOLT')
      // handBuilt does not rewrite lock fields; mirror the model choice for the evicted move.
      const b = v.state.battlers[0]!
      const evicted = s.state.battlers[0]!.mon.moves[slot]
      if (b.choicedMove === evicted) b.choicedMove = 'MOVE_THUNDERBOLT'
      if (b.volatiles.encoredMove === evicted) b.volatiles.encoredMove = 'MOVE_THUNDERBOLT'
      if (b.volatiles.disabledMove === evicted) b.volatiles.disabledMove = 'MOVE_THUNDERBOLT'
      expect(legalIds(v)).toEqual(expectedIds)
      const value = run(s, [{ slot, moveId: 'MOVE_THUNDERBOLT' }])[0]
      expect(value).toBe(directValue(v, samples))
      return { value, samples, v }
    }

    it('Choice lock', () => {
      const s = session(playerOne(['MOVE_BODY_SLAM', 'MOVE_EARTHQUAKE'], { item: 'ITEM_CHOICE_BAND' }), celebrateFoe)
      s.state.battlers[0]!.choicedMove = 'MOVE_BODY_SLAM'
      expect(legalIds(s)).toEqual(['MOVE_BODY_SLAM'])
      const a = check(s, 0, ['MOVE_THUNDERBOLT'])
      expect(a.value).toBe(directValue(a.v, a.samples, 'MOVE_THUNDERBOLT'))
      const b = check(s, 1, ['MOVE_BODY_SLAM'])
      expect(b.value).toBe(directValue(b.v, b.samples, 'MOVE_BODY_SLAM'))
    })

    it('Encore', () => {
      const s = session(playerOne(['MOVE_BODY_SLAM', 'MOVE_EARTHQUAKE']), celebrateFoe)
      const vol = s.state.battlers[0]!.volatiles
      vol.encoredMove = 'MOVE_BODY_SLAM'
      vol.encoreTimer = 3
      vol.encoredMovePos = 0
      expect(legalIds(s)).toEqual(['MOVE_BODY_SLAM'])
      check(s, 0, ['MOVE_THUNDERBOLT'])
      check(s, 1, ['MOVE_BODY_SLAM'])
    })

    it('Disable', () => {
      const s = session(playerOne(['MOVE_BODY_SLAM', 'MOVE_EARTHQUAKE']), celebrateFoe)
      const vol = s.state.battlers[0]!.volatiles
      vol.disabledMove = 'MOVE_BODY_SLAM'
      vol.disableTimer = 3
      expect(legalIds(s)).toEqual(['MOVE_EARTHQUAKE'])
      check(s, 0, ['MOVE_EARTHQUAKE'])
      check(s, 1, ['MOVE_THUNDERBOLT'])
    })
  })

  it('(f) writes both un-shared battler and party move/pp arrays', () => {
    const s = session(playerOne(['MOVE_BODY_SLAM', 'MOVE_CELEBRATE']), celebrateFoe)
    const b = s.state.battlers[0]!
    b.mon.moves = [...b.mon.moves]
    b.mon.pp = [...b.mon.pp]
    const partySlot = s.state.sides[0].party[b.partyIndex]!
    expect(b.mon.moves).not.toBe(partySlot.moves)
    expect(b.mon.pp).not.toBe(partySlot.pp)
    const [base, masked, phantom] = run(s, [
      { slot: -1, moveId: null },
      { slot: 0, moveId: null },
      { slot: 1, moveId: 'MOVE_GIGA_IMPACT' },
    ])
    expect(masked).toBeLessThan(base!)
    expect(phantom).toBeGreaterThan(base!)
  })

  it('(g) switches are excluded from the max', () => {
    const s = session(
      [
        { species: 'SPECIES_SNORLAX', level: 50, moves: ['MOVE_CELEBRATE'] },
        { species: 'SPECIES_SKARMORY', level: 50, moves: ['MOVE_CELEBRATE'], ability: 'ABILITY_KEEN_EYE' },
      ],
      // Iron Head (Steel) is resisted by the Steel/Flying Skarmory bench; Normal cannot
      // be resisted because battle_util.c:7989 skips the type chart for TYPE_NORMAL == 0.
      [mon('SPECIES_MACHAMP', ['MOVE_IRON_HEAD'])],
    )
    const samples = sampleOpponent(s, DEFAULT_EXPECTIMAX.samples, SEED)
    const choices = legalChoices(s, 0)
    const switches = choices.filter((c) => c.action.action === 'SWITCH')
    const moves = choices.filter((c) => c.action.action === 'USE_MOVE')
    expect(switches.length).toBeGreaterThan(0)
    const bestSwitch = Math.max(
      ...switches.map((c) => rankChoiceWithSamples(s, 0, c, samples, DEFAULT_EXPECTIMAX)),
    )
    const bestMove = Math.max(
      ...moves.map((c) => rankChoiceWithSamples(s, 0, c, samples, DEFAULT_EXPECTIMAX)),
    )
    expect(bestSwitch).toBeGreaterThan(bestMove)
    expect(run(s, [{ slot: -1, moveId: null }])[0]).toBe(bestMove)
  })

  it('(h) Disable rewrites disabledMove when the disabled slot is replaced', () => {
    const s = session(playerOne(['MOVE_BODY_SLAM', 'MOVE_EARTHQUAKE']), celebrateFoe)
    const vol = s.state.battlers[0]!.volatiles
    vol.disabledMove = 'MOVE_BODY_SLAM'
    vol.disableTimer = 3
    const samples = sampleOpponent(s, DEFAULT_EXPECTIMAX.samples, SEED)
    const real = run(s, [{ slot: 0, moveId: 'MOVE_PLAY_ROUGH' }])[0]
    const phantomValue = directValue(handBuilt(s, 0, 'MOVE_PLAY_ROUGH'), samples, 'MOVE_PLAY_ROUGH')
    expect(phantomValue).toBeGreaterThan(real!)
    const otherMax = Math.max(
      ...legalChoices(s, 0)
        .filter((c) => c.action.action === 'USE_MOVE')
        .map((c) => rankChoiceWithSamples(s, 0, c, samples, DEFAULT_EXPECTIMAX)),
    )
    expect(real).toBe(otherMax)
  })
})
