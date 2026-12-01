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

/** raw SpeciesEnum -> SPECIES_* id, for the numeric ids snap.py leaves in
 * `glob.mega.*` (the TS MegaEvolutionState holds names). The committed species
 * data carries `speciesNum`, e.g. SPECIES_GIRATINA -> 487. */
const speciesNames = new Map<number, string>()
for (const species of data.speciesById.values()) {
  if (typeof species.speciesNum === 'number') speciesNames.set(species.speciesNum, species.id)
}

/** Form species -> the exact pre-evolution species. A mega/primal record's
 * `from` is the same field `loadSimData` turns into `megaEvolutionSpecies`;
 * `formOf` is the weaker fallback (ALAKAZAM_MEGA_REDUX.from is
 * ALAKAZAM_REDUX, its formOf is ALAKAZAM). */
const baseSpecies = new Map<string, string>()
for (const species of data.speciesById.values()) {
  const fromMega = Array.isArray(species.megas) ? species.megas.find((m: any) => m && m.from)?.from : undefined
  const fromPrimal = Array.isArray(species.primals)
    ? species.primals.find((p: any) => p && p.from)?.from
    : undefined
  const from = fromMega ?? fromPrimal ?? (typeof species.formOf === 'string' ? species.formOf : undefined)
  if (typeof species.id === 'string' && typeof from === 'string') baseSpecies.set(species.id, from)
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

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
        const applied = bridge.applySnapshot(ts, snap, speciesNames, baseSpecies)
        expect(bridge.diffSnapshot(applied, snap, speciesNames, baseSpecies)).toEqual([])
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
        const applied = bridge.applySnapshot(fresh, snap, speciesNames, baseSpecies)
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
        const diffs = bridge.diffSnapshot(ts, snap, speciesNames, baseSpecies)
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

  // --- base-species party match (A3b) -------------------------------------
  it('matches a C Mega form to the fresh TS base species, preserving abilities', () => {
    // f0's fresh foe party holds SPECIES_ALAKAZAM_REDUX. A post-turn C snapshot
    // carries SPECIES_ALAKAZAM_MEGA_REDUX in sides[1].party (the C writes the
    // evolved species back into gEnemyParty), so the exact match fails and the
    // bridge must fall back to the mega record's `from` (ALAKAZAM_REDUX).
    const base = 'SPECIES_ALAKAZAM_REDUX'
    const mega = 'SPECIES_ALAKAZAM_MEGA_REDUX'
    const megaRecord = data.speciesById.get(mega)
    expect(megaRecord?.megas?.[0]?.from).toBe(base)

    const snap: any = clone(readSnapshot(0))
    snap.sides[1].party[0].species = mega
    const fresh: any = freshTsState(0, snap)
    const expected = fresh.sides[1].party.find((mon: any) => mon?.speciesId === base)
    expect(expected, `${base} should be in the fresh foe party`).toBeTruthy()

    const applied = bridge.applySnapshot(fresh, snap, speciesNames, baseSpecies)
    // C party[0] is C slot 0 after the reorder; it keeps the fresh mon's
    // abilities/types (the snapshot carries neither for party rows).
    expect(applied.sides[1].party[0]!.speciesId).toBe(mega)
    expect(applied.sides[1].party[0]!.abilities).toEqual(expected!.abilities)
    expect(applied.sides[1].party[0]!.types).toEqual(expected!.types)
    expect(bridge.diffSnapshot(applied, snap, speciesNames, baseSpecies)).toEqual([])
  })

  it('throws when a C party species has neither an exact nor a base TS match', () => {
    const snap: any = clone(readSnapshot(0))
    snap.sides[1].party[0].species = 'SPECIES_NOT_A_REAL_SPECIES'
    expect(() => bridge.applySnapshot(freshTsState(0, snap), snap, speciesNames, baseSpecies)).toThrow(
      /has no TS party match \(exact or base\)/,
    )
  })

  // --- B: party-index alignment -------------------------------------------
  it('does not remap a party-index sentinel in an inactive slot (B)', () => {
    // illusion.partyId is only written by SetIllusionMon when it sets `on`
    // (battle_util.c:8316-8319) and wishPartyId only matters while wishCounter
    // is non-zero (battle.h:338-339). On the real snapshots both arrays hold
    // the C's zeroed 0, which the old unconditional reorder turned into a
    // spurious party diff whenever TS slot 0 mapped to C slot 1.
    for (const fight of fightIndices()) {
      const snap = readSnapshot(fight)
      const diffs = bridge.diffSnapshot(freshTsState(fight, snap), snap, speciesNames, baseSpecies)
      const bad = diffs.filter(
        (d: any) => d.path.startsWith('field.wishPartyId') || d.path.endsWith('.illusion.partyId'),
      )
      expect(bad, `f${fight}`).toEqual([])
    }
  })

  it('still remaps a meaningful illusion.partyId (B)', () => {
    const snap: any = clone(readSnapshot(0))
    // f0's C order is [SCYTHER, KINGDRA, ...]; TS slot 0 (KINGDRA) is C slot 1.
    snap.battlers[0].illusion = { on: true, set: true, broken: false, partyId: 1 }
    const ts: any = freshTsState(0, snap)
    ts.battlers[0].illusion = { on: true, set: true, broken: false, partyId: 0 }
    const diffs = bridge.diffSnapshot(ts, snap, speciesNames, baseSpecies).filter((d: any) => d.path.endsWith('.illusion.partyId'))
    expect(diffs).toEqual([])
  })

  it('resolves raw numeric mega species ids to SPECIES_* names (B)', () => {
    // f1's C primalRevertedSpecies[1] = 487 and the TS holds SPECIES_GIRATINA.
    const snap = readSnapshot(1)
    const ts = freshTsState(1, snap)
    const megaDiffs = bridge
      .diffSnapshot(ts, snap, speciesNames, baseSpecies)
      .filter((d: any) => /^mega\.(evolvedSpecies|primalRevertedSpecies|playerEvolvedSpecies|playerPrimalRevertedSpecies)/.test(d.path))
    expect(megaDiffs).toEqual([])
    const applied = bridge.applySnapshot(ts, snap, speciesNames, baseSpecies)
    expect(applied.mega.primalRevertedSpecies[1]).toBe('SPECIES_GIRATINA')
    // f3 is the same event with Dialga.
    const snap3 = readSnapshot(3)
    expect(bridge.applySnapshot(freshTsState(3, snap3), snap3, speciesNames, baseSpecies).mega.primalRevertedSpecies[1]).toBe(
      'SPECIES_DIALGA',
    )
  })

  // --- R: representation normalisations ------------------------------------
  it('applies the C mono-species duplicate type verbatim, not as MYSTERY (D)', () => {
    // C battle start copies type2 == type1 for a mono species
    // (battle_script_commands.c:5017-5021); TS battle start writes MYSTERY
    // (buildParty.ts:41-49) but writes the duplicate spelling itself on
    // SET_BATTLER_TYPE paths (moveEffects.ts:2583, moveEnd.ts:2341), so the
    // bridge must not normalise it.
    const snap: any = clone(readSnapshot(0))
    snap.battlers[0].mon.types = ['DARK', 'DARK', 'MYSTERY']
    const ts: any = freshTsState(0, snap)
    ts.battlers[0].mon.types = ['DARK', 'MYSTERY', 'MYSTERY']
    const applied = bridge.applySnapshot(ts, snap, speciesNames, baseSpecies)
    expect(applied.battlers[0]!.mon.types).toEqual(['DARK', 'DARK', 'MYSTERY'])
    // The fresh TS spelling differs, so it is reported, slot 1 only.
    const typeDiffs = bridge
      .diffSnapshot(ts, snap, speciesNames, baseSpecies)
      .filter((d: any) => d.path.startsWith('battlers[0].mon.types'))
    expect(typeDiffs).toEqual([{ path: 'battlers[0].mon.types[1]', c: 'DARK', ts: 'MYSTERY' }])
  })

  it('reads lastHitByType as null when gLastHitBy is BATTLER_NONE, Normal otherwise (R)', () => {
    const snap: any = clone(readSnapshot(0))
    snap.battlers[0].lastHitBy = 0xff
    snap.battlers[0].lastHitByType = 0 // TYPE_NORMAL == a zeroed field
    const ts: any = freshTsState(0, snap)
    ts.battlers[0].lastHitBy = 0xff
    ts.battlers[0].lastHitByType = null
    expect(
      bridge.diffSnapshot(ts, snap, speciesNames, baseSpecies).filter((d: any) => d.path === 'battlers[0].lastHitByType'),
    ).toEqual([])
    expect(bridge.applySnapshot(ts, snap, speciesNames, baseSpecies).battlers[0]!.lastHitByType).toBeNull()
    // A landed Normal hit keeps TYPE_NORMAL.
    snap.battlers[0].lastHitBy = 1
    ts.battlers[0].lastHitBy = 1
    ts.battlers[0].lastHitByType = 'NORMAL'
    expect(
      bridge.diffSnapshot(ts, snap, speciesNames, baseSpecies).filter((d: any) => d.path === 'battlers[0].lastHitByType'),
    ).toEqual([])
    expect(bridge.applySnapshot(ts, snap, speciesNames, baseSpecies).battlers[0]!.lastHitByType).toBe('NORMAL')
  })

  it('applies the C null/false item fields verbatim and forgives the absent TS spelling', () => {
    const snap: any = clone(readSnapshot(0))
    snap.battlers[0].usedHeldItem = null
    snap.battlers[0].changedItem = null
    snap.battlers[0].ateBerry = false
    const ts: any = freshTsState(0, snap)
    // A fresh battler leaves the optional fields absent; the C carries null/false.
    expect(ts.battlers[0].usedHeldItem).toBeUndefined()
    expect(ts.battlers[0].changedItem).toBeUndefined()
    expect(ts.battlers[0].ateBerry).toBeUndefined()
    const paths = ['battlers[0].usedHeldItem', 'battlers[0].changedItem', 'battlers[0].ateBerry']
    const diffs = bridge.diffSnapshot(ts, snap, speciesNames, baseSpecies).filter((d: any) => paths.includes(d.path))
    expect(diffs).toEqual([])
    const applied = bridge.applySnapshot(ts, snap, speciesNames, baseSpecies)
    expect(applied.battlers[0]!.usedHeldItem).toBeNull()
    expect(applied.battlers[0]!.changedItem).toBeNull()
    expect(applied.battlers[0]!.ateBerry).toBe(false)
    // A real item is a real diff, even against a TS null.
    snap.battlers[0].usedHeldItem = 'ITEM_ORAN_BERRY'
    const ts2: any = freshTsState(0, snap)
    ts2.battlers[0].usedHeldItem = null
    const itemDiffs = bridge
      .diffSnapshot(ts2, snap, speciesNames, baseSpecies)
      .filter((d: any) => d.path === 'battlers[0].usedHeldItem')
    expect(itemDiffs).toEqual([{ path: 'battlers[0].usedHeldItem', c: 'ITEM_ORAN_BERRY', ts: null }])
  })

  it('keeps the neutral roostTypes field absent instead of [undefined, undefined] (R)', () => {
    const snap: any = clone(readSnapshot(0))
    snap.battlers[0].roostTypes = [0, 0, 0]
    const ts: any = freshTsState(0, snap)
    expect(ts.battlers[0].roostTypes).toBeUndefined()
    const diffs = bridge.diffSnapshot(ts, snap, speciesNames, baseSpecies).filter((d: any) => d.path.startsWith('battlers[0].roostTypes'))
    expect(diffs).toEqual([])
    expect(bridge.applySnapshot(ts, snap, speciesNames, baseSpecies).battlers[0]!.roostTypes).toBeUndefined()
    // A real Roost pair round-trips.
    snap.battlers[0].roostTypes = [2, 3, 0] // FLYING, POISON
    ts.battlers[0].roostTypes = ['FLYING', 'POISON']
    expect(bridge.applySnapshot(ts, snap, speciesNames, baseSpecies).battlers[0]!.roostTypes).toEqual(['FLYING', 'POISON'])
  })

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
