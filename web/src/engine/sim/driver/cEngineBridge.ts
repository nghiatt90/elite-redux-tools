// Drives the real C engine (tools/c-engine) with the TS player policies.
//
// Every decision the C game asks for, the harness dumps its battle memory
// (tools/c-engine/snap.py `snapshot`), and this module rebuilds a FRESH TS
// session from that dump -- no TS game runs alongside -- and asks the
// configured policy what to do. Answers are in C party order, which is the
// fixture team with the lead moved to slot 0 (tools/c-engine/build2.py
// `ordered_team`).
//
// The converter is tools/c-engine/ts/bridge.ts; the policies are the same
// entry points playComparisonGame uses (createTeamLayer, chooseExpectimaxAction).

import { resolve } from 'node:path'
import {
  applySnapshot,
  formatPath,
  normalizePath,
  UNMAPPED_C,
  unconvertedSnapshotPaths,
  type BaseSpeciesLookup,
  type CSnapshot,
} from '../../../../../tools/c-engine/ts/bridge'
import { createRandomSource } from '../rng'
import { PARTY_SIZE } from '../constants'
import type { BattleState, BattlerState } from '../state'
import { DEFAULT_EXPECTIMAX, chooseExpectimaxAction, createHeuristicPlayerReplacement, type ExpectimaxOptions, type PlayerChoice } from './expectimax'
import type { SimDataBundle } from './loadSimData'
import type { PolicyTraceEntry } from './policyBattle'
import { createPlaybookPolicy, type Playbook } from './playbook'
import { buildFightSetup, type PolicyComparisonFight, type PolicyFightSetup } from './policyComparison'
import { decodeGenome, type Genome } from './roleGa'
import { beginTurn, cloneSession, createSession, type BattleSession } from './session'
import { createTeamLayer } from './teamLayer'
import type { TeamGenes } from './teamBench'
import { DEFAULT_TEAM_GENES } from './teamGenes'
import { turnDamagePredictions, type DamagePred, type TurnDamagePreds } from './damagePred'

export { turnDamagePredictions }
export type { DamagePred }

export type CBridgeConfig = 'ga' | 'role' | 'expectimax' | 'playbook'

const RESOURCE_FLAG_FLASH_FIRE = 0x1

/** Form species -> the species a fresh TS party holds for it (bridge.ts
 * BaseSpeciesLookup): a mega/primal record's `from`, else `formOf`. */
export function baseSpeciesLookup(data: SimDataBundle): BaseSpeciesLookup {
  const out: BaseSpeciesLookup = new Map()
  for (const species of data.speciesById.values()) {
    const s = species as unknown as { id?: unknown; megas?: unknown; primals?: unknown; formOf?: unknown }
    const fromOf = (list: unknown): unknown =>
      Array.isArray(list) ? (list.find((x) => x && typeof x === 'object' && 'from' in x) as { from?: unknown } | undefined)?.from : undefined
    const from = fromOf(s.megas) ?? fromOf(s.primals) ?? s.formOf
    if (typeof s.id === 'string' && typeof from === 'string') out.set(s.id, from)
  }
  return out
}

/** Fixture JSON the bridge server reads: `CBRIDGE_FIXTURE` (absolute, or
 * relative to the repo root `root`), else the default E4 fixture. */
export function bridgeFixturePath(env: Record<string, string | undefined>, root: string): string {
  const raw = env.CBRIDGE_FIXTURE
  if (raw === undefined || raw === '') return resolve(root, 'docs/battle-sim/role-policy-test-fights.json')
  return resolve(root, raw)
}

/** Level cap the bridge starts `fight` at, via buildFightSetup so a fight
 * without a cap throws the same error. */
export function startLevel(data: SimDataBundle, fight: PolicyComparisonFight): number {
  return buildFightSetup(data, fight).levelCap
}

/** Fixture slot of each C party slot: the lead first, the rest in fixture order. */
export function cPartyOrder(teamSize: number, lead: number): number[] {
  return [lead, ...Array.from({ length: teamSize }, (_, i) => i).filter((i) => i !== lead)]
}

/** A fresh session for `setup`, then the C snapshot applied on top, with the
 * player party put back in FIXTURE order (roles, genes and leadIndex are
 * indexed by fixture slot). The opponent party stays in C order, which is
 * trainers.json order. */
export function sessionFromSnapshot(
  setup: PolicyFightSetup,
  snap: CSnapshot,
  options: {
    seed: number
    leadIndex: number
    baseSpecies: BaseSpeciesLookup
    playerReplacement?: (state: BattleState, battlerId: number) => number
  },
): BattleSession {
  const fresh = createSession({
    data: setup.data,
    playerParty: setup.party,
    opponentTrainer: setup.trainer,
    tier: setup.tier,
    rng: createRandomSource(options.seed),
    leadIndex: options.leadIndex,
    playerReplacement:
      options.playerReplacement ?? createHeuristicPlayerReplacement(setup.data, setup.fightSpec.inverseBattle),
    inverseBattle: setup.fightSpec.inverseBattle,
    battleEvents: setup.fightSpec.battleEvents,
    startFieldEffects: setup.fightSpec.startFieldEffects,
    format: setup.fightSpec.format,
  })
  const inC = applySnapshot(fresh.state, snap, undefined, options.baseSpecies)
  // A party-only "snapshot" in fixture order: applySnapshot reorders every
  // party index to match it and rewrites nothing else.
  const fixtureOrder: CSnapshot = {
    sides: [
      { party: setup.party.map((p) => ({ species: p.speciesId })) },
      { party: inC.sides[1].party.map((p) => ({ species: p.speciesId })) },
    ],
  }
  const state = applySnapshot(inC, fixtureOrder, undefined, options.baseSpecies)
  // The TS keeps Flash Fire's boost in volatiles.flashFire; the C keeps it as
  // RESOURCE_FLAG_FLASH_FIRE in gBattleResources->flags (include/battle.h:68),
  // which the converter carries only as the raw resourceFlags word.
  for (const battler of state.battlers) {
    if (battler) battler.volatiles.flashFire = ((battler.resourceFlags ?? 0) & RESOURCE_FLAG_FLASH_FIRE) !== 0
  }
  // cloneSession rebuilds turnDeps / chooseAiDeps from the new state.
  return cloneSession({ ...fresh, state }, options.seed)
}

/** A C snapshot leaf the converter does not carry into the TS state. */
export interface UnmappedField {
  path: string
  /** UNMAPPED_C's reason, or null when the leaf is in neither the converter
   * table nor UNMAPPED_C (a converter gap). */
  reason: string | null
}

export function unmappedFields(snap: CSnapshot): UnmappedField[] {
  const out = new Map<string, string | null>()
  const listed = UNMAPPED_C.map((e) => ({ key: formatPath(normalizePath(e.path)), reason: e.reason }))
  const reasonOf = (path: string): string | null => listed.find((l) => l.key === path)?.reason ?? null
  for (const path of unconvertedSnapshotPaths(snap)) {
    const key = formatPath(normalizePath(path))
    out.set(key, null)
  }
  // Leaves UNMAPPED_C excuses: they are still C state the TS never sees.
  const walk = (value: unknown, path: (string | number)[]): void => {
    if (value !== null && typeof value === 'object') {
      for (const [k, v] of Array.isArray(value) ? value.entries() : Object.entries(value)) walk(v, [...path, k])
      return
    }
    if (path[0] === 'meta') return
    const key = formatPath(normalizePath(path))
    const reason = reasonOf(key)
    if (reason !== null && !out.has(key)) out.set(key, reason)
  }
  walk(snap, [])
  return [...out.entries()].map(([path, reason]) => ({ path, reason })).sort((a, b) => a.path.localeCompare(b.path))
}

/** What the harness enters into the C game. `slot` is a move slot (-1 =
 * Struggle, chosen by the game itself once FIGHT is pressed); `switchTo` is a
 * C party slot, for a SWITCH or a pivot move's mid-turn replacement. `pred`
 * carries TS's own damage prediction for both active battlers on the state
 * the answer was chosen from (null when either active battler is missing or
 * fainted); a later parity scan compares it with the HP C actually lost. */
export interface CTurnAnswer {
  kind: 'move' | 'switch' | 'none'
  slot?: number
  move?: string | null
  switchTo?: number | null
  trace: string
  pred: TurnDamagePreds | null
}

export interface CBridgeGame {
  config: CBridgeConfig
  /** The effective expectimax options this run plays (defaults + CBRIDGE_EXPECTIMAX),
   * or null for a config that does not play expectimax. The server echoes this in
   * its start reply so the run log shows the options only when they matter. */
  expectimax: ExpectimaxOptions | null
  /** Fixture slot of the lead (the genome's lead for 'ga'). */
  lead: number
  /** cOrder[c] = fixture slot of C party slot c. */
  cOrder: number[]
  /** Called at each between-turns stop. `tenure` changes whenever our active
   * mon switched in since the last call; the role layer keys its per-mon memory
   * on battler object identity, so the same tenure keeps the same object. */
  turn(snap: CSnapshot, turn: number, tenure: number): CTurnAnswer
  /** The game asks for a replacement (faint). Returns a C party slot. */
  replace(snap: CSnapshot): number
  /** The last session built (for fidelity dumps). */
  lastSession(): BattleSession | null
}

/** Parse `CBRIDGE_LEAD`, `CBRIDGE_EXPECTIMAX` and `CBRIDGE_GENES` overrides
 * from an env map. */
export function bridgeOverridesFromEnv(env: Record<string, string | undefined>): {
  lead: number | null
  expectimax: ExpectimaxOptions
  genes: TeamGenes
} {
  let lead: number | null = null
  const leadRaw = env.CBRIDGE_LEAD
  if (leadRaw !== undefined && leadRaw !== '') {
    const n = Number(leadRaw)
    if (leadRaw.trim() === '' || !Number.isInteger(n) || n < 0) {
      throw new Error(`bridgeOverridesFromEnv: invalid CBRIDGE_LEAD ${JSON.stringify(leadRaw)}`)
    }
    lead = n
  }

  let expectimax: ExpectimaxOptions = { ...DEFAULT_EXPECTIMAX }
  const expRaw = env.CBRIDGE_EXPECTIMAX
  if (expRaw !== undefined && expRaw !== '') {
    let parsed: unknown
    try {
      parsed = JSON.parse(expRaw)
    } catch (err) {
      throw new Error(`bridgeOverridesFromEnv: CBRIDGE_EXPECTIMAX is not valid JSON: ${err instanceof Error ? err.message : String(err)}`)
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`bridgeOverridesFromEnv: CBRIDGE_EXPECTIMAX must be a JSON object`)
    }
    validateExpectimaxOverrides(parsed as Record<string, unknown>)
    expectimax = { ...DEFAULT_EXPECTIMAX, ...(parsed as Partial<ExpectimaxOptions>) }
  }

  const genes = parseGenesOverride(env.CBRIDGE_GENES)

  return { lead, expectimax, genes }
}

function freshTeamGenes(): TeamGenes {
  return {
    purposeOrder: [...DEFAULT_TEAM_GENES.purposeOrder],
    purposeFlags: { ...DEFAULT_TEAM_GENES.purposeFlags },
    switchInSafety: DEFAULT_TEAM_GENES.switchInSafety,
    otherMoveKoRisk: DEFAULT_TEAM_GENES.otherMoveKoRisk,
    sacrificePriority: [...DEFAULT_TEAM_GENES.sacrificePriority],
  }
}

function invalidGenesOverride(message: string): never {
  throw new Error(`bridgeOverridesFromEnv: invalid CBRIDGE_GENES ${message}`)
}

/** Parse `CBRIDGE_GENES` into team-layer genes: a fresh deep copy of
 * `DEFAULT_TEAM_GENES` when unset or empty, else a validated JSON override
 * merged key by key over the defaults (`purposeFlags` merges per flag). */
function parseGenesOverride(raw: string | undefined): TeamGenes {
  if (raw === undefined || raw === '') return freshTeamGenes()
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    throw new Error(
      `bridgeOverridesFromEnv: CBRIDGE_GENES is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
    )
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    invalidGenesOverride('must be a JSON object')
  }
  const record = parsed as Record<string, unknown>
  const defaultKeys = Object.keys(DEFAULT_TEAM_GENES) as (keyof TeamGenes)[]
  for (const key of Object.keys(record)) {
    if (!defaultKeys.includes(key as keyof TeamGenes)) {
      invalidGenesOverride(`key ${JSON.stringify(key)} is not a TeamGenes key`)
    }
  }
  const out = freshTeamGenes()
  if ('purposeOrder' in record) {
    const order = record.purposeOrder
    const expected = DEFAULT_TEAM_GENES.purposeOrder
    if (
      !Array.isArray(order) ||
      order.length !== expected.length ||
      new Set(order).size !== expected.length ||
      !order.every((p) => typeof p === 'string' && (expected as readonly string[]).includes(p))
    ) {
      invalidGenesOverride(`purposeOrder ${JSON.stringify(order)} is not a permutation of ${JSON.stringify(expected)}`)
    }
    out.purposeOrder = [...(order as TeamGenes['purposeOrder'])]
  }
  if ('purposeFlags' in record) {
    const flags = record.purposeFlags
    if (flags === null || typeof flags !== 'object' || Array.isArray(flags)) {
      invalidGenesOverride(`purposeFlags ${JSON.stringify(flags)} must be an object`)
    }
    const defaults = DEFAULT_TEAM_GENES.purposeFlags
    for (const [key, value] of Object.entries(flags as Record<string, unknown>)) {
      if (!Object.prototype.hasOwnProperty.call(defaults, key)) {
        invalidGenesOverride(`unknown purposeFlags key ${JSON.stringify(key)}`)
      }
      if (typeof value !== 'boolean') {
        invalidGenesOverride(`purposeFlags.${key} = ${JSON.stringify(value)} must be a boolean`)
      }
    }
    out.purposeFlags = { ...defaults, ...(flags as Partial<TeamGenes['purposeFlags']>) }
  }
  if ('switchInSafety' in record) {
    const value = record.switchInSafety
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      invalidGenesOverride(`switchInSafety ${JSON.stringify(value)} must be a finite number`)
    }
    out.switchInSafety = value
  }
  if ('otherMoveKoRisk' in record) {
    const value = record.otherMoveKoRisk
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      invalidGenesOverride(`otherMoveKoRisk ${JSON.stringify(value)} must be a finite number`)
    }
    out.otherMoveKoRisk = value
  }
  if ('sacrificePriority' in record) {
    const value = record.sacrificePriority
    if (!Array.isArray(value) || !value.every((n) => typeof n === 'number' && Number.isFinite(n))) {
      invalidGenesOverride(`sacrificePriority ${JSON.stringify(value)} must be an array of finite numbers`)
    }
    out.sacrificePriority = [...(value as number[])]
  }
  return out
}

function invalidExpectimaxOverride(key: string, value: unknown, expected: string): never {
  throw new Error(
    `bridgeOverridesFromEnv: invalid CBRIDGE_EXPECTIMAX key ${JSON.stringify(key)} = ${JSON.stringify(value)} (expected ${expected})`,
  )
}

/** Reject keys and values CBRIDGE_EXPECTIMAX cannot mean. A mistyped run config
 * used to merge silently and play a different config than the one written. */
function validateExpectimaxOverrides(parsed: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(parsed)) {
    switch (key) {
      case 'depth':
      case 'samples':
      case 'innerSamples':
        if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
          invalidExpectimaxOverride(key, value, 'an integer >= 1')
        }
        break
      case 'switchMargin':
      case 'preserveWeight':
        if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
          invalidExpectimaxOverride(key, value, 'a finite number >= 0')
        }
        break
      case 'statusTerms':
        if (typeof value !== 'boolean') invalidExpectimaxOverride(key, value, 'a boolean')
        break
      case 'preserveSlot':
        if (value !== null && (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value >= PARTY_SIZE)) {
          invalidExpectimaxOverride(key, value, `null or an integer 0-${PARTY_SIZE - 1}`)
        }
        break
      // These carry live functions/objects, not JSON: there is no env spelling.
      case 'moveData':
      case 'dataContext':
        invalidExpectimaxOverride(key, value, 'not settable from CBRIDGE_EXPECTIMAX')
        break
      default:
        invalidExpectimaxOverride(key, value, 'a known ExpectimaxOptions key')
    }
  }
  // A numeric preserveSlot alone turns on the forced-replacement exclusion but
  // not the leaf term, because the replacement's preserveWeight would default
  // to 0 while preserveScore treats an undefined weight as off. Require the
  // weight whenever a slot is named; `preserveSlot: null` stays valid alone.
  if (typeof parsed.preserveSlot === 'number' && parsed.preserveWeight === undefined) {
    invalidExpectimaxOverride('preserveSlot', parsed.preserveSlot, 'used together with preserveWeight (or null)')
  }
}

export function createCBridgeGame(options: {
  data: SimDataBundle
  fight: PolicyComparisonFight
  config: CBridgeConfig
  /** Required for 'ga'. */
  genome?: Genome
  /** Required for 'playbook'. */
  playbook?: Playbook
  seed: number
  baseSpecies?: BaseSpeciesLookup
}): CBridgeGame {
  const { data, fight, config, seed } = options
  const setup = buildFightSetup(data, fight)
  const baseSpecies = options.baseSpecies ?? baseSpeciesLookup(data)
  if (config === 'ga' && !options.genome) throw new Error('createCBridgeGame: config ga needs a genome')
  if (config === 'playbook' && !options.playbook) throw new Error('createCBridgeGame: config playbook needs a playbook')
  const decoded = config === 'ga' ? decodeGenome(options.genome!) : null
  const overrides = bridgeOverridesFromEnv(process.env)
  const lead = overrides.lead ?? (decoded ? decoded.leadIndex : setup.leadIndex)
  if (lead < 0 || lead >= setup.party.length) {
    throw new Error(`createCBridgeGame: lead ${lead} outside party of size ${setup.party.length}`)
  }
  const preserveSlot = overrides.expectimax.preserveSlot
  if (preserveSlot != null && (preserveSlot < 0 || preserveSlot >= setup.party.length)) {
    throw new Error(`createCBridgeGame: preserveSlot ${preserveSlot} outside party of size ${setup.party.length}`)
  }
  const cOrder = cPartyOrder(setup.party.length, lead)
  const toC = (fixtureSlot: number): number => {
    const c = cOrder.indexOf(fixtureSlot)
    if (c < 0) throw new Error(`createCBridgeGame: fixture slot ${fixtureSlot} not in the party`)
    return c
  }

  const playbookPolicy = config === 'playbook' ? createPlaybookPolicy(options.playbook!, fight.trainer) : null
  const layer =
    config === 'expectimax' || config === 'playbook'
      ? null
      : createTeamLayer({
          roles: decoded ? decoded.roles : setup.roles,
          roleParams: decoded ? decoded.roleParams : setup.roleParams,
          genes: decoded ? decoded.genes : overrides.genes,
        })
  const heuristic = createHeuristicPlayerReplacement(
    data,
    setup.fightSpec.inverseBattle,
    overrides.expectimax.preserveSlot,
    overrides.expectimax.preserveWeight,
  )
  const replacementFn = layer ? layer.replacement : playbookPolicy ? playbookPolicy.replacement : heuristic
  const policyFn: (session: BattleSession, turnNo: number, trace: PolicyTraceEntry[]) => PlayerChoice | null = layer
    ? layer.policy
    : playbookPolicy
      ? playbookPolicy.policy
      : (session, turnNo) => chooseExpectimaxAction(session, overrides.expectimax, (seed * 31 + turnNo) >>> 0)

  let live: BattleSession | null = null
  let owner: BattlerState | null = null
  let ownerTenure = -1
  const trace: PolicyTraceEntry[] = []

  const build = (snap: CSnapshot, sessionSeed: number): BattleSession =>
    sessionFromSnapshot(setup, snap, { seed: sessionSeed, leadIndex: lead, baseSpecies, playerReplacement: replacementFn })

  const turn = (snap: CSnapshot, turnNo: number, tenure: number): CTurnAnswer => {
    const session = build(snap, (seed + turnNo) >>> 0)
    beginTurn(session)
    if (owner && ownerTenure === tenure && session.state.battlers[0]) {
      const fresh = session.state.battlers[0]
      for (const k of Object.keys(owner)) delete (owner as unknown as Record<string, unknown>)[k]
      session.state.battlers[0] = Object.assign(owner, fresh)
    }
    owner = session.state.battlers[0]
    ownerTenure = tenure
    live = session
    // Before the policy runs, so it predicts the state the choice reads and
    // never consumes the RNG the policy is about to draw from.
    const pred = turnDamagePredictions(session)
    const t0 = trace.length
    const choice = policyFn(session, turnNo, trace)
    const traceText = trace
      .slice(t0)
      .map((x) => x.choice)
      .join(' | ')
    if (!choice) return { kind: 'none', trace: traceText, pred }
    if (choice.action.action === 'SWITCH') {
      if (choice.switchTo === undefined) throw new Error('cEngineBridge: SWITCH without switchTo')
      return { kind: 'switch', switchTo: toC(choice.switchTo), trace: traceText, pred }
    }
    const id = choice.action.chosenMove?.id ?? choice.action.moveToBeUsed?.id ?? null
    const moves: readonly (string | null)[] = session.state.battlers[0]?.mon.moves ?? []
    return {
      kind: 'move',
      slot: id === null ? -1 : moves.indexOf(id),
      move: id,
      switchTo: choice.switchTo === undefined ? null : toC(choice.switchTo),
      trace: traceText,
      pred,
    }
  }

  const replace = (snap: CSnapshot): number => {
    const session = build(snap, seed >>> 0)
    if (layer && live) {
      // The layer's pending-sacrifice record is read only when the state it is
      // handed IS the last policy session's state, so update that session in place.
      Object.assign(live, session)
      return toC(layer.replacement(live.state, 0))
    }
    live = session
    return toC(replacementFn(session.state, 0))
  }

  // 'ga' and 'role' ignore the expectimax options, so echo null rather than
  // options that were never played.
  const echoedExpectimax = config === 'expectimax' ? overrides.expectimax : null
  return { config, expectimax: echoedExpectimax, lead, cOrder, turn, replace, lastSession: () => live }
}
