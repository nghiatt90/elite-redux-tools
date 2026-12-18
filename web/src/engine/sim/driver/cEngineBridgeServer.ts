// Long-lived JSON-lines server for tools/c-engine's policy driver: one request
// per stdin line, one response per stdout line. Run from the repo root (data
// and genomes are read relative to the working directory). CBRIDGE_FIXTURE
// selects the fixture JSON (absolute, or relative to the repo root); unset
// reads docs/battle-sim/role-policy-test-fights.json.
//
//   npm --prefix web run solver:build
//   node web/dist-solver/cEngineBridgeServer.mjs
//
// Requests:
//   {"type":"start","fight":0,"config":"ga"|"role"|"expectimax"|"playbook","seed":N,"stage":K}
//       -> {"lead":L,"cOrder":[...],"team":[species in C order],"level":CAP,"expectimax":{effective options}|null,
//           "trainer":TRAINER,"stages":N}
//          ("level" is the fight's level cap; options only for config "expectimax";
//           a heal-free chain fight has one stage per chain trainer and stage k
//           plays that trainer with stage 0's team, lead and cOrder; "stages" is 1 otherwise)
//   {"type":"turn","turn":T,"tenure":K,"snap":{...}}
//       -> CTurnAnswer + "unmapped":[fields first seen this game]
//   {"type":"replace","snap":{...}} -> {"slot":S,"unmapped":[...]}
//   {"type":"dump","snap":{...}}    -> {"state":converted BattleState,"fixture":fresh fixture BattleState}
//   {"type":"end"}                  -> {"unmapped":[every field seen this game]}

import { readFileSync, realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import {
  diffSnapshot,
  formatPath,
  normalizePath,
  UNMAPPED_TS,
  unconvertedTsPaths,
  type BaseSpeciesLookup,
  type CSnapshot,
} from '../../../../../tools/c-engine/ts/bridge'
import {
  baseSpeciesLookup,
  bridgeFixturePath,
  createCBridgeGame,
  sessionFromSnapshot,
  startLevel,
  unmappedFields,
  type CBridgeConfig,
  type CBridgeGame,
  type UnmappedField,
} from './cEngineBridge'
import { healFreeChainStartingWith } from './chains'
import { loadSimData, type SimDataBundle } from './loadSimData'
import { validatePlaybook, type Playbook } from './playbook'
import {
  buildFightSetup,
  fightKey,
  type PolicyComparisonFight,
  type PolicyComparisonFixture,
} from './policyComparison'
import type { Genome } from './roleGa'
import { createSession } from './session'
import { isDoubleFight } from './solver'
import { createRandomSource } from '../rng'

export interface BridgeServerDeps {
  data: SimDataBundle
  fixture: PolicyComparisonFixture
  baseSpecies: BaseSpeciesLookup
  genomeDir: string
  playbookFromEnv: () => Playbook
}

/** One request handler over the injected fixture/data. Kept separate from the
 * stdin loop so the start/stage resolution can be tested without spawning. */
export function createBridgeHandler(deps: BridgeServerDeps): (q: Record<string, unknown>) => unknown {
  const { data, fixture, baseSpecies, genomeDir, playbookFromEnv } = deps
  let game: CBridgeGame | null = null
  let fightIndex = 0
  let activeFight: PolicyComparisonFight | null = null
  let seen = new Map<string, UnmappedField>()

  function newUnmapped(snap: CSnapshot): UnmappedField[] {
    const fresh: UnmappedField[] = []
    for (const f of unmappedFields(snap)) {
      if (seen.has(f.path)) continue
      seen.set(f.path, f)
      fresh.push(f)
    }
    return fresh
  }

  function handle(q: Record<string, unknown>): unknown {
    switch (q.type) {
      case 'start': {
        fightIndex = Number(q.fight)
        const baseFight = fixture.fights[fightIndex]
        if (!baseFight) throw new Error(`no fixture fight ${fightIndex}`)
        // Same chain representation as the TS side: a fixture fight keyed by
        // the first member of a healFree trainerChains row plays all its stages.
        const chain = healFreeChainStartingWith(data.trainerChains ?? [], baseFight.trainer)
        const trainers = chain ? chain.trainers : [baseFight.trainer]
        const rawStage = q.stage === undefined ? 0 : q.stage
        const stage = Number(rawStage)
        if (!Number.isInteger(stage) || stage < 0 || stage >= trainers.length) {
          throw new Error(`start: stage ${String(rawStage)} outside chain of ${trainers.length} stage(s)`)
        }
        const trainer = trainers[stage]!
        // Any stage but the first fights its own trainer with stage 0's team,
        // lead and cOrder (createCBridgeGame derives lead/cOrder from the same
        // fixture team, lead and genome key below).
        const fight = trainer === baseFight.trainer ? baseFight : { ...baseFight, trainer }
        activeFight = fight
        const config = q.config as CBridgeConfig
        const genome =
          config === 'ga'
            ? (JSON.parse(readFileSync(resolve(genomeDir, `${fightKey(baseFight)}-seed1.json`), 'utf8')) as { best: { genome: Genome } })
                .best.genome
            : undefined
        const playbook = config === 'playbook' ? playbookFromEnv() : undefined
        game = createCBridgeGame({ data, fight, config, genome, playbook, seed: Number(q.seed) >>> 0, baseSpecies })
        seen = new Map()
        return {
          lead: game.lead,
          cOrder: game.cOrder,
          team: game.cOrder.map((i) => fight.team[i]!.species),
          level: startLevel(data, fight),
          expectimax: game.expectimax,
          trainer,
          stages: trainers.length,
          battleEvents: game.fightSpec.battleEvents,
          startFieldEffects: game.fightSpec.startFieldEffects,
          inverseBattle: game.fightSpec.inverseBattle,
          double: isDoubleFight(game.fightSpec.format),
        }
      }
      case 'turn': {
        if (!game) throw new Error('turn before start')
        const snap = q.snap as CSnapshot
        return { ...game.turn(snap, Number(q.turn), Number(q.tenure)), unmapped: newUnmapped(snap) }
      }
      case 'replace': {
        if (!game) throw new Error('replace before start')
        const snap = q.snap as CSnapshot
        return { slot: game.replace(snap), unmapped: newUnmapped(snap) }
      }
      case 'dump': {
        if (!game) throw new Error('dump before start')
        const fight = activeFight ?? fixture.fights[fightIndex]!
        const setup = buildFightSetup(data, fight)
        const snap = q.snap as CSnapshot
        const converted = sessionFromSnapshot(setup, snap, { seed: 0, leadIndex: game.lead, baseSpecies }).state
        const fresh = createSession({
          data,
          playerParty: setup.party,
          opponentTrainer: setup.trainer,
          tier: setup.tier,
          rng: createRandomSource(0),
          leadIndex: game.lead,
          inverseBattle: setup.fightSpec.inverseBattle,
          battleEvents: setup.fightSpec.battleEvents,
          startFieldEffects: setup.fightSpec.startFieldEffects,
          format: setup.fightSpec.format,
        }).state
        // roundTrip: mapped leaves whose TS value differs from the C (empty unless the converter is broken).
        // tsKeptFresh: TS leaves no snapshot field writes, so they keep the fresh fixture session's value.
        const roundTrip = diffSnapshot(converted, snap, undefined, baseSpecies)
        const tsKeptFresh = [
          ...new Set([...unconvertedTsPaths(converted, snap), ...UNMAPPED_TS.map((e) => e.path)].map((p) => formatPath(normalizePath(p)))),
        ].sort()
        const { rng: _a, ...state } = converted
        const { rng: _b, ...fixtureState } = fresh
        void _a
        void _b
        return { state, fixture: fixtureState, roundTrip, tsKeptFresh }
      }
      case 'end':
        return { unmapped: [...seen.values()] }
      default:
        throw new Error(`unknown request type ${String(q.type)}`)
    }
  }

  return handle
}

function main(): void {
  const root = process.cwd()
  const data = loadSimData({ dataDir: process.env.ER_DATA_DIR ?? resolve(root, 'data/v2.65beta') })
  const baseSpecies = baseSpeciesLookup(data)
  const fixture = JSON.parse(readFileSync(bridgeFixturePath(process.env, root), 'utf8')) as PolicyComparisonFixture
  const genomeDir = process.env.GA_GENOME_DIR ?? resolve(root, 'docs/battle-sim/ga-experiment-1-fixed2')
  let cachedPlaybook: Playbook | null = null
  const playbookFromEnv = (): Playbook => {
    const raw = process.env.CBRIDGE_PLAYBOOK
    if (raw === undefined || raw === '') {
      throw new Error('CBRIDGE_PLAYBOOK must name a playbook JSON for config playbook')
    }
    if (!cachedPlaybook) {
      cachedPlaybook = validatePlaybook(JSON.parse(readFileSync(resolve(root, raw), 'utf8')) as unknown)
    }
    return cachedPlaybook
  }
  const handle = createBridgeHandler({ data, fixture, baseSpecies, genomeDir, playbookFromEnv })
  const rl = createInterface({ input: process.stdin })
  rl.on('line', (line) => {
    if (!line.trim()) return
    let out: unknown
    try {
      out = handle(JSON.parse(line) as Record<string, unknown>)
    } catch (err) {
      out = { error: err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err) }
    }
    process.stdout.write(`${JSON.stringify(out)}\n`)
  })
}

const isMain = (() => {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    return import.meta.url === pathToFileURL(realpathSync(resolve(entry))).href
  } catch {
    return import.meta.url === pathToFileURL(resolve(entry)).href
  }
})()

if (isMain) main()
