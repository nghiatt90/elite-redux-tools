// A1: exercises the snapshot -> BattleState bridge against the turn-1 C-engine
// snapshots in $ER_C_ENGINE_HOME/diff/states. Fight 0 always runs; ALL=1 runs
// every f<N>_t1.json present.

import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const REPO = process.env.REPO_ROOT ?? resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const ER_HOME = process.env.ER_C_ENGINE_HOME ?? resolve(homedir(), 'er-c-engine')
const STATES = ER_HOME + '/diff/states'
const R = REPO + '/web/src/engine/sim/driver/'

const { loadSimData } = await import(R + 'loadSimData.ts')
const { buildFightSetup } = await import(R + 'policyComparison.ts')
const { createSession } = await import(R + 'session.ts')
const { createRandomSource } = await import(REPO + '/web/src/engine/sim/rng.ts')
const { createHeuristicPlayerReplacement } = await import(R + 'expectimax.ts')
const bridge = await import('./bridge.ts')

const data = loadSimData()
const fixture = JSON.parse(readFileSync(REPO + '/docs/battle-sim/role-policy-test-fights.json', 'utf8'))

function readSnapshot(fight: number): any {
  return JSON.parse(readFileSync(`${STATES}/f${fight}_t1.json`, 'utf8'))
}

/** A fresh TS session for the same fight, built the way playPolicyBattle builds
 * one (policyBattle.ts): same data/party/trainer/tier/lead/format/field inputs. */
function freshTsState(fight: number, snap: any): any {
  const spec = fixture.fights[fight]
  if (!spec) throw new Error(`bridge.test: no fixture fight ${fight}`)
  const setup = buildFightSetup(data, spec)
  const seed = typeof snap?.meta?.seed === 'number' ? snap.meta.seed : 0
  return createSession({
    data: setup.data,
    playerParty: setup.party,
    opponentTrainer: setup.trainer,
    tier: setup.tier,
    rng: createRandomSource(seed),
    leadIndex: setup.leadIndex,
    playerReplacement: createHeuristicPlayerReplacement(setup.data, setup.fightSpec.inverseBattle),
    inverseBattle: setup.fightSpec.inverseBattle,
    battleEvents: setup.fightSpec.battleEvents,
    startFieldEffects: setup.fightSpec.startFieldEffects,
    format: setup.fightSpec.format,
  }).state
}

function fightIndices(): number[] {
  if (process.env.ALL !== '1') return [0]
  return readdirSync(STATES)
    .map((name) => /^f(\d+)_t1\.json$/.exec(name))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => Number(m[1]))
    .sort((a, b) => a - b)
}

/** Bucket a diff path for the report: mon / volatiles / round / turn / side /
 * field / history / glob. */
function areaOf(path: string): string {
  const mon = /battlers\[\d+\]\.mon/.test(path)
  if (mon) return 'mon'
  if (/battlers\[\d+\]\.volatiles/.test(path)) return 'volatiles'
  if (/battlers\[\d+\]\.round/.test(path)) return 'round'
  if (/battlers\[\d+\]\.turn/.test(path)) return 'turn'
  if (path.startsWith('battlers')) return 'battler'
  if (path.startsWith('sides')) return 'side'
  if (path.startsWith('field')) return 'field'
  if (path.startsWith('battleHistory')) return 'field'
  return 'glob'
}

describe('C snapshot <-> BattleState bridge', () => {
  for (const fight of fightIndices()) {
    describe(`f${fight}_t1`, () => {
      it('round trip: applySnapshot then diffSnapshot is empty', () => {
        const snap = readSnapshot(fight)
        const ts = freshTsState(fight, snap)
        const applied = bridge.applySnapshot(ts, snap)
        expect(bridge.diffSnapshot(applied, snap)).toEqual([])
      })

      it('applySnapshot does not mutate its input state', () => {
        const snap = readSnapshot(fight)
        const ts = freshTsState(fight, snap)
        const before = JSON.stringify(ts)
        bridge.applySnapshot(ts, snap)
        expect(JSON.stringify(ts)).toBe(before)
      })

      it('raw diff (fresh TS state vs snapshot) is written and reported', () => {
        const snap = readSnapshot(fight)
        const ts = freshTsState(fight, snap)
        const diffs = bridge.diffSnapshot(ts, snap)
        writeFileSync(`${ER_HOME}/diff/bridge_f${fight}.json`, JSON.stringify(diffs, null, 1))
        console.log(`f${fight}_t1 raw diff entries: ${diffs.length}`)
        if (fight === 0) {
          const counts: Record<string, number> = {}
          for (const d of diffs) counts[areaOf(d.path)] = (counts[areaOf(d.path)] ?? 0) + 1
          console.log('f0 raw diff by area:', JSON.stringify(counts))
          for (const d of diffs.slice(0, 40)) {
            console.log(`  [${areaOf(d.path)}] ${d.path}: c=${JSON.stringify(d.c)} ts=${JSON.stringify(d.ts)}`)
          }
        }
        expect(Array.isArray(diffs)).toBe(true)
      })

      it('has no unexplained snapshot or TS leaves', () => {
        const snap = readSnapshot(fight)
        const ts = freshTsState(fight, snap)
        const leftC = bridge.unconvertedSnapshotPaths(snap).map((p: any) => bridge.formatPath(p))
        const leftTs = bridge.unconvertedTsPaths(ts, snap).map((p: any) => bridge.formatPath(p))
        expect(leftC).toEqual([])
        expect(leftTs).toEqual([])
      })
    })
  }
})
