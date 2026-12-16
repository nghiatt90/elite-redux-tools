// Distils the role policy's observed play into a per-fight playbook decision
// tree, then evaluates the tree on the same seeds. Pure and headless: no React,
// no node:fs.

import { selectedFightIndices, playRoleFixtureGame } from './evalFixture'
import type { PlayerChoice } from './expectimax'
import type { SimDataBundle } from './loadSimData'
import {
  createPlaybookPolicy,
  validatePlaybook,
  type Playbook,
  type PlaybookAction,
  type PlaybookFight,
  type PlaybookRule,
} from './playbook'
import {
  buildFightSetup,
  gameSeed,
  playSetupBattle,
  type ComparisonGameRecord,
  type PolicyComparisonFixture,
} from './policyComparison'
import { moveIdOf } from './rolePolicy'
import type { BattleSession } from './session'

/** One turn's observed decision. `ourHpPct` is the integer percentage
 * `Math.floor(hp * 100 / maxHp)`, which compares `< 50` exactly like the
 * playbook condition's `ourHpPctBelow: 50`. */
export interface DistillSample {
  ourSpecies: string
  foeSpecies: string
  ourHpPct: number
  action: PlaybookAction
}

/** One completed game's record for a fight. `replacements` lists, in order,
 * the species my side sent in as faint replacements. */
export interface DistillGame {
  won: boolean
  samples: DistillSample[]
  replacements: string[]
}

export interface DistillFightSpec {
  trainer: string
  team: string[]
}

function actionKey(action: PlaybookAction): string {
  return 'move' in action ? `move:${action.move}` : `switch:${action.switch}`
}

function actionsEqual(a: PlaybookAction, b: PlaybookAction): boolean {
  return actionKey(a) === actionKey(b)
}

/** Majority action; ties break by first occurrence in `samples`. */
function majorityAction(samples: readonly DistillSample[]): PlaybookAction | null {
  const counts = new Map<string, { action: PlaybookAction; count: number; first: number }>()
  for (let i = 0; i < samples.length; i++) {
    const sample = samples[i]!
    const key = actionKey(sample.action)
    const entry = counts.get(key)
    if (entry) {
      entry.count++
    } else {
      counts.set(key, { action: sample.action, count: 1, first: i })
    }
  }
  let best: { action: PlaybookAction; count: number; first: number } | null = null
  for (const entry of counts.values()) {
    if (
      best === null ||
      entry.count > best.count ||
      (entry.count === best.count && entry.first < best.first)
    ) {
      best = entry
    }
  }
  return best?.action ?? null
}

/** The foe list when `rule` has only a `foe` condition, else null. */
function foeOnlyList(rule: PlaybookRule): string[] | null {
  if (!rule.if || rule.note !== undefined) return null
  const keys = Object.keys(rule.if)
  if (keys.length !== 1 || keys[0] !== 'foe') return null
  return rule.if.foe ?? null
}

function mergeConsecutiveFoeRules(rules: readonly PlaybookRule[]): PlaybookRule[] {
  const out: PlaybookRule[] = []
  for (const rule of rules) {
    const prev = out[out.length - 1]
    const prevFoes = prev ? foeOnlyList(prev) : null
    const foes = foeOnlyList(rule)
    if (prev && prevFoes && foes && actionsEqual(prev.do, rule.do)) {
      const union = [...prevFoes]
      for (const foe of foes) {
        if (!union.includes(foe)) union.push(foe)
      }
      out[out.length - 1] = { if: { foe: union }, do: prev.do }
    } else {
      out.push(rule)
    }
  }
  return out
}

function orderReplacements(
  team: readonly string[],
  selectedGames: readonly DistillGame[],
): string[] {
  const counts = new Map<string, number>()
  const firstSeen = new Map<string, number>()
  let seen = 0
  for (const game of selectedGames) {
    for (const species of game.replacements) {
      counts.set(species, (counts.get(species) ?? 0) + 1)
      if (!firstSeen.has(species)) firstSeen.set(species, seen++)
    }
  }
  const teamOrder: string[] = []
  for (const species of team) {
    if (!teamOrder.includes(species)) teamOrder.push(species)
  }
  const teamRank = new Map<string, number>()
  for (let i = 0; i < teamOrder.length; i++) teamRank.set(teamOrder[i]!, i)
  const rank = (species: string): number =>
    teamRank.get(species) ?? teamOrder.length + (firstSeen.get(species) ?? 0)

  const observed = [...counts.keys()].sort((a, b) => {
    const countDiff = (counts.get(b) ?? 0) - (counts.get(a) ?? 0)
    if (countDiff !== 0) return countDiff
    return rank(a) - rank(b)
  })
  const out = [...observed]
  for (const species of teamOrder) {
    if (!out.includes(species)) out.push(species)
  }
  return out
}

/** Pure distillation: builds one fight's playbook from its played games. */
export function distillFight(
  spec: DistillFightSpec,
  games: readonly DistillGame[],
): PlaybookFight {
  const wonGames = games.filter((game) => game.won)
  const selected = wonGames.length > 0 ? wonGames : games

  interface SpeciesBucket {
    samples: DistillSample[]
    foes: Map<string, DistillSample[]>
  }
  const buckets = new Map<string, SpeciesBucket>()
  for (const game of selected) {
    for (const sample of game.samples) {
      let bucket = buckets.get(sample.ourSpecies)
      if (!bucket) {
        bucket = { samples: [], foes: new Map() }
        buckets.set(sample.ourSpecies, bucket)
      }
      bucket.samples.push(sample)
      let cell = bucket.foes.get(sample.foeSpecies)
      if (!cell) {
        cell = []
        bucket.foes.set(sample.foeSpecies, cell)
      }
      cell.push(sample)
    }
  }

  const rules: Record<string, PlaybookRule[]> = {}
  for (const [ourSpecies, bucket] of buckets) {
    const generated: PlaybookRule[] = []
    for (const [foeSpecies, cell] of bucket.foes) {
      const low = cell.filter((sample) => sample.ourHpPct < 50)
      const high = cell.filter((sample) => sample.ourHpPct >= 50)
      const cellMajority = majorityAction(cell)
      if (!cellMajority) continue
      const lowMajority = majorityAction(low)
      const highMajority = majorityAction(high)
      if (
        low.length >= 4 &&
        high.length >= 4 &&
        lowMajority !== null &&
        highMajority !== null &&
        !actionsEqual(lowMajority, highMajority)
      ) {
        generated.push({
          if: { foe: [foeSpecies], ourHpPctBelow: 50 },
          do: lowMajority,
        })
        generated.push({ if: { foe: [foeSpecies] }, do: highMajority })
      } else {
        generated.push({ if: { foe: [foeSpecies] }, do: cellMajority })
      }
    }
    const merged = mergeConsecutiveFoeRules(generated)
    const overall = majorityAction(bucket.samples)
    if (overall) merged.push({ do: overall })
    rules[ourSpecies] = merged
  }

  return {
    trainer: spec.trainer,
    rules,
    replace: orderReplacements(spec.team, selected),
  }
}

export interface DistillFixtureOptions {
  fixturePath: string
  games: number
  seedOffset?: number
  fights?: number[]
  maxTurns?: number
}

export interface DistillFightResult {
  fight: number
  trainer: string
  playbook: PlaybookFight
  ruleCount: number
  roleWins: number
  roleGames: number
  playbookWins: number
  playbookGames: number
}

export interface DistillFixtureResult {
  playbook: Playbook
  fights: DistillFightResult[]
}

export function ruleCountOf(fight: PlaybookFight): number {
  let count = 0
  for (const rules of Object.values(fight.rules)) count += rules.length
  return count
}

function actionOfChoice(session: BattleSession, choice: PlayerChoice | null): PlaybookAction | null {
  if (!choice) return null
  if (choice.action.action === 'USE_MOVE') {
    const moveId = moveIdOf(choice)
    return moveId ? { move: moveId } : null
  }
  if (choice.action.action === 'SWITCH') {
    const slot = choice.switchTo
    if (slot === undefined) return null
    const species = session.state.sides[0].party[slot]?.speciesId
    return species ? { switch: species } : null
  }
  return null
}

/** Plays the role-policy games on the fixture's seeds, distils each fight's
 * playbook, then plays the same seeds with that playbook policy and counts
 * wins. */
export function distillFixture(
  data: SimDataBundle,
  fixture: PolicyComparisonFixture,
  options: DistillFixtureOptions,
): DistillFixtureResult {
  const { fixturePath, games } = options
  const seedOffset = options.seedOffset ?? 0
  const indices = selectedFightIndices(fixture, options.fights)
  const maxTurnsOption = options.maxTurns !== undefined ? { maxTurns: options.maxTurns } : {}
  const results: DistillFightResult[] = []

  for (const index of indices) {
    const fight = fixture.fights[index]
    if (!fight) throw new Error(`distillFixture: fight index ${index} is out of range`)
    const setup = buildFightSetup(data, fight)

    const sampledGames: DistillGame[] = []
    let roleWins = 0
    let roleGames = 0
    for (let game = 1; game <= games; game++) {
      const seed = gameSeed(seedOffset, game)
      const samples: DistillSample[] = []
      const replacements: string[] = []
      let record: ComparisonGameRecord
      try {
        record = playRoleFixtureGame(setup, seed, {
          ...maxTurnsOption,
          onDecision: (session, _turn, choice) => {
            const our = session.state.battlers[0]
            const foe = session.state.battlers[1]
            if (!our || !foe || our.mon.hp <= 0) return
            const ourSpecies = our.mon.speciesId
            const foeSpecies = foe.mon.speciesId
            if (!ourSpecies || !foeSpecies) return
            const action = actionOfChoice(session, choice)
            if (!action) return
            const ourHpPct =
              our.mon.maxHp > 0 ? Math.floor((our.mon.hp * 100) / our.mon.maxHp) : 0
            samples.push({ ourSpecies, foeSpecies, ourHpPct, action })
          },
          onReplacement: (state, battlerId, slot) => {
            if ((battlerId & 1) !== 0) return
            const battler = state.battlers[battlerId]
            if ((battler?.mon.hp ?? 0) > 0) return
            const species = state.sides[battlerId & 1].party[slot]?.speciesId
            if (species) replacements.push(species)
          },
        })
      } catch {
        continue
      }
      roleGames++
      if (record.won) roleWins++
      sampledGames.push({ won: record.won, samples, replacements })
    }

    const fightPlaybook = distillFight(
      {
        trainer: fight.trainer,
        team: fight.team.map((member) => member.species),
      },
      sampledGames,
    )

    // Evaluate on a single-fight playbook: fixture trainers can repeat (Glacia
    // has an attack and a stall fight) and createPlaybookPolicy looks a fight
    // up by trainer alone.
    const singleFightPlaybook: Playbook = { version: 1, fights: [fightPlaybook] }
    const { policy, replacement } = createPlaybookPolicy(singleFightPlaybook, fight.trainer)
    let playbookWins = 0
    let playbookGames = 0
    for (let game = 1; game <= games; game++) {
      const seed = gameSeed(seedOffset, game)
      try {
        const result = playSetupBattle(setup, seed, {
          policy,
          playerReplacement: replacement,
          ...maxTurnsOption,
        })
        playbookGames++
        if (result.outcome === 'WON') playbookWins++
      } catch {
        continue
      }
    }

    results.push({
      fight: index,
      trainer: fight.trainer,
      playbook: fightPlaybook,
      ruleCount: ruleCountOf(fightPlaybook),
      roleWins,
      roleGames,
      playbookWins,
      playbookGames,
    })
  }

  const playbook = validatePlaybook({
    version: 1,
    source: `fixture=${fixturePath} games=${games} seedOffset=${seedOffset}`,
    fights: results.map((result) => result.playbook),
  })
  return { playbook, fights: results }
}

export function formatFightResultLine(result: DistillFightResult): string {
  return `f${result.fight} ${result.trainer} role ${result.roleWins}/${result.roleGames} playbook ${result.playbookWins}/${result.playbookGames} rules ${result.ruleCount}`
}

export function formatTotalLine(results: readonly DistillFightResult[]): string {
  let roleWins = 0
  let roleGames = 0
  let playbookWins = 0
  let playbookGames = 0
  let rules = 0
  for (const result of results) {
    roleWins += result.roleWins
    roleGames += result.roleGames
    playbookWins += result.playbookWins
    playbookGames += result.playbookGames
    rules += result.ruleCount
  }
  return `total role ${roleWins}/${roleGames} playbook ${playbookWins}/${playbookGames} rules ${rules}`
}

export function formatDistillLines(result: DistillFixtureResult): string[] {
  return [...result.fights.map(formatFightResultLine), formatTotalLine(result.fights)]
}
