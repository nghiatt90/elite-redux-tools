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
import { buildFightSetup, type PolicyComparisonFight, type PolicyFightSetup } from './policyComparison'
import { decodeGenome, type Genome } from './roleGa'
import { beginTurn, cloneSession, createSession, type BattleSession } from './session'
import { DEFAULT_TEAM_GENES, createTeamLayer } from './teamLayer'

export type CBridgeConfig = 'ga' | 'role' | 'expectimax'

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

/** TS's damage prediction for one move on the current state: the lowest and
 * highest of calculateMoveDamage's 16 non-crit rolls, and the same for its
 * crit-forced row. Status moves and moves that deal no damage are all zeros. */
export interface DamagePred {
  move: string
  min: number
  max: number
  critMin: number
  critMax: number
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
  pred: {
    /** Our active (battlers[0]) using each of its non-null moves on the foe
     * active (battlers[1]). */
    ours: DamagePred[]
    /** Foe active using each of its non-null moves on our active. */
    foe: DamagePred[]
  } | null
}

/** TS's damage predictions for both active battlers on `session.state`: the
 * active battler's non-null move slots, each run through the session damage
 * resolver's deterministic one-hit range. Does not draw RNG or mutate state,
 * so the policy that runs after it sees the same session. A move that throws
 * yields -1s rather than breaking the C run. */
export function turnDamagePredictions(session: BattleSession): NonNullable<CTurnAnswer['pred']> | null {
  const state = session.state
  const ours = state.battlers[0]
  const foe = state.battlers[1]
  if (!ours || !foe || ours.mon.hp <= 0 || foe.mon.hp <= 0) return null
  const resolver = session.turnDeps.damage
  const predict = (attackerId: number, targetId: number, moves: readonly (string | null)[]): DamagePred[] => {
    const out: DamagePred[] = []
    for (const move of moves) {
      if (move === null || move === undefined) continue
      try {
        if (!resolver.damageRange) throw new Error('damage resolver has no damageRange')
        const range = resolver.damageRange(state, attackerId, targetId, move)
        if (!range) throw new Error(`no damage range for ${move}`)
        out.push({ move, min: range.min, max: range.max, critMin: range.critMin, critMax: range.critMax })
      } catch {
        out.push({ move, min: -1, max: -1, critMin: -1, critMax: -1 })
      }
    }
    return out
  }
  return { ours: predict(0, 1, ours.mon.moves), foe: predict(1, 0, foe.mon.moves) }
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

/** Parse `CBRIDGE_LEAD` and `CBRIDGE_EXPECTIMAX` overrides from an env map. */
export function bridgeOverridesFromEnv(env: Record<string, string | undefined>): {
  lead: number | null
  expectimax: ExpectimaxOptions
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

  return { lead, expectimax }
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
  seed: number
  baseSpecies?: BaseSpeciesLookup
}): CBridgeGame {
  const { data, fight, config, seed } = options
  const setup = buildFightSetup(data, fight)
  const baseSpecies = options.baseSpecies ?? baseSpeciesLookup(data)
  if (config === 'ga' && !options.genome) throw new Error('createCBridgeGame: config ga needs a genome')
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

  const layer =
    config === 'expectimax'
      ? null
      : createTeamLayer({
          roles: decoded ? decoded.roles : setup.roles,
          roleParams: decoded ? decoded.roleParams : setup.roleParams,
          genes: decoded ? decoded.genes : DEFAULT_TEAM_GENES,
        })
  const heuristic = createHeuristicPlayerReplacement(
    data,
    setup.fightSpec.inverseBattle,
    overrides.expectimax.preserveSlot,
    overrides.expectimax.preserveWeight,
  )
  const replacementFn = layer ? layer.replacement : heuristic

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
    let choice: PlayerChoice | null
    if (layer) choice = layer.policy(session, turnNo, trace)
    else choice = chooseExpectimaxAction(session, overrides.expectimax, (seed * 31 + turnNo) >>> 0)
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
