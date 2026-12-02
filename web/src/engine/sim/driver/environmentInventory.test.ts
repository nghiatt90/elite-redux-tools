/* eslint-disable react-hooks/rules-of-hooks -- useMove is the sim's action builder, not a React hook */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  BATTLE_TYPE_SPECS,
  DEFAULT_ALLOWLIST,
  DIFFICULTY_FLAG_SPECS,
  ENVIRONMENT_INVENTORY_DOC_PATH,
  MAP_SETUP_SPECS,
  MAP_SCAN_TOKENS,
  TRAINER_FLAG_SPECS,
  battleEventEvidence,
  classifyToken,
  generateEnvironmentInventoryDoc,
  hasLiveCaseBody,
  hellTrainerSkillEvidence,
  isValidAllowlistCitation,
  loadBattleEventRows,
  loadEngineProductionFiles,
  loadEngineTestFiles,
  loadMapScripts,
  loadTagBattleRows,
  loadTrainers,
  parseHellTrainerSkills,
  runInventory,
  scanMapHeaderWeathers,
  scanMapScripts,
  scanTrainerIds,
  testFileAssertsToken,
  validateAllowlist,
  type EnvironmentAllowlistEntry,
  type MapScript,
  type MapSetupSpec,
  type SourceFile,
} from './environmentInventory'

const scripts = loadMapScripts()
const trainers = loadTrainers()
const battleEvents = loadBattleEventRows()
const result = runInventory()

const MAP_SCRIPT_COUNT = 515
const MAPS_WITH_SETUP = 22
const TRAINER_COUNT = 932
const BATTLE_EVENT_ROWS = 51
const DISTINCT_BATTLE_EVENTS = 34

// Cycle 154b adds one map-setup unit per Monotype Champion rule site: the 27
// enumerated sites (19 battle_util.c + 2 battle_main.c + 3 abilities.cc + 3
// battle_script_commands.c) move this from 30 to 57. They are measurement
// units, not ports: the driver still hard-codes `monotypeChampType: null`.
// Cycle 153h adds four map-weather units (RusturfTunnel, SeafloorCavern_Room9,
// MarineCave_End, TerraCave_End), moving 57 -> 61.
const MAP_SETUP_UNITS = 61
// 5 static BATTLE_TYPE_* / FLAG_TAG_BATTLE units + 2 multi_2_vs_2 units
// + 2 tag-battle units (FLAG_TAG_BATTLE already counted) in cycle 154.
const BATTLE_TYPE_UNITS = 9
const DIFFICULTY_FLAG_UNITS = 18
const TRAINER_FLAG_UNITS = 14
const HELL_TRAINER_SKILL_UNITS = 29
const BATTLE_EVENT_UNITS = 34
const SCRIPT_EVENT_UNITS = 6

/**
 * Pinned count of unported units. Rises from 44 to 82 in cycle 153d because
 * false allowlist (setweather) and false absence claims (hell_trainer_skills.h)
 * were removed, adding 1 (setweather) + 4 (map headers) + 4 (script setweathers)
 * + 29 (hell skills) = 38 unported units. Rises 82 -> 89 in cycle 153e because
 * seven Hell/difficulty battle rules the inventory could not see were added as
 * difficulty-flag units; none is ported. The rise is the point: missing rules
 * must show up as unported rather than stay invisible. Moves 89 -> 91 in cycle
 * 154: +2 multi_2_vs_2 units and +2 tag-battle units (all unported), while
 * gameDifficulty moved to ported (buildParty.ts tier fallback) and
 * BATTLE_EVENT_STICKY_WEB moved to allowlisted (no C case). Moves 91 -> 118 in
 * cycle 154b: 27 Monotype Champion rule-site units were made visible; the
 * driver cannot feed `monotypeChampType`, so all 27 are unported. They stayed
 * out of `registeredUntested` only because the 154b evidence accepted
 * `absorb.test.ts`'s `monotypeChampType: null` fixture as a test; cycle 154c
 * removes that false match.
 *
 * Moves 118 -> 113 in cycle 153g: five trainer-flag units gain a `testPattern`
 * naming a real with/without pipeline test (`AI_FLAG_CHECK_BAD_MOVE`,
 * `AI_FLAG_CHECK_VIABILITY`, `AI_FLAG_HP_AWARE`, `AI_FLAG_WILL_SUICIDE` and
 * `risky`/`AI_FLAG_RISKY`). All five were `registeredUntested` and become
 * `ported`. `AI_FLAG_CHECK_FOE` stays unported, but its new with/without test
 * (which asserts the flag changes nothing because the sim hard-codes the C's
 * TRUE branch) makes it tested, so it leaves `registeredUntested` without
 * leaving `unported`. Both counts therefore fall: unported 118 -> 113,
 * registered-untested 9 -> 3. The remaining three are unrelated
 * battle-type/`speedDown` units. No count rose.
 *
 * Moves 113 -> 117 in cycle 153h: four map-weather units became visible
 * (RusturfTunnel and SeafloorCavern_Room9 through paren-less trainerbattle
 * calls, MarineCave_End and TerraCave_End through a scripted `setwildbattle`).
 * All four are unported because the sim does not seed battle weather.
 *
 * Moves 117 -> 119 in cycle 153i: two missing difficulty gates (Hell duplicate-item
 * clause, Easy trainer EVs) became visible; both unported.
 *
 * Moves 3 -> 18 in cycle 154c: the 27 Monotype Champion units now carry
 * per-unit evidence whose `testPattern` requires the unit's own non-null
 * champion type. Four unmodelled sites with a real typed test stay tested
 * (three POISON sites plus one NORMAL), and all eight conditional ports gain
 * one, but 15 unmodelled sites have no typed test and no sim port, so they now
 * count as `registeredUntested` (their token is still named by the driver). This
 * is a correction of false evidence, not new work: the old shared evidence was
 * satisfied by `absorb.test.ts`'s `monotypeChampType: null` fixture.
 *
 * Moves 18 -> 15 in cycle 150fb: `cycle150fbMulByTypeEffectiveness.test.ts`
 * supplies typed, numeric tests for the three MulByTypeEffectiveness arms
 * (FAIRY battle_util.c:7861, DRAGON :7863, ROCK :7865), so those three leave
 * `registeredUntested` -- like the other tested-but-unported conditional ports
 * (e.g. :2238, :4850, :6656). They stay unported because loadSimData.ts:249
 * still feeds `monotypeChampType: null`; that driver gate, not the site port,
 * is what keeps every Monotype Champion unit out of `ported`. The same cycle
 * tightened the test patterns for :8985, :2635 and :9132 to require their own
 * site tokens (`FEARMONGER`, `SALT_CURE`, `usedMonotypeEntry`), so the bare
 * `monotypeChampType: 'DRAGON'|'ROCK'` fixtures no longer falsely mark those
 * three as tested; they remain `registeredUntested`.
 * Moves 119 -> 118 in cycle 5a (dbl-5): `cycle5aInverseBattle.test.ts` names
 * FLAG_SYS_INVERSE_BATTLE and runBattle.ts/session.ts carry the non-literal
 * `inverseBattle` assignment (the FlagGet at battle_util.c:8028), so that unit
 * leaves `unported`.
 */
export const UNPORTED_UNIT_COUNT = 118

/**
 * Moves 15 -> 13 in cycle 38 (dbl-2a): `cycle38DoublesRoster.test.ts` asserts
 * `battleTypeFlagsFor`'s TWO_OPPONENTS and INGAME_PARTNER bits, so those two leave
 * `registeredUntested`. They stay unported: `createSession` never runs a double
 * battle until the doubles turn loop lands (dbl-3).
 *
 * Cycle 154d moves this 13 -> 17: the four Monotype Champion units that had no
 * test of their own site but borrowed a same-type test for a different site now
 * fall to `registeredUntested`. They are the POISON sites
 * `battle_util.c:2488` (ENDTURN_TOXIC_WASTE_DAMAGE), `abilities.cc:5201`
 * (Toxic Spill onEntry) and `abilities.cc:5246` (Toxic Spill onExit), which had
 * borrowed cycle96Abilities.test.ts's POISON onEndTurn test, and the NORMAL site
 * `battle_util.c:8674` (Trick Room on an odd battleTurnCounter), which had
 * borrowed the Wonder Room tests for `battle_util.c:8710`. Their `testPattern`s
 * now require the unit's own site token (C citations in the same entries), and
 * no test names it, so they leave `tested` without leaving `unported`. The
 * `unported` total is unchanged because loadSimData.ts still feeds
 * `monotypeChampType: null`. `battle_util.c:8672` (FLYING) simultaneously gains
 * its own Trick Room test in cycle154dMonochampSites.test.ts, so it stays
 * tested; the other tested conditional ports keep their cited test files.
 *
 * Cycle 154e moves this 17 -> 1. `classifyToken` now scopes raw token presence
 * by `alsoRequires`, so a unit whose own site pattern does not match production
 * is plain unported instead of registered. All 16 units that left (status stays
 * `unported`) are Monotype Champion sites whose `alsoRequires` production
 * pattern does not match -- each lost its registered status for that reason
 * alone: `abilities.cc:5201` (Toxic Spill onEntry), `:5246` (onExit),
 * `battle_main.c:5824` (HandleMonoChampSpecialEffects), `battle_script_commands.c:979`
 * (SetMoldBreaker), `:8985` (Intimidate data), `battle_util.c:1431`/`:1632`
 * (CheckMoveLimitations FIGHTING), `:2488` (ENDTURN_TOXIC_WASTE_DAMAGE),
 * `:2635` (ENDTURN_SALT_CURE), `:2649` (ENDTURN_WRAP), `:4971` (IsSleepDisabled),
 * `:7235` (CalcAttackStat), `:7717` (post-formula damage switch), `:8674`
 * (Trick Room NORMAL-odd), `:8907` (IsBattlerCursed) and `:9132`
 * (AbilityOnEntryHandler DRAGON). The remaining unit is `speedDown`, which has
 * no `alsoRequires` and keeps the old rule; no `AI_FLAG_*`/
 * `battleEventEvidence` unit flips (`trainer-flag` and `battle-type`
 * registered counts stay 0). `unported` stays at 118.
 *
 * Pinned today -- this number should only go DOWN.
 */
export const REGISTERED_UNTESTED_UNIT_COUNT = 1

/** Pinned today -- this number should only go DOWN. */
export const UNCLASSIFIED_UNIT_COUNT = 0

const FABRICATED_TOKEN = 'FABRICATED_BATTLE_SETUP'
const FABRICATED_SCRIPTS: MapScript[] = [
  {
    map: 'FabricatedTown',
    file: 'pipeline/.upstream/eliteredux-source/data/maps/FabricatedTown/scripts.pory',
    source: 'script FabricatedTown_EventScript_Setup {\n\tsetvar(FABRICATED_BATTLE_SETUP, 1)\n}\n',
  },
]
const FABRICATED_SPEC: MapSetupSpec = {
  key: FABRICATED_TOKEN,
  token: FABRICATED_TOKEN,
  site: 'FabricatedSetup',
  citation: 'pipeline/.upstream/eliteredux-source/src/battle_util.c:9144',
}
const SYNTHETIC_OPTIONS = {
  mapScripts: FABRICATED_SCRIPTS,
  trainers: [],
  battleEventRows: [],
  productionSource: '',
  testSources: [],
  allowlist: [] as EnvironmentAllowlistEntry[],
  extraMapSetupSpecs: [FABRICATED_SPEC],
}

describe('environment and scripted-condition completeness inventory', () => {
  it('scans the map scripts and anchors the 22 maps that contain a battle setup token', () => {
    expect(scripts).toHaveLength(MAP_SCRIPT_COUNT)
    const scan = scanMapScripts(scripts)
    expect(scan.maps).toHaveLength(MAPS_WITH_SETUP)
    expect(result.mapFileCount).toBe(MAP_SCRIPT_COUNT)
    expect(result.mapsWithSetup).toBe(MAPS_WITH_SETUP)
    expect(scan.maps).toEqual([
      'AshenWoods',
      'BirthIsland_Exterior',
      'EverGrandeCity_ChampionsRoom',
      'EvergrandeCity_MonoChampRoom_1',
      'FarawayIsland_Entrance',
      'JaggedPass',
      'LilycoveCity',
      'MeteorFalls_HaxorusRoom',
      'MossdeepCity_Gym',
      'MtPyre_Exterior',
      'NavelRock_Top',
      'PetalburgWoods_BreloomRoom',
      'Route111',
      'Route113',
      'Route114',
      'Route120',
      'Route128',
      'Route132',
      'SeafloorCavern_Room9',
      'Seaspray_Cave_B1F',
      'SkyPillar_Outside',
      'SootopolisCity',
    ])
  })

  it('cycle 154b: pins the complete set of map-script setup identifiers the scan must cover', () => {
    // `scanMapScripts` matches MAP_SCAN_TOKENS by substring, so a setup
    // identifier the list does not cover would be invisible and MAPS_WITH_SETUP
    // could silently stay at 22 after an upstream pin bump. Scan every
    // `scripts.pory` for the two identifier families the battle setup uses.
    const identifiers = new Set<string>()
    for (const script of scripts) {
      for (const match of script.source.matchAll(/\bVAR_(?:BATTLE|MONOTYPE)[A-Z_0-9]*\b/g)) {
        identifiers.add(match[0])
      }
      for (const match of script.source.matchAll(/\bset(?:field|battle|inverse)[a-z_]*/g)) {
        identifiers.add(match[0])
      }
    }
    expect([...identifiers].sort()).toEqual([
      'VAR_BATTLE_FIELD_EFFECT_TYPE',
      'VAR_BATTLE_FIELD_ID',
      'VAR_MONOTYPE_BOOST',
      'setfieldeffectargument',
    ])

    // Each must be reachable: `VAR_BATTLE_FIELD_EFFECT_TYPE`,
    // `VAR_MONOTYPE_BOOST` and `setfieldeffectargument` are MAP_SCAN_TOKENS;
    // `VAR_BATTLE_FIELD_ID` is not, and is covered by its own MAP_SETUP_SPECS
    // unit instead (the spec loop scans every spec token separately).
    expect(MAP_SCAN_TOKENS).not.toContain('VAR_BATTLE_FIELD_ID')
    expect(MAP_SETUP_SPECS.some((spec) => spec.token === 'VAR_BATTLE_FIELD_ID')).toBe(true)
    for (const identifier of identifiers) {
      const coveredByScanToken = MAP_SCAN_TOKENS.some((token) => token.includes(identifier))
      const coveredBySpec = MAP_SETUP_SPECS.some((spec) => spec.token.includes(identifier))
      expect(coveredByScanToken || coveredBySpec, `${identifier} would be invisible`).toBe(true)
    }

    // The list is substring-matched and these six tokens are the complete set
    // found by the check above; adding a seventh without a new identifier
    // family is a sign the list drifted.
    expect(MAP_SCAN_TOKENS).toHaveLength(6)
  })

  it('loads 932 trainers and the true battleEvents row count', () => {
    expect(trainers).toHaveLength(TRAINER_COUNT)
    expect(result.trainerCount).toBe(TRAINER_COUNT)
    expect(battleEvents).toHaveLength(BATTLE_EVENT_ROWS)
    expect(result.battleEventRowCount).toBe(BATTLE_EVENT_ROWS)
    expect(new Set(battleEvents.map((row) => row.event)).size).toBe(DISTINCT_BATTLE_EVENTS)
    expect(result.distinctBattleEventCount).toBe(DISTINCT_BATTLE_EVENTS)
  })

  it('enumerates every unit kind', () => {
    const count = (kind: string) => result.units.filter((unit) => unit.kind === kind).length
    expect(count('map-setup')).toBe(MAP_SETUP_UNITS)
    expect(count('battle-type')).toBe(BATTLE_TYPE_UNITS)
    expect(count('difficulty-flag')).toBe(DIFFICULTY_FLAG_UNITS)
    expect(count('trainer-flag')).toBe(TRAINER_FLAG_UNITS)
    expect(count('hell-trainer-skill')).toBe(HELL_TRAINER_SKILL_UNITS)
    expect(count('battle-event')).toBe(BATTLE_EVENT_UNITS)
    expect(count('script-event')).toBe(SCRIPT_EVENT_UNITS)
  })

  it('classifies every unit exactly once as ported / unported / unclassified / allowlisted', () => {
    expect(result.totalDefined).toBe(result.units.length)
    expect(
      result.totalPorted + result.totalUnported + result.totalUnclassified + result.totalAllowlisted,
    ).toBe(result.totalDefined)
    for (const unit of result.units) {
      expect(['ported', 'unported', 'unclassified', 'allowlisted']).toContain(unit.status)
      if (unit.status === 'unported') {
        // registered-but-untested is a sub-count of unported, never a separate status.
        expect(typeof unit.registeredUntested).toBe('boolean')
      } else {
        expect(unit.registeredUntested).toBe(false)
      }
    }
    for (const summary of result.summaries) {
      expect(summary.ported + summary.unported + summary.unclassified + summary.allowlisted).toBe(
        summary.defined,
      )
      expect(summary.registeredUntested).toBeLessThanOrEqual(summary.unported)
    }
    // Every unit key is unique per kind, so no unit is counted twice.
    expect(new Set(result.units.map((unit) => `${unit.kind}:${unit.key}`)).size).toBe(
      result.totalDefined,
    )
  })

  it('reports the current unported unit count -- this number should only go DOWN', () => {
    expect(result.totalUnported).toBe(UNPORTED_UNIT_COUNT)
  })

  it('reports the current registered-but-untested unit count -- this number should only go DOWN', () => {
    expect(result.totalRegisteredUntested).toBe(REGISTERED_UNTESTED_UNIT_COUNT)
  })

  it('reports the current unclassified unit count -- this number should only go DOWN', () => {
    expect(result.totalUnclassified).toBe(UNCLASSIFIED_UNIT_COUNT)
  })

  it('validates every allowlist citation format', () => {
    expect(DEFAULT_ALLOWLIST.length).toBe(8)
    for (const entry of DEFAULT_ALLOWLIST) {
      expect(isValidAllowlistCitation(entry.cite)).toBe(true)
      expect(entry.reason.length).toBeGreaterThan(0)
    }
    expect(validateAllowlist(DEFAULT_ALLOWLIST)).toEqual([])
    // Every allowlisted unit's committed citation is the allowlist cite.
    for (const entry of DEFAULT_ALLOWLIST) {
      const unit = result.units.find((candidate) => candidate.key === entry.key)
      expect(unit?.status).toBe('allowlisted')
      expect(unit?.citation).toBe(entry.cite)
    }
  })

  it('negative (a): a fabricated map-setup unit with no sim token is unported', () => {
    const baseline = runInventory(SYNTHETIC_OPTIONS)
    const unit = baseline.units.find(
      (candidate) => candidate.kind === 'map-setup' && candidate.key === FABRICATED_TOKEN,
    )
    expect(unit?.token).toBe(FABRICATED_TOKEN)
    expect(unit?.status).toBe('unported')
    expect(unit?.registeredUntested).toBe(false)
    expect(unit?.testFile).toBeNull()
  })

  it('negative (b): a token in source but not in tests is unported + registeredUntested', () => {
    const registered = runInventory({ ...SYNTHETIC_OPTIONS, productionSource: FABRICATED_TOKEN })
    const unit = registered.units.find(
      (candidate) => candidate.kind === 'map-setup' && candidate.key === FABRICATED_TOKEN,
    )
    expect(unit?.status).toBe('unported')
    expect(unit?.registeredUntested).toBe(true)

    // The same token named in a test becomes ported.
    const both = runInventory({
      ...SYNTHETIC_OPTIONS,
      productionSource: FABRICATED_TOKEN,
      testSources: [
        { file: 'web/src/engine/sim/fabricated.test.ts', source: FABRICATED_TOKEN },
      ],
    })
    const ported = both.units.find(
      (candidate) => candidate.kind === 'map-setup' && candidate.key === FABRICATED_TOKEN,
    )
    expect(ported?.status).toBe('ported')
    expect(ported?.testFile).toBe('web/src/engine/sim/fabricated.test.ts')
  })

  it('negative (c): features really handled and tested today are ported; name-only matches are not', () => {
    // `BATTLE_TYPE_TRAINER` is a real port: `createSession` builds every session
    // through `buildBattleState`, which starts the flags at `BATTLE_TYPE_TRAINER`
    // (`battleFormat.ts`, matching `battle_setup.c:1242`), and the AI tests build
    // states with that flag.
    const trainerBattle = result.units.find(
      (candidate) => candidate.kind === 'battle-type' && candidate.key === 'BATTLE_TYPE_TRAINER',
    )
    expect(trainerBattle?.status).toBe('ported')
    expect(trainerBattle?.testFile).not.toBeNull()

    // `speedDown` is only named: C zeroes the Speed IV with `if (speedDown)
    // speedIV = 0;` (`src/pokemon.c:994`), and production does implement it
    // (`stats.ts:93`, `buildParty.ts:99`), but every engine test fixture sets
    // `speedDown: false` / `ironPill: false` and asserts nothing about Speed.
    // Registered, untested -- not ported.
    const speedDown = result.units.find(
      (candidate) => candidate.kind === 'difficulty-flag' && candidate.key === 'speedDown',
    )
    expect(speedDown?.status).toBe('unported')
    expect(speedDown?.registeredUntested).toBe(true)

    // `BATTLE_TYPE_DOUBLE` stays unported: `createSession` now builds a double
    // through `battleFormat.ts` (battle_main.c:1757-1762, :1910-1913), but the
    // inventory rules only count a driver line (`BATTLE_TYPE_DRIVER_FILES`),
    // so it is not set on a driver file.
    const doubleBattle = result.units.find(
      (candidate) => candidate.kind === 'battle-type' && candidate.key === 'BATTLE_TYPE_DOUBLE',
    )
    expect(doubleBattle?.status).toBe('unported')
    expect(doubleBattle?.registeredUntested).toBe(false)

    // `forcedDouble` stays unported: `createSession` builds a double through
    // `battleFormat.ts` (battle_main.c:1757-1762, :1910-1913), but the
    // inventory rules only count a driver line outside aiFlags.ts writing
    // battlersCount directly for forcedDouble.
    const forcedDouble = result.units.find(
      (candidate) => candidate.kind === 'trainer-flag' && candidate.key === 'forcedDouble',
    )
    expect(forcedDouble?.status).toBe('unported')
    expect(forcedDouble?.registeredUntested).toBe(false)
  })

  it('negative (d): an allowlist entry without an exact file:line cite is rejected', () => {
    expect(
      isValidAllowlistCitation('pipeline/.upstream/eliteredux-source/src/battle_util.c:9144'),
    ).toBe(true)
    expect(isValidAllowlistCitation('pipeline/.upstream/eliteredux-source/src/battle_util.c')).toBe(
      false,
    )
    expect(isValidAllowlistCitation('battle_util.c:not-a-line')).toBe(false)

    const bad: EnvironmentAllowlistEntry[] = [{ key: 'x', reason: 'because', cite: 'battle_util.c' }]
    expect(validateAllowlist(bad).length).toBeGreaterThan(0)
    expect(() => runInventory({ ...SYNTHETIC_OPTIONS, allowlist: bad })).toThrow()

    const good: EnvironmentAllowlistEntry[] = [
      {
        key: FABRICATED_TOKEN,
        reason: 'quoted C line is inert',
        cite: 'pipeline/.upstream/eliteredux-source/src/battle_util.c:9144',
      },
    ]
    const allowlisted = runInventory({ ...SYNTHETIC_OPTIONS, allowlist: good })
    const unit = allowlisted.units.find(
      (candidate) => candidate.kind === 'map-setup' && candidate.key === FABRICATED_TOKEN,
    )
    expect(unit?.status).toBe('allowlisted')
    expect(unit?.citation).toBe('pipeline/.upstream/eliteredux-source/src/battle_util.c:9144')
  })

  it('negative (e): evidence requirements make a name-only match insufficient', () => {
    const patternedSpec: MapSetupSpec = {
      ...FABRICATED_SPEC,
      evidence: { testPattern: /FABRICATED_BATTLE_SETUP\s*:\s*true/ },
    }
    const runWith = (options: Parameters<typeof runInventory>[0]) =>
      runInventory(options).units.find((unit) => unit.key === FABRICATED_TOKEN)

    // The token is in production and in a test, but the test sets it false --
    // the same shape as `speedDown: false` in every current engine fixture.
    const nameOnly = runWith({
      ...SYNTHETIC_OPTIONS,
      productionSource: FABRICATED_TOKEN,
      extraMapSetupSpecs: [patternedSpec],
      testSources: [
        { file: 'web/src/engine/sim/fabricated.test.ts', source: `${FABRICATED_TOKEN}: false` },
      ],
    })
    expect(nameOnly?.status).toBe('unported')
    expect(nameOnly?.registeredUntested).toBe(true)

    const behaviour = runWith({
      ...SYNTHETIC_OPTIONS,
      productionSource: FABRICATED_TOKEN,
      extraMapSetupSpecs: [patternedSpec],
      testSources: [
        { file: 'web/src/engine/sim/fabricated.test.ts', source: `${FABRICATED_TOKEN}: true` },
      ],
    })
    expect(behaviour?.status).toBe('ported')

    // Production can be scoped to the files that actually run the unit. A
    // mention in a unit-level helper (the `aiFlags.ts` case) is not evidence.
    const scopedSpec: MapSetupSpec = {
      ...FABRICATED_SPEC,
      evidence: { productionFiles: ['web/src/engine/sim/driver/session.ts'] },
    }
    const helperOnly = runWith({
      ...SYNTHETIC_OPTIONS,
      productionFiles: [
        { file: 'web/src/engine/sim/ai/aiFlags.ts', source: FABRICATED_TOKEN },
      ],
      extraMapSetupSpecs: [scopedSpec],
      testSources: [{ file: 'web/src/engine/sim/fabricated.test.ts', source: FABRICATED_TOKEN }],
    })
    expect(helperOnly?.status).toBe('unported')

    const driverPath = runWith({
      ...SYNTHETIC_OPTIONS,
      productionFiles: [
        { file: 'web/src/engine/sim/driver/session.ts', source: FABRICATED_TOKEN },
      ],
      extraMapSetupSpecs: [scopedSpec],
      testSources: [{ file: 'web/src/engine/sim/fabricated.test.ts', source: FABRICATED_TOKEN }],
    })
    expect(driverPath?.status).toBe('ported')
  })

  it('anchors three hand-derived citations read in the C', () => {
    const unitFor = (kind: string, key: string) =>
      result.units.find((unit) => unit.kind === kind && unit.key === key)

    expect(unitFor('map-setup', 'FLAG_TOTEM_BATTLE')?.citation).toBe(
      'pipeline/.upstream/eliteredux-source/src/battle_util.c:9144',
    )
    expect(unitFor('difficulty-flag', 'HELL_MODE_EXTRA_LEVELS_FLAG')?.citation).toBe(
      'pipeline/.upstream/eliteredux-source/src/battle_main.c:1805',
    )
    expect(unitFor('map-setup', 'VAR_TRAINER_PRIZE_BP')?.citation).toBe(
      'pipeline/.upstream/eliteredux-source/src/battle_script_commands.c:5809',
    )
  })

  it('lists only trainer ids that exist in trainers.json for every map-setup unit', () => {
    const known = new Set(trainers.map((trainer) => trainer.id))
    for (const unit of result.units.filter((candidate) => candidate.kind === 'map-setup')) {
      for (const id of unit.trainerIds) expect(known.has(id)).toBe(true)
    }
    // The monotype course is the densest map-setup scope; it must list real ids.
    const fieldId = result.units.find(
      (candidate) => candidate.kind === 'map-setup' && candidate.key === 'VAR_BATTLE_FIELD_ID',
    )
    expect(fieldId?.trainerIds.length).toBeGreaterThan(0)
  })

  it('cycle 154: scanTrainerIds reads paren-less multi_2_vs_2 opponents and skips the partner and back-pic ids', () => {
    const fixture: MapScript[] = [
      {
        map: 'FabricatedMulti',
        file: 'pipeline/.upstream/eliteredux-source/data/maps/FabricatedMulti/scripts.pory',
        source: [
          'Fabricated_EventScript_Multi::',
          '\tmulti_2_vs_2 TRAINER_COURTNEY_METEOR_FALLS, Text_A, TRAINER_GRUNT_METEOR_FALLS, Text_B, TRAINER_STEVEN_MOSSDEEP, TRAINER_BACK_PIC_MAY',
          '\ttrainerbattle_single(TRAINER_SINGLE_A, Text_C, Text_D)',
          '\ttrainerbattle_double(TRAINER_DOUBLE_A, Text_E, Text_F, TRAINER_DOUBLE_B)',
          '\tstarttagbattle(TRAINER_TAG_A, TRAINER_TAG_B, Text_G)',
          '//\tmulti_2_vs_2 TRAINER_COMMENTED_A, Text_H, TRAINER_COMMENTED_B, Text_I, TRAINER_COMMENTED_PARTNER, TRAINER_BACK_PIC_MAY',
        ].join('\n'),
      },
    ]

    const ids = scanTrainerIds(fixture, ['FabricatedMulti'])
    expect(ids).toEqual([
      'TRAINER_COURTNEY_METEOR_FALLS',
      'TRAINER_DOUBLE_A',
      'TRAINER_DOUBLE_B',
      'TRAINER_GRUNT_METEOR_FALLS',
      'TRAINER_SINGLE_A',
      'TRAINER_TAG_A',
      'TRAINER_TAG_B',
    ])
    // The multi macro's fifth argument is the partner, not an opponent.
    expect(ids).not.toContain('TRAINER_STEVEN_MOSSDEEP')
    expect(ids).not.toContain('TRAINER_BACK_PIC_MAY')
    expect(ids).not.toContain('TRAINER_COMMENTED_A')
    expect(ids).not.toContain('TRAINER_COMMENTED_PARTNER')
  })

  it('cycle 153h: scanTrainerIds reads the paren-less trainerbattle form and takes only the trainer argument', () => {
    const fixture: MapScript[] = [
      {
        map: 'FabricatedParenless',
        file: 'pipeline/.upstream/eliteredux-source/data/maps/FabricatedParenless/scripts.pory',
        source: [
          'Fabricated_EventScript_Trainers::',
          '\ttrainerbattle_single TRAINER_FIXTURE_A, Text_Intro, Text_Defeat',
          '\ttrainerbattle_no_intro TRAINER_FIXTURE_B, Text_Defeat',
          '\ttrainerbattle_double TRAINER_FIXTURE_C, Text_Intro, Text_Defeat, Text_NotEnough, Script_Register',
          '//\ttrainerbattle_single TRAINER_FIXTURE_D, Text_Intro, Text_Defeat',
        ].join('\n'),
      },
    ]

    const ids = scanTrainerIds(fixture, ['FabricatedParenless'])
    expect(ids).toEqual(['TRAINER_FIXTURE_A', 'TRAINER_FIXTURE_B', 'TRAINER_FIXTURE_C'])
    // Text/script labels are not trainer ids, and comment lines do not count.
    expect(ids.some((id) => id.startsWith('Text_') || id.startsWith('Script_'))).toBe(false)
    expect(ids).not.toContain('TRAINER_FIXTURE_D')
  })

  it('cycle 153h: a paren-less TRAINER_NONE call yields no trainer ids', () => {
    const fixture: MapScript[] = [
      {
        map: 'FabricatedNone',
        file: 'pipeline/.upstream/eliteredux-source/data/maps/FabricatedNone/scripts.pory',
        source: '\ttrainerbattle_single TRAINER_NONE, Text_Intro, Text_Defeat',
      },
    ]
    expect(scanTrainerIds(fixture, ['FabricatedNone'])).toEqual([])
  })

  it('cycle 153h: the real fog-map scripts list their paren-less trainer ids', () => {
    const rusturf = scanTrainerIds(scripts, ['RusturfTunnel'])
    expect(rusturf).toContain('TRAINER_GRUNT_RUSTURF_TUNNEL')
    expect(rusturf).toContain('TRAINER_MIKE_2')
    const room9 = scanTrainerIds(scripts, ['SeafloorCavern_Room9'])
    expect(room9).toContain('TRAINER_ARCHIE')
  })

  it('cycle 153h: header weather only becomes a unit for battle weather, trainers or not', () => {
    const hits = scanMapHeaderWeathers(scripts)
    expect(hits.map((hit) => hit.map)).toEqual([
      'LavaridgeTown_Gym_1F',
      'MarineCave_End',
      'MtPyre_Summit',
      'Route111_Desert',
      'Route111_SunhollowRuins',
      'RusturfTunnel',
      'SeafloorCavern_Room9',
      'TerraCave_End',
    ])
    // AlteringCave_B1F has a `setwildbattle SPECIES_MEWTWO` line but
    // WEATHER_NONE; Route111 has trainers and a custom-move wild battle but
    // WEATHER_SUNNY. Neither weather is in BATTLE_MAP_WEATHERS, so neither map
    // may be emitted.
    for (const map of ['AlteringCave_B1F', 'Route111']) {
      expect(hits.some((hit) => hit.map === map)).toBe(false)
      expect(result.units.some((unit) => unit.key.startsWith(`map-weather:${map}:`))).toBe(false)
    }
  })

  it('cycle 154: multi_2_vs_2 units are unported and carry the map trainers the scan finds', () => {
    const meteor = result.units.find(
      (unit) => unit.kind === 'battle-type' && unit.key === 'multi_2_vs_2:MeteorFalls_1F_1R',
    )
    const mossdeep = result.units.find(
      (unit) =>
        unit.kind === 'battle-type' && unit.key === 'multi_2_vs_2:MossdeepCity_SpaceCenter_2F',
    )
    expect(meteor).toBeDefined()
    expect(mossdeep).toBeDefined()
    expect(meteor?.token).toBe('multi_2_vs_2')
    expect(meteor?.status).toBe('unported')
    expect(meteor?.trainerIds).toEqual([
      'TRAINER_COURTNEY_METEOR_FALLS',
      'TRAINER_GRUNT_METEOR_FALLS',
    ])
    expect(mossdeep?.status).toBe('unported')
    // The unit takes scanTrainerIds over the whole map; cycle 153h made the
    // paren-less `trainerbattle_no_intro`/`trainerbattle_single` calls at
    // scripts.pory:72,78,84,363 visible, so the array grows from the two
    // multi_2_vs_2 opponents to every trainer in the map.
    expect(mossdeep?.trainerIds).toEqual([
      'TRAINER_COURTNEY_MOSSDEEP',
      'TRAINER_GRUNT_SPACE_CENTER_5',
      'TRAINER_GRUNT_SPACE_CENTER_6',
      'TRAINER_GRUNT_SPACE_CENTER_7',
      'TRAINER_MAXIE_MOSSDEEP',
      'TRAINER_TABITHA_MOSSDEEP',
    ])
    for (const unit of [meteor, mossdeep]) {
      expect(unit?.trainerIds).not.toContain('TRAINER_BACK_PIC_MAY')
      expect(unit?.trainerIds).not.toContain('TRAINER_BACK_PIC_BRENDAN')
      expect(unit?.trainerIds).not.toContain('TRAINER_STEVEN_MOSSDEEP')
    }
    expect(meteor?.scope).toContain('MeteorFalls_1F_1R')
    expect(meteor?.scope).toContain('MAY_TREECKO')
    expect(meteor?.scope).toContain('6 multi_2_vs_2 calls')
    expect(mossdeep?.scope).toContain('MossdeepCity_SpaceCenter_2F:274')
    expect(mossdeep?.scope).toContain('TRAINER_STEVEN_MOSSDEEP')
    expect(mossdeep?.scope).toContain('1 multi_2_vs_2 call')

    // Verified call count: 6 Meteor Falls calls, 1 Mossdeep call.
    const meteorScript = scripts.find((script) => script.map === 'MeteorFalls_1F_1R')
    const mossdeepScript = scripts.find((script) => script.map === 'MossdeepCity_SpaceCenter_2F')
    expect(meteorScript?.source.match(/multi_2_vs_2/g)).toHaveLength(6)
    expect(mossdeepScript?.source.match(/multi_2_vs_2/g)).toHaveLength(1)
  })

  it('cycle 154: a multi unit only flips when a driver battle-start line assigns battleTypeFlags', () => {
    const unit = result.units.find(
      (candidate) =>
        candidate.kind === 'battle-type' && candidate.key === 'multi_2_vs_2:MeteorFalls_1F_1R',
    )
    expect(unit?.evidence).toBeDefined()
    const evidence = unit!.evidence
    const namedTest: SourceFile[] = [
      {
        file: 'web/src/engine/sim/fabricatedMulti.test.ts',
        source: 'it("multi", () => { expect(multi_2_vs_2).toBe(true) })',
      },
    ]

    // The name in a driver file without a battleTypeFlags assignment is not enough.
    const namedOnly: SourceFile[] = [
      { file: 'web/src/engine/sim/driver/session.ts', source: 'const multi_2_vs_2 = 1' },
    ]
    expect(classifyToken(unit!.token, namedOnly, namedTest, evidence).status).toBe('unported')

    // Nor is an assignment outside the driver battle-start files.
    const helperAssign: SourceFile[] = [
      { file: 'web/src/engine/sim/ai/aiFlags.ts', source: 'battleTypeFlags |= multi_2_vs_2' },
    ]
    expect(classifyToken(unit!.token, helperAssign, namedTest, evidence).status).toBe('unported')

    // The driver assignment alone is not a port either: a test must name it.
    const driverAssign: SourceFile[] = [
      { file: 'web/src/engine/sim/driver/session.ts', source: 'battleTypeFlags |= multi_2_vs_2' },
    ]
    expect(classifyToken(unit!.token, driverAssign, [], evidence).status).toBe('unported')
    expect(classifyToken(unit!.token, driverAssign, namedTest, evidence).status).toBe('ported')
  })

  it('cycle 154: tag battles add three battle-type units with the union of tagBattles trainer ids', () => {
    const tagRows = loadTagBattleRows()
    // Pin the literal row count once, then derive everything else from the rows.
    expect(tagRows).toHaveLength(26)
    const union = [...new Set(tagRows.flatMap((row) => row.trainers))].sort()
    const mapCount = new Set(tagRows.map((row) => row.map)).size
    expect(result.tagBattleRowCount).toBe(tagRows.length)
    expect(result.tagBattleMapCount).toBe(mapCount)

    const tagKeys = ['FLAG_TAG_BATTLE', 'tagBattle:aiFlags', 'tagBattle:partyCap'] as const
    const tagUnits = result.units.filter(
      (unit) =>
        unit.kind === 'battle-type' &&
        (unit.key === 'FLAG_TAG_BATTLE' || unit.key.startsWith('tagBattle:')),
    )
    expect(tagUnits).toHaveLength(3)
    for (const key of tagKeys) {
      const unit = tagUnits.find((candidate) => candidate.key === key)
      expect(unit).toBeDefined()
      expect(unit?.status).not.toBe('ported')
      expect(unit?.trainerIds).toEqual(union)
    }

    const flagTag = tagUnits.find((unit) => unit.key === 'FLAG_TAG_BATTLE')
    expect(flagTag?.scope).toContain(String(tagRows.length))
    expect(flagTag?.scope).toContain(String(mapCount))
    expect(flagTag?.citation).toBe(
      'pipeline/.upstream/eliteredux-source/src/battle_setup.c:1470',
    )

    // Each cited C line contains the identifier the unit is about, and the
    // scope says the tag-to-flag link is inferred rather than read.
    const citedChecks = [
      { key: 'tagBattle:aiFlags', identifier: 'AI_FLAG_CHECK_BAD_MOVE' },
      { key: 'tagBattle:partyCap', identifier: 'monsCount' },
    ] as const
    for (const { key, identifier } of citedChecks) {
      const unit = tagUnits.find((candidate) => candidate.key === key)
      expect(unit?.scope).toContain('encounters.json')
      const match = unit?.citation.match(/^(.*):(\d+)$/)
      expect(match).not.toBeNull()
      if (!match) continue
      const lines = readFileSync(join(REPO_ROOT, match[1]), 'utf-8').split('\n')
      expect(lines[Number(match[2]) - 1]).toContain(identifier)
    }
  })

  it('cycle 154: BATTLE_EVENT_STICKY_WEB is allowlisted against the post-switch return', () => {
    const entry = DEFAULT_ALLOWLIST.find(
      (candidate) => candidate.key === 'BATTLE_EVENT_STICKY_WEB',
    )
    expect(entry).toBeDefined()
    expect(entry?.cite).toBe('pipeline/.upstream/eliteredux-source/src/battle_events.c:362')
    expect(entry?.reason).toContain('return EXEC_BATTLE_EVENTS_ALL_CLEAR;')

    const unit = result.units.find(
      (candidate) => candidate.kind === 'battle-event' && candidate.key === 'BATTLE_EVENT_STICKY_WEB',
    )
    expect(unit?.status).toBe('allowlisted')
    expect(unit?.citation).toBe(entry?.cite)

    const citeMatch = entry!.cite.match(/^(.*):(\d+)$/)
    expect(citeMatch).not.toBeNull()
    const citedLines = readFileSync(join(REPO_ROOT, citeMatch![1]), 'utf-8').split('\n')
    expect(citedLines[Number(citeMatch![2]) - 1].trim()).toBe('return EXEC_BATTLE_EVENTS_ALL_CLEAR;')
    // The C has no case for this event: only the PERMA_ variant exists.
    const eventsSource = readFileSync(
      join(REPO_ROOT, 'pipeline/.upstream/eliteredux-source/src/battle_events.c'),
      'utf-8',
    )
    expect(eventsSource).not.toContain('case BATTLE_EVENT_STICKY_WEB')
  })

  it('generates deterministic markdown and compares it with the committed doc (or writes with SIM_INVENTORY_WRITE=1)', () => {
    const generated = generateEnvironmentInventoryDoc(result)
    expect(generateEnvironmentInventoryDoc(result)).toBe(generated)

    if (process.env.SIM_INVENTORY_WRITE === '1') {
      writeFileSync(ENVIRONMENT_INVENTORY_DOC_PATH, generated, 'utf-8')
      console.log(`Wrote environment inventory doc to ${ENVIRONMENT_INVENTORY_DOC_PATH}`)
    }

    expect(existsSync(ENVIRONMENT_INVENTORY_DOC_PATH)).toBe(true)
    expect(readFileSync(ENVIRONMENT_INVENTORY_DOC_PATH, 'utf-8')).toBe(generated)
  })
})

describe('trainer-flag evidence', () => {
  const productionFiles = loadEngineProductionFiles()
  const testFiles = loadEngineTestFiles()

  const PORTED_TRAINER_FLAG_KEYS = [
    'risky',
    'preferStall',
    'preferStatus',
    'AI_FLAG_CHECK_BAD_MOVE',
    'AI_FLAG_TRY_TO_FAINT',
    'AI_FLAG_CHECK_VIABILITY',
    'AI_FLAG_SMART_SWITCHING',
    'AI_FLAG_HP_AWARE',
    'AI_FLAG_WILL_SUICIDE',
  ] as const

  for (const key of PORTED_TRAINER_FLAG_KEYS) {
    it(`classifies ${key} as ported on unmutated production files, and unported when the cited read line is removed`, () => {
      const spec = TRAINER_FLAG_SPECS.find((s) => s.key === key)
      expect(spec).toBeDefined()
      if (!spec) return

      const initial = classifyToken(spec.token, productionFiles, testFiles, spec.evidence)
      expect(initial.status).toBe('ported')

      expect(spec.evidence?.productionLinePattern).toBeDefined()
      const pattern = spec.evidence!.productionLinePattern!

      // Filter out any line matching the production line pattern from all production files
      const mutatedFiles: SourceFile[] = productionFiles.map((file) => ({
        file: file.file,
        source: file.source
          .split('\n')
          .filter((line) => !pattern.test(line))
          .join('\n'),
      }))

      const mutated = classifyToken(spec.token, mutatedFiles, testFiles, spec.evidence)
      expect(mutated.status).not.toBe('ported')
    })
  }

  // Cycle 153g: deleting the mint line in aiFlags.ts must break the port even
  // though the read site stays intact. `productionLinePattern` alone cannot
  // test this because aiFlags.ts is in `productionExcludeFiles`.
  const MINT_LINE_BY_KEY: ReadonlyArray<{ key: string; mint: RegExp; initiallyPorted: boolean }> = [
    { key: 'risky', mint: /if \(trainer\.risky\) flags \|= AI_FLAG_RISKY/, initiallyPorted: true },
    { key: 'preferStall', mint: /if \(trainer\.preferStall\) flags \|= AI_FLAG_STALL/, initiallyPorted: true },
    { key: 'preferStatus', mint: /if \(trainer\.preferStatus\) flags \|= AI_FLAG_PREFER_STATUS_MOVES/, initiallyPorted: true },
    { key: 'AI_FLAG_CHECK_BAD_MOVE', mint: /^\s*AI_FLAG_CHECK_BAD_MOVE\s*\|$/, initiallyPorted: true },
    { key: 'AI_FLAG_TRY_TO_FAINT', mint: /^\s*AI_FLAG_TRY_TO_FAINT\s*\|$/, initiallyPorted: true },
    { key: 'AI_FLAG_CHECK_VIABILITY', mint: /^\s*AI_FLAG_CHECK_VIABILITY\s*\|$/, initiallyPorted: true },
    // CHECK_FOE is deliberately unported (no sim read); its mint line is still
    // required so a future port cannot land with only half the evidence.
    { key: 'AI_FLAG_CHECK_FOE', mint: /^\s*AI_FLAG_CHECK_FOE\s*\|$/, initiallyPorted: false },
    { key: 'AI_FLAG_SMART_SWITCHING', mint: /^\s*AI_FLAG_SMART_SWITCHING\s*\|$/, initiallyPorted: true },
    { key: 'AI_FLAG_HP_AWARE', mint: /^\s*AI_FLAG_HP_AWARE\s*\|$/, initiallyPorted: true },
    { key: 'AI_FLAG_WILL_SUICIDE', mint: /^\s*AI_FLAG_WILL_SUICIDE\s*$/, initiallyPorted: true },
  ]

  for (const { key, mint, initiallyPorted } of MINT_LINE_BY_KEY) {
    it(`${key}: removing the aiFlags.ts mint line breaks the port while the read site stays intact`, () => {
      const spec = TRAINER_FLAG_SPECS.find((s) => s.key === key)
      expect(spec).toBeDefined()
      if (!spec) return
      expect(spec.evidence?.alsoRequires?.length ?? 0).toBeGreaterThan(0)

      // Negative control: the unmutated corpus keeps the unit ported (or, for
      // CHECK_FOE, unported because production never reads the bit).
      const initial = classifyToken(spec.token, productionFiles, testFiles, spec.evidence)
      expect(initial.status).toBe(initiallyPorted ? 'ported' : 'unported')

      // Remove exactly the minting line from aiFlags.ts; the read site in the
      // rest of the corpus stays untouched, so only `alsoRequires` can fail.
      let removed = 0
      const mutatedFiles: SourceFile[] = productionFiles.map((file) => {
        if (file.file !== 'web/src/engine/sim/ai/aiFlags.ts') return file
        const lines = file.source.split('\n').filter((line) => {
          if (!mint.test(line)) return true
          removed += 1
          return false
        })
        return { file: file.file, source: lines.join('\n') }
      })
      expect(removed).toBe(1)

      const mutated = classifyToken(spec.token, mutatedFiles, testFiles, spec.evidence)
      expect(mutated.status).not.toBe('ported')
    })
  }

  it('files AI_FLAG_CHECK_FOE as unported but tested, and flips it once a production hasFlag read appears', () => {
    const spec = TRAINER_FLAG_SPECS.find((s) => s.key === 'AI_FLAG_CHECK_FOE')!
    const realClassification = classifyToken(spec.token, productionFiles, testFiles, spec.evidence)
    expect(realClassification.status).toBe('unported')
    // It is NOT `registeredUntested`: the sim's with/without test names it and
    // asserts the flag changes nothing (the C's TRUE branch is hard-coded).
    expect(realClassification.registeredUntested).toBe(false)
    expect(spec.evidence?.productionLinePattern).toBeDefined()

    const syntheticFiles: SourceFile[] = [
      ...productionFiles,
      {
        file: 'web/src/engine/sim/ai/syntheticCheckFoe.ts',
        source: 'const useRealMoveset = hasFlag(state.aiFlags, AI_FLAG_CHECK_FOE)\n',
      },
    ]
    const fabricatedTest: SourceFile = {
      file: 'web/src/engine/sim/ai/syntheticCheckFoe.test.ts',
      source: "it('with and without AI_FLAG_CHECK_FOE the score is unchanged', () => {})\n",
    }
    const syntheticClassification = classifyToken(
      spec.token,
      syntheticFiles,
      [...testFiles, fabricatedTest],
      spec.evidence,
    )
    expect(syntheticClassification.status).toBe('ported')
  })

  it('rejects aiFlags.ts alone as insufficient production evidence for trainer flags', () => {
    for (const key of PORTED_TRAINER_FLAG_KEYS) {
      const spec = TRAINER_FLAG_SPECS.find((s) => s.key === key)!
      const classification = classifyToken(
        spec.token,
        [{ file: 'web/src/engine/sim/ai/aiFlags.ts', source: spec.token }],
        testFiles,
        spec.evidence,
      )
      expect(classification.status).toBe('unported')
    }
  })

  it('flips forcedDouble to ported when a production file outside aiFlags.ts writes battlersCount', () => {
    const spec = TRAINER_FLAG_SPECS.find((s) => s.key === 'forcedDouble')!
    const realClassification = classifyToken(spec.token, productionFiles, testFiles, spec.evidence)
    expect(realClassification.status).toBe('unported')
    expect(realClassification.registeredUntested).toBe(false)

    // Synthetic production file where battlersCount is set based on forcedDouble
    const syntheticFiles: SourceFile[] = [
      ...productionFiles,
      {
        file: 'web/src/engine/sim/driver/syntheticDouble.ts',
        source: 'const battlersCount = trainer.forcedDouble ? 4 : 2\n',
      },
    ]

    const syntheticClassification = classifyToken(
      spec.token,
      syntheticFiles,
      testFiles,
      spec.evidence,
    )
    expect(syntheticClassification.status).toBe('ported')
  })
})

describe('step 1: non-trainer-flag evidence', () => {
  const productionFiles = loadEngineProductionFiles()
  const testFiles = loadEngineTestFiles()

  it('1. BATTLE_TYPE_TRAINER is ported on unmodified files, and flips to unported when mutated to battleTypeFlags = BATTLE_TYPE_TRAINER & 0', () => {
    const spec = BATTLE_TYPE_SPECS.find((s) => s.key === 'BATTLE_TYPE_TRAINER')!
    expect(spec).toBeDefined()
    const initial = classifyToken(spec.token, productionFiles, testFiles, spec.evidence)
    expect(initial.status).toBe('ported')

    const mutatedFiles = productionFiles.map((file) => {
      if (!file.file.endsWith('battleFormat.ts')) return file
      return {
        file: file.file,
        source: file.source.replace(
          'const battleTypeFlags = BATTLE_TYPE_TRAINER',
          'const battleTypeFlags = BATTLE_TYPE_TRAINER & 0',
        ),
      }
    })
    const mutated = classifyToken(spec.token, mutatedFiles, testFiles, spec.evidence)
    expect(mutated.status).toBe('unported')
  })

  it('2. FLAG_SYS_INVERSE_BATTLE is ported by the session/runBattle assignment (battle_util.c:8028); a dummy constant alone is not enough', () => {
    const spec = MAP_SETUP_SPECS.find((s) => s.key === 'FLAG_SYS_INVERSE_BATTLE')!
    expect(spec).toBeDefined()

    // Baseline: ported. The real drivers carry `inverseBattle: options.inverseBattle`,
    // the FlagGet whose C site is battle_util.c:8028, and cycle5aInverseBattle.test.ts
    // names the flag.
    const baseline = classifyToken(spec.token, productionFiles, testFiles, spec.evidence)
    expect(baseline.status).toBe('ported')
    expect(baseline.productionEvidence).toMatch(
      /^web\/src\/engine\/sim\/driver\/(?:session|runBattle)\.ts:\d+$/,
    )

    // Mutation 2a: a dummy constant in constants.ts, with session.ts and runBattle.ts
    // removed, stays unported -- naming the flag is not the ported evidence.
    const dummyConstantFiles = productionFiles
      .filter((file) => !file.file.endsWith('session.ts') && !file.file.endsWith('runBattle.ts'))
      .map((file) => {
        if (!file.file.endsWith('constants.ts')) return file
        return {
          file: file.file,
          source: file.source + '\nexport const FLAG_SYS_INVERSE_BATTLE = 1\n',
        }
      })
    const dummyConstantClassification = classifyToken(
      spec.token,
      dummyConstantFiles,
      testFiles,
      spec.evidence,
    )
    expect(dummyConstantClassification.status).toBe('unported')
    expect(dummyConstantClassification.productionEvidence).toBeNull()

    // Mutation 2b: an `inverseBattle` assignment from a non-literal variable in
    // runBattle.ts plus a naming test flips it to ported.
    const variableAssignedFiles: SourceFile[] = [
      ...dummyConstantFiles,
      {
        file: 'web/src/engine/sim/driver/runBattle.ts',
        source: 'const x = { inverseBattle: options.inverseBattle }\n',
      },
    ]
    const namingTestFiles = [
      ...testFiles,
      {
        file: 'web/src/engine/sim/dummyInverse.test.ts',
        source: 'it("tests inverse battle", () => { expect(FLAG_SYS_INVERSE_BATTLE).toBe(1) })',
      },
    ]
    const portedClassification = classifyToken(
      spec.token,
      variableAssignedFiles,
      namingTestFiles,
      spec.evidence,
    )
    expect(portedClassification.status).toBe('ported')
  })

  it('3. emptied case body for BATTLE_EVENT_REFLECT, SPIKES, STEALTH_ROCK, LAST_STAND flips to unported', () => {
    const eventsToTest = [
      'BATTLE_EVENT_REFLECT',
      'BATTLE_EVENT_SPIKES',
      'BATTLE_EVENT_STEALTH_ROCK',
      'BATTLE_EVENT_LAST_STAND',
    ]
    for (const event of eventsToTest) {
      const evidence = battleEventEvidence(event)
      const initial = classifyToken(event, productionFiles, testFiles, evidence)
      expect(initial.status).toBe('ported')

      const mutatedFiles = productionFiles.map((file) => {
        if (!file.file.endsWith('battleEvents.ts')) return file
        const caseRegex = new RegExp(
          `(case\\s+['"]${event}['"]\\s*:)[\\s\\S]*?(?=\\n\\s*(?:case|default|\\}))`,
        )
        const mutatedSource = file.source.replace(caseRegex, '$1\n      break')
        expect(mutatedSource).not.toBe(file.source)
        return { file: file.file, source: mutatedSource }
      })

      const mutated = classifyToken(event, mutatedFiles, testFiles, evidence)
      expect(mutated.status).toBe('unported')
    }
  })

  it('4. registerBattleEvent(state, ev.event, ...) removed from session.ts flips every non-allowlisted battle-event unit to unported', () => {
    const mutatedFiles = productionFiles.map((file) => {
      if (!file.file.endsWith('session.ts')) return file
      return {
        file: file.file,
        source: file.source.replace(
          /registerBattleEvent\s*\(\s*state\s*,\s*ev\.event/g,
          '// removed',
        ),
      }
    })

    const mutatedInventory = runInventory({
      productionFiles: mutatedFiles,
      testSources: testFiles,
    })

    const battleEventUnits = mutatedInventory.units.filter((u) => u.kind === 'battle-event')
    expect(battleEventUnits.length).toBe(34)
    // BATTLE_EVENT_STICKY_WEB is allowlisted (no C case; battle_events.c:362),
    // so it stays allowlisted even when session.ts stops registering events.
    expect(battleEventUnits.filter((unit) => unit.status === 'unported')).toHaveLength(33)
    for (const unit of battleEventUnits) {
      expect(['unported', 'allowlisted']).toContain(unit.status)
    }
  })

  it('5. a name only in the BATTLE_EVENT_STEADY_* array at battleEvents.ts:108-114 (case label deleted) flips to unported', () => {
    const token = 'BATTLE_EVENT_STEADY_OFFENSE'
    const evidence = battleEventEvidence(token)
    const initial = classifyToken(token, productionFiles, testFiles, evidence)
    expect(initial.status).toBe('ported')

    const mutatedFiles = productionFiles.map((file) => {
      if (!file.file.endsWith('battleEvents.ts')) return file
      const caseRegex = new RegExp(
        `case\\s+['"]${token}['"]\\s*:[\\s\\S]*?(?=\\n\\s*(?:case|default|\\}))`,
      )
      const mutatedSource = file.source.replace(caseRegex, '')
      expect(mutatedSource).not.toBe(file.source)
      return { file: file.file, source: mutatedSource }
    })

    const mutated = classifyToken(token, mutatedFiles, testFiles, evidence)
    expect(mutated.status).toBe('unported')
  })

  it('6. a test that names the event only in a describe-level constant is not ported', () => {
    const token = 'BATTLE_EVENT_REFLECT'
    const evidence = battleEventEvidence(token)

    const nonAssertingTest: SourceFile[] = [
      {
        file: 'web/src/engine/sim/describeOnly.test.ts',
        source: `
          const BATTLE_EVENT_REFLECT = 1
          describe('describe-level constant only', () => {
            it('does unrelated work', () => {
              expect(1).toBe(1)
            })
          })
        `,
      },
    ]

    const classification = classifyToken(token, productionFiles, nonAssertingTest, evidence)
    expect(classification.status).toBe('unported')
  })

  it('7. real mutation of the unmodified corpus for REFLECT/SPIKES/STEALTH_ROCK via runInventory', () => {
    const events = ['BATTLE_EVENT_REFLECT', 'BATTLE_EVENT_SPIKES', 'BATTLE_EVENT_STEALTH_ROCK']
    for (const event of events) {
      const mutatedFiles = productionFiles.map((file) => {
        if (!file.file.endsWith('battleEvents.ts')) return file
        const caseRegex = new RegExp(
          `(case\\s+['"]${event}['"]\\s*:)[\\s\\S]*?(?=\\n\\s*(?:case|default|\\}))`,
        )
        return {
          file: file.file,
          source: file.source.replace(caseRegex, '$1\n      break'),
        }
      })

      const inventory = runInventory({
        productionFiles: mutatedFiles,
        testSources: testFiles,
      })
      const unit = inventory.units.find((u) => u.kind === 'battle-event' && u.key === event)
      expect(unit?.status).toBe('unported')
    }
  })

  it('pure helper hasLiveCaseBody correctly identifies live vs dead case bodies', () => {
    const liveSwitch = `
      switch (x) {
        case 'FOO':
          doSomething()
          break
        case 'BAR':
        case 'BAZ': {
          const y = 1
          break
        }
      }
    `
    expect(hasLiveCaseBody(liveSwitch, 'FOO')).toBe(true)
    expect(hasLiveCaseBody(liveSwitch, 'BAR')).toBe(true)
    expect(hasLiveCaseBody(liveSwitch, 'BAZ')).toBe(true)

    const deadSwitch = `
      switch (x) {
        case 'EMPTY_BREAK':
          break
        case 'EMPTY_RETURN':
          return;
        case 'EMPTY_BRACES': {}
        case 'EMPTY_CLOSE':
      }
    `
    expect(hasLiveCaseBody(deadSwitch, 'EMPTY_BREAK')).toBe(false)
    expect(hasLiveCaseBody(deadSwitch, 'EMPTY_RETURN')).toBe(false)
    expect(hasLiveCaseBody(deadSwitch, 'EMPTY_BRACES')).toBe(false)
    expect(hasLiveCaseBody(deadSwitch, 'EMPTY_CLOSE')).toBe(false)
    expect(hasLiveCaseBody(deadSwitch, 'NON_EXISTENT')).toBe(false)
  })

  it('pure helper testFileAssertsToken correctly checks assertion within test blocks', () => {
    const describeOnly = `
      const MY_TOKEN = 'token'
      describe('suite', () => {
        const INNER = MY_TOKEN
        it('tests unrelated', () => {
          expect(1).toBe(1)
        })
      })
    `
    expect(testFileAssertsToken(describeOnly, 'MY_TOKEN')).toBe(false)

    const assertingTest = `
      describe('suite', () => {
        it('tests the token', () => {
          expect(hasFlag(state, MY_TOKEN)).toBe(true)
        })
      })
    `
    expect(testFileAssertsToken(assertingTest, 'MY_TOKEN')).toBe(true)

    const nonAssertingIt = `
      describe('suite', () => {
        it('uses token without expect', () => {
          console.log(MY_TOKEN)
        })
      })
    `
    expect(testFileAssertsToken(nonAssertingIt, 'MY_TOKEN')).toBe(false)
  })

  it('8. real corpus units have productionEvidence: BATTLE_EVENT_REFLECT has line in battleEvents.ts, FLAG_SYS_INVERSE_BATTLE has the runBattle.ts assignment (battle_util.c:8028)', () => {
    const inventory = runInventory()
    const reflect = inventory.units.find((u) => u.key === 'BATTLE_EVENT_REFLECT')
    expect(reflect?.productionEvidence?.startsWith('web/src/engine/sim/battleEvents.ts:')).toBe(
      true,
    )
    const inverse = inventory.units.find((u) => u.key === 'FLAG_SYS_INVERSE_BATTLE')
    // battle_util.c:8028's FlagGet now has a production line: runBattle.ts passes
    // `inverseBattle: options.inverseBattle` through to createSession.
    expect(inverse?.productionEvidence).toMatch(
      /^web\/src\/engine\/sim\/driver\/runBattle\.ts:\d+$/,
    )
  })
})

const REPO_ROOT = fileURLToPath(new URL('../../../../../', import.meta.url))

describe('step 2-3: hell skills and map weather', () => {
  const productionFiles = loadEngineProductionFiles()
  const testFiles = loadEngineTestFiles()

  it('parses hell trainer skills from synthetic source and real header (24 trainers, 29 rows)', () => {
    const synthetic = `
// Comment line
const u16 sTrainerSkillList[TRAINERS_COUNT][MAX_HELL_TRAINERS_GYM_SKILLS][BATTLE_EVENT_ARGUMENTS] = {
    [TRAINER_SYNTHETIC_1] = {
        [HELL_MODE_TRAINER_SKILL_1] = {BATTLE_EVENT_EVIOLITE, 0, 0}, // inline comment
        [HELL_MODE_TRAINER_SKILL_2] = {BATTLE_EVENT_EXTRA_ABILITIES_1, ABILITY_UNNERVE, 0},
    },
    [TRAINER_SYNTHETIC_2] = {
        [HELL_MODE_TRAINER_SKILL_1] = {BATTLE_EVENT_SPIKES, 1, 0},
    },
};
`
    const parsedSynthetic = parseHellTrainerSkills(synthetic)
    expect(parsedSynthetic).toEqual([
      {
        trainer: 'TRAINER_SYNTHETIC_1',
        slot: 'HELL_MODE_TRAINER_SKILL_1',
        event: 'BATTLE_EVENT_EVIOLITE',
        data0: '0',
        data1: '0',
        line: 5,
      },
      {
        trainer: 'TRAINER_SYNTHETIC_1',
        slot: 'HELL_MODE_TRAINER_SKILL_2',
        event: 'BATTLE_EVENT_EXTRA_ABILITIES_1',
        data0: 'ABILITY_UNNERVE',
        data1: '0',
        line: 6,
      },
      {
        trainer: 'TRAINER_SYNTHETIC_2',
        slot: 'HELL_MODE_TRAINER_SKILL_1',
        event: 'BATTLE_EVENT_SPIKES',
        data0: '1',
        data1: '0',
        line: 9,
      },
    ])

    const realPath = join(
      REPO_ROOT,
      'pipeline/.upstream/eliteredux-source/src/data/hell_trainer_skills.h',
    )
    const realSource = readFileSync(realPath, 'utf-8')
    const realRows = parseHellTrainerSkills(realSource)
    const distinctTrainers = new Set(realRows.map((r) => r.trainer))
    expect(distinctTrainers.size).toBe(24)
    expect(realRows).toHaveLength(29)
  })

  it('contains one unit per hell skill row, all unported, each citing a header line that contains the event', () => {
    const realPath = join(
      REPO_ROOT,
      'pipeline/.upstream/eliteredux-source/src/data/hell_trainer_skills.h',
    )
    const realSource = readFileSync(realPath, 'utf-8')
    const realRows = parseHellTrainerSkills(realSource)
    const realLines = realSource.split('\n')

    for (const row of realRows) {
      const unitKey = `${row.trainer}#${row.slot}:${row.event}`
      const unit = result.units.find(
        (u) => u.key === unitKey && u.kind === 'hell-trainer-skill',
      )
      expect(unit).toBeDefined()
      expect(unit?.status).toBe('unported')
      expect(unit?.citation).toBe(
        `pipeline/.upstream/eliteredux-source/src/data/hell_trainer_skills.h:${row.line}`,
      )
      const citedLine = realLines[row.line - 1]
      expect(citedLine).toContain(row.event)
    }
  })

  it('mutation: session.ts reading sTrainerSkillList plus naming test required to flip ported', () => {
    const calvinUnit = result.units.find(
      (u) =>
        u.key ===
        'TRAINER_CALVIN_1#HELL_MODE_TRAINER_SKILL_1:BATTLE_EVENT_NO_PROTECT',
    )!
    expect(calvinUnit).toBeDefined()
    expect(calvinUnit.status).toBe('unported')

    const row = {
      trainer: 'TRAINER_CALVIN_1',
      slot: 'HELL_MODE_TRAINER_SKILL_1',
      event: 'BATTLE_EVENT_NO_PROTECT',
      data0: '0',
      data1: '0',
      line: 22,
    }
    const evidence = hellTrainerSkillEvidence(row)

    // Baseline: unported
    const baseline = classifyToken(
      calvinUnit.token,
      productionFiles,
      testFiles,
      evidence,
    )
    expect(baseline.status).toBe('unported')

    // Mutation with naming/asserting test but WITHOUT sTrainerSkillList in session.ts: stays unported
    const dummyAssertingTest: SourceFile[] = [
      ...testFiles,
      {
        file: 'web/src/engine/sim/dummyHellSkill.test.ts',
        source:
          'it("tests hell skill", () => { expect(BATTLE_EVENT_NO_PROTECT).toBeDefined() })',
      },
    ]
    const withoutSession = classifyToken(
      calvinUnit.token,
      productionFiles,
      dummyAssertingTest,
      evidence,
    )
    expect(withoutSession.status).toBe('unported')

    // Mutation with sTrainerSkillList in session.ts but WITHOUT asserting test: stays unported
    const sessionWithSkills = productionFiles.map((f) => {
      if (!f.file.endsWith('session.ts')) return f
      return {
        file: f.file,
        source: f.source + '\nconst _skillTable = sTrainerSkillList;\n',
      }
    })
    const withoutTest = classifyToken(
      calvinUnit.token,
      sessionWithSkills,
      [],
      evidence,
    )
    expect(withoutTest.status).toBe('unported')

    // Mutation with BOTH: flips to ported
    const withBoth = classifyToken(
      calvinUnit.token,
      sessionWithSkills,
      dummyAssertingTest,
      evidence,
    )
    expect(withBoth.status).toBe('ported')
  })

  it('mutation: map weather requires map-weather source in session.ts plus asserting test to flip ported', () => {
    const desertUnit = result.units.find(
      (u) => u.key === 'map-weather:Route111_Desert:WEATHER_SANDSTORM',
    )!
    expect(desertUnit).toBeDefined()
    expect(desertUnit.status).toBe('unported')

    const dummyAssertingTest: SourceFile[] = [
      ...testFiles,
      {
        file: 'web/src/engine/sim/dummyMapWeather.test.ts',
        source:
          'it("tests map weather", () => { expect(WEATHER_SANDSTORM).toBeDefined() })',
      },
    ]

    // 1. A session.ts copy with an added line `const weather = 'WEATHER_SANDSTORM'`
    // leaves it unported even with an asserting test (rejects bare name match).
    const sessionWithBareWeather = productionFiles.map((f) => {
      if (!f.file.endsWith('session.ts')) return f
      return {
        file: f.file,
        source: f.source + "\nconst weather = 'WEATHER_SANDSTORM';\n",
      }
    })
    const bareMatch = classifyToken(
      desertUnit.token,
      sessionWithBareWeather,
      dummyAssertingTest,
      desertUnit.evidence,
    )
    expect(bareMatch.status).toBe('unported')

    // 2. A copy with the new required pattern but no asserting test stays unported.
    const sessionWithMapWeather = productionFiles.map((f) => {
      if (!f.file.endsWith('session.ts')) return f
      return {
        file: f.file,
        source: f.source + "\nconst mapWeather = 'WEATHER_SANDSTORM';\n",
      }
    })
    const withoutTest = classifyToken(
      desertUnit.token,
      sessionWithMapWeather,
      testFiles,
      desertUnit.evidence,
    )
    expect(withoutTest.status).toBe('unported')

    // 3. A copy with the pattern and an asserting test flips it to ported.
    const withBoth = classifyToken(
      desertUnit.token,
      sessionWithMapWeather,
      dummyAssertingTest,
      desertUnit.evidence,
    )
    expect(withBoth.status).toBe('ported')
  })

  it('setweather is no longer in DEFAULT_ALLOWLIST; map-weather units exist for the 8 maps with verified trainer ids or a scripted wild fight', () => {
    expect(DEFAULT_ALLOWLIST.some((entry) => entry.key === 'setweather')).toBe(
      false,
    )

    const setweatherUnit = result.units.find((u) => u.key === 'setweather')
    expect(setweatherUnit).toBeDefined()
    expect(setweatherUnit?.status).toBe('unported')
    expect(setweatherUnit?.scope).toBe('overworld weather seeds battle weather')
    expect(setweatherUnit?.citation).toBe(
      'pipeline/.upstream/eliteredux-source/src/battle_util.c:4349',
    )

    // 8 map-weather units: 4 with verified trainer ids, 2 more that gained
    // paren-less trainer ids in cycle 153h, and 2 with only a scripted wild fight.
    const flanneryGym = result.units.find(
      (u) =>
        u.key === 'map-weather:LavaridgeTown_Gym_1F:WEATHER_FOG_HORIZONTAL',
    )
    expect(flanneryGym).toBeDefined()
    expect(flanneryGym?.status).toBe('unported')
    expect(flanneryGym?.trainerIds).toContain('TRAINER_FLANNERY_1')
    expect(flanneryGym?.trainerIds).toEqual([
      'TRAINER_AXLE',
      'TRAINER_COLE',
      'TRAINER_DANIELLE',
      'TRAINER_ELI',
      'TRAINER_FLANNERY_1',
      'TRAINER_FLANNERY_2',
      'TRAINER_FLANNERY_3',
      'TRAINER_FLANNERY_4',
      'TRAINER_FLANNERY_5',
      'TRAINER_GERALD',
      'TRAINER_JACE',
      'TRAINER_JEFF',
      'TRAINER_KEEGAN',
    ])

    const mtPyre = result.units.find(
      (u) => u.key === 'map-weather:MtPyre_Summit:WEATHER_FOG_HORIZONTAL',
    )
    expect(mtPyre).toBeDefined()
    expect(mtPyre?.status).toBe('unported')
    expect(mtPyre?.trainerIds).toEqual([
      'TRAINER_ARCHIE_MT_PYRE',
      'TRAINER_GRUNT_MT_PYRE_1',
      'TRAINER_GRUNT_MT_PYRE_2',
      'TRAINER_GRUNT_MT_PYRE_3',
      'TRAINER_GRUNT_MT_PYRE_4',
      'TRAINER_MATT_MT_PYRE',
    ])

    const desert = result.units.find(
      (u) => u.key === 'map-weather:Route111_Desert:WEATHER_SANDSTORM',
    )
    expect(desert).toBeDefined()
    expect(desert?.status).toBe('unported')
    expect(desert?.trainerIds).toEqual([
      'TRAINER_AMANDA',
      'TRAINER_LETT',
      'TRAINER_ORWELL',
      'TRAINER_RODRICK',
    ])

    const sunhollow = result.units.find(
      (u) => u.key === 'map-weather:Route111_SunhollowRuins:WEATHER_SANDSTORM',
    )
    expect(sunhollow).toBeDefined()
    expect(sunhollow?.status).toBe('unported')
    expect(sunhollow?.trainerIds).toEqual(['TRAINER_GRUNT_SUNHOLLOW_1'])

    // Cycle 153h: two fog maps whose trainers are called paren-lessly, and two
    // whose only fight is a scripted wild battle (`setwildbattle`).
    const rusturf = result.units.find(
      (u) => u.key === 'map-weather:RusturfTunnel:WEATHER_FOG_HORIZONTAL',
    )
    expect(rusturf).toBeDefined()
    expect(rusturf?.status).toBe('unported')
    expect(rusturf?.trainerIds).toEqual([
      'TRAINER_GRUNT_RUSTURF_TUNNEL',
      'TRAINER_MIKE_2',
    ])

    const room9 = result.units.find(
      (u) => u.key === 'map-weather:SeafloorCavern_Room9:WEATHER_FOG_HORIZONTAL',
    )
    expect(room9).toBeDefined()
    expect(room9?.status).toBe('unported')
    expect(room9?.trainerIds).toEqual(['TRAINER_ARCHIE'])

    const marineCave = result.units.find(
      (u) => u.key === 'map-weather:MarineCave_End:WEATHER_FOG_HORIZONTAL',
    )
    expect(marineCave).toBeDefined()
    expect(marineCave?.status).toBe('unported')
    expect(marineCave?.trainerIds).toEqual([])

    const terraCave = result.units.find(
      (u) => u.key === 'map-weather:TerraCave_End:WEATHER_FOG_HORIZONTAL',
    )
    expect(terraCave).toBeDefined()
    expect(terraCave?.status).toBe('unported')
    expect(terraCave?.trainerIds).toEqual([])

    // Distinct setweather units in scripts
    expect(
      result.units.find((u) => u.key === 'setweather:WEATHER_DOWNPOUR'),
    ).toBeDefined()
    expect(
      result.units.find((u) => u.key === 'setweather:WEATHER_FOG_HORIZONTAL'),
    ).toBeDefined()
    expect(
      result.units.find((u) => u.key === 'setweather:WEATHER_RAIN'),
    ).toBeDefined()
    expect(
      result.units.find((u) => u.key === 'setweather:WEATHER_SANDSTORM'),
    ).toBeDefined()
  })
})

describe('step 4: hell and difficulty rules', () => {
  const productionFiles = loadEngineProductionFiles()
  const testFiles = loadEngineTestFiles()

  /** The C identifier each cited line must contain (not always the unit token). */
  const HELL_UNITS = [
    { key: 'hellDamageReduction', identifier: 'isHellMode' },
    { key: 'hellTypeEffectiveness', identifier: 'HELL_MODE_TYPE_EFFECTIVENESS_CHANGE' },
    { key: 'hellNoEnemyFullParalysis', identifier: 'disableParalysisCancel' },
    { key: 'hellPlayerFlinchFails', identifier: 'MOVE_EFFECT_FLINCH' },
    { key: 'hellEvasionClause', identifier: 'IsEvasionClauseDisablingMove' },
    { key: 'hellSleepMovePP', identifier: 'CalculatePPWithBonusPlayer' },
    { key: 'sleepClause', identifier: 'IsSleepClauseDisablingMove' },
    { key: 'hellHeldItemClause', identifier: 'DIFFICULTY_HELL' },
    { key: 'easyTrainerEvs', identifier: 'DIFFICULTY_EASY' },
  ] as const

  it('adds the nine hell/difficulty rules as unported difficulty-flag units with real C lines', () => {
    for (const { key, identifier } of HELL_UNITS) {
      const unit = result.units.find(
        (candidate) => candidate.kind === 'difficulty-flag' && candidate.key === key,
      )
      expect(unit).toBeDefined()
      expect(unit?.status).toBe('unported')
      // The token is a C-side identifier absent from comment-stripped production
      // and from every test, so the rule is invisible to the sim, not merely
      // untested.
      expect(unit?.registeredUntested).toBe(false)

      const match = unit?.citation.match(/^(.*):(\d+)$/)
      expect(match).not.toBeNull()
      if (!match) continue
      const lines = readFileSync(join(REPO_ROOT, match[1]), 'utf-8').split('\n')
      expect(lines[Number(match[2]) - 1]).toContain(identifier)
    }
  })

  it('a production comment naming a hell token does not flip the unit to ported', () => {
    const spec = DIFFICULTY_FLAG_SPECS.find((candidate) => candidate.key === 'hellDamageReduction')
    expect(spec).toBeDefined()
    if (!spec) return

    const baseline = classifyToken(spec.token, productionFiles, testFiles, spec.evidence)
    expect(baseline.status).toBe('unported')

    // A bare name in a comment is not production evidence: classifyToken strips
    // comments before matching, the same mutation shape as the 153c/153d tests.
    const commentOnly = productionFiles.map((file) =>
      file.file.endsWith('attackCanceller.ts')
        ? { file: file.file, source: `${file.source}\n// ${spec.token}\n` }
        : file,
    )
    const commented = classifyToken(spec.token, commentOnly, testFiles, spec.evidence)
    expect(commented.status).toBe('unported')
    expect(commented.registeredUntested).toBe(false)

    // The contrast: a real code line registers the name, but with no test naming
    // it the unit is still unported -- a name alone is never a port.
    const namedInCode = productionFiles.map((file) =>
      file.file.endsWith('attackCanceller.ts')
        ? { file: file.file, source: `${file.source}\nconst ${spec.token} = 1\n` }
        : file,
    )
    const registered = classifyToken(spec.token, namedInCode, testFiles, spec.evidence)
    expect(registered.status).toBe('unported')
    expect(registered.registeredUntested).toBe(true)
  })

  it('corrects the two badge-flag scopes: FLAG_BADGE03_GET and player-only FLAG_BADGE05_GET', () => {
    const extraLevels = result.units.find(
      (candidate) =>
        candidate.kind === 'difficulty-flag' && candidate.key === 'HELL_MODE_EXTRA_LEVELS_FLAG',
    )
    expect(extraLevels?.scope).toContain('FLAG_BADGE03_GET')

    const zeroIvs = result.units.find(
      (candidate) =>
        candidate.kind === 'difficulty-flag' && candidate.key === 'HELL_MODE_0_IVS_FLAG',
    )
    expect(zeroIvs?.scope).toContain('FLAG_BADGE05_GET')
    expect(zeroIvs?.scope).toContain('player')
  })
})
