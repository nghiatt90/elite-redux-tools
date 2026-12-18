// Set solver: given a fixed team of species and one boss fight, search each member's
// ability, item, nature, EV spread and moves for the set that wins most often.
//
// Fitness is the win rate over a fixed list of seeds (the same seeds for every candidate, so
// candidates are compared on the same dice), plus a small tie-breaker from how healthy the
// two sides were at the end, so a search can climb through teams that never win yet.
// Evaluation is injected (`FitnessEvaluator`) so the same search runs single-threaded in a
// test or across a worker pool from a CLI.

import type { StatKey } from '../../types'
import { battleTypeFlagsFor, type BattleFormat } from './battleFormat'
import { BATTLE_TYPE_DOUBLE } from '../constants'
import { playExpectimaxBattle } from './expectimax'
import { buildPlayerParty, type PlayerMonSpec } from './buildParty'
import { eventsForFight } from './battleEventSetup'
import type { ChainSpec } from './chains'
import { runChainStages } from './chainRun'
import { fightSpecFor, type FightSpec } from './fightSpec'
import type { EncounterBattleEvent, SimDataBundle } from './loadSimData'
import { isEligibleMove } from './verifiedMoveEffects'

export type Team = PlayerMonSpec[]

export interface Fitness {
  winRate: number
  /** Mean end-of-battle position score, squashed into [-1, 1]. */
  meanScore: number
  games: number
}

export function fitnessValue(f: Fitness): number {
  return f.winRate + 0.02 * f.meanScore
}

/** Scores teams against one fixed fight. `games` seeded battles per team. */
export type FitnessEvaluator = (teams: Team[], games: number) => Promise<Fitness[]>

export const EV_TEMPLATES: Record<string, Partial<Record<StatKey, number>>> = {
  atkSpe: { atk: 252, spe: 252, hp: 4 },
  spaSpe: { spatk: 252, spe: 252, hp: 4 },
  hpAtk: { hp: 252, atk: 252, def: 4 },
  hpSpa: { hp: 252, spatk: 252, spdef: 4 },
  hpDef: { hp: 252, def: 252, spdef: 4 },
  hpSpd: { hp: 252, spdef: 252, def: 4 },
  atkDef: { atk: 252, def: 252, hp: 4 },
  spaSpd: { spatk: 252, spdef: 252, hp: 4 },
}

export const NATURES = [
  'NATURE_HARDY',
  'NATURE_ADAMANT',
  'NATURE_JOLLY',
  'NATURE_MODEST',
  'NATURE_TIMID',
  'NATURE_BOLD',
  'NATURE_CALM',
  'NATURE_IMPISH',
  'NATURE_CAREFUL',
]

export const ITEM_POOL = [
  'ITEM_LIFE_ORB',
  'ITEM_LEFTOVERS',
  'ITEM_FOCUS_SASH',
  'ITEM_CHOICE_BAND',
  'ITEM_CHOICE_SPECS',
  'ITEM_CHOICE_SCARF',
  'ITEM_ASSAULT_VEST',
  'ITEM_EVIOLITE',
  'ITEM_SITRUS_BERRY',
  'ITEM_LUM_BERRY',
  'ITEM_ROCKY_HELMET',
  'ITEM_WEAKNESS_POLICY',
  'ITEM_SHELL_BELL',
  'ITEM_EXPERT_BELT',
  'ITEM_HEAVY_DUTY_BOOTS',
  'ITEM_SCOPE_LENS',
  'ITEM_BOOSTER_ENERGY',
  'ITEM_LIGHT_CLAY',
  'ITEM_COVERT_CLOAK',
  'ITEM_SALAC_BERRY',
]

export const UTILITY_MOVES = new Set([
  'MOVE_SWORDS_DANCE',
  'MOVE_NASTY_PLOT',
  'MOVE_CALM_MIND',
  'MOVE_DRAGON_DANCE',
  'MOVE_BULK_UP',
  'MOVE_AGILITY',
  'MOVE_IRON_DEFENSE',
  'MOVE_RECOVER',
  'MOVE_ROOST',
  'MOVE_SOFT_BOILED',
  'MOVE_SLACK_OFF',
  'MOVE_REST',
  'MOVE_PROTECT',
  'MOVE_SUBSTITUTE',
  'MOVE_TOXIC',
  'MOVE_WILL_O_WISP',
  'MOVE_THUNDER_WAVE',
  'MOVE_STEALTH_ROCK',
  'MOVE_SPIKES',
  'MOVE_REFLECT',
  'MOVE_LIGHT_SCREEN',
  'MOVE_TAILWIND',
  'MOVE_TRICK_ROOM',
  'MOVE_PARTING_SHOT',
  'MOVE_KNOCK_OFF',
  'MOVE_U_TURN',
  'MOVE_VOLT_SWITCH',
  'MOVE_BATON_PASS',
  'MOVE_HEALING_WISH',
  'MOVE_TAUNT',
  'MOVE_ENCORE',
])

function learnableMoves(data: SimDataBundle, speciesId: string, level: number): string[] {
  const species = data.speciesById.get(speciesId)
  const learnset = species?.learnset as
    | { levelUp?: Array<{ level: number; moves: string[] }>; tutor?: string[] }
    | undefined
  const moves = new Set<string>()
  for (const entry of learnset?.levelUp ?? []) if (entry.level <= level) for (const m of entry.moves) moves.add(m)
  for (const m of learnset?.tutor ?? []) moves.add(m)
  return [...moves]
}

/**
 * Two moves that differ only in split (and contact), such as Giga Impact and Hyper Beam, are the same move
 * for a mon whose attacking stats are lopsided: the one that uses its stronger stat is better in practice.
 * The weaker-split twin is dropped when the stronger stat is at least 1.25x the other. This only removes
 * moves that are dominated for the species; it does not rank by effect.
 */
function dropDominatedSplits(
  data: SimDataBundle,
  speciesId: string,
  moves: Array<{ id: string; rank: number }>,
): Array<{ id: string; rank: number }> {
  const stats = data.speciesById.get(speciesId)?.baseStats as Record<StatKey, number> | undefined
  if (!stats) return moves
  const strong: 'PHYSICAL' | 'SPECIAL' | null =
    stats.atk >= stats.spatk * 1.25 ? 'PHYSICAL' : stats.spatk >= stats.atk * 1.25 ? 'SPECIAL' : null
  if (!strong) return moves

  const keyOf = (id: string): string => {
    const m = data.dataContext.move(id) as unknown as Record<string, unknown>
    return JSON.stringify([m.type, m.type2, m.power, m.accuracy, m.effect, m.priority, m.target, m.hitCount, m.argument])
  }
  const splitOf = (id: string): string | null | undefined => data.dataContext.move(id)?.split
  const hasStrongTwin = new Set<string>()
  const byKey = new Map<string, string[]>()
  for (const { id } of moves) {
    const k = keyOf(id)
    byKey.set(k, [...(byKey.get(k) ?? []), id])
  }
  for (const ids of byKey.values()) {
    if (ids.some((id) => splitOf(id) === strong)) {
      for (const id of ids) if (splitOf(id) !== strong) hasStrongTwin.add(id)
    }
  }
  return moves.filter((m) => !hasStrongTwin.has(m.id))
}

/** Moves worth considering for a species: its strongest damaging moves plus the utility whitelist. */
export function candidateMoves(
  data: SimDataBundle,
  speciesId: string,
  level: number,
  damagingCount = 40,
  options: { wide: boolean } = { wide: false },
): string[] {
  const species = data.speciesById.get(speciesId)
  const ownTypes = new Set(((species?.types ?? []) as string[]).map((t) => t.replace('TYPE_', '')))
  const learnable = learnableMoves(data, speciesId, level)

  const damaging: Array<{ id: string; rank: number }> = []
  const utility: string[] = []
  const gatedOthers: string[] = []
  for (const id of learnable) {
    const move = data.dataContext.move(id)
    if (!move) continue
    if (UTILITY_MOVES.has(id)) {
      utility.push(id)
      continue
    }
    if (!move.power || move.power <= 1) {
      if (options.wide && isEligibleMove(move)) gatedOthers.push(id)
      continue
    }
    const stab = ownTypes.has((move.type ?? '').replace('TYPE_', '')) ? 1.5 : 1
    const accuracy = move.accuracy && move.accuracy > 0 ? move.accuracy / 100 : 1
    damaging.push({ id, rank: move.power * stab * accuracy })
  }
  damaging.sort((a, b) => b.rank - a.rank)
  const kept = dropDominatedSplits(data, speciesId, damaging)
  const head = kept.slice(0, damagingCount).map((d) => d.id)
  if (!options.wide) return [...head, ...utility]
  return [...head, ...utility.filter((id) => isEligibleMove(data.dataContext.move(id)!)), ...gatedOthers]
}

/** A sensible starting set: the four best-ranked damaging moves, Life Orb, a stat-appropriate nature and EVs. */
export function defaultSet(
  data: SimDataBundle,
  requestedSpecies: string,
  level: number,
  allowedStones: ReadonlySet<string>,
  wide = false,
): PlayerMonSpec {
  const speciesId = megaFormsFor(data, requestedSpecies, allowedStones)[0] ?? requestedSpecies
  const species = data.speciesById.get(speciesId)
  const stats = species?.baseStats as Record<StatKey, number>
  const physical = (stats?.atk ?? 0) >= (stats?.spatk ?? 0)
  const pool = candidateMoves(data, speciesId, level, 24, { wide }).filter((m) => !UTILITY_MOVES.has(m))
  const moves: string[] = []
  const usedTypes = new Map<string, number>()
  while (moves.length < 4 && moves.length < pool.length) {
    let best = ''
    let bestScore = -1
    for (let i = 0; i < pool.length; i++) {
      const id = pool[i]
      if (moves.includes(id)) continue
      // pool is already sorted best-first; discount a type that is already covered so the set is not four Normals
      const type = data.dataContext.move(id)?.type ?? ''
      const score = (pool.length - i) * (usedTypes.has(type) ? 0.6 : 1)
      if (score > bestScore) {
        bestScore = score
        best = id
      }
    }
    moves.push(best)
    const type = data.dataContext.move(best)?.type ?? ''
    usedTypes.set(type, (usedTypes.get(type) ?? 0) + 1)
  }
  while (moves.length < 4) moves.push('')
  return {
    species: speciesId,
    level,
    nature: physical ? 'NATURE_ADAMANT' : 'NATURE_MODEST',
    evs: physical ? EV_TEMPLATES.atkSpe : EV_TEMPLATES.spaSpe,
    ability: (species?.abilities as string[] | undefined)?.[0] ?? null,
    item: speciesId === requestedSpecies ? 'ITEM_LIFE_ORB' : null,
    moves: moves.map((m) => (m === '' ? null : m)),
  }
}

/**
 * Mega forms of `speciesId`. Under Permanent Mega Mode a mon whose stone is in the bag is simply its
 * Mega species outside battle too (GetFormChangeForMon, src/pokemon.c:6019-6021; UndoMegaEvolution
 * returns early, src/battle_util.c:8192), so a Mega form is a species choice and uses no held item.
 */
export function megaFormsFor(data: SimDataBundle, speciesId: string, allowedStones: ReadonlySet<string>): string[] {
  const forms: string[] = []
  for (const s of data.speciesById.values()) {
    for (const m of (s.megas ?? []) as Array<{ from: string; item: string }>) {
      if (m.from === speciesId && allowedStones.has(m.item)) forms.push(s.id as string)
    }
  }
  return forms
}

/** The base species a form belongs to (itself when it is not a Mega form). */
export function baseSpeciesOf(data: SimDataBundle, speciesId: string): string {
  const megas = (data.speciesById.get(speciesId)?.megas ?? []) as Array<{ from: string }>
  return megas[0]?.from ?? speciesId
}

/** Every one-attribute change of one team member. */
export function neighbours(
  data: SimDataBundle,
  team: Team,
  index: number,
  allowedStones: ReadonlySet<string>,
  wide = false,
): Team[] {
  const base = team[index]
  const out: Team[] = []
  const replace = (patch: Partial<PlayerMonSpec>): void => {
    const copy = team.map((m) => ({ ...m, moves: [...m.moves] }))
    copy[index] = { ...base, moves: [...base.moves], ...patch }
    out.push(copy)
  }

  const baseSpecies = baseSpeciesOf(data, base.species)
  for (const form of [baseSpecies, ...megaFormsFor(data, baseSpecies, allowedStones)]) {
    if (form !== base.species) {
      const formData = data.speciesById.get(form)
      replace({ species: form, ability: (formData?.abilities as string[] | undefined)?.[0] ?? null })
    }
  }
  const species = data.speciesById.get(base.species)
  for (const ability of (species?.abilities as string[] | undefined) ?? []) {
    if (ability && ability !== base.ability) replace({ ability })
  }
  for (const item of ITEM_POOL) {
    if (item !== base.item && data.itemsById.has(item)) replace({ item })
  }
  for (const nature of NATURES) if (nature !== base.nature) replace({ nature })
  for (const [name, evs] of Object.entries(EV_TEMPLATES)) {
    void name
    if (JSON.stringify(evs) !== JSON.stringify(base.evs)) replace({ evs })
  }
  const pool = candidateMoves(data, base.species, base.level ?? 50, 40, { wide })
  for (let slot = 0; slot < 4; slot++) {
    for (const move of pool) {
      if (base.moves.includes(move)) continue
      const moves = [...base.moves]
      moves[slot] = move
      replace({ moves })
    }
  }
  return out
}

export interface SearchOptions {
  /** Cheap games used to screen neighbours. */
  screenGames: number
  /** Games used to confirm a finalist against the incumbent. */
  confirmGames: number
  /** Neighbours that survive screening. */
  finalists: number
  /** Full passes over the team. */
  passes: number
  /** Minimum fitness gain to accept a change. */
  epsilon: number
  /** Cap on neighbours screened per member per pass (random subset when exceeded). */
  maxNeighbours: number
  /** Mega stones the player owns at this point of the game; a Mega form needs its stone in the bag. */
  allowedStones: ReadonlySet<string>
  widePool?: boolean
  onProgress?: (message: string) => void
}

export const DEFAULT_SEARCH: SearchOptions = {
  screenGames: 4,
  confirmGames: 16,
  finalists: 3,
  passes: 2,
  epsilon: 0.01,
  maxNeighbours: 120,
  allowedStones: new Set<string>(),
}

export function shuffled<T>(items: T[], seed: number): T[] {
  const arr = [...items]
  let s = seed >>> 0
  for (let i = arr.length - 1; i > 0; i--) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    const j = s % (i + 1)
    ;[arr[i], arr[j]] = [arr[j], arr[i]]
  }
  return arr
}

/** Coordinate ascent: for each member, screen its neighbours cheaply, confirm the best few, keep any real gain. */
export async function improveTeam(
  data: SimDataBundle,
  start: Team,
  evaluate: FitnessEvaluator,
  options: SearchOptions = DEFAULT_SEARCH,
): Promise<{ team: Team; fitness: Fitness }> {
  const log = options.onProgress ?? (() => {})
  let team = start
  let [current] = await evaluate([team], options.confirmGames)
  log(`start: win ${current.winRate.toFixed(2)} score ${current.meanScore.toFixed(2)}`)

  for (let pass = 0; pass < options.passes; pass++) {
    let changed = false
    for (let index = 0; index < team.length; index++) {
      const all = neighbours(data, team, index, options.allowedStones, options.widePool ?? false)
      const candidates = all.length > options.maxNeighbours ? shuffled(all, pass * 131 + index).slice(0, options.maxNeighbours) : all
      const [incumbentScreen] = await evaluate([team], options.screenGames)
      const screened = await evaluate(candidates, options.screenGames)
      const ranked = screened
        .map((fit, i) => ({ fit, team: candidates[i] }))
        .filter((c) => fitnessValue(c.fit) >= fitnessValue(incumbentScreen) - 0.001)
        .sort((a, b) => fitnessValue(b.fit) - fitnessValue(a.fit))
        .slice(0, options.finalists)
      if (ranked.length === 0) continue

      const confirmed = await evaluate(
        ranked.map((r) => r.team),
        options.confirmGames,
      )
      let bestIndex = -1
      let bestValue = fitnessValue(current) + options.epsilon
      confirmed.forEach((fit, i) => {
        if (fitnessValue(fit) > bestValue) {
          bestValue = fitnessValue(fit)
          bestIndex = i
        }
      })
      if (bestIndex >= 0) {
        team = ranked[bestIndex].team
        current = confirmed[bestIndex]
        changed = true
        log(`pass ${pass} member ${index} (${team[index].species}): win ${current.winRate.toFixed(2)} score ${current.meanScore.toFixed(2)}`)
      }
    }
    if (!changed) break
  }
  return { team, fitness: current }
}

export function isDoubleFight(format: BattleFormat): boolean {
  return (battleTypeFlagsFor(format) & BATTLE_TYPE_DOUBLE) !== 0
}

export const TOP_K_CAVEAT =
  'Double fight joint choices are pruned to the top 4 moves plus the best switch per battler, so the win rate is a lower-bound heuristic and may miss optimal lines.'

export function fightCaveats(spec: Pick<FightSpec, 'format'>): string[] {
  return isDoubleFight(spec.format) ? [TOP_K_CAVEAT] : []
}

/** Scores teams in this thread: `games` battles per team, game `g` on seed `seedOffset + g * 1000`. */
export function createLocalEvaluator(
  data: SimDataBundle,
  trainer: import('./loadSimData').TrainerData,
  tier: 'ace' | 'elite' | 'hell' = 'elite',
  expectimax?: import('./expectimax').ExpectimaxOptions,
  options?: {
    levelCap?: number
    ignoreCap?: boolean
    fightSpec?: Pick<FightSpec, 'format' | 'inverseBattle' | 'battleEvents' | 'startFieldEffects'>
  },
): FitnessEvaluator {
  return async (teams, games) =>
    teams.map((team) => scoreTeam(data, trainer, tier, team, games, expectimax, undefined, undefined, options))
}

export function scoreTeam(
  data: SimDataBundle,
  trainer: import('./loadSimData').TrainerData,
  tier: 'ace' | 'elite' | 'hell',
  team: Team,
  games: number,
  expectimax?: import('./expectimax').ExpectimaxOptions,
  seedOffset = 0,
  battleEvents?: Array<{ event: string; data0: number | null; data1: number | null }>,
  options?: {
    levelCap?: number
    ignoreCap?: boolean
    fightSpec?: Pick<FightSpec, 'format' | 'inverseBattle' | 'battleEvents' | 'startFieldEffects'>
  },
): Fitness {
  const level = Math.max(...team.map((m) => m.level ?? 50))
  const party = buildPlayerParty(team, level, data, options)
  let wins = 0
  let scoreSum = 0
  const isDouble = Boolean(options?.fightSpec && isDoubleFight(options.fightSpec.format))
  const specEvents = options?.fightSpec?.battleEvents ?? []
  const mergedEvents =
    battleEvents !== undefined || specEvents.length > 0
      ? [
          ...(battleEvents ?? []),
          ...specEvents.filter(
            (e) => !(battleEvents ?? []).some((b) => b.event === e.event && b.data0 === e.data0 && b.data1 === e.data1),
          ),
        ]
      : undefined
  for (let g = 1; g <= games; g++) {
    const result = isDouble
      ? playExpectimaxBattle({
          data,
          playerParty: party,
          opponentTrainer: trainer,
          tier,
          seed: seedOffset + g * 1000,
          expectimax,
          battleEvents: mergedEvents,
          format: options!.fightSpec!.format,
          inverseBattle: options!.fightSpec!.inverseBattle,
          startFieldEffects: options!.fightSpec!.startFieldEffects,
        })
      : playExpectimaxBattle({
          data,
          playerParty: party,
          opponentTrainer: trainer,
          tier,
          seed: seedOffset + g * 1000,
          expectimax,
          battleEvents: mergedEvents,
          inverseBattle: options?.fightSpec?.inverseBattle,
          startFieldEffects: options?.fightSpec?.startFieldEffects,
        })
    if (result.outcome === 'WON') wins++
    scoreSum += Math.max(-1, Math.min(1, result.finalScore / 6))
  }
  return { winRate: wins / games, meanScore: scoreSum / games, games }
}

/** One stage's `battleEvents`, already filtered by the guards active at that stage. */
export type StageEvents = Array<Array<{ event: string; data0: number | null; data1: number | null }>>

/** Resolves every stage's FightSpec from fightSpecFor. */
function chainStageSpecs(data: SimDataBundle, chain: ChainSpec): FightSpec[] {
  return chain.stages.map((stage, index) => {
    const id = stage.trainerIds[0]!
    const trainer = data.trainersById.get(id)
    if (!trainer) throw new Error(`unknown trainer ${id}`)
    return fightSpecFor(data, id, stage.format === 'tag' ? { juanStage: (index + 1) as 1 | 2 } : undefined)
  })
}

export function chainCaveats(data: SimDataBundle, chain: ChainSpec): string[] {
  const specs = chainStageSpecs(data, chain)
  for (const spec of specs) {
    const caveats = fightCaveats(spec)
    if (caveats.length > 0) return caveats
  }
  return []
}

/**
 * Each stage's events, with the guards seeing every trainer beaten earlier in the chain
 * (`eventsForFight` drops a `!defeated(TRAINER_X)` row once X is in the set; chains-plan
 * decision 7).
 */
export function chainStageEvents(
  chain: ChainSpec,
  map: string,
  battleEvents: EncounterBattleEvent[],
): StageEvents {
  const defeatedSoFar = new Set<string>()
  return chain.stages.map((stage) => {
    const events = eventsForFight(battleEvents, map, defeatedSoFar).events
    for (const id of stage.trainerIds) defeatedSoFar.add(id)
    return events.map((e) => ({ event: e.event, data0: e.data0, data1: e.data1 }))
  })
}

/**
 * Scores a team against a no-heal chain (chains-plan decision 4): stage k of game g uses
 * seed `seedOffset + g * 1000 + k`, the party carries between stages via `carryParty`, and
 * a loss, draw or turn-out ends the game, its unplayed stages scoring the clamp floor -1.
 */
export function scoreChain(
  data: SimDataBundle,
  chain: ChainSpec,
  tier: 'ace' | 'elite' | 'hell',
  team: Team,
  games: number,
  expectimax?: import('./expectimax').ExpectimaxOptions,
  seedOffset = 0,
  _stageEvents?: StageEvents,
): Fitness {
  const specs = chainStageSpecs(data, chain)
  const level = Math.max(...team.map((m) => m.level ?? 50))
  const startParty = buildPlayerParty(team, level, data)
  let wins = 0
  let scoreSum = 0
  for (let g = 1; g <= games; g++) {
    const run = runChainStages(specs.length, startParty, undefined, (k, party, leadIndex) => {
      const spec = specs[k - 1]!
      const isDouble = isDoubleFight(spec.format)
      return isDouble
        ? playExpectimaxBattle({
            data,
            playerParty: party,
            opponentTrainer: spec.opponentTrainer,
            tier,
            seed: seedOffset + g * 1000 + k,
            expectimax,
            battleEvents: spec.battleEvents,
            leadIndex,
            format: spec.format,
            inverseBattle: spec.inverseBattle,
            startFieldEffects: spec.startFieldEffects,
            partyCarried: k > 1,
          })
        : playExpectimaxBattle({
            data,
            playerParty: party,
            opponentTrainer: spec.opponentTrainer,
            tier,
            seed: seedOffset + g * 1000 + k,
            expectimax,
            battleEvents: spec.battleEvents,
            leadIndex,
            inverseBattle: spec.inverseBattle,
            startFieldEffects: spec.startFieldEffects,
            partyCarried: k > 1,
          })
    })
    let gameScore = 0
    for (const { stage, result } of run.stages) {
      gameScore += Math.max(-1, Math.min(1, result.finalScore / 6))
      if (result.outcome !== 'WON') {
        gameScore -= specs.length - stage
        break
      }
    }
    if (run.won) wins++
    scoreSum += gameScore / specs.length
  }
  return { winRate: wins / games, meanScore: scoreSum / games, games }
}

/** Per-stage diagnostic for one chain run: stage k uses seed `seed * 1000 + k`, the same
 * battles as game `seed` of `scoreChain` with seedOffset 0. Stops at the first non-win. */
export function playChainOnce(
  data: SimDataBundle,
  chain: ChainSpec,
  tier: 'ace' | 'elite' | 'hell',
  team: Team,
  seed: number,
  _stageEvents?: StageEvents,
): Array<{ trainerId: string; outcome: string; turns: number; partyHp: number[] }> {
  const specs = chainStageSpecs(data, chain)
  const level = Math.max(...team.map((m) => m.level ?? 50))
  const startParty = buildPlayerParty(team, level, data)
  const run = runChainStages(specs.length, startParty, undefined, (k, party, leadIndex) => {
    const spec = specs[k - 1]!
    const isDouble = isDoubleFight(spec.format)
    return isDouble
      ? playExpectimaxBattle({
          data,
          playerParty: party,
          opponentTrainer: spec.opponentTrainer,
          tier,
          seed: seed * 1000 + k,
          battleEvents: spec.battleEvents,
          leadIndex,
          format: spec.format,
          inverseBattle: spec.inverseBattle,
          startFieldEffects: spec.startFieldEffects,
          partyCarried: k > 1,
        })
      : playExpectimaxBattle({
          data,
          playerParty: party,
          opponentTrainer: spec.opponentTrainer,
          tier,
          seed: seed * 1000 + k,
          battleEvents: spec.battleEvents,
          leadIndex,
          inverseBattle: spec.inverseBattle,
          startFieldEffects: spec.startFieldEffects,
          partyCarried: k > 1,
        })
  })
  return run.stages.map(({ stage, result, carriedParty }) => ({
    trainerId: specs[stage - 1]!.opponentTrainer.id,
    outcome: result.outcome,
    turns: result.turns,
    partyHp: carriedParty.map((mon) => mon.hp),
  }))
}

/** Scores teams against one fixed chain, `games` seeded runs per team. */
export function createChainEvaluator(
  data: SimDataBundle,
  chain: ChainSpec,
  tier: 'ace' | 'elite' | 'hell' = 'elite',
  stageEvents?: StageEvents,
  expectimax?: import('./expectimax').ExpectimaxOptions,
): FitnessEvaluator {
  return async (teams, games) =>
    teams.map((team) => scoreChain(data, chain, tier, team, games, expectimax, 0, stageEvents))
}
