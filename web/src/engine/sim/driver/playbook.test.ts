/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_STAT_STAGE, STAT_ATK, STAT_SPEED } from '../constants'
import { createRandomSource } from '../rng'
import { buildPlayerParty } from './buildParty'
import { loadSimData } from './loadSimData'
import { createPlaybookPolicy, validatePlaybook, type Playbook, type PlaybookRule } from './playbook'
import { foeFasterNow } from './playbookKo'
import { renderPlaybookMarkdown } from './playbookMarkdown'
import { playPolicyBattle, type PolicyTraceEntry } from './policyBattle'
import { buildFightSetup, type PolicyComparisonFixture } from './policyComparison'
import { moveIdOf } from './rolePolicy'
import { createSession } from './session'

const data = loadSimData()

const FIXTURE_PATH = resolve(
  import.meta.dirname,
  '../../../../../docs/battle-sim/role-policy-test-fights.json',
)

const SPECS = [
  {
    species: 'SPECIES_TYRANITAR',
    level: 50,
    nature: 'NATURE_ADAMANT',
    evs: { hp: 252, atk: 252, spdef: 4 },
    ability: 'ABILITY_SAND_STREAM',
    item: 'ITEM_SMOOTH_ROCK',
    moves: ['MOVE_STONE_EDGE', 'MOVE_CRUNCH', 'MOVE_EARTHQUAKE', 'MOVE_ICE_PUNCH'],
  },
  {
    species: 'SPECIES_POLITOED',
    level: 50,
    nature: 'NATURE_BOLD',
    evs: { hp: 252, def: 252, spdef: 4 },
    ability: 'ABILITY_DRIZZLE',
    item: 'ITEM_LEFTOVERS',
    moves: ['MOVE_SCALD', 'MOVE_ICE_BEAM', 'MOVE_TOXIC', 'MOVE_PROTECT'],
  },
  {
    species: 'SPECIES_SWAMPERT',
    level: 50,
    nature: 'NATURE_ADAMANT',
    evs: { hp: 252, atk: 252, def: 4 },
    ability: 'ABILITY_TORRENT',
    item: 'ITEM_LEFTOVERS',
    moves: ['MOVE_WATERFALL', 'MOVE_EARTHQUAKE', 'MOVE_ICE_PUNCH', 'MOVE_STEALTH_ROCK'],
  },
]

function makeSession(seed = 1) {
  return createSession({
    data,
    playerParty: buildPlayerParty(SPECS, 50, data),
    opponentTrainer: data.trainersById.get('TRAINER_SAWYER_1')!,
    rng: createRandomSource(seed),
  })
}

describe('validatePlaybook', () => {
  it('accepts a valid playbook', () => {
    const raw: Playbook = {
      version: 1,
      source: 'test',
      fights: [
        {
          trainer: 'TRAINER_SAWYER_1',
          rules: {
            SPECIES_TYRANITAR: [
              {
                if: {
                  foe: ['SPECIES_MUK', 'SPECIES_MAGNEZONE'],
                  ourHpPctBelow: 50,
                  ourHpPctAtLeast: 10,
                  foeHpPctBelow: 80,
                  ourStageAtLeast: { stat: 'atk', n: 1 },
                  turnAtMost: 3,
                },
                do: { move: 'MOVE_EARTHQUAKE' },
                note: 'hit hard',
              },
              { do: { switch: 'SPECIES_POLITOED' } },
            ],
          },
          replace: ['SPECIES_POLITOED', 'SPECIES_SWAMPERT'],
          replaceVs: { SPECIES_CROBAT: ['SPECIES_SUDOWOODO'] },
        },
      ],
    }
    expect(validatePlaybook(raw)).toEqual(raw)
  })

  it('rejects a replaceVs value that is not a string array', () => {
    expect(() =>
      validatePlaybook({
        version: 1,
        fights: [
          {
            trainer: 'T1',
            rules: {},
            replace: [],
            replaceVs: { SPECIES_CROBAT: 'SPECIES_SUDOWOODO' },
          },
        ],
      }),
    ).toThrow(/replaceVs\.SPECIES_CROBAT must be an array/i)
  })

  it('rejects version != 1', () => {
    expect(() => validatePlaybook({ version: 2, fights: [] })).toThrow(/version must be 1/i)
  })

  it('rejects missing do action', () => {
    expect(() =>
      validatePlaybook({
        version: 1,
        fights: [{ trainer: 'T1', rules: { SPECIES_TYRANITAR: [{}] }, replace: [] }],
      }),
    ).toThrow(/missing "do"/i)
  })

  it('rejects unknown condition keys', () => {
    expect(() =>
      validatePlaybook({
        version: 1,
        fights: [
          {
            trainer: 'T1',
            rules: {
              SPECIES_TYRANITAR: [{ if: { bogusKey: 1 }, do: { move: 'MOVE_CRUNCH' } }],
            },
            replace: [],
          },
        ],
      }),
    ).toThrow(/unknown condition key "bogusKey"/i)
  })

  it('rejects a bad stat name in ourStageAtLeast', () => {
    expect(() =>
      validatePlaybook({
        version: 1,
        fights: [
          {
            trainer: 'T1',
            rules: {
              SPECIES_TYRANITAR: [
                { if: { ourStageAtLeast: { stat: 'evasion', n: 1 } }, do: { move: 'MOVE_CRUNCH' } },
              ],
            },
            replace: [],
          },
        ],
      }),
    ).toThrow(/invalid stat "evasion"/i)
  })

  it('rejects a non-boolean onEntry condition', () => {
    expect(() =>
      validatePlaybook({
        version: 1,
        fights: [
          {
            trainer: 'T1',
            rules: {
              SPECIES_TYRANITAR: [{ if: { onEntry: 1 }, do: { move: 'MOVE_CRUNCH' } }],
            },
            replace: [],
          },
        ],
      }),
    ).toThrow(/onEntry must be a boolean/i)
  })

  it('rejects a non-boolean foeCanKo condition', () => {
    expect(() =>
      validatePlaybook({
        version: 1,
        fights: [
          {
            trainer: 'T1',
            rules: {
              SPECIES_TYRANITAR: [{ if: { foeCanKo: 1 }, do: { move: 'MOVE_CRUNCH' } }],
            },
            replace: [],
          },
        ],
      }),
    ).toThrow(/foeCanKo must be a boolean/i)
  })

  it('rejects a non-boolean ourCanKo condition', () => {
    expect(() =>
      validatePlaybook({
        version: 1,
        fights: [
          {
            trainer: 'T1',
            rules: {
              SPECIES_TYRANITAR: [{ if: { ourCanKo: 1 }, do: { move: 'MOVE_CRUNCH' } }],
            },
            replace: [],
          },
        ],
      }),
    ).toThrow(/ourCanKo must be a boolean/i)
  })

  it('rejects a non-boolean foeFaster condition', () => {
    expect(() =>
      validatePlaybook({
        version: 1,
        fights: [
          {
            trainer: 'T1',
            rules: {
              SPECIES_TYRANITAR: [{ if: { foeFaster: 'yes' }, do: { move: 'MOVE_CRUNCH' } }],
            },
            replace: [],
          },
        ],
      }),
    ).toThrow(/foeFaster must be a boolean/i)
  })
})

describe('foeFasterNow', () => {
  function setSpeed(session: ReturnType<typeof makeSession>, ourSpe: number, foeSpe: number): void {
    const our = session.state.battlers[0]!
    const foe = session.state.battlers[1]!
    our.mon.rawStats = { ...our.mon.rawStats, spe: ourSpe }
    foe.mon.rawStats = { ...foe.mon.rawStats, spe: foeSpe }
  }

  it('is true when the foe is faster and false when slower or tied', () => {
    const session = makeSession()
    setSpeed(session, 100, 150)
    expect(foeFasterNow(session)).toBe(true)
    setSpeed(session, 150, 100)
    expect(foeFasterNow(session)).toBe(false)
    setSpeed(session, 120, 120)
    expect(foeFasterNow(session)).toBe(false)
  })

  it('is false when either active is fainted or missing', () => {
    const session = makeSession()
    setSpeed(session, 100, 150)
    session.state.battlers[0]!.mon.hp = 0
    expect(foeFasterNow(session)).toBe(false)
    session.state.battlers[0]!.mon.hp = session.state.battlers[0]!.mon.maxHp
    const foe = session.state.battlers[1]
    session.state.battlers[1] = null
    expect(foeFasterNow(session)).toBe(false)
    session.state.battlers[1] = foe
    session.state.battlers[1]!.mon.hp = 0
    expect(foeFasterNow(session)).toBe(false)
  })
})

describe('createPlaybookPolicy', () => {
  it('throws if trainer has no fight in the playbook', () => {
    const pb: Playbook = { version: 1, fights: [] }
    expect(() => createPlaybookPolicy(pb, 'TRAINER_MISSING')).toThrow(/no fight found/i)
  })

  it('matches each condition kind and ANDs conditions in one rule', () => {
    const session = makeSession()
    const our = session.state.battlers[0]!
    const foe = session.state.battlers[1]!
    const foeSpecies = foe.mon.speciesId

    const pb: Playbook = {
      version: 1,
      fights: [
        {
          trainer: 'TRAINER_SAWYER_1',
          rules: {
            SPECIES_TYRANITAR: [
              { if: { foe: ['SPECIES_MUK'] }, do: { move: 'MOVE_STONE_EDGE' } },
              {
                if: {
                  foe: [foeSpecies],
                  ourHpPctBelow: 60,
                  ourHpPctAtLeast: 20,
                  foeHpPctBelow: 90,
                  ourStageAtLeast: { stat: 'atk', n: 2 },
                  turnAtMost: 3,
                },
                do: { move: 'MOVE_EARTHQUAKE' },
              },
              { if: { ourStageAtLeast: { stat: 'spe', n: 1 } }, do: { move: 'MOVE_ICE_PUNCH' } },
              { do: { move: 'MOVE_CRUNCH' } },
            ],
          },
          replace: ['SPECIES_POLITOED'],
        },
      ],
    }
    const { policy } = createPlaybookPolicy(pb, 'TRAINER_SAWYER_1')

    // At full HP and 0 stages, only the unconditional rule (index 3) matches.
    const trace1: PolicyTraceEntry[] = []
    const c1 = policy(session, 1, trace1)
    expect(moveIdOf(c1!)).toBe('MOVE_CRUNCH')
    expect(trace1).toEqual([{ turn: 1, choice: 'playbook:3 MOVE_CRUNCH', tags: ['playbook'] }])

    // Set conditions to satisfy rule 1 (all 6 conditions ANDed).
    our.mon.hp = Math.floor(our.mon.maxHp * 0.4)
    foe.mon.hp = Math.floor(foe.mon.maxHp * 0.5)
    our.mon.statStages[STAT_ATK] = DEFAULT_STAT_STAGE + 2
    const trace2: PolicyTraceEntry[] = []
    const c2 = policy(session, 3, trace2)
    expect(moveIdOf(c2!)).toBe('MOVE_EARTHQUAKE')
    expect(trace2).toEqual([{ turn: 3, choice: 'playbook:1 MOVE_EARTHQUAKE', tags: ['playbook'] }])

    // Turn 4 violates turnAtMost: 3 -> skips rule 1. Boost speed to +1 -> hits rule 2.
    our.mon.statStages[STAT_SPEED] = DEFAULT_STAT_STAGE + 1
    const trace3: PolicyTraceEntry[] = []
    const c3 = policy(session, 4, trace3)
    expect(moveIdOf(c3!)).toBe('MOVE_ICE_PUNCH')
    expect(trace3).toEqual([{ turn: 4, choice: 'playbook:2 MOVE_ICE_PUNCH', tags: ['playbook'] }])
  })

  it('uses first-match order and skips illegal actions (0 PP move, fainted switch target)', () => {
    const session = makeSession()
    const our = session.state.battlers[0]!
    // Drain PP of MOVE_CRUNCH (slot 1) and faint Politoed (party slot 1).
    our.mon.pp[1] = 0
    session.state.sides[0].party[1]!.hp = 0

    const pb: Playbook = {
      version: 1,
      fights: [
        {
          trainer: 'TRAINER_SAWYER_1',
          rules: {
            SPECIES_TYRANITAR: [
              { do: { move: 'MOVE_CRUNCH' } },
              { do: { switch: 'SPECIES_POLITOED' } },
              { do: { switch: 'SPECIES_SWAMPERT' } },
              { do: { move: 'MOVE_EARTHQUAKE' } },
            ],
          },
          replace: [],
        },
      ],
    }
    const { policy } = createPlaybookPolicy(pb, 'TRAINER_SAWYER_1')
    const trace: PolicyTraceEntry[] = []
    const choice = policy(session, 1, trace)
    expect(choice?.action.action).toBe('SWITCH')
    expect(choice?.switchTo).toBe(2)
    expect(trace).toEqual([{ turn: 1, choice: 'playbook:2 SWITCH SPECIES_SWAMPERT', tags: ['playbook'] }])
  })

  it('falls back to the strongest legal move when no rule matches', () => {
    const session = makeSession()
    const our = session.state.battlers[0]!
    // Drain slot 0 (MOVE_STONE_EDGE); Earthquake out-damages Crunch and Ice Punch.
    our.mon.pp[0] = 0

    const pb: Playbook = {
      version: 1,
      fights: [
        {
          trainer: 'TRAINER_SAWYER_1',
          rules: {
            SPECIES_TYRANITAR: [{ if: { turnAtMost: 0 }, do: { move: 'MOVE_EARTHQUAKE' } }],
          },
          replace: [],
        },
      ],
    }
    const { policy } = createPlaybookPolicy(pb, 'TRAINER_SAWYER_1')
    const trace: PolicyTraceEntry[] = []
    const choice = policy(session, 1, trace)
    expect(moveIdOf(choice!)).toBe('MOVE_EARTHQUAKE')
    expect(trace).toEqual([{ turn: 1, choice: 'playbook:fallback MOVE_EARTHQUAKE', tags: ['playbook'] }])
  })

  it('uses battler current species so base-species rules do not apply after form/Mega change', () => {
    const session = makeSession()
    const our = session.state.battlers[0]!
    our.mon.speciesId = 'SPECIES_TYRANITAR_MEGA'

    const pb: Playbook = {
      version: 1,
      fights: [
        {
          trainer: 'TRAINER_SAWYER_1',
          rules: {
            SPECIES_TYRANITAR: [{ do: { move: 'MOVE_EARTHQUAKE' } }],
          },
          replace: [],
        },
      ],
    }
    const { policy } = createPlaybookPolicy(pb, 'TRAINER_SAWYER_1')
    const trace: PolicyTraceEntry[] = []
    const choice = policy(session, 1, trace)
    expect(moveIdOf(choice!)).toBe('MOVE_EARTHQUAKE')
    expect(trace).toEqual([{ turn: 1, choice: 'playbook:fallback MOVE_EARTHQUAKE', tags: ['playbook'] }])
  })

  it('skips a rule whose damaging move the foe is immune to', () => {
    const session = makeSession()
    const our = session.state.battlers[0]!
    const foe = session.state.battlers[1]!
    // Ground move first in moveset order; Flying foe is immune to it.
    our.mon.moves = ['MOVE_EARTHQUAKE', 'MOVE_CRUNCH', 'MOVE_STONE_EDGE', 'MOVE_ICE_PUNCH']
    foe.mon.types = ['FLYING', 'MYSTERY', 'MYSTERY']

    const pb: Playbook = {
      version: 1,
      fights: [
        {
          trainer: 'TRAINER_SAWYER_1',
          rules: {
            SPECIES_TYRANITAR: [
              { do: { move: 'MOVE_EARTHQUAKE' } },
              { do: { move: 'MOVE_CRUNCH' } },
            ],
          },
          replace: [],
        },
      ],
    }
    const { policy } = createPlaybookPolicy(pb, 'TRAINER_SAWYER_1')
    const trace: PolicyTraceEntry[] = []
    const choice = policy(session, 1, trace)
    expect(moveIdOf(choice!)).toBe('MOVE_CRUNCH')
    expect(trace).toEqual([{ turn: 1, choice: 'playbook:1 MOVE_CRUNCH', tags: ['playbook'] }])
  })

  it('treats Levitate as immune too', () => {
    const session = makeSession()
    const our = session.state.battlers[0]!
    const foe = session.state.battlers[1]!
    our.mon.moves = ['MOVE_EARTHQUAKE', 'MOVE_CRUNCH', 'MOVE_STONE_EDGE', 'MOVE_ICE_PUNCH']
    foe.mon.abilities = { ability: 'ABILITY_LEVITATE', innates: [null, null, null] }

    const pb: Playbook = {
      version: 1,
      fights: [
        {
          trainer: 'TRAINER_SAWYER_1',
          rules: {
            SPECIES_TYRANITAR: [
              { do: { move: 'MOVE_EARTHQUAKE' } },
              { do: { move: 'MOVE_CRUNCH' } },
            ],
          },
          replace: [],
        },
      ],
    }
    const { policy } = createPlaybookPolicy(pb, 'TRAINER_SAWYER_1')
    const trace: PolicyTraceEntry[] = []
    const choice = policy(session, 1, trace)
    expect(moveIdOf(choice!)).toBe('MOVE_CRUNCH')
    expect(trace).toEqual([{ turn: 1, choice: 'playbook:1 MOVE_CRUNCH', tags: ['playbook'] }])
  })

  it('fallback skips a useless first move and picks the strongest move that can affect the foe', () => {
    const session = makeSession()
    const our = session.state.battlers[0]!
    const foe = session.state.battlers[1]!
    our.mon.moves = ['MOVE_EARTHQUAKE', 'MOVE_CRUNCH', 'MOVE_STONE_EDGE', 'MOVE_ICE_PUNCH']
    foe.mon.types = ['FLYING', 'MYSTERY', 'MYSTERY']

    const pb: Playbook = {
      version: 1,
      fights: [
        {
          trainer: 'TRAINER_SAWYER_1',
          rules: {
            SPECIES_TYRANITAR: [{ do: { move: 'MOVE_EARTHQUAKE' } }],
          },
          replace: [],
        },
      ],
    }
    const { policy } = createPlaybookPolicy(pb, 'TRAINER_SAWYER_1')
    const trace: PolicyTraceEntry[] = []
    const choice = policy(session, 1, trace)
    expect(moveIdOf(choice!)).toBe('MOVE_STONE_EDGE')
    expect(trace).toEqual([{ turn: 1, choice: 'playbook:fallback MOVE_STONE_EDGE', tags: ['playbook'] }])
  })

  it('fallback picks a stronger later-slot move over a weak slot-0 damaging move', () => {
    const session = makeSession()
    const our = session.state.battlers[0]!
    const foe = session.state.battlers[1]!
    our.mon.moves = ['MOVE_ICE_PUNCH', 'MOVE_STONE_EDGE', 'MOVE_TOXIC', 'MOVE_PROTECT']
    // Ice Punch is resisted by Water; Stone Edge is neutral with STAB.
    foe.mon.types = ['WATER', 'MYSTERY', 'MYSTERY']

    const pb: Playbook = {
      version: 1,
      fights: [
        {
          trainer: 'TRAINER_SAWYER_1',
          rules: {
            SPECIES_POLITOED: [{ do: { move: 'MOVE_PROTECT' } }],
          },
          replace: [],
        },
      ],
    }
    const { policy } = createPlaybookPolicy(pb, 'TRAINER_SAWYER_1')
    const trace: PolicyTraceEntry[] = []
    const choice = policy(session, 1, trace)
    expect(moveIdOf(choice!)).toBe('MOVE_STONE_EDGE')
    expect(trace).toEqual([{ turn: 1, choice: 'playbook:fallback MOVE_STONE_EDGE', tags: ['playbook'] }])
  })

  it('fallback scores status moves 0 and keeps slot order when every move scores 0', () => {
    const session = makeSession()
    const our = session.state.battlers[0]!
    our.mon.moves = ['MOVE_TOXIC', 'MOVE_PROTECT', 'MOVE_EARTHQUAKE', 'MOVE_CRUNCH']
    our.mon.pp[2] = 0
    our.mon.pp[3] = 0

    const pb: Playbook = {
      version: 1,
      fights: [
        {
          trainer: 'TRAINER_SAWYER_1',
          rules: {
            SPECIES_POLITOED: [{ do: { move: 'MOVE_PROTECT' } }],
          },
          replace: [],
        },
      ],
    }
    const { policy } = createPlaybookPolicy(pb, 'TRAINER_SAWYER_1')
    const trace: PolicyTraceEntry[] = []
    const choice = policy(session, 1, trace)
    expect(moveIdOf(choice!)).toBe('MOVE_TOXIC')
    expect(trace).toEqual([{ turn: 1, choice: 'playbook:fallback MOVE_TOXIC', tags: ['playbook'] }])
  })

  it('still picks a STATUS move rule against an immune foe', () => {
    const session = makeSession()
    const our = session.state.battlers[0]!
    const foe = session.state.battlers[1]!
    our.mon.moves = ['MOVE_EARTHQUAKE', 'MOVE_TOXIC', 'MOVE_CRUNCH', 'MOVE_ICE_PUNCH']
    foe.mon.types = ['FLYING', 'MYSTERY', 'MYSTERY']

    const pb: Playbook = {
      version: 1,
      fights: [
        {
          trainer: 'TRAINER_SAWYER_1',
          rules: {
            SPECIES_TYRANITAR: [
              { do: { move: 'MOVE_EARTHQUAKE' } },
              { do: { move: 'MOVE_TOXIC' } },
            ],
          },
          replace: [],
        },
      ],
    }
    const { policy } = createPlaybookPolicy(pb, 'TRAINER_SAWYER_1')
    const trace: PolicyTraceEntry[] = []
    const choice = policy(session, 1, trace)
    expect(moveIdOf(choice!)).toBe('MOVE_TOXIC')
    expect(trace).toEqual([{ turn: 1, choice: 'playbook:1 MOVE_TOXIC', tags: ['playbook'] }])
  })

  it('applies onEntry only on the first turn in, per species and per battle', () => {
    const pb: Playbook = {
      version: 1,
      fights: [
        {
          trainer: 'TRAINER_SAWYER_1',
          rules: {
            SPECIES_TYRANITAR: [
              { if: { onEntry: true }, do: { move: 'MOVE_EARTHQUAKE' } },
              { do: { move: 'MOVE_CRUNCH' } },
            ],
            SPECIES_POLITOED: [
              { if: { onEntry: true }, do: { move: 'MOVE_ICE_PUNCH' } },
              { do: { move: 'MOVE_STONE_EDGE' } },
            ],
          },
          replace: [],
        },
      ],
    }
    const { policy } = createPlaybookPolicy(pb, 'TRAINER_SAWYER_1')
    const session = makeSession()
    const active = session.state.battlers[0]!

    expect(moveIdOf(policy(session, 1, [])!)).toBe('MOVE_EARTHQUAKE')
    expect(moveIdOf(policy(session, 2, [])!)).toBe('MOVE_CRUNCH')

    active.mon.speciesId = 'SPECIES_POLITOED'
    expect(moveIdOf(policy(session, 3, [])!)).toBe('MOVE_ICE_PUNCH')
    expect(moveIdOf(policy(session, 4, [])!)).toBe('MOVE_STONE_EDGE')

    // A fresh battle resets the entry state even with the same species and policy object.
    const second = makeSession()
    second.state.battlers[0]!.mon.speciesId = 'SPECIES_POLITOED'
    expect(moveIdOf(policy(second, 1, [])!)).toBe('MOVE_ICE_PUNCH')
  })

  it('matches foeCanKo true and false from the live foe moves', () => {
    const session = makeSession()
    const our = session.state.battlers[0]!
    const foe = session.state.battlers[1]!
    foe.mon.moves = ['MOVE_TACKLE', null, null, null]

    const pb: Playbook = {
      version: 1,
      fights: [
        {
          trainer: 'TRAINER_SAWYER_1',
          rules: {
            SPECIES_TYRANITAR: [
              { if: { foeCanKo: true }, do: { switch: 'SPECIES_POLITOED' } },
              { if: { foeCanKo: false }, do: { move: 'MOVE_EARTHQUAKE' } },
            ],
          },
          replace: [],
        },
      ],
    }
    const { policy } = createPlaybookPolicy(pb, 'TRAINER_SAWYER_1')

    our.mon.hp = 1
    const trace1: PolicyTraceEntry[] = []
    const c1 = policy(session, 1, trace1)
    expect(c1?.action.action).toBe('SWITCH')
    expect(trace1).toEqual([
      { turn: 1, choice: 'playbook:0 SWITCH SPECIES_POLITOED', tags: ['playbook'] },
    ])

    our.mon.hp = our.mon.maxHp
    const trace2: PolicyTraceEntry[] = []
    const c2 = policy(session, 1, trace2)
    expect(moveIdOf(c2!)).toBe('MOVE_EARTHQUAKE')
    expect(trace2).toEqual([
      { turn: 1, choice: 'playbook:1 MOVE_EARTHQUAKE', tags: ['playbook'] },
    ])
  })

  it('matches ourCanKo true and false from the live foe HP', () => {
    const session = makeSession()
    const foe = session.state.battlers[1]!

    const pb: Playbook = {
      version: 1,
      fights: [
        {
          trainer: 'TRAINER_SAWYER_1',
          rules: {
            SPECIES_TYRANITAR: [
              { if: { ourCanKo: true }, do: { move: 'MOVE_CRUNCH' } },
              { do: { move: 'MOVE_STONE_EDGE' } },
            ],
          },
          replace: [],
        },
      ],
    }
    const { policy } = createPlaybookPolicy(pb, 'TRAINER_SAWYER_1')

    foe.mon.hp = 1
    const trace1: PolicyTraceEntry[] = []
    const c1 = policy(session, 1, trace1)
    expect(moveIdOf(c1!)).toBe('MOVE_CRUNCH')
    expect(trace1).toEqual([{ turn: 1, choice: 'playbook:0 MOVE_CRUNCH', tags: ['playbook'] }])

    foe.mon.hp = foe.mon.maxHp
    const trace2: PolicyTraceEntry[] = []
    const c2 = policy(session, 1, trace2)
    expect(moveIdOf(c2!)).toBe('MOVE_STONE_EDGE')
    expect(trace2).toEqual([{ turn: 1, choice: 'playbook:1 MOVE_STONE_EDGE', tags: ['playbook'] }])
  })

  it('matches foeFaster true and false from the live speeds', () => {
    const session = makeSession()
    const our = session.state.battlers[0]!
    const foe = session.state.battlers[1]!
    const pb: Playbook = {
      version: 1,
      fights: [
        {
          trainer: 'TRAINER_SAWYER_1',
          rules: {
            SPECIES_TYRANITAR: [
              { if: { foeFaster: true }, do: { move: 'MOVE_STONE_EDGE' } },
              { if: { foeFaster: false }, do: { move: 'MOVE_EARTHQUAKE' } },
            ],
          },
          replace: [],
        },
      ],
    }
    const { policy } = createPlaybookPolicy(pb, 'TRAINER_SAWYER_1')

    our.mon.rawStats = { ...our.mon.rawStats, spe: 100 }
    foe.mon.rawStats = { ...foe.mon.rawStats, spe: 200 }
    const trace1: PolicyTraceEntry[] = []
    const c1 = policy(session, 1, trace1)
    expect(moveIdOf(c1!)).toBe('MOVE_STONE_EDGE')
    expect(trace1).toEqual([{ turn: 1, choice: 'playbook:0 MOVE_STONE_EDGE', tags: ['playbook'] }])

    foe.mon.rawStats = { ...foe.mon.rawStats, spe: 50 }
    const trace2: PolicyTraceEntry[] = []
    const c2 = policy(session, 1, trace2)
    expect(moveIdOf(c2!)).toBe('MOVE_EARTHQUAKE')
    expect(trace2).toEqual([{ turn: 1, choice: 'playbook:1 MOVE_EARTHQUAKE', tags: ['playbook'] }])
  })

  it('picks replacement by priority order and falls back to first alive non-active slot', () => {
    const session = makeSession()
    const pb: Playbook = {
      version: 1,
      fights: [
        {
          trainer: 'TRAINER_SAWYER_1',
          rules: {},
          replace: ['SPECIES_SWAMPERT', 'SPECIES_POLITOED'],
        },
      ],
    }
    const { replacement } = createPlaybookPolicy(pb, 'TRAINER_SAWYER_1')

    // Swampert is alive at slot 2.
    expect(replacement(session.state, 0)).toBe(2)

    // Faint Swampert -> picks Politoed at slot 1.
    session.state.sides[0].party[2]!.hp = 0
    expect(replacement(session.state, 0)).toBe(1)

    // Unlisted species in replace -> falls back to first alive non-active slot (slot 1).
    const pbFallback: Playbook = {
      version: 1,
      fights: [{ trainer: 'TRAINER_SAWYER_1', rules: {}, replace: ['SPECIES_MUK'] }],
    }
    const { replacement: fallbackReplacement } = createPlaybookPolicy(pbFallback, 'TRAINER_SAWYER_1')
    expect(fallbackReplacement(session.state, 0)).toBe(1)
  })

  it('uses replaceVs for the foe on the field and falls through otherwise', () => {
    const session = makeSession()
    // Bench: slot 1 Jumpluff, slot 2 Sudowoodo; Crobat is the foe on the field.
    session.state.sides[0].party[1]!.speciesId = 'SPECIES_JUMPLUFF'
    session.state.sides[0].party[2]!.speciesId = 'SPECIES_SUDOWOODO'
    session.state.battlers[1]!.mon.speciesId = 'SPECIES_CROBAT'

    const pb: Playbook = {
      version: 1,
      fights: [
        {
          trainer: 'TRAINER_SAWYER_1',
          rules: {},
          replace: ['SPECIES_JUMPLUFF'],
          replaceVs: { SPECIES_CROBAT: ['SPECIES_SUDOWOODO'] },
        },
      ],
    }
    const { replacement } = createPlaybookPolicy(pb, 'TRAINER_SAWYER_1')
    expect(replacement(session.state, 0)).toBe(2)

    // Sudowoodo fainted -> falls through to the `replace` order (Jumpluff, slot 1).
    session.state.sides[0].party[2]!.hp = 0
    expect(replacement(session.state, 0)).toBe(1)

    // Sudowoodo alive again but a different foe on the field -> `replace` order.
    session.state.sides[0].party[2]!.hp = session.state.sides[0].party[2]!.maxHp
    session.state.battlers[1]!.mon.speciesId = 'SPECIES_MUK'
    expect(replacement(session.state, 0)).toBe(1)
  })
})

describe('renderPlaybookMarkdown', () => {
  it('renders a 2-rule fight cleanly', () => {
    const pb: Playbook = {
      version: 1,
      fights: [
        {
          trainer: 'TRAINER_BRAWLY_1',
          rules: {
            SPECIES_TAILLOW: [
              {
                if: { foe: ['SPECIES_MUK', 'SPECIES_MAGNEZONE'], ourHpPctBelow: 50 },
                do: { move: 'MOVE_EARTHQUAKE' },
              },
              {
                do: { switch: 'SPECIES_POLITOED' },
              },
            ],
          },
          replace: ['SPECIES_POLITOED', 'SPECIES_SWAMPERT'],
        },
      ],
    }

    expect(renderPlaybookMarkdown(pb)).toMatchInlineSnapshot(`
      "_Species matching uses the battler's current species (Mega/form changes use their new id and do not inherit base-species rules)._

      ## TRAINER_BRAWLY_1

      ### Taillow
      1. vs Muk, Magnezone and your HP < 50%: use Earthquake
      2. otherwise: switch to Politoed

      Replacement order: Politoed > Swampert
      If the foe can KO your next pick this turn, skip it unless it is faster and can KO the foe first.
      Skip any rule whose move cannot affect the foe (immune). If no rule applies: use your strongest damaging move against the foe.
      "
    `)
  })

  it('renders onEntry true and false conditions', () => {
    const pb: Playbook = {
      version: 1,
      fights: [
        {
          trainer: 'TRAINER_BRAWLY_1',
          rules: {
            SPECIES_TAILLOW: [
              { if: { foe: ['SPECIES_CROBAT'], onEntry: true }, do: { switch: 'SPECIES_POLITOED' } },
              { if: { onEntry: false }, do: { move: 'MOVE_EARTHQUAKE' } },
            ],
          },
          replace: [],
        },
      ],
    }
    const md = renderPlaybookMarkdown(pb)
    expect(md).toContain('1. vs Crobat and on its first turn in: switch to Politoed')
    expect(md).toContain('2. after its first turn: use Earthquake')
  })

  it('renders foeCanKo true and false conditions', () => {
    const pb: Playbook = {
      version: 1,
      fights: [
        {
          trainer: 'TRAINER_BRAWLY_1',
          rules: {
            SPECIES_TAILLOW: [
              { if: { foe: ['SPECIES_CROBAT'], foeCanKo: true }, do: { switch: 'SPECIES_POLITOED' } },
              { if: { foeCanKo: false }, do: { move: 'MOVE_EARTHQUAKE' } },
            ],
          },
          replace: [],
        },
      ],
    }
    const md = renderPlaybookMarkdown(pb)
    expect(md).toContain(
      '1. vs Crobat and the foe can KO you this turn: switch to Politoed',
    )
    expect(md).toContain('2. the foe cannot KO you this turn: use Earthquake')
  })

  it('renders ourCanKo true and false conditions', () => {
    const pb: Playbook = {
      version: 1,
      fights: [
        {
          trainer: 'TRAINER_BRAWLY_1',
          rules: {
            SPECIES_TAILLOW: [
              { if: { foe: ['SPECIES_CROBAT'], ourCanKo: true }, do: { move: 'MOVE_CRUNCH' } },
              { if: { ourCanKo: false }, do: { move: 'MOVE_EARTHQUAKE' } },
            ],
          },
          replace: [],
        },
      ],
    }
    const md = renderPlaybookMarkdown(pb)
    expect(md).toContain(
      '1. vs Crobat and you can KO the foe this turn: use Crunch',
    )
    expect(md).toContain('2. you cannot KO the foe this turn: use Earthquake')
  })

  it('renders foeFaster true and false conditions', () => {
    const pb: Playbook = {
      version: 1,
      fights: [
        {
          trainer: 'TRAINER_BRAWLY_1',
          rules: {
            SPECIES_TAILLOW: [
              { if: { foe: ['SPECIES_CROBAT'], foeFaster: true }, do: { move: 'MOVE_CRUNCH' } },
              { if: { foeFaster: false }, do: { move: 'MOVE_EARTHQUAKE' } },
            ],
          },
          replace: [],
        },
      ],
    }
    const md = renderPlaybookMarkdown(pb)
    expect(md).toContain('1. vs Crobat and the foe is faster: use Crunch')
    expect(md).toContain('2. you are faster or tied: use Earthquake')
  })

  const renderRules = (rules: PlaybookRule[]) =>
    renderPlaybookMarkdown({
      version: 1,
      fights: [{ trainer: 'TRAINER_BRAWLY_1', rules: { SPECIES_TAILLOW: rules }, replace: [] }],
    })

  it('prunes only trailing redundant rules with the otherwise action', () => {
    const md = renderRules([
      { if: { foe: ['SPECIES_A'] }, do: { move: 'MOVE_X' } },
      { if: { foe: ['SPECIES_B'] }, do: { move: 'MOVE_Y' } },
      { if: { foe: ['SPECIES_C'] }, do: { move: 'MOVE_X' } },
      { do: { move: 'MOVE_X' } },
    ])
    expect(md).toContain('1. vs A: use X\n2. vs B: use Y\n3. otherwise: use X')
    expect(md).not.toContain('vs C')
  })

  it('collapses a redundant list to the single otherwise line', () => {
    const md = renderRules([
      { if: { foe: ['SPECIES_A'] }, do: { move: 'MOVE_X' } },
      { do: { move: 'MOVE_X' } },
    ])
    expect(md).toContain('### Taillow\n1. otherwise: use X\n')
    expect(md).not.toContain('vs A')
  })

  it('leaves a list whose last rule has a condition unchanged', () => {
    const md = renderRules([
      { if: { foe: ['SPECIES_A'] }, do: { move: 'MOVE_X' } },
      { if: { foe: ['SPECIES_B'] }, do: { move: 'MOVE_X' } },
    ])
    expect(md).toContain('1. vs A: use X\n2. vs B: use X')
  })

  it('prunes a trailing same-species switch but keeps a different move action', () => {
    const md = renderRules([
      { if: { foe: ['SPECIES_A'] }, do: { move: 'MOVE_Y' } },
      { if: { foe: ['SPECIES_B'] }, do: { switch: 'SPECIES_POLITOED' } },
      { do: { switch: 'SPECIES_POLITOED' } },
    ])
    expect(md).toContain('1. vs A: use Y\n2. otherwise: switch to Politoed')
    expect(md).not.toContain('vs B')
  })

  it('does not mutate the input playbook', () => {
    const rules: PlaybookRule[] = [
      { if: { foe: ['SPECIES_A'] }, do: { move: 'MOVE_X' }, note: 'dropped note' },
      { do: { move: 'MOVE_X' }, note: 'kept note' },
    ]
    const pb: Playbook = { version: 1, fights: [{ trainer: 'TRAINER_BRAWLY_1', rules: { SPECIES_TAILLOW: rules }, replace: [] }] }
    const before = structuredClone(pb)
    const md = renderPlaybookMarkdown(pb)
    expect(md).toContain('1. otherwise: use X (kept note)')
    expect(md).not.toContain('dropped note')
    expect(pb).toEqual(before)
  })

  it('renders per-foe replacement orders after the replacement order line', () => {
    const pb: Playbook = {
      version: 1,
      fights: [
        {
          trainer: 'TRAINER_BRAWLY_1',
          rules: {},
          replace: ['SPECIES_JUMPLUFF'],
          replaceVs: { SPECIES_CROBAT: ['SPECIES_SUDOWOODO'] },
        },
      ],
    }
    const md = renderPlaybookMarkdown(pb)
    expect(md).toContain(
      'Replacement order: Jumpluff\nReplacement vs Crobat: Sudowoodo\nIf the foe can KO your next pick this turn, skip it unless it is faster and can KO the foe first.\nSkip any rule whose move cannot affect the foe (immune). If no rule applies: use your strongest damaging move against the foe.',
    )
  })
})

describe('playPolicyBattle integration', () => {
  it('plays a real fixture fight with a fixed-move playbook and records playbook: traces every turn', () => {
    const fixture = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')) as PolicyComparisonFixture
    const fight = fixture.fights[0]!
    const setup = buildFightSetup(data, fight)
    const leadSpecies = fight.team[fight.lead]!.species

    const pb: Playbook = {
      version: 1,
      fights: [
        {
          trainer: fight.trainer,
          rules: {
            [leadSpecies]: [{ do: { move: 'MOVE_CUT' } }],
          },
          replace: [],
        },
      ],
    }
    const { policy, replacement } = createPlaybookPolicy(pb, fight.trainer)

    const result = playPolicyBattle({
      data: setup.data,
      playerParty: setup.party,
      opponentTrainer: setup.trainer,
      tier: setup.tier,
      seed: 1,
      leadIndex: setup.leadIndex,
      battleEvents: setup.fightSpec.battleEvents,
      format: setup.fightSpec.format,
      startFieldEffects: setup.fightSpec.startFieldEffects,
      inverseBattle: setup.fightSpec.inverseBattle,
      policy,
      playerReplacement: replacement,
      maxTurns: 30,
    })

    expect(result.turns).toBeGreaterThan(0)
    expect(result.trace).toHaveLength(result.turns)
    expect(result.trace[0]?.choice).toBe('playbook:0 MOVE_CUT')
    for (let i = 0; i < result.trace.length; i++) {
      expect(result.trace[i]!.turn).toBe(i + 1)
      expect(result.trace[i]!.choice.startsWith('playbook:')).toBe(true)
      expect(result.trace[i]!.tags).toEqual(['playbook'])
    }
  })
})
