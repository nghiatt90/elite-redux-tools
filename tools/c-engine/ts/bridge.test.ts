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

      it('party mons keep their own abilities when reordered into C order', () => {
        // The snapshot carries no party `abilities`/`types` (UNMAPPED_TS), so
        // they can only stay correct if the party reorder moves the whole TS
        // mon -- not just the fields the C overwrites -- into C slot order.
        const snap = readSnapshot(fight)
        const fresh = freshTsState(fight, snap)
        const applied = bridge.applySnapshot(fresh, snap)
        for (const side of [0, 1]) {
          const bySpecies = new Map<string, Array<{ abilities: unknown }>>()
          for (const mon of fresh.sides[side].party) {
            if (!mon.speciesId) continue
            const queue = bySpecies.get(mon.speciesId) ?? []
            queue.push(mon)
            bySpecies.set(mon.speciesId, queue)
          }
          for (const mon of applied.sides[side].party) {
            if (!mon.speciesId) continue
            const expected = bySpecies.get(mon.speciesId)?.shift()
            expect(expected, `${mon.speciesId} should exist in the fresh party`).toBeTruthy()
            expect(mon.abilities).toEqual(expected!.abilities)
          }
        }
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

  it('variable-length glob arrays truncate a longer TS array and report one length diff', () => {
    // f0's three variable-length arrays are empty at turn 1, so synthesise a
    // non-empty C side and a longer TS side from a copy of f0.
    const snap: any = JSON.parse(JSON.stringify(readSnapshot(0)))
    snap.glob.queuedSwitches = [
      {
        ability: 'ABILITY_REGENERATOR',
        cause: 'ABILITY',
        script: 'EMERGENCY_EXIT',
        setAbilityState: false,
        switchingBattler: 1,
        sourceBattler: 0,
      },
    ]
    snap.glob.queuedExtraAttacks = [
      {
        ability: 'ABILITY_MOXIE',
        move: 'MOVE_TACKLE',
        movePower: 40,
        attacker: 0,
        target: 1,
        movePos: 0,
        prankster: false,
        falseSwipe: false,
      },
    ]
    snap.glob.battleEvents = [{ id: 3, data0: 1, data1: 2 }]

    const stale: any = freshTsState(0, snap)
    stale.queuedSwitches = [
      { ability: 'ABILITY_A', cause: 'ABILITY', setAbilityState: false, switchingBattler: 1, sourceBattler: 0 },
      { ability: 'ABILITY_B', cause: 'ABILITY', setAbilityState: false, switchingBattler: 1, sourceBattler: 0 },
      { ability: 'ABILITY_C', cause: 'ABILITY', setAbilityState: false, switchingBattler: 1, sourceBattler: 0 },
    ]
    stale.queuedExtraAttacks = [
      { move: 'MOVE_A', attacker: 0, target: 1 },
      { move: 'MOVE_B', attacker: 0, target: 1 },
    ]
    stale.battleEvents = [
      { id: 'STALE_0', data0: 9, data1: 9 },
      { id: 'STALE_1', data0: 9, data1: 9 },
      { id: 'STALE_2', data0: 9, data1: 9 },
    ]

    const diffs = bridge.diffSnapshot(stale, snap)
    const lengthDiffs = diffs.filter((d: any) => d.path.endsWith('.length')).map((d: any) => d.path)
    expect(lengthDiffs.sort()).toEqual(['battleEvents.length', 'queuedExtraAttacks.length', 'queuedSwitches.length'])
    // Exactly one entry per array: no stale element diffs leak through.
    expect(diffs.filter((d: any) => d.path === 'queuedSwitches.length')).toHaveLength(1)
    expect(diffs.some((d: any) => d.path.startsWith('queuedSwitches['))).toBe(false)
    expect(diffs.some((d: any) => d.path.startsWith('queuedExtraAttacks['))).toBe(false)
    expect(diffs.some((d: any) => d.path.startsWith('battleEvents['))).toBe(false)

    const applied = bridge.applySnapshot(stale, snap)
    expect(applied.queuedSwitches).toHaveLength(1)
    expect(applied.queuedSwitches[0]!.ability).toBe('ABILITY_REGENERATOR')
    expect(applied.queuedExtraAttacks).toHaveLength(1)
    expect(applied.queuedExtraAttacks[0]!.move).toBe('MOVE_TACKLE')
    expect(applied.battleEvents).toHaveLength(1)
    expect(applied.battleEvents[0]!.data0).toBe(1)
    expect(bridge.diffSnapshot(applied, snap)).toEqual([])
  })
})
