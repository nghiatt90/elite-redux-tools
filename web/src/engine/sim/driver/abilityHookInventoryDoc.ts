import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { AbilityHookRecord, HookKind, InventoryResult, PairClassification } from './abilityHookInventory'
import { PORTED_ATTACKER_ABILITIES, PORTED_DEFENDER_ABILITIES } from '../moveEnd'

const ENGINE_DIR = fileURLToPath(new URL('../../', import.meta.url))
const REPO_ROOT = fileURLToPath(new URL('../../../../../', import.meta.url))

export interface InventoryDocDeps {
  hookKinds: readonly HookKind[]
  portedAttackerBranchAbilities: ReadonlySet<string>
  portedDefenderBranchAbilities: ReadonlySet<string>
}

function collectEngineSourceFiles(dir: string): string[] {
  const result: string[] = []
  const entries = readdirSync(dir, { withFileTypes: true })
  for (const entry of entries) {
    const fullPath = join(dir, entry.name)
    if (entry.isDirectory()) {
      result.push(...collectEngineSourceFiles(fullPath))
    } else if (
      entry.isFile() &&
      entry.name.endsWith('.ts') &&
      !entry.name.endsWith('.test.ts') &&
      !entry.name.includes('abilityHookInventory')
    ) {
      result.push(fullPath)
    }
  }
  return result
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Generates the deterministic markdown content for docs/battle-sim/ability-hook-inventory.md.
 */
export function generateInventoryDocImpl(
  inventory: InventoryResult,
  abilityHooksData: Record<string, AbilityHookRecord>,
  sourcesLockPath: string,
  deps: InventoryDocDeps,
): string {
  const lines: string[] = []

  const sourcesLock = JSON.parse(readFileSync(sourcesLockPath, 'utf-8'))
  const elitereduxSourceSha = sourcesLock.sources?.['eliteredux-source']?.sha
  const erConfigSha = sourcesLock.sources?.['er-config']?.sha
  const gameVersion = sourcesLock.game_version
  if (!elitereduxSourceSha || !erConfigSha || !gameVersion) {
    throw new Error(`sources.lock.json at ${sourcesLockPath} is missing required fields`)
  }

  // Section 1: Header
  lines.push('# Ability Hook Completeness Inventory')
  lines.push('')
  lines.push('Static completeness audit of all ability hooks defined in `data/v2.65beta/abilityHooks.json` against the battle simulator and damage engine implementations.')
  lines.push('')
  lines.push(`- **Source Commit (eliteredux-source)**: \`${elitereduxSourceSha}\` (game version \`${gameVersion}\`)`)
  lines.push(`- **Source Commit (er-config)**: \`${erConfigSha}\``)
  lines.push('- **Regeneration Command**: `SIM_INVENTORY_WRITE=1 npm --prefix web test -- --run src/engine/sim/driver/abilityHookInventory.test.ts`')
  lines.push('')

  // Section 2: Classification Method per Hook Kind
  lines.push('## Classification Method per Hook Kind')
  lines.push('')
  lines.push('A `(ability, hook)` pair is classified as **ported** only when an explicit registry entry or case branch handles that exact ability and hook. Below are the detection mechanisms per hook kind:')
  lines.push('')
  lines.push('1. **Calc-side hooks (18 kinds)**: Checked via `lookupAbility(id)` in `web/src/engine/abilities/registry.ts` (populated by `web/src/engine/abilities/impl/index.ts`). Ported iff `!isUnmodelled(entry)` and `typeof entry[hook] === "function"`.')
  lines.push('   - `onOffensiveMultiplier`, `onDefensiveMultiplier`, `onStat`, `onStab`, `onCrit`, `onTypeEffectiveness`, `onAfterTypeEffectiveness`, `onChooseOffensiveStat`, `onChooseDefensiveStat`, `onSwapSplit`, `onMoveType`, `onRecoil`, `onPriority`, `onMoldBreaker`, `onParentalBond`, `onAbsorb`, `onImmune`, `onInfiltrate`. (`onRecoil` and `onAbsorb` also consult their sim-side handler tables).')
  lines.push('2. **onAttacker**: Membership in exported `PORTED_ATTACKER_ABILITIES` (`web/src/engine/sim/moveEnd.ts`) **and** branch evidence in `handleAttackerMoveEndAbility`: an `abilityId === \'ABILITY_X\'` comparison, a key of a table the handler indexes with `[abilityId]` (`ATE_ON_HIT_STATUS`, `ON_EITHER_CONTACT_STATUS`), or the alias comparison it resolves (`ABILITY_SPECTRAL_SHROUD` -> the `ABILITY_SPECTRALIZE` row).')
  lines.push('3. **onDefender**: Membership in exported `PORTED_DEFENDER_ABILITIES` (`web/src/engine/sim/moveEnd.ts`) **and** branch evidence in `handleDefenderMoveEndAbility`: an `abilityId === \'ABILITY_X\'` comparison or a key of `CONTACT_COUNTERATTACKS` / `ON_EITHER_CONTACT_STATUS`.')
  lines.push('4. **onEntry**: Handled across weather/terrain/entry-move/intimidate/announce dispatch in `applySwitchInAbilities` (`web/src/engine/sim/switchInAbility.ts`). The ported set is derived from that dispatcher: the keys of `WEATHER_SETTER_MAP`, `TERRAIN_SETTER_MAP`, `PORTED_ENTRY_MOVE_MAP`, `INTIMIDATE_CLONE_MAP`, `ADD_TYPE_ON_ENTRY` and `ANNOUNCE_ONLY_ON_ENTRY`, plus every `case` label or ability-variable comparison (`abilityId === ...`) in `applySwitchInAbilities` and the same-file helpers it calls. Bare literals passed as arguments, array elements or map values are not evidence.')
  lines.push('5. **onEndTurn**: `runEndTurnAbilities` switch cases in `web/src/engine/sim/endTurn.ts`.')
  lines.push('6. **onAccuracy**: Cases in `runAttackerAbilityHook` and `runDefenderAbilityHook` in `web/src/engine/sim/accuracy.ts`.')
  lines.push('7. **onBattlerFaints**: Dispatched in `web/src/engine/sim/moveEnd.ts` (`dispatchOnBattlerFaints`): `ABILITY_STRIKEOUT`, `SET_STATE_ON_EFFECT_ABILITIES` (`web/src/engine/sim/statusEffects.ts`), keys of `KO_STAT_RAISES`, `KO_SOUL_EATER_ABILITIES`, `KO_JAWS_OF_CARNAGE_ABILITIES`, and `KO_CRIT_BOOST_ABILITIES`. All other `ON_BATTLER_FAINTS_ABILITIES` hit the unmodelled note.')
  lines.push('8. **onBeforeAttack**: Dispatched by `resolveBeforeAttackTypeChange` in `web/src/engine/sim/beforeAttack.ts` (called from `runMovePipeline` in `turn.ts`). Ported set: the case labels of `isProteanFamilyAbility` there, extracted from source text -- the Protean lambda (src/abilities.cc:2331-2342) and its Libero/RKS System/Pattern Change aliases. Color Change, DNA Scramble, Flammable Coat, Prismatic Fur and Stance Change stay unported.')
  lines.push('9. **onBlockStatDrops**: Case labels of `statDropBlockForAbility` (`web/src/engine/sim/statBuffs.ts`), extracted from source text.')
  lines.push('10. **onCanStatusType**: Quoted `ABILITY_...` ids inside `canPoisonType` and `canParalyzeType` (`web/src/engine/sim/statusEffects.ts`), extracted from source text: the CanPoisonType bypass array, the Angel\'s Wrath `MOVE_POISON_STING` comparison, and the CanParalyzeType bypass array.')
  lines.push('11. **onCopyMove**: Dispatched by `runCopyMoveHook` from `runMoveEndDancer` (`web/src/engine/sim/moveEnd.ts`, MOVEEND_DANCER). Ported set: the `abilityId === \'ABILITY_X\'` comparisons inside `runCopyMoveHook`, extracted from source text -- Dancer and Samba (`IsDance`), Parroting (`IsSoundMove`) and Lunar Affinity (the move\'s `lunar` flag), all four `onCopyMove` hooks in the data.')
  lines.push('12. **onDisguise**: Not ported (bust handler not modelled; note in `web/src/engine/sim/moveEnd.ts`).')
  lines.push('13. **onExit**: Case labels of `dispatchSwitchOutAbilities` (`web/src/engine/sim/turn.ts`), extracted from source text; note-only branches are unported.')
  lines.push('14. **onModifyEffectChance**: `abilityId === \'ABILITY_X\'` comparisons inside `getMoveEffectChance` (`web/src/engine/sim/statusEffects.ts`), extracted from source text.')
  lines.push('15. **onModifyMoveFlags**: `MODIFY_MOVE_FLAGS_GRANTS` records the `MOVE_FLAG_*` families each hook grants, read from `src/abilities.cc` at the pinned SHA. A pair is ported only when **every** granted family is listed in `MOVE_FLAG_CONSUMERS_WIRED` **and** has a returning-true `battlerHasSimAbility` branch for that ability in the matching sim predicate: SOUND in `isSoundMove`, KEEN_EDGE in `isKeenEdgeMove`, KICK in `isStrikerMove`, PUNCH in `isPunchMove` (`web/src/engine/sim/statusEffects.ts`), DANCE in `isDanceMove` (`web/src/engine/sim/moveEnd.ts`), MEGA_LAUNCHER in `isMegaLauncherBoostedMove` (`web/src/engine/sim/moveTargetFlags.ts`). Cycle 150ibcd3 swept every C consumer of `DoesMoveMatchFlag` (`src/abilities.cc:358-386`) and of the six `Is*` wrappers (`src/battle_util.c:9245`, `:9373`, `:9375`, `:9377`, `:9379`, `:9381`) for all six families and wired all of them, so all 10 pairs are ported: punch, kick, sound, dance, keenEdge and megaLauncher. One static-read site changed: the accuracy bridge built `moveFlagMegaLauncher` from `flags.bulletBased` plus a Gunman-status test, and now calls `isMegaLauncherBoostedMove` (`web/src/engine/sim/accuracyBridge.ts`). Consumers that read `dispatchCalc.isIronFistBoosted` (punch: Punching Glove contact, Punching Glove damage, Blitz Boxer priority, Icicle Fist, Vitality Strike) and `matchesMoveFlag` (the calc-side multipliers and hooks) read the same `DoesMoveMatchFlag` port, so the ability-granted bit reaches them. The AI static sound reads (`src/battle_ai_main.c:771`, `:1180` -> `web/src/engine/sim/ai/aiCheckBadMove.ts`) stay because the C AI is static there too. Earlier cycles: 150ibbd routed Heal Pulse (`battle_script_commands.c:7269`), Throat Spray (`battle_util.c:6114`) and Pinnacle Blade (`battle_util.c:6597`); 150ibc added `matchesMoveFlag` to the onChooseOffensiveStat/onChooseDefensiveStat/onCrit/onImmune/onParentalBond contexts; 150ibcc ported PUNCH and the Precise Fist effect chance; 150ibcd2 routed the Dancer/Samba copy hook; cycles 150ibcb/150ibcd made every action builder compute `TurnOrderMoveView.isKeenEdge` with `isKeenEdgeMove` instead of hard-coding false.')
  lines.push('16. **onModifyTargetFlag**: Handled in `getBattlerBattleMoveTargetFlags` (`web/src/engine/sim/moveTargetFlags.ts`).')
  lines.push('17. **onPreemptAction**: Cases in `tryPreemptiveActions` (`web/src/engine/sim/preempt.ts`).')
  lines.push('18. **onReactive**: `abilityId === \'ABILITY_X\'` comparisons inside `runReactiveAbilityEffects` (`web/src/engine/sim/statBuffs.ts`) plus the members of `POISON_PUPPETEER_CLONE_ABILITIES` that appear as `case \'ABILITY_X\'` labels inside `runPoisonPuppeteerClone` (the gate set alone is not evidence: Frostbind and Hemotoxin are in it but only raise a note); note-only branches are unported.')
  lines.push('19. **onRevive**: Handled in `latchRecurringNightmareOnFaint` (`web/src/engine/sim/turn.ts`, `ABILITY_RECURRING_NIGHTMARE`).')
  lines.push('20. **onStatLowered**: Handled in `ON_STAT_LOWERED_HOOKS` (`web/src/engine/sim/statBuffs.ts`).')
  lines.push('21. **onStatusImmune**: Handled in `OWN_STATUS_IMMUNE_CONDITIONS` (`web/src/engine/sim/statusEffects.ts`).')
  lines.push('22. **onTerrain**: Cases in `dispatchOnTerrainChange` (`web/src/engine/sim/onWeather.ts`).')
  lines.push('23. **onTrap**: Case labels of `onTrap` (`web/src/engine/sim/escape.ts`), extracted from source text.')
  lines.push('24. **onWeather**: Cases in `dispatchOnWeatherChange` (`web/src/engine/sim/onWeather.ts`).')
  lines.push('')
  const attackerListed = Object.keys(abilityHooksData).filter((id) => Boolean(abilityHooksData[id]?.hooks?.onAttacker))
  const attackerNoBranch = attackerListed
    .filter((id) => PORTED_ATTACKER_ABILITIES.has(id) && !deps.portedAttackerBranchAbilities.has(id))
    .sort()
  const defenderListed = Object.keys(abilityHooksData).filter((id) => Boolean(abilityHooksData[id]?.hooks?.onDefender))
  const defenderNoBranch = defenderListed
    .filter((id) => PORTED_DEFENDER_ABILITIES.has(id) && !deps.portedDefenderBranchAbilities.has(id))
    .sort()
  const noBranchText = (ids: string[]): string => (ids.length === 0 ? 'none' : ids.map((id) => `\`${id}\``).join(', '))
  lines.push(
    `Move-end branch evidence: ${attackerNoBranch.length} of the ${attackerListed.length} defined \`onAttacker\` pairs are listed in \`PORTED_ATTACKER_ABILITIES\` with no branch in \`handleAttackerMoveEndAbility\` (${noBranchText(attackerNoBranch)}). ${defenderNoBranch.length} of the ${defenderListed.length} defined \`onDefender\` pairs are listed in \`PORTED_DEFENDER_ABILITIES\` with no branch in \`handleDefenderMoveEndAbility\` (${noBranchText(defenderNoBranch)}). A listed pair with no branch is unported, not an error.`,
  )
  lines.push('')

  // Section 3: Summary Table
  lines.push('## Hook Completeness Summary')
  lines.push('')
  lines.push('| Hook Kind | Defined | Ported | Allowlisted | Unported | Unclassified | Ability Mentioned in Tests |')
  lines.push('| :--- | :--- | :--- | :--- | :--- | :--- | :--- |')
  for (const s of inventory.summaries) {
    lines.push(
      `| ${s.hook} | ${s.defined} | ${s.ported} | ${s.allowlisted} | ${s.unported} | ${s.unclassified} | ${s.abilityMentionedInTests} |`,
    )
  }
  lines.push(
    `| **Total** | **${inventory.totalDefined}** | **${inventory.totalPorted}** | **${inventory.totalAllowlisted}** | **${inventory.totalUnported}** | **${inventory.totalUnclassified}** | **${inventory.totalAbilityMentionedInTests}** |`,
  )
  lines.push('')

  // Section 4: Full List of Unported Pairs
  lines.push('## Unported Ability Hook Pairs')
  lines.push('')
  lines.push('Grouped by hook kind, sorted alphabetically. Source lines cite `pipeline/.upstream/eliteredux-source/src/abilities.cc`.')
  lines.push('')

  const unportedByHook = new Map<HookKind, PairClassification[]>()
  for (const p of inventory.unportedPairs) {
    if (!unportedByHook.has(p.hook)) unportedByHook.set(p.hook, [])
    unportedByHook.get(p.hook)!.push(p)
  }

  const hooksWithUnported = deps.hookKinds.filter((h) => (unportedByHook.get(h)?.length ?? 0) > 0)
  for (const hook of hooksWithUnported) {
    const pairs = unportedByHook.get(hook)!
    lines.push(`### ${hook} (${pairs.length})`)
    lines.push('')
    for (const p of pairs) {
      const testTag = p.abilityMentionedInTest ? ' *(ability mentioned in test)*' : ''
      lines.push(`- \`${p.ability}\` (src/abilities.cc:${p.sourceLine})${testTag}`)
    }
    lines.push('')
  }

  // Section 5: Bitfield-only abilities
  const bitfieldOnlyIds = Object.keys(abilityHooksData)
    .filter((id) => {
      const rec = abilityHooksData[id]
      return !rec.hooks || Object.keys(rec.hooks).length === 0
    })
    .sort()

  lines.push('## Bitfield-Only Abilities')
  lines.push('')
  lines.push(
    `Abilities that define no hook lambdas in \`abilityHooks.json\`, only flags/bitfields. Total: **${bitfieldOnlyIds.length} abilities**.`,
  )
  lines.push('')
  lines.push('### Bitfield Implementation Status in Engine & Sim Code')
  lines.push('')
  lines.push(
    'Static detection of bitfield names across production TypeScript source files under `web/src/engine/` (excluding tests and inventory files). Note that matching on `\\bname\\b` is a name match and is a weak signal, not proof of full mechanical fidelity.',
  )
  lines.push('')
  lines.push('| Bitfield | Read by Code? | Citing Files |')
  lines.push('| :--- | :--- | :--- |')

  const allBitfields = new Set<string>()
  for (const rec of Object.values(abilityHooksData)) {
    if (rec.bitfields) {
      for (const name of Object.keys(rec.bitfields)) {
        allBitfields.add(name)
      }
    }
  }
  const sortedBitfields = Array.from(allBitfields).sort()
  const engineFiles = collectEngineSourceFiles(ENGINE_DIR)
  const fileContents = engineFiles.map((file) => ({
    relPath: relative(REPO_ROOT, file).replace(/\\/g, '/'),
    content: readFileSync(file, 'utf-8'),
  }))

  for (const bf of sortedBitfields) {
    const regex = new RegExp(`\\b${escapeRegExp(bf)}\\b`)
    const citingFiles = fileContents
      .filter((fc) => regex.test(fc.content))
      .map((fc) => fc.relPath)
      .sort()

    const readByCode = citingFiles.length > 0 ? 'Yes' : 'No'
    const citingText =
      citingFiles.length > 0 ? citingFiles.map((p) => `\`${p}\``).join(', ') : '*(not read by sim or engine code)*'
    lines.push(`| \`${bf}\` | ${readByCode} | ${citingText} |`)
  }

  lines.push('')
  lines.push(`### Complete List of ${bitfieldOnlyIds.length} Bitfield-Only Abilities`)
  lines.push('')

  for (const id of bitfieldOnlyIds) {
    const rec = abilityHooksData[id]
    const bfs = rec.bitfields ? Object.keys(rec.bitfields).sort().join(', ') : 'none'
    lines.push(`- \`${id}\` (src/abilities.cc:${rec.sourceLine}): ${bfs}`)
  }
  lines.push('')

  return lines.join('\n')
}
