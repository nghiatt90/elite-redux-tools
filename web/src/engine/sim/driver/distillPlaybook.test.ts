/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { playDaggerGame } from './distillDagger'
import {
  distillFight,
  distillFixture,
  formatDistillLines,
  formatFightResultLine,
  sampleAgreement,
  type DistillFightResult,
  type DistillGame,
  type DistillSample,
} from './distillPlaybook'
import { parseDistillPlaybookArgs } from './distillPlaybookCli'
import { loadSimData } from './loadSimData'
import { createPlaybookPolicy, validatePlaybook, type PlaybookAction } from './playbook'
import {
  buildFightSetup,
  gameSeed,
  playSetupBattle,
  type PolicyComparisonFixture,
} from './policyComparison'

const FIXTURE_PATH = resolve(
  import.meta.dirname,
  '../../../../../docs/battle-sim/role-policy-test-fights.json',
)
const fixture = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')) as PolicyComparisonFixture
const data = loadSimData()

const mv = (id: string): PlaybookAction => ({ move: id })
const sw = (id: string): PlaybookAction => ({ switch: id })

function sample(
  ourSpecies: string,
  foeSpecies: string,
  ourHpPct: number,
  action: PlaybookAction,
  foeHpPct = 100,
  foeFaster = false,
): DistillSample {
  return {
    ourSpecies,
    foeSpecies,
    ourHpPct,
    foeHpPct,
    action,
    onEntry: false,
    foeCanKo: false,
    ourCanKo: false,
    foeFaster,
    ourAtkStage: 0,
    ourSpaStage: 0,
  }
}

function game(
  won: boolean,
  samples: DistillSample[],
  replacements: { species: string; foe: string | null }[] = [],
): DistillGame {
  return { won, samples, replacements }
}

const SPEC = { trainer: 'TRAINER_TEST', team: ['SPECIES_A', 'SPECIES_B'] }

describe('distillFight', () => {
  it('picks the majority action per (our, foe) cell and appends the overall majority', () => {
    const fight = distillFight(SPEC, [
      game(true, [
        sample('SPECIES_A', 'SPECIES_X', 80, mv('MOVE_1')),
        sample('SPECIES_A', 'SPECIES_X', 80, mv('MOVE_1')),
        sample('SPECIES_A', 'SPECIES_X', 80, mv('MOVE_2')),
        sample('SPECIES_A', 'SPECIES_Y', 80, sw('SPECIES_B')),
        sample('SPECIES_A', 'SPECIES_Y', 80, sw('SPECIES_B')),
        sample('SPECIES_A', 'SPECIES_Y', 80, mv('MOVE_1')),
      ]),
    ])
    expect(fight.trainer).toBe('TRAINER_TEST')
    expect(fight.rules.SPECIES_A).toEqual([
      { if: { foe: ['SPECIES_X'] }, do: { move: 'MOVE_1' } },
      { if: { foe: ['SPECIES_Y'] }, do: { switch: 'SPECIES_B' } },
      { do: { move: 'MOVE_1' } },
    ])
    expect(fight.replace).toEqual(['SPECIES_A', 'SPECIES_B'])
  })

  it('breaks ties by first occurrence, in a cell and overall', () => {
    const firstA = distillFight(SPEC, [
      game(true, [
        sample('SPECIES_A', 'SPECIES_X', 80, mv('MOVE_A')),
        sample('SPECIES_A', 'SPECIES_X', 80, mv('MOVE_B')),
      ]),
    ])
    expect(firstA.rules.SPECIES_A).toEqual([
      { if: { foe: ['SPECIES_X'] }, do: { move: 'MOVE_A' } },
      { do: { move: 'MOVE_A' } },
    ])

    const firstB = distillFight(SPEC, [
      game(true, [
        sample('SPECIES_A', 'SPECIES_X', 80, mv('MOVE_B')),
        sample('SPECIES_A', 'SPECIES_X', 80, mv('MOVE_A')),
      ]),
    ])
    expect(firstB.rules.SPECIES_A).toEqual([
      { if: { foe: ['SPECIES_X'] }, do: { move: 'MOVE_B' } },
      { do: { move: 'MOVE_B' } },
    ])

    const overallTie = distillFight(SPEC, [
      game(true, [
        sample('SPECIES_A', 'SPECIES_X', 80, mv('MOVE_A')),
        sample('SPECIES_A', 'SPECIES_Y', 80, mv('MOVE_B')),
      ]),
    ])
    expect(overallTie.rules.SPECIES_A).toEqual([
      { if: { foe: ['SPECIES_X'] }, do: { move: 'MOVE_A' } },
      { if: { foe: ['SPECIES_Y'] }, do: { move: 'MOVE_B' } },
      { do: { move: 'MOVE_A' } },
    ])
  })

  it('emits the HP split only when both sides have >= 4 samples and differ', () => {
    const low = [49, 20, 10, 30].map((hp) =>
      sample('SPECIES_A', 'SPECIES_X', hp, mv('MOVE_LOW')),
    )
    const high = [50, 80, 100, 70].map((hp) =>
      sample('SPECIES_A', 'SPECIES_X', hp, mv('MOVE_HIGH')),
    )

    const split = distillFight(SPEC, [game(true, [...low, ...high])])
    expect(split.rules.SPECIES_A).toEqual([
      { if: { foe: ['SPECIES_X'], ourHpPctBelow: 50 }, do: { move: 'MOVE_LOW' } },
      { if: { foe: ['SPECIES_X'] }, do: { move: 'MOVE_HIGH' } },
      { do: { move: 'MOVE_LOW' } },
    ])

    const sameAction = distillFight(SPEC, [
      game(true, [
        ...low,
        ...[50, 80, 100, 70].map((hp) =>
          sample('SPECIES_A', 'SPECIES_X', hp, mv('MOVE_LOW')),
        ),
      ]),
    ])
    expect(sameAction.rules.SPECIES_A).toEqual([
      { if: { foe: ['SPECIES_X'] }, do: { move: 'MOVE_LOW' } },
      { do: { move: 'MOVE_LOW' } },
    ])

    const tooFewLow = distillFight(SPEC, [game(true, [...low.slice(0, 3), ...high])])
    expect(tooFewLow.rules.SPECIES_A).toEqual([
      { if: { foe: ['SPECIES_X'] }, do: { move: 'MOVE_HIGH' } },
      { do: { move: 'MOVE_HIGH' } },
    ])

    const tooFewHigh = distillFight(SPEC, [game(true, [...low, ...high.slice(0, 3)])])
    expect(tooFewHigh.rules.SPECIES_A).toEqual([
      { if: { foe: ['SPECIES_X'] }, do: { move: 'MOVE_LOW' } },
      { do: { move: 'MOVE_LOW' } },
    ])
  })

  it('merges consecutive foe-only rules with the same action', () => {
    const merged = distillFight(SPEC, [
      game(true, [
        sample('SPECIES_A', 'SPECIES_X', 80, mv('MOVE_1')),
        sample('SPECIES_A', 'SPECIES_Y', 80, mv('MOVE_1')),
        sample('SPECIES_A', 'SPECIES_Z', 80, mv('MOVE_1')),
      ]),
    ])
    expect(merged.rules.SPECIES_A).toEqual([
      { if: { foe: ['SPECIES_X', 'SPECIES_Y', 'SPECIES_Z'] }, do: { move: 'MOVE_1' } },
      { do: { move: 'MOVE_1' } },
    ])

    const nonConsecutive = distillFight(SPEC, [
      game(true, [
        sample('SPECIES_A', 'SPECIES_X', 80, mv('MOVE_1')),
        sample('SPECIES_A', 'SPECIES_Y', 80, mv('MOVE_2')),
        sample('SPECIES_A', 'SPECIES_Z', 80, mv('MOVE_1')),
      ]),
    ])
    expect(nonConsecutive.rules.SPECIES_A).toEqual([
      { if: { foe: ['SPECIES_X'] }, do: { move: 'MOVE_1' } },
      { if: { foe: ['SPECIES_Y'] }, do: { move: 'MOVE_2' } },
      { if: { foe: ['SPECIES_Z'] }, do: { move: 'MOVE_1' } },
      { do: { move: 'MOVE_1' } },
    ])

    const splitMerged = distillFight(SPEC, [
      game(true, [
        ...[49, 20, 10, 30].map((hp) => sample('SPECIES_A', 'SPECIES_X', hp, mv('MOVE_LOW'))),
        ...[50, 80, 100, 70].map((hp) => sample('SPECIES_A', 'SPECIES_X', hp, mv('MOVE_HIGH'))),
        sample('SPECIES_A', 'SPECIES_Y', 80, mv('MOVE_HIGH')),
      ]),
    ])
    expect(splitMerged.rules.SPECIES_A).toEqual([
      { if: { foe: ['SPECIES_X'], ourHpPctBelow: 50 }, do: { move: 'MOVE_LOW' } },
      { if: { foe: ['SPECIES_X', 'SPECIES_Y'] }, do: { move: 'MOVE_HIGH' } },
      { do: { move: 'MOVE_HIGH' } },
    ])
  })

  it('uses only won games, falling back to all games when none were won', () => {
    const withWin = distillFight(SPEC, [
      game(true, [sample('SPECIES_A', 'SPECIES_X', 80, mv('MOVE_WIN'))]),
      game(false, [
        sample('SPECIES_A', 'SPECIES_X', 80, mv('MOVE_LOSS')),
        sample('SPECIES_A', 'SPECIES_X', 80, mv('MOVE_LOSS')),
      ]),
    ])
    expect(withWin.rules.SPECIES_A).toEqual([
      { if: { foe: ['SPECIES_X'] }, do: { move: 'MOVE_WIN' } },
      { do: { move: 'MOVE_WIN' } },
    ])

    const noWins = distillFight(SPEC, [
      game(false, [sample('SPECIES_A', 'SPECIES_X', 80, mv('MOVE_A'))]),
      game(false, [
        sample('SPECIES_A', 'SPECIES_X', 80, mv('MOVE_B')),
        sample('SPECIES_A', 'SPECIES_X', 80, mv('MOVE_B')),
      ]),
    ])
    expect(noWins.rules.SPECIES_A).toEqual([
      { if: { foe: ['SPECIES_X'] }, do: { move: 'MOVE_B' } },
      { do: { move: 'MOVE_B' } },
    ])
  })

  it('orders replace by faint-replacement frequency, then fixture team order', () => {
    const fight = distillFight(
      { trainer: 'TRAINER_TEST', team: ['SPECIES_A', 'SPECIES_B', 'SPECIES_C', 'SPECIES_D'] },
      [
        game(true, [], [
          { species: 'SPECIES_D', foe: null },
          { species: 'SPECIES_C', foe: null },
        ]),
        game(true, [], [
          { species: 'SPECIES_C', foe: null },
          { species: 'SPECIES_B', foe: null },
        ]),
        game(true, [], [{ species: 'SPECIES_B', foe: null }]),
      ],
    )
    expect(fight.replace).toEqual(['SPECIES_B', 'SPECIES_C', 'SPECIES_D', 'SPECIES_A'])
    expect(fight.rules).toEqual({})
  })
})

describe('sampleAgreement', () => {
  const fight = {
    trainer: 'TRAINER_TEST',
    replace: [] as string[],
    rules: {
      SPECIES_A: [
        { if: { foe: ['SPECIES_X'], ourHpPctBelow: 50 }, do: mv('MOVE_LOW') },
        { if: { foe: ['SPECIES_X'] }, do: mv('MOVE_HIGH') },
      ],
    },
  }

  it('counts samples whose matched rule action equals the sample action', () => {
    const samples: DistillSample[] = [
      sample('SPECIES_A', 'SPECIES_X', 20, mv('MOVE_LOW')),
      sample('SPECIES_A', 'SPECIES_X', 30, mv('MOVE_HIGH')),
      sample('SPECIES_A', 'SPECIES_X', 80, mv('MOVE_HIGH')),
      sample('SPECIES_B', 'SPECIES_X', 80, mv('MOVE_LOW')),
    ]
    expect(sampleAgreement(fight, samples)).toEqual({ agree: 2, total: 4 })
  })

  it('treats a rule with turnAtMost as not matching any sample', () => {
    const turnFight = {
      trainer: 'TRAINER_TEST',
      replace: [] as string[],
      rules: {
        SPECIES_A: [
          { if: { foe: ['SPECIES_X'], turnAtMost: 5 }, do: mv('MOVE_EARLY') },
          { if: { foe: ['SPECIES_X'] }, do: mv('MOVE_LATE') },
        ],
      },
    }
    const samples: DistillSample[] = [
      sample('SPECIES_A', 'SPECIES_X', 80, mv('MOVE_EARLY')),
      sample('SPECIES_A', 'SPECIES_X', 80, mv('MOVE_LATE')),
    ]
    // The turnAtMost rule is skipped, so both samples fall to the foe-only rule.
    expect(sampleAgreement(turnFight, samples)).toEqual({ agree: 1, total: 2 })

    const onlyTurnFight = {
      trainer: 'TRAINER_TEST',
      replace: [] as string[],
      rules: {
        SPECIES_A: [{ if: { turnAtMost: 5 }, do: mv('MOVE_LATE') }],
      },
    }
    expect(sampleAgreement(onlyTurnFight, samples)).toEqual({ agree: 0, total: 2 })
  })

  it('matches onEntry and ourHpPctAtLeast against the sample', () => {
    const condFight = {
      trainer: 'TRAINER_TEST',
      replace: [] as string[],
      rules: {
        SPECIES_A: [
          { if: { onEntry: true }, do: mv('MOVE_ENTRY') },
          { if: { ourHpPctAtLeast: 50 }, do: mv('MOVE_HIGH') },
          { do: mv('MOVE_LOW') },
        ],
      },
    }
    const samples: DistillSample[] = [
      { ourSpecies: 'SPECIES_A', foeSpecies: 'SPECIES_X', ourHpPct: 10, foeHpPct: 100, action: mv('MOVE_ENTRY'), onEntry: true, foeCanKo: false, ourCanKo: false, foeFaster: false, ourAtkStage: 0, ourSpaStage: 0 },
      sample('SPECIES_A', 'SPECIES_X', 50, mv('MOVE_HIGH')),
      sample('SPECIES_A', 'SPECIES_X', 49, mv('MOVE_LOW')),
      sample('SPECIES_A', 'SPECIES_X', 80, mv('MOVE_ENTRY')),
    ]
    expect(sampleAgreement(condFight, samples)).toEqual({ agree: 3, total: 4 })
  })

  it('matches foeFaster true and false against the sample', () => {
    const fasterFight = {
      trainer: 'TRAINER_TEST',
      replace: [] as string[],
      rules: {
        SPECIES_A: [
          { if: { foe: ['SPECIES_X'], foeFaster: true }, do: mv('MOVE_FAST') },
          { if: { foe: ['SPECIES_X'] }, do: mv('MOVE_SLOW') },
        ],
      },
    }
    const samples: DistillSample[] = [
      sample('SPECIES_A', 'SPECIES_X', 80, mv('MOVE_FAST'), 100, true),
      sample('SPECIES_A', 'SPECIES_X', 80, mv('MOVE_SLOW'), 100, false),
    ]
    expect(sampleAgreement(fasterFight, samples)).toEqual({ agree: 2, total: 2 })
  })

  it('matches foeHpPctBelow against the sample', () => {
    const foeFight = {
      trainer: 'TRAINER_TEST',
      replace: [] as string[],
      rules: {
        SPECIES_A: [
          { if: { foe: ['SPECIES_X'], foeHpPctBelow: 50 }, do: mv('MOVE_LOW') },
          { if: { foe: ['SPECIES_X'] }, do: mv('MOVE_HIGH') },
        ],
      },
    }
    const samples: DistillSample[] = [
      sample('SPECIES_A', 'SPECIES_X', 80, mv('MOVE_LOW'), 20),
      sample('SPECIES_A', 'SPECIES_X', 80, mv('MOVE_HIGH'), 50),
      sample('SPECIES_A', 'SPECIES_X', 80, mv('MOVE_LOW'), 50),
    ]
    expect(sampleAgreement(foeFight, samples)).toEqual({ agree: 2, total: 3 })
  })
})

describe('formatFightResultLine', () => {
  it('appends agree at the end and keeps the leading fields unchanged', () => {
    const result: DistillFightResult = {
      fight: 3,
      trainer: 'TRAINER_TEST',
      playbook: { trainer: 'TRAINER_TEST', rules: {}, replace: [] },
      ruleCount: 7,
      roleWins: 5,
      roleGames: 6,
      playbookWins: 4,
      playbookGames: 6,
      agree: 2,
      agreeTotal: 4,
    }
    const line = formatFightResultLine(result)
    expect(line.startsWith('f3 TRAINER_TEST role 5/6 playbook 4/6 rules 7')).toBe(true)
    expect(line.endsWith('agree 2/4')).toBe(true)
  })
})

describe('parseDistillPlaybookArgs', () => {
  it('parses the documented flags and defaults', () => {
    expect(parseDistillPlaybookArgs(['--fixture', 'fix.json', '--out', 'out.json'])).toEqual({
      fixture: 'fix.json',
      out: 'out.json',
      games: 10,
      seedOffset: 0,
      daggerRounds: 0,
    })
    expect(
      parseDistillPlaybookArgs([
        '--fixture',
        'fix.json',
        '--out',
        'out.json',
        '--md',
        'out.md',
        '--games',
        '3',
        '--fights',
        '0,4,23',
        '--seed-offset',
        '1000',
      ]),
    ).toEqual({
      fixture: 'fix.json',
      out: 'out.json',
      md: 'out.md',
      games: 3,
      fights: [0, 4, 23],
      seedOffset: 1000,
      daggerRounds: 0,
    })
  })

  it('parses --train-games and --train-seed-offset and rejects zero train games', () => {
    expect(
      parseDistillPlaybookArgs([
        '--fixture', 'fix.json', '--out', 'out.json',
        '--train-games', '30', '--train-seed-offset', '50000',
      ]),
    ).toEqual({
      fixture: 'fix.json',
      out: 'out.json',
      games: 10,
      seedOffset: 0,
      trainGames: 30,
      trainSeedOffset: 50000,
      daggerRounds: 0,
    })
    expect(() =>
      parseDistillPlaybookArgs([
        '--fixture', 'fix.json', '--out', 'out.json', '--train-games', '0',
      ]),
    ).toThrow(/--train-games must be an integer >= 1/)
  })

  it('parses --dagger-rounds and rejects a negative value', () => {
    expect(
      parseDistillPlaybookArgs([
        '--fixture', 'fix.json', '--out', 'out.json', '--dagger-rounds', '2',
      ]),
    ).toEqual({
      fixture: 'fix.json',
      out: 'out.json',
      games: 10,
      seedOffset: 0,
      daggerRounds: 2,
    })
    expect(() =>
      parseDistillPlaybookArgs([
        '--fixture', 'fix.json', '--out', 'out.json', '--dagger-rounds', '-1',
      ]),
    ).toThrow(/--dagger-rounds must be an integer >= 0/)
  })

  it('rejects an unknown flag or missing --out', () => {
    expect(() =>
      parseDistillPlaybookArgs(['--fixture', 'fix.json', '--out', 'out.json', '--bogus', '1']),
    ).toThrow(/Usage:/)
    expect(() => parseDistillPlaybookArgs(['--fixture', 'fix.json'])).toThrow(/Usage:/)
  })
})

describe('distillFixture', () => {
  it(
    'distils and evaluates fight 0 on 2 games and formats the stdout lines',
    { timeout: 300_000 },
    () => {
      const result = distillFixture(data, fixture, {
        fixturePath: FIXTURE_PATH,
        games: 2,
        fights: [0],
      })
      const playbook = validatePlaybook(result.playbook)
      expect(playbook.version).toBe(1)
      expect(playbook.source).toContain(FIXTURE_PATH)
      expect(playbook.source).toContain('games=2')
      expect(playbook.source).toContain('seedOffset=0')
      expect(result.fights).toHaveLength(1)
      const fightResult = result.fights[0]!
      expect(fightResult.fight).toBe(0)
      expect(fightResult.trainer).toBe(fixture.fights[0]!.trainer)
      expect(fightResult.playbook).toBe(result.playbook.fights[0])
      expect(fightResult.ruleCount).toBe(
        Object.values(fightResult.playbook.rules).reduce((sum, rules) => sum + rules.length, 0),
      )
      expect(fightResult.roleGames).toBeGreaterThan(0)
      expect(fightResult.roleGames).toBeLessThanOrEqual(2)
      expect(fightResult.playbookGames).toBeLessThanOrEqual(2)

      const lines = formatDistillLines(result)
      expect(lines).toHaveLength(2)
      expect(lines[0]).toMatch(
        /^f0 TRAINER_SIDNEY role \d+\/\d+ playbook \d+\/\d+ rules \d+ agree \d+\/\d+$/,
      )
      expect(lines[1]).toMatch(/^total role \d+\/\d+ playbook \d+\/\d+ rules \d+ agree \d+\/\d+$/)
    },
  )
})

describe('distillFixture DAgger rounds', () => {
  it(
    'daggerRounds 0 leaves the playbook deep-equal to the default output',
    { timeout: 300_000 },
    () => {
      const base = distillFixture(data, fixture, {
        fixturePath: FIXTURE_PATH,
        games: 1,
        fights: [0],
      })
      const explicit = distillFixture(data, fixture, {
        fixturePath: FIXTURE_PATH,
        games: 1,
        fights: [0],
        daggerRounds: 0,
      })
      expect(explicit.playbook).toEqual(base.playbook)
      expect(explicit.fights).toEqual(base.fights)
      expect(explicit.fights[0]!.daggerSamples).toBeUndefined()
      expect(formatDistillLines(explicit)[0]).not.toContain('dagger')
    },
  )

  it(
    'adds role-labelled samples and leaves a valid playbook with daggerRounds 1',
    { timeout: 300_000 },
    () => {
      const result = distillFixture(data, fixture, {
        fixturePath: FIXTURE_PATH,
        games: 1,
        fights: [0],
        daggerRounds: 1,
      })
      const playbook = validatePlaybook(result.playbook)
      expect(playbook.version).toBe(1)
      const fightResult = result.fights[0]!
      expect(fightResult.daggerSamples).toBeGreaterThan(0)
      const lines = formatDistillLines(result)
      expect(lines[0]).toMatch(/ dagger \d+ agree \d+\/\d+$/)
      expect(lines[0]).toContain(` dagger ${fightResult.daggerSamples}`)
      expect(lines[1]).not.toContain('dagger')
    },
  )

  it(
    'labels tree decisions on clones without changing the tree game',
    { timeout: 300_000 },
    () => {
      const fight = fixture.fights[0]!
      const setup = buildFightSetup(data, fight)
      const treePlaybook = distillFight(
        { trainer: fight.trainer, team: fight.team.map((member) => member.species) },
        [],
      )
      const seed = gameSeed(0, 1)
      const { policy, replacement } = createPlaybookPolicy(
        { version: 1, fights: [treePlaybook] },
        fight.trainer,
      )
      const plain = playSetupBattle(setup, seed, { policy, playerReplacement: replacement })
      const labelled = playDaggerGame(setup, seed, treePlaybook)
      expect(labelled.outcome).toBe(plain.outcome)
      expect(labelled.turns).toBe(plain.turns)
      expect(labelled.game.samples.length).toBeGreaterThan(0)
      expect(labelled.game.won).toBe(true)
    },
  )
})
