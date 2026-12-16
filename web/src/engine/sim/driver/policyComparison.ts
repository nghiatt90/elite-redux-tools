// Pure, headless measurement harness for the solver-v2 policy gate
// (docs/battle-sim/solver-v2-plan.md Step 2.0b, decisions 14 and 15). It plays
// the fixture's teams on identical seeds under two player policies -- the role
// policy with the team layer, and depth-1 expectimax -- and records what it
// measured: win rate and its Wilson interval, time per game, capped games,
// boosting-move availability/use, whether the mon attacked once boosted, the
// AI's voluntary switches and what our policy did on those turns. No React, no
// node:fs, no judgement of the gate itself.

import {
  DEFAULT_STAT_STAGE,
  STAT_ATK,
  STAT_DEF,
  STAT_SPATK,
  STAT_SPDEF,
  STAT_SPEED,
} from '../constants'
import { createRandomSource } from '../rng'
import type { ChosenAction } from '../turnOrder'
import type { TurnOutcome } from '../turn'
import type { BattlerState, BattleState, SimPartyMon } from '../state'
import type { StatKey } from '../../types'
import type { PlayerMonSpec } from './buildParty'
import { buildPlayerParty } from './buildParty'
import type { ChainStageBattleResult } from './chainRun'
import { runChainStages } from './chainRun'
import { healFreeChainStartingWith } from './chains'
import type { PlayerChoice } from './expectimax'
import { DEFAULT_EXPECTIMAX, chooseExpectimaxAction, legalChoices } from './expectimax'
import { fightSpecFor, type FightSpec } from './fightSpec'
import { levelCapForTrainer } from './fights'
import type { SimDataBundle, TrainerData } from './loadSimData'
import type { PolicyTraceEntry } from './policyBattle'
import { PIVOT_EFFECTS } from './policyInputs'
import { playPolicyBattle, type PolicyBattleResult } from './policyBattle'
import { battleLogFileName, formatBattleLog } from './policyBattleLog'
import type { RoleName, RoleParams } from './rolePolicy'
import {
  DEFAULT_SAFETY_PCT,
  HAZARD_EFFECTS,
  RECOVERY_EFFECTS,
  SCREEN_EFFECTS,
  STATUS_EFFECTS,
  TERRAIN_EFFECTS,
  WEATHER_EFFECTS,
  boostStatsOf,
  isProtectionMove,
  readPredictions,
} from './rolePolicy'
import type { StepResult } from './session'
import type { BattleSession } from './session'
import { clonePlayerParty, createSession } from './session'
import type { StayDecision, TeamGenes, TeamPurpose } from './teamLayer'
import { DEFAULT_TEAM_GENES, TEAM_PURPOSES, createTeamLayer, stayTest } from './teamLayer'
import { wilsonInterval } from './wilson'

export const POLICY_GATE_Z = 1.96

// ---------------------------------------------------------------------------
// Fixture
// ---------------------------------------------------------------------------

export interface PolicyComparisonMember {
  species: string
  ability: string | null
  item: string | null
  nature: string
  evs: Partial<Record<StatKey, number>>
  moves: (string | null)[]
  role: string
  fallbackRole?: string
  ironPill?: boolean
}

export interface PolicyComparisonFight {
  trainer: string
  kind: string
  lead: number
  team: PolicyComparisonMember[]
}

export interface PolicyComparisonFixture {
  source: string
  fights: PolicyComparisonFight[]
}

/** A fight's identity. `TRAINER_GLACIA` appears twice in the fixture (as an
 * `attack` fight and a `stall` fight), so trainer + kind is the key everywhere:
 * maps, file names and report rows. */
export function fightKey(fight: Pick<PolicyComparisonFight, 'trainer' | 'kind'>): string {
  return `${fight.trainer}-${fight.kind}`
}

const ROLE_ALIASES: Record<string, RoleName> = {
  attacker: 'attacker',
  pivot: 'pivot',
  leadHazard: 'leadHazard',
  setupSweeper: 'setupSweeper',
  staller: 'staller',
  support: 'support',
  sweeper: 'setupSweeper',
  lead: 'leadHazard',
}

/** The fixture's role labels use two shorthand names; every other label is a
 * `RoleName` verbatim. An unknown label is a fixture error, so it throws. */
export function roleNameFor(raw: string): RoleName {
  const role = ROLE_ALIASES[raw]
  if (!role) throw new Error(`roleNameFor: unknown role '${raw}'`)
  return role
}

function fallbackRoleFor(raw: string): 'attacker' | 'staller' {
  if (raw === 'attacker' || raw === 'staller') return raw
  throw new Error(`fallbackRoleFor: unknown fallback role '${raw}'`)
}

export interface PolicyFightSetup {
  data: SimDataBundle
  key: string
  trainer: TrainerData
  tier: 'elite'
  levelCap: number
  party: SimPartyMon[]
  roles: RoleName[]
  roleParams: RoleParams[]
  leadIndex: number
  fightSpec: FightSpec
}

/** Loads one fixture fight against the pinned data. Roles and fallback roles
 * stay in parallel arrays indexed by party index; every other role parameter
 * is left at its default (decision 14's middle values). */
export function buildFightSetup(data: SimDataBundle, fight: PolicyComparisonFight): PolicyFightSetup {
  const trainer = data.trainersById.get(fight.trainer)
  if (!trainer) throw new Error(`buildFightSetup: unknown trainer ${fight.trainer}`)

  const resolved = levelCapForTrainer(fight.trainer)
  if (!resolved || !('cap' in resolved)) {
    throw new Error(`buildFightSetup: no level cap for ${fight.trainer}`)
  }
  const levelCap = resolved.cap

  const specs: PlayerMonSpec[] = fight.team.map((member) => ({
    species: member.species,
    ability: member.ability,
    item: member.item,
    nature: member.nature,
    evs: member.evs,
    moves: member.moves,
    ironPill: member.ironPill,
  }))

  return {
    data,
    key: fightKey(fight),
    trainer,
    tier: 'elite',
    levelCap,
    party: buildPlayerParty(specs, levelCap, data, { levelCap }),
    roles: fight.team.map((member) => roleNameFor(member.role)),
    roleParams: fight.team.map((member) =>
      member.fallbackRole ? { fallbackRole: fallbackRoleFor(member.fallbackRole) } : {},
    ),
    leadIndex: fight.lead,
    fightSpec: fightSpecFor(data, fight.trainer),
  }
}

// ---------------------------------------------------------------------------
// Seeds
// ---------------------------------------------------------------------------

/** Game `g` (1-based) plays on this seed, exactly like `scoreTeam`
 * (solver.ts:459). One function so both policies cannot disagree. */
export function gameSeed(seedOffset: number, game: number): number {
  return seedOffset + game * 1000
}

export function gameSeeds(games: number, seedOffset = 0): number[] {
  return Array.from({ length: games }, (_, index) => gameSeed(seedOffset, index + 1))
}

// ---------------------------------------------------------------------------
// Boosting moves
// ---------------------------------------------------------------------------

const DEFENSE_BOOST_EFFECT = /^EFFECT_(DEFENSE|SPECIAL_DEFENSE)_UP(_2|_3)?$/

/** A move counts as boosting when the role table recognises it as a self-boost
 * (`boostStatsOf`), or when it is a self-targeted status move whose effect is a
 * plain Def / Sp. Def raise. The second clause is what catches Iron Defense
 * (`EFFECT_DEFENSE_UP_2`), which the role table deliberately omits because it
 * raises a stat the sweeper does not count. */
export function isBoostingMove(session: BattleSession, moveId: string): boolean {
  if (boostStatsOf(session, moveId) !== null) return true
  const move = session.data.dataContext.move(moveId)
  return (
    !!move &&
    move.split === 'STATUS' &&
    move.target === 'USER' &&
    DEFENSE_BOOST_EFFECT.test(move.effect ?? '')
  )
}

// ---------------------------------------------------------------------------
// Observer
// ---------------------------------------------------------------------------

export interface BoostingCounters {
  /** Turns where our active mon is alive and a legal USE_MOVE choice is a boosting move. */
  available: number
  /** Turns where the chosen move is a boosting move. */
  used: number
  /** Turns where our active mon at decision time has any of stat stages 1..5 above
   * neutral AND has itself used a boosting move since its current switch-in. */
  boosted: number
  /** Boosted turns where the chosen move's split is not STATUS. */
  attackedWhileBoosted: number
  /** Turns where the active mon at decision time has any of stat stages 1..5 above
   * neutral, whatever raised them (passive raises and Baton-Passed stages included). */
  positiveStage: number
}

export interface ActiveView {
  speciesId: string | null
  hp: number
  maxHp: number
  status1: number
  statStages: number[]
}

/** Observer-only Baton Pass counters (cycle s20h). They are read from the
 * policy's trace, the choice and the turn outcome, so they add no RNG draws and
 * mutate nothing. */
export interface BatonCounters {
  /** Turns where the role policy's own trace slice holds a `support`/`setup`
   * decision: the Baton Pass own-boost step chose the move, even if it was then
   * cancelled. Expectimax writes no trace, so it is always 0 there. */
  batonBoostFired: number
  /** Turns where the chosen move's effect is `EFFECT_BATON_PASS`, the active mon
   * is boosted at decision time and has itself boosted since its switch-in.
   * Team-layer and role-layer pivots both count. */
  batonBoostPasses: number
  /** Of those passes, the ones that executed and whose receiver, at our next
   * decision, is alive in a different party slot and still above neutral in at
   * least one stat the passer was above neutral in. */
  batonBoostReceived: number
}

/** Observer-only team-layer counters (cycle s20j). `switches` and
 * `turnsWithoutSwitch` come from the team layer's own trace tags, so they add
 * no RNG draws and mutate nothing. The stay-test counters exist only when the
 * observer was created with `stayProbe: true` (the role policy only). */
export interface TeamCounters {
  /** Turns whose own trace slice holds a `['team', purpose]` entry and whose
   * chosen action is a switch -- a `SWITCH` action or a pivot move carrying
   * `switchTo`. The chosen switch counts even if a pivot then misses or is
   * cancelled. Faint replacements and role-layer pivots carry no `team` tag
   * and are not counted. */
  switches: Record<TeamPurpose, number>
  /** Turns whose own trace slice holds a `['team', purpose]` entry and whose
   * chosen action is not a switch (for example `sacrifice` leaving the active
   * mon in to be fodder). Kept apart so the switch columns stay honest. */
  turnsWithoutSwitch: Record<TeamPurpose, number>
  /** Turns where the probed stay test returned `stay` true. */
  stayTurns: number
  /** Of those, turns where it also returned `outspeedsWithKo` true: every
   * purpose is skipped. */
  stayOutspeedTurns: number
  /** Turns where `stay` is true, `outspeedsWithKo` is false, and the trace
   * shows a `team`/`preserve` decision. */
  stayPreserveFired: number
  /** Wall time spent inside the stay probe, subtracted from the game's `ms`. */
  probeMs: number
}

export interface ObservedTurn {
  turn: number
  player: ActiveView
  opponent: ActiveView
  playerPartySpecies: (string | null)[]
  opponentPartySpecies: (string | null)[]
  choice: PlayerChoice | null
  trace: PolicyTraceEntry[]
  chosenActions: (ChosenAction | null)[]
  outcome: TurnOutcome
}

export type PolicyFn = (
  session: BattleSession,
  turn: number,
  trace: PolicyTraceEntry[],
) => PlayerChoice | null

export interface PolicyObserver {
  /** Wraps a policy so the pre-turn position and the policy's own trace slice
   * are captured before the inner policy's choice is applied. */
  wrap: (policy: PolicyFn) => PolicyFn
  onTurn: (turn: number, choice: PlayerChoice | null, step: StepResult) => void
  counters: BoostingCounters
  /** Observer-only Baton Pass own-boost counters (cycle s20h). */
  batonCounters: BatonCounters
  /** Observer-only team-layer counters (cycle s20j). The stay counters stay
   * zero when `stayProbe` is off. */
  teamCounters: TeamCounters
  /** The role policy's chosen action on turn 1: `'SWITCH'`, `'NONE'`, or the
   * chosen move id (a pivot move is reported by its move id). Undefined when no
   * turn 1 decision was observed. */
  turn1Action?: string
  aiSwitchSummary: { total: number; byThing: Record<string, number> }
  /** Per-turn captures, populated only when `collectLog` is on. */
  turns: ObservedTurn[]
}

interface PendingCapture {
  turn: number
  data: SimDataBundle
  activeAlive: boolean
  /** Party slot of the active mon at decision time, or null when none is out. */
  activePartyIndex: number | null
  player: ActiveView
  opponent: ActiveView
  playerPartySpecies: (string | null)[]
  opponentPartySpecies: (string | null)[]
  boosted: boolean
  /** True when the active mon came in since the previous decision: a freshly
   * switched-in or replaced battler gets `isFirstTurn = 2` (switchIn.ts via
   * createBattlerState), the battle-start and end-of-turn TurnValuesCleanUp
   * decrement it once, so it is nonzero at a decision exactly on the first
   * decision after the mon entered (turn 1, a voluntary switch, Baton Pass, a
   * forced switch or a faint replacement). */
  switchedIn: boolean
  hasBoostingChoice: boolean
  boostingIds: Set<string>
  /** The probed stay decision, when the observer was created with `stayProbe`. */
  stayProbe: StayDecision | null
  trace: PolicyTraceEntry[]
}

/** A Baton Pass that executed, waiting on the next decision to see who received
 * it. Cleared at that next capture whether or not it counted. */
interface PendingBatonPass {
  passerSlot: number
  raisedStats: number[]
}

const COUNTING_STAGES = [STAT_ATK, STAT_DEF, STAT_SPEED, STAT_SPATK, STAT_SPDEF]

function activeView(battler: BattlerState | null | undefined): ActiveView {
  if (!battler) return { speciesId: null, hp: 0, maxHp: 0, status1: 0, statStages: [] }
  return {
    speciesId: battler.mon.speciesId ?? null,
    hp: battler.mon.hp,
    maxHp: battler.mon.maxHp,
    status1: battler.mon.status1,
    statStages: [...battler.mon.statStages],
  }
}

function isBoosted(battler: BattlerState | null | undefined): boolean {
  if (!battler || battler.mon.hp <= 0) return false
  return COUNTING_STAGES.some(
    (stat) => (battler.mon.statStages[stat] ?? DEFAULT_STAT_STAGE) > DEFAULT_STAT_STAGE,
  )
}

function captureTurn(session: BattleSession, turn: number): PendingCapture {
  const { state } = session
  const active = state.battlers[0]
  const opponent = state.battlers[1]
  const boostingIds = new Set<string>()
  let hasBoostingChoice = false
  for (const choice of legalChoices(session)) {
    if (choice.action.action !== 'USE_MOVE') continue
    const moveId = choice.action.chosenMove?.id ?? choice.action.moveToBeUsed?.id
    if (moveId && isBoostingMove(session, moveId)) {
      hasBoostingChoice = true
      boostingIds.add(moveId)
    }
  }
  return {
    turn,
    data: session.data,
    activeAlive: !!active && active.mon.hp > 0,
    activePartyIndex: active ? active.partyIndex : null,
    player: activeView(active),
    opponent: activeView(opponent),
    playerPartySpecies: state.sides[0].party.map((mon) => mon?.speciesId ?? null),
    opponentPartySpecies: state.sides[1].party.map((mon) => mon?.speciesId ?? null),
    boosted: isBoosted(active),
    switchedIn: (active?.volatiles.isFirstTurn ?? 0) !== 0,
    hasBoostingChoice,
    boostingIds,
    stayProbe: null,
    trace: [],
  }
}

/** One observer per game. `wrap` is passed as `playPolicyBattle`'s `policy`;
 * `onTurn` as its `onTurn` hook. The wrapper only reads the session (legal
 * choices are pure), so it consumes no RNG and mutates nothing. */
export function createPolicyObserver(
  options: { collectLog?: boolean; stayProbe?: boolean } = {},
): PolicyObserver {
  const counters: BoostingCounters = {
    available: 0,
    used: 0,
    boosted: 0,
    attackedWhileBoosted: 0,
    positiveStage: 0,
  }
  const batonCounters: BatonCounters = {
    batonBoostFired: 0,
    batonBoostPasses: 0,
    batonBoostReceived: 0,
  }
  const emptyPurposes = (): Record<TeamPurpose, number> =>
    Object.fromEntries(TEAM_PURPOSES.map((purpose) => [purpose, 0])) as Record<TeamPurpose, number>
  const teamCounters: TeamCounters = {
    switches: emptyPurposes(),
    turnsWithoutSwitch: emptyPurposes(),
    stayTurns: 0,
    stayOutspeedTurns: 0,
    stayPreserveFired: 0,
    probeMs: 0,
  }
  const aiSwitchSummary = { total: 0, byThing: {} as Record<string, number> }
  const turns: ObservedTurn[] = []
  let turn1Action: string | undefined
  let pending: PendingCapture | null = null
  let ownBoostSinceSwitchIn = false
  let pendingBatonPass: PendingBatonPass | null = null

  const raisedStatsOf = (stages: number[]): number[] =>
    COUNTING_STAGES.filter((stat) => (stages[stat] ?? DEFAULT_STAT_STAGE) > DEFAULT_STAT_STAGE)

  /** Resolve a pending pass against the next decision's capture, then clear it
   * either way. */
  const resolvePendingBatonPass = (captured: PendingCapture): void => {
    const pass = pendingBatonPass
    if (!pass) return
    pendingBatonPass = null
    if (!captured.activeAlive) return
    if (captured.activePartyIndex === null) return
    if (captured.activePartyIndex === pass.passerSlot) return
    const carried = pass.raisedStats.some(
      (stat) => (captured.player.statStages[stat] ?? DEFAULT_STAT_STAGE) > DEFAULT_STAT_STAGE,
    )
    if (carried) batonCounters.batonBoostReceived++
  }

  const wrap = (policy: PolicyFn): PolicyFn => (session, turn, trace) => {
    const before = trace.length
    pending = captureTurn(session, turn)
    resolvePendingBatonPass(pending)
    // Probe the stay test before the inner policy runs, because the team layer
    // does not trace it. The probe is read-only (see the s20i case-9 test) and
    // its time is subtracted from the game's `ms`.
    if (options.stayProbe && pending.activeAlive) {
      const probeStarted = performance.now()
      const view = readPredictions(session, DEFAULT_SAFETY_PCT)
      pending.stayProbe = stayTest(session, view)
      teamCounters.probeMs += performance.now() - probeStarted
    }
    const choice = policy(session, turn, trace)
    pending.trace = trace.slice(before)
    return choice
  }

  const onTurn = (turn: number, choice: PlayerChoice | null, step: StepResult): void => {
    const captured = pending
    if (!captured || captured.turn !== turn) {
      throw new Error(`policy observer: no capture for turn ${turn}`)
    }
    const chosenMoveId =
      choice && choice.action.action === 'USE_MOVE'
        ? (choice.action.chosenMove?.id ?? choice.action.moveToBeUsed?.id ?? null)
        : null

    if (turn === 1) {
      turn1Action =
        choice === null
          ? 'NONE'
          : choice.action.action === 'SWITCH'
            ? 'SWITCH'
            : (choice.action.chosenMove?.id ?? choice.action.moveToBeUsed?.id ?? choice.action.action)
    }

    // Team-layer columns, from the layer's own tags and the chosen action.
    const chosenSwitch =
      choice !== null &&
      (choice.action.action === 'SWITCH' || choice.switchTo !== undefined)
    for (const entry of captured.trace) {
      if (entry.tags[0] !== 'team') continue
      const purpose = entry.tags[1] as TeamPurpose
      if (!TEAM_PURPOSES.includes(purpose)) continue
      if (chosenSwitch) teamCounters.switches[purpose]++
      else teamCounters.turnsWithoutSwitch[purpose]++
    }

    if (captured.stayProbe) {
      if (captured.stayProbe.stay) {
        teamCounters.stayTurns++
        if (captured.stayProbe.outspeedsWithKo) {
          teamCounters.stayOutspeedTurns++
        } else if (
          captured.trace.some((entry) => entry.tags[0] === 'team' && entry.tags[1] === 'preserve')
        ) {
          teamCounters.stayPreserveFired++
        }
      }
    }

    if (captured.switchedIn) ownBoostSinceSwitchIn = false

    if (
      captured.trace.some((entry) => entry.tags[0] === 'support' && entry.tags[1] === 'setup')
    ) {
      batonCounters.batonBoostFired++
    }
    const chosenEffect = chosenMoveId
      ? captured.data.dataContext.move(chosenMoveId)?.effect
      : undefined
    const batonPassChosen = chosenEffect === 'EFFECT_BATON_PASS'
    if (batonPassChosen && captured.boosted && ownBoostSinceSwitchIn) {
      batonCounters.batonBoostPasses++
    }

    if (captured.activeAlive && captured.hasBoostingChoice) counters.available++
    if (chosenMoveId && captured.boostingIds.has(chosenMoveId)) counters.used++
    if (captured.boosted) {
      counters.positiveStage++
      if (ownBoostSinceSwitchIn) {
        counters.boosted++
        const split = chosenMoveId ? captured.data.dataContext.move(chosenMoveId)?.split : null
        if (chosenMoveId && split !== 'STATUS') counters.attackedWhileBoosted++
      }
    }

    // Set the flag from what actually executed, not from what was chosen: a
    // flinched or otherwise cancelled boost must not make later turns "boosted".
    const playerAction = step.outcome.actions.find(
      (action) => action.battlerId === 0 && action.action === 'USE_MOVE',
    )
    if (
      chosenMoveId &&
      captured.boostingIds.has(chosenMoveId) &&
      playerAction &&
      playerAction.cancelledBy === null &&
      !playerAction.skippedBecauseFainted &&
      !playerAction.battleOver
    ) {
      ownBoostSinceSwitchIn = true
    }

    // Remember an executed pass so the next decision can see who received it.
    if (
      batonPassChosen &&
      captured.activePartyIndex !== null &&
      playerAction &&
      playerAction.cancelledBy === null &&
      !playerAction.skippedBecauseFainted &&
      !playerAction.battleOver
    ) {
      pendingBatonPass = {
        passerSlot: captured.activePartyIndex,
        raisedStats: raisedStatsOf(captured.player.statStages),
      }
    }

    if (step.chosenActions[1]?.action === 'SWITCH') {
      aiSwitchSummary.total++
      const thing =
        choice === null
          ? 'NONE'
          : choice.action.action === 'SWITCH'
            ? 'SWITCH'
            : (choice.action.chosenMove?.id ?? choice.action.moveToBeUsed?.id ?? choice.action.action)
      aiSwitchSummary.byThing[thing] = (aiSwitchSummary.byThing[thing] ?? 0) + 1
    }

    if (options.collectLog) {
      turns.push({
        turn,
        player: captured.player,
        opponent: captured.opponent,
        playerPartySpecies: captured.playerPartySpecies,
        opponentPartySpecies: captured.opponentPartySpecies,
        choice,
        trace: captured.trace,
        chosenActions: step.chosenActions,
        outcome: step.outcome,
      })
    }
  }

  return {
    wrap,
    onTurn,
    counters,
    batonCounters,
    teamCounters,
    get turn1Action() {
      return turn1Action
    },
    aiSwitchSummary,
    turns,
  }
}

// ---------------------------------------------------------------------------
// One game
// ---------------------------------------------------------------------------

export type PolicyKind = 'role' | 'expectimax'

export interface ComparisonGameOptions {
  maxTurns?: number
  collectLog?: boolean
  roles?: RoleName[]
  roleParams?: RoleParams[]
  genes?: Partial<TeamGenes>
  leadIndex?: number
  /** See SessionOptions.partyCarried: a later chain stage's carried party keeps
   * its restored PP maximum instead of the battle-start Hell clamp. */
  partyCarried?: boolean
  /** Called after the inner policy returns its choice and before that choice is
   * returned, with the live session (after `beginTurn`). Must not mutate. */
  onDecision?: (session: BattleSession, turn: number, choice: PlayerChoice | null) => void
  /** Called after the role layer's replacement callback picks a party slot for
   * our side, with the live state and the picked slot. Probe clones (a cloned
   * session's own replacement call) are not reported. Must not mutate. */
  onReplacement?: (state: BattleState, battlerId: number, slot: number) => void
}

export interface ComparisonGameRecord {
  seed: number
  outcome: PolicyBattleResult['outcome']
  turns: number
  capped: boolean
  won: boolean
  ms: number
  available: number
  used: number
  boosted: number
  attackedWhileBoosted: number
  positiveStage: number
  aiSwitches: number
  aiSwitchByThing: Record<string, number>
  playerPartyHp: number[]
  opponentPartyHp: number[]
  opponentPartyMaxHp: number[]
  /** Optional because older record literals and the committed per-fight JSON
   * files predate the Baton Pass counters (cycle s20h). */
  batonBoostFired?: number
  batonBoostPasses?: number
  batonBoostReceived?: number
  /** Optional because older record literals and per-fight JSON predate the
   * team-layer columns (cycle s20j). Set for role games only. */
  teamSwitches?: Record<TeamPurpose, number>
  teamTurnsWithoutSwitch?: Record<TeamPurpose, number>
  teamStayTurns?: number
  teamStayOutspeedTurns?: number
  teamStayPreserveFired?: number
  turn1Action?: string
  log?: string
}

function readPartyHp(
  session: BattleSession,
  side: 0 | 1,
  pick: (mon: SimPartyMon | BattlerState['mon']) => number,
): number[] {
  const { state } = session
  return state.sides[side].party.map((mon, slot) => {
    if (!mon || mon.speciesId === null) return 0
    const active = state.battlers.find(
      (battler): battler is BattlerState =>
        battler !== null && (battler.id & 1) === side && battler.partyIndex === slot,
    )
    return pick(active ? active.mon : mon)
  })
}

/** Every non-empty party slot's live HP. The active mon keeps its live HP on
 * the battler, not on its stale party slot (session.ts's `switchBattlerOut`
 * note), so the battler wins when it is the one on the field. */
export function partyHp(session: BattleSession, side: 0 | 1): number[] {
  return readPartyHp(session, side, (mon) => mon.hp)
}

function partyMaxHp(session: BattleSession, side: 0 | 1): number[] {
  return readPartyHp(session, side, (mon) => mon.maxHp)
}

export function gradedFitness(
  record: Pick<ComparisonGameRecord, 'won' | 'opponentPartyHp' | 'opponentPartyMaxHp'>,
): number {
  let sumMaxHp = 0
  let sumHp = 0
  let kos = 0
  let n = 0
  for (let i = 0; i < record.opponentPartyMaxHp.length; i++) {
    const maxHp = record.opponentPartyMaxHp[i] ?? 0
    if (maxHp <= 0) continue
    const hp = record.opponentPartyHp[i] ?? 0
    sumMaxHp += maxHp
    sumHp += hp
    n++
    if (hp === 0) kos++
  }
  const removed = sumMaxHp > 0 ? 1 - sumHp / sumMaxHp : 0
  return (record.won ? 1 : 0) + removed + (n > 0 ? (0.25 * kos) / n : 0)
}

export function eligibleRoles(setup: PolicyFightSetup, slot: number): RoleName[] {
  const member = setup.party[slot]
  if (!member) return ['attacker']
  const session = createSession({
    data: setup.data,
    playerParty: setup.party,
    opponentTrainer: setup.trainer,
    tier: setup.tier,
    leadIndex: slot,
    rng: createRandomSource(0),
    format: setup.fightSpec.format,
    inverseBattle: setup.fightSpec.inverseBattle,
    battleEvents: setup.fightSpec.battleEvents,
    startFieldEffects: setup.fightSpec.startFieldEffects,
  })
  const moveIds = member.moves.filter((id): id is string => id !== null)
  let hasPivot = false
  let hasHazard = false
  let hasSetup = false
  let hasStall = false
  let hasDirectSupport = false
  let hasBatonPass = false
  let hasDamaging = false
  for (const moveId of moveIds) {
    const move = setup.data.dataContext.move(moveId)
    const effect = move?.effect ?? ''
    // A move with a missing or null split counts as damaging: unknown data never strips a role.
    if (move?.split !== 'STATUS') hasDamaging = true
    if (PIVOT_EFFECTS.has(effect)) hasPivot = true
    if (HAZARD_EFFECTS.some((row) => row.effect === effect)) hasHazard = true
    const boostStats = boostStatsOf(session, moveId)
    if (boostStats !== null && boostStats.length > 0) hasSetup = true
    if (
      STATUS_EFFECTS.has(effect) ||
      RECOVERY_EFFECTS.has(effect) ||
      effect === 'EFFECT_WISH' ||
      effect === 'EFFECT_LEECH_SEED' ||
      effect === 'EFFECT_CURSE' ||
      isProtectionMove(session, moveId)
    ) {
      hasStall = true
    }
    if (
      SCREEN_EFFECTS.some((row) => row.effect === effect) ||
      WEATHER_EFFECTS.some((row) => row.effect === effect) ||
      TERRAIN_EFFECTS.some((row) => row.effect === effect) ||
      effect === 'EFFECT_TRICK_ROOM'
    ) {
      hasDirectSupport = true
    }
    if (effect === 'EFFECT_BATON_PASS') hasBatonPass = true
  }
  const hasSupport = hasDirectSupport || (hasBatonPass && hasSetup)
  const roles: RoleName[] = ['attacker']
  if (hasPivot) roles.push('pivot')
  if (hasHazard) roles.push('leadHazard')
  if (hasSetup) roles.push('setupSweeper')
  if (hasStall) roles.push('staller')
  if (hasSupport) roles.push('support')
  if (!hasDamaging) {
    const withoutCombat = roles.filter((role) => role !== 'attacker' && role !== 'setupSweeper')
    if (withoutCombat.length > 0) return withoutCombat
  }
  return roles
}

export interface SetupBattleOptions {
  policy: PolicyFn
  playerReplacement?: (state: BattleState, battlerId: number) => number
  leadIndex?: number
  maxTurns?: number
  partyCarried?: boolean
  onTurn?: (turn: number, choice: PlayerChoice | null, step: StepResult) => void
}

/** Plays one battle on a fixture fight's setup with an arbitrary policy and
 * replacement, using the same session options as `playComparisonGame`. */
export function playSetupBattle(
  setup: PolicyFightSetup,
  seed: number,
  options: SetupBattleOptions,
): PolicyBattleResult {
  return playPolicyBattle({
    data: setup.data,
    playerParty: setup.party,
    opponentTrainer: setup.trainer,
    tier: setup.tier,
    seed,
    leadIndex: options.leadIndex ?? setup.leadIndex,
    format: setup.fightSpec.format,
    inverseBattle: setup.fightSpec.inverseBattle,
    battleEvents: setup.fightSpec.battleEvents,
    startFieldEffects: setup.fightSpec.startFieldEffects,
    policy: options.policy,
    ...(options.playerReplacement !== undefined
      ? { playerReplacement: options.playerReplacement }
      : {}),
    ...(options.onTurn !== undefined ? { onTurn: options.onTurn } : {}),
    ...(options.partyCarried !== undefined ? { partyCarried: options.partyCarried } : {}),
    maxTurns: options.maxTurns ?? 200,
  })
}

function playSingleComparisonGame(
  setup: PolicyFightSetup,
  policyKind: PolicyKind,
  seed: number,
  options: ComparisonGameOptions,
): { record: ComparisonGameRecord; result: PolicyBattleResult } {
  const maxTurns = options.maxTurns ?? 200
  const observer = createPolicyObserver({
    collectLog: options.collectLog,
    stayProbe: policyKind === 'role',
  })

  let opponentPartyMaxHp: number[] = []
  const captureMaxHp = (inner: PolicyFn): PolicyFn => (session, turn, trace) => {
    if (turn === 1) opponentPartyMaxHp = partyMaxHp(session, 1)
    return inner(session, turn, trace)
  }
  const withDecision = (inner: PolicyFn): PolicyFn =>
    options.onDecision
      ? (session, turn, trace) => {
          const c = inner(session, turn, trace)
          options.onDecision!(session, turn, c)
          return c
        }
      : inner

  const started = performance.now()
  let result: PolicyBattleResult
  if (policyKind === 'role') {
    const layer = createTeamLayer({
      roles: options.roles ?? setup.roles,
      roleParams: options.roleParams ?? setup.roleParams,
      genes: options.genes ?? DEFAULT_TEAM_GENES,
    })
    const livePolicy = captureMaxHp(observer.wrap(withDecision(layer.policy)))
    const onReplacement = options.onReplacement
    // The replacement callback is also handed to clone probes by session
    // cloning. Track the live state object seen by each real decision so only
    // the live game's own replacements are reported (a battle-start
    // replacement happens before the first decision, when `liveState` is null).
    let liveState: BattleState | null = null
    const policy: PolicyFn = onReplacement
      ? (session, turn, trace) => {
          liveState = session.state
          return livePolicy(session, turn, trace)
        }
      : livePolicy
    const baseReplacement = layer.replacement
    const playerReplacement = onReplacement
      ? (state: BattleState, battlerId: number): number => {
          const slot = baseReplacement(state, battlerId)
          if (liveState === null || state === liveState) {
            onReplacement(state, battlerId, slot)
          }
          return slot
        }
      : baseReplacement
    result = playSetupBattle(setup, seed, {
      policy,
      playerReplacement,
      leadIndex: options.leadIndex,
      maxTurns,
      onTurn: observer.onTurn,
    })
  } else {
    const policy: PolicyFn = (session, turn) =>
      chooseExpectimaxAction(session, DEFAULT_EXPECTIMAX, (seed * 31 + turn) >>> 0)
    result = playSetupBattle(setup, seed, {
      policy: captureMaxHp(observer.wrap(withDecision(policy))),
      leadIndex: options.leadIndex,
      maxTurns,
      onTurn: observer.onTurn,
    })
  }
  const ms = performance.now() - started - observer.teamCounters.probeMs

  const record: ComparisonGameRecord = {
    seed,
    outcome: result.outcome,
    turns: result.turns,
    capped: result.capped,
    won: result.outcome === 'WON',
    ms,
    available: observer.counters.available,
    used: observer.counters.used,
    boosted: observer.counters.boosted,
    attackedWhileBoosted: observer.counters.attackedWhileBoosted,
    positiveStage: observer.counters.positiveStage,
    aiSwitches: observer.aiSwitchSummary.total,
    aiSwitchByThing: { ...observer.aiSwitchSummary.byThing },
    playerPartyHp: partyHp(result.session, 0),
    opponentPartyHp: partyHp(result.session, 1),
    opponentPartyMaxHp,
    batonBoostFired: observer.batonCounters.batonBoostFired,
    batonBoostPasses: observer.batonCounters.batonBoostPasses,
    batonBoostReceived: observer.batonCounters.batonBoostReceived,
  }
  if (policyKind === 'role') {
    record.teamSwitches = { ...observer.teamCounters.switches }
    record.teamTurnsWithoutSwitch = { ...observer.teamCounters.turnsWithoutSwitch }
    record.teamStayTurns = observer.teamCounters.stayTurns
    record.teamStayOutspeedTurns = observer.teamCounters.stayOutspeedTurns
    record.teamStayPreserveFired = observer.teamCounters.stayPreserveFired
    if (observer.turn1Action !== undefined) record.turn1Action = observer.turn1Action
  }
  if (observer.turns.length > 0) record.log = formatBattleLog(observer.turns, result)
  return { record, result }
}

/** One stage of a chain game, with the party the stage started from. */
export interface ComparisonChainStage {
  /** 1-based stage number in the chain. */
  stage: number
  trainer: string
  /** The party the stage started with: `setup.party` for stage 1, carried after that. */
  startParty: SimPartyMon[]
  /** The lead slot the stage was played with. */
  leadIndex: number
  record: ComparisonGameRecord
}

export interface ComparisonChainGame {
  /** The combined record: won only if every stage was won. */
  record: ComparisonGameRecord
  stages: ComparisonChainStage[]
}

function sumBy(records: ComparisonGameRecord[], pick: (record: ComparisonGameRecord) => number): number {
  return records.reduce((sum, record) => sum + pick(record), 0)
}

function sumPurposes(
  records: ComparisonGameRecord[],
  pick: (record: ComparisonGameRecord) => Record<TeamPurpose, number> | undefined,
): Record<TeamPurpose, number> | undefined {
  if (records.some((record) => pick(record) === undefined)) return undefined
  const out = Object.fromEntries(TEAM_PURPOSES.map((purpose) => [purpose, 0])) as Record<TeamPurpose, number>
  for (const record of records) {
    const values = pick(record)!
    for (const purpose of TEAM_PURPOSES) out[purpose] += values[purpose] ?? 0
  }
  return out
}

function combineChainRecords(
  seed: number,
  stages: readonly ChainStageGame[],
  expectedStages: number,
): ComparisonGameRecord {
  const records = stages.map((stage) => stage.record)
  const first = records[0]!
  const last = records[records.length - 1]!
  const combined: ComparisonGameRecord = {
    seed,
    outcome: last.outcome,
    turns: sumBy(records, (record) => record.turns),
    capped: records.some((record) => record.capped),
    won: stages.length === expectedStages && records.every((record) => record.won),
    ms: sumBy(records, (record) => record.ms),
    available: sumBy(records, (record) => record.available),
    used: sumBy(records, (record) => record.used),
    boosted: sumBy(records, (record) => record.boosted),
    attackedWhileBoosted: sumBy(records, (record) => record.attackedWhileBoosted),
    positiveStage: sumBy(records, (record) => record.positiveStage),
    aiSwitches: sumBy(records, (record) => record.aiSwitches),
    aiSwitchByThing: {},
    playerPartyHp: stages[stages.length - 1]!.carriedParty.map((mon) =>
      mon.speciesId === null ? 0 : mon.hp,
    ),
    opponentPartyHp: last.opponentPartyHp,
    opponentPartyMaxHp: last.opponentPartyMaxHp,
    batonBoostFired: sumBy(records, (record) => record.batonBoostFired ?? 0),
    batonBoostPasses: sumBy(records, (record) => record.batonBoostPasses ?? 0),
    batonBoostReceived: sumBy(records, (record) => record.batonBoostReceived ?? 0),
  }
  for (const record of records) {
    for (const [thing, count] of Object.entries(record.aiSwitchByThing)) {
      combined.aiSwitchByThing[thing] = (combined.aiSwitchByThing[thing] ?? 0) + count
    }
  }
  const teamSwitches = sumPurposes(records, (record) => record.teamSwitches)
  if (teamSwitches !== undefined) combined.teamSwitches = teamSwitches
  const teamTurnsWithoutSwitch = sumPurposes(records, (record) => record.teamTurnsWithoutSwitch)
  if (teamTurnsWithoutSwitch !== undefined) combined.teamTurnsWithoutSwitch = teamTurnsWithoutSwitch
  if (records.every((record) => record.teamStayTurns !== undefined)) {
    combined.teamStayTurns = sumBy(records, (record) => record.teamStayTurns ?? 0)
  }
  if (records.every((record) => record.teamStayOutspeedTurns !== undefined)) {
    combined.teamStayOutspeedTurns = sumBy(records, (record) => record.teamStayOutspeedTurns ?? 0)
  }
  if (records.every((record) => record.teamStayPreserveFired !== undefined)) {
    combined.teamStayPreserveFired = sumBy(records, (record) => record.teamStayPreserveFired ?? 0)
  }
  if (first.turn1Action !== undefined) combined.turn1Action = first.turn1Action
  const logs = stages
    .filter((stage) => stage.record.log !== undefined)
    .map((stage) => `=== stage ${stage.stage} ${stage.trainer} ===\n${stage.record.log}`)
  if (logs.length > 0) combined.log = logs.join('\n\n')
  return combined
}

interface ChainStageBattle extends ChainStageBattleResult {
  record: ComparisonGameRecord
}

interface ChainStageGame {
  stage: number
  trainer: string
  startParty: SimPartyMon[]
  leadIndex: number
  carriedParty: SimPartyMon[]
  record: ComparisonGameRecord
}

/** Plays a no-heal chain from its first trainer id (chains-plan decision 4): the
 * same party faces each trainer in script order, `carryParty` carries HP/status
 * (and restores PP/items) between stages, and the chain is won only when every
 * stage is won. Stage k uses seed `seed + k` (the `seedOffset + g*1000 + k` rule
 * when the caller seeds game g with `gameSeed(seedOffset, g)`). A fresh session
 * per stage resets stat stages, field effects and volatile status the way the C
 * battle-start setup does (`BattleStartClearSetData`, battle_main.c:2677-2721;
 * fresh battle mons at :3073-3074 clear status2 and stat stages). */
export function playComparisonChainGame(
  setup: PolicyFightSetup,
  policyKind: PolicyKind,
  seed: number,
  trainerIds: readonly string[],
  options: ComparisonGameOptions = {},
): ComparisonChainGame {
  const run = runChainStages(
    trainerIds.length,
    setup.party,
    options.leadIndex ?? setup.leadIndex,
    (stage, party, leadIndex): ChainStageBattle => {
      const trainerId = trainerIds[stage - 1]!
      const trainer = setup.data.trainersById.get(trainerId)
      if (!trainer) throw new Error(`playComparisonChainGame: unknown trainer ${trainerId}`)
      const stageSetup: PolicyFightSetup = {
        ...setup,
        trainer,
        fightSpec: stage === 1 ? setup.fightSpec : fightSpecFor(setup.data, trainerId),
        party,
        leadIndex: leadIndex ?? setup.leadIndex,
      }
      const { record, result } = playSingleComparisonGame(
        stageSetup,
        policyKind,
        seed + stage,
        {
          ...options,
          leadIndex: leadIndex ?? setup.leadIndex,
          ...(stage > 1 ? { partyCarried: true } : {}),
        },
      )
      return {
        outcome: result.outcome,
        finalParty: clonePlayerParty(result.session.state),
        finalActive: result.session.state.battlers[0]!,
        record,
      }
    },
  )
  const stages: ChainStageGame[] = run.stages.map((entry) => ({
    stage: entry.stage,
    trainer: trainerIds[entry.stage - 1]!,
    startParty: entry.startParty,
    leadIndex: entry.leadIndex ?? setup.leadIndex,
    carriedParty: entry.carriedParty,
    record: entry.result.record,
  }))
  return {
    record: combineChainRecords(seed, stages, trainerIds.length),
    stages: stages.map(({ stage, trainer, startParty, leadIndex, record }) => ({
      stage,
      trainer,
      startParty,
      leadIndex,
      record,
    })),
  }
}

export function playComparisonGame(
  setup: PolicyFightSetup,
  policyKind: PolicyKind,
  seed: number,
  options: ComparisonGameOptions = {},
): ComparisonGameRecord {
  const chain = healFreeChainStartingWith(setup.data.trainerChains ?? [], setup.trainer.id)
  if (!chain) return playSingleComparisonGame(setup, policyKind, seed, options).record
  return playComparisonChainGame(setup, policyKind, seed, chain.trainers, options).record
}

export interface RunFightGamesOptions {
  games: number
  seedOffset?: number
  maxTurns?: number
  onGame?: (policy: PolicyKind, game: number, record: ComparisonGameRecord) => void
}

/** The per-fight loop: `role` then `expectimax`, games 1..`games`, each game on
 * `gameSeed(seedOffset, game)`, logs collected only for role games 1 and 2. */
export function runFightGames(
  setup: PolicyFightSetup,
  options: RunFightGamesOptions,
): Record<PolicyKind, ComparisonGameRecord[]> {
  const { games, seedOffset = 0, maxTurns, onGame } = options
  const records: Record<PolicyKind, ComparisonGameRecord[]> = { role: [], expectimax: [] }
  for (const policy of ['role', 'expectimax'] as const) {
    for (let game = 1; game <= games; game++) {
      const seed = gameSeed(seedOffset, game)
      const collectLog = policy === 'role' && game <= 2
      const record = playComparisonGame(setup, policy, seed, { maxTurns, collectLog })
      records[policy].push(record)
      onGame?.(policy, game, record)
    }
  }
  return records
}

export { battleLogFileName, formatBattleLog }

// ---------------------------------------------------------------------------
// Aggregation and the report
// ---------------------------------------------------------------------------

export type FightClassification = 'uninformative' | 'role>=expectimax' | 'role<expectimax'

/** A fight is uninformative only when BOTH policies win strictly under 20% of
 * games; otherwise the raw rates decide. */
export function classifyWinRates(roleRate: number, expectimaxRate: number): FightClassification {
  if (roleRate < 0.2 && expectimaxRate < 0.2) return 'uninformative'
  return roleRate >= expectimaxRate ? 'role>=expectimax' : 'role<expectimax'
}

export interface PolicySummary {
  policy: PolicyKind
  wins: number
  games: number
  rate: number
  lower: number
  upper: number
  msPerGame: number
  capped: number
  available: number
  used: number
  boosted: number
  attackedWhileBoosted: number
  /** Optional because the committed per-fight JSON files of the first run predate it. */
  positiveStage?: number
  aiSwitches: number
  aiSwitchByThing: Record<string, number>
  /** Optional because the committed per-fight JSON files of earlier runs predate
   * the Baton Pass counters (cycle s20h). */
  batonBoostFired?: number
  batonBoostPasses?: number
  batonBoostReceived?: number
  /** Optional because the committed per-fight JSON files of earlier runs predate
   * the team-layer columns (cycle s20j). Left undefined when no record in the
   * fight carried them, so the report renders `-`. */
  teamSwitches?: Record<TeamPurpose, number>
  teamTurnsWithoutSwitch?: Record<TeamPurpose, number>
  teamStayTurns?: number
  teamStayOutspeedTurns?: number
  teamStayPreserveFired?: number
  turn1Actions?: Record<string, number>
}

export function summarizePolicy(
  policy: PolicyKind,
  records: ComparisonGameRecord[],
): PolicySummary {
  const games = records.length
  const wins = records.filter((record) => record.won).length
  const interval = games > 0 ? wilsonInterval(wins, games, POLICY_GATE_Z) : { lower: 0, upper: 0 }
  const totalMs = records.reduce((sum, record) => sum + record.ms, 0)
  const aiSwitchByThing: Record<string, number> = {}
  for (const record of records) {
    for (const [thing, count] of Object.entries(record.aiSwitchByThing)) {
      aiSwitchByThing[thing] = (aiSwitchByThing[thing] ?? 0) + count
    }
  }
  const total = (pick: (record: ComparisonGameRecord) => number): number =>
    records.reduce((sum, record) => sum + pick(record), 0)
  const summary: PolicySummary = {
    policy,
    wins,
    games,
    rate: games > 0 ? wins / games : 0,
    lower: interval.lower,
    upper: interval.upper,
    msPerGame: games > 0 ? totalMs / games : 0,
    capped: records.filter((record) => record.capped).length,
    available: total((record) => record.available),
    used: total((record) => record.used),
    boosted: total((record) => record.boosted),
    attackedWhileBoosted: total((record) => record.attackedWhileBoosted),
    positiveStage: total((record) => record.positiveStage),
    aiSwitches: total((record) => record.aiSwitches),
    aiSwitchByThing,
    batonBoostFired: total((record) => record.batonBoostFired ?? 0),
    batonBoostPasses: total((record) => record.batonBoostPasses ?? 0),
    batonBoostReceived: total((record) => record.batonBoostReceived ?? 0),
  }
  if (records.some((record) => record.teamSwitches !== undefined)) {
    const switches = Object.fromEntries(TEAM_PURPOSES.map((purpose) => [purpose, 0])) as Record<
      TeamPurpose,
      number
    >
    const withoutSwitch = Object.fromEntries(
      TEAM_PURPOSES.map((purpose) => [purpose, 0]),
    ) as Record<TeamPurpose, number>
    for (const record of records) {
      for (const purpose of TEAM_PURPOSES) {
        switches[purpose] += record.teamSwitches?.[purpose] ?? 0
        withoutSwitch[purpose] += record.teamTurnsWithoutSwitch?.[purpose] ?? 0
      }
    }
    summary.teamSwitches = switches
    summary.teamTurnsWithoutSwitch = withoutSwitch
  }
  if (records.some((record) => record.teamStayTurns !== undefined)) {
    summary.teamStayTurns = total((record) => record.teamStayTurns ?? 0)
    summary.teamStayOutspeedTurns = total((record) => record.teamStayOutspeedTurns ?? 0)
    summary.teamStayPreserveFired = total((record) => record.teamStayPreserveFired ?? 0)
  }
  if (records.some((record) => record.turn1Action !== undefined)) {
    const turn1Actions: Record<string, number> = {}
    for (const record of records) {
      if (record.turn1Action === undefined) continue
      turn1Actions[record.turn1Action] = (turn1Actions[record.turn1Action] ?? 0) + 1
    }
    summary.turn1Actions = turn1Actions
  }
  return summary
}

export interface FightMeasurement {
  key: string
  trainer: string
  kind: string
  role: PolicySummary
  expectimax: PolicySummary
  classification: FightClassification
  logFiles: string[]
}

export interface GateReportInput {
  games: number
  maxTurns: number
  seedOffset: number
  /** Directory the log files were written to, as it should appear in the report. */
  logDir: string
  /** Fights measured so far, in fixture order. */
  fights: FightMeasurement[]
}

const pct = (value: number): string => `${(value * 100).toFixed(1)}%`

function tableRow(cells: string[]): string {
  return `| ${cells.join(' | ')} |`
}

function switchBreakdown(summary: PolicySummary): string {
  const entries = Object.entries(summary.aiSwitchByThing).sort((a, b) => b[1] - a[1])
  if (entries.length === 0) return 'none'
  return entries.map(([thing, count]) => `${thing}=${count}`).join(', ')
}

function purposeBreakdown(counts: Record<TeamPurpose, number>): string {
  const entries = TEAM_PURPOSES.filter((purpose) => (counts[purpose] ?? 0) > 0).map(
    (purpose) => `${purpose}=${counts[purpose]}`,
  )
  return entries.length === 0 ? 'none' : entries.join(', ')
}

/** Renders the gate report from measured results only. There is deliberately no
 * overall pass/fail line: a pass needs a human reading of the logs too. */
export function renderGateReport(input: GateReportInput): string {
  const lines: string[] = []
  if (input.games < 80) {
    lines.push(`SMOKE RUN: ${input.games} games per policy; this is not the gate measurement.`, '')
  }
  lines.push('# Role policy gate report', '')
  lines.push(
    'Written by `web/src/engine/sim/driver/policyComparison.test.ts` from the measured results. Nothing here is typed by hand.',
    '',
  )
  lines.push(`- Games per policy: ${input.games}`)
  lines.push(`- Turn cap: ${input.maxTurns}`)
  lines.push(
    `- Seeds: \`seedOffset + g * 1000\` for game g, seedOffset ${input.seedOffset} (game 1 = ${gameSeed(input.seedOffset, 1)}); both policies use the same seed per game.`,
  )
  lines.push(`- Wilson z: ${POLICY_GATE_Z}`)
  lines.push('- Fixture: `docs/battle-sim/role-policy-test-fights.json`')
  lines.push('')

  const hasLegacySummary = input.fights.some(
    (fight) =>
      fight.role.positiveStage === undefined || fight.expectimax.positiveStage === undefined,
  )

  lines.push('## Definitions', '')
  lines.push(
    '- A game counts as won only on `WON`; a capped game (`MAX_TURNS`) counts as not won.',
  )
  lines.push(
    '- Boosting move: a move `boostStatsOf` recognises as a self-boost, or a STATUS move targeting the user whose effect matches `^EFFECT_(DEFENSE|SPECIAL_DEFENSE)_UP(_2|_3)?$` (Iron Defense is `EFFECT_DEFENSE_UP_2`).',
  )
  lines.push(
    '- `available`: turns where our active mon is alive and a legal USE_MOVE choice is a boosting move.',
  )
  lines.push('- `used`: turns where the chosen move is a boosting move.')
  lines.push(
    '- `boosted`: turns where our active mon at decision time has any of stat stages 1..5 above neutral and has itself used a boosting move since its current switch-in.',
  )
  lines.push(
    '- `attacked while boosted`: boosted turns where the chosen move\'s split is not STATUS.',
  )
  lines.push(
    '- `any positive stage`: turns where our active mon at decision time has any of stat stages 1..5 above neutral, whatever raised them (passive raises and Baton-Passed stages included).',
  )
  lines.push(
    '- `baton boost step fired`: turns where the role policy\'s own trace slice holds a `support`/`setup` decision -- the Baton Pass own-boost step chose the move, even if the move was then cancelled. It is read from the role policy\'s trace, so the expectimax row is always `-`.',
  )
  lines.push(
    '- `boost passes`: turns where the chosen move\'s effect is `EFFECT_BATON_PASS`, the active mon is boosted at decision time and has itself boosted since its current switch-in. Team-layer and role-layer pivots both count.',
  )
  lines.push(
    '- `boost received`: of those passes, the ones that executed and where, at our next decision, a different party slot is active, alive, and still above neutral in at least one stat the passer was above neutral in. A receiver that faints before the next decision, or a battle that ends first, is not counted.',
  )
  if (hasLegacySummary) {
    lines.push(
      '- Measurements without an `Any positive stage` value predate the own-boost definition: their `Boosted` and `Attacked boosted` count any positive stage in stats 1..5, passive and Baton-Passed raises included.',
    )
  }
  lines.push(
    '- AI voluntary switches: turns where the AI\'s selection-time action is `SWITCH`, broken down by what our policy did that turn (a move id, `SWITCH`, or `NONE`). Replacements after a faint and pivot moves are not counted.',
  )
  lines.push(
    '- `team` voluntary switch: a turn whose own trace slice holds a `team`-tagged decision with that purpose, and whose chosen action is a switch -- a `SWITCH` action or a pivot move carrying `switchTo`. The chosen switch counts even if a pivot then misses or is cancelled. Faint replacements and role-layer pivots carry no `team` tag and are not counted.',
  )
  lines.push(
    '- `team` turns without switch: a `team`-tagged decision whose chosen action is not a switch (for example `sacrifice` leaving the active mon in as fodder). Kept apart so the switch columns stay honest.',
  )
  lines.push(
    '- `stay-test turns`: turns where a read-only probe of the same stay test the team layer runs (`stayTest(session, readPredictions(session, DEFAULT_SAFETY_PCT))`, before the policy runs, role policy only) returned `stay`. `stay with outspeeding KO` also returned `outspeedsWithKo`, so every purpose is skipped. `preserve fired on a stay turn` is a stay turn without an outspeeding KO whose trace shows `team`/`preserve`.',
  )
  lines.push(
    '- Stay-test limit: these count turns where the stay test closed the purposes. They do not say a purpose would have switched on that turn, so they are an upper bound on "switches blocked by the stay test"; the exact counterfactual cannot be measured without changing `teamLayer.ts`, which is out of scope.',
  )
  lines.push(
    '- `ms/game` is wall time per game. It was measured with six fights running in parallel on 8 cores, so it is contested. For role games the stay-probe wall time is subtracted; the probe adds time to role games only.',
  )
  lines.push(
    '- Turn 1 action: the role policy\'s choice on the first turn -- `SWITCH` for a hard switch, `NONE` for a null choice, otherwise the chosen move id (a pivot move is reported by its move id).',
  )
  lines.push(
    '- Classification: `uninformative` when both win rates are strictly under 20%; otherwise `role>=expectimax` or `role<expectimax` from the raw win rates.',
  )
  lines.push('')

  lines.push('## Results', '')
  lines.push(
    tableRow([
      'Fight',
      'Policy',
      'Wins',
      'Games',
      'Rate',
      'Wilson low',
      'Wilson high',
      'ms/game',
      'Capped',
      'Available',
      'Used',
      'Boosted',
      'Attacked boosted',
      'Any positive stage',
    ]),
  )
  lines.push(tableRow(Array(14).fill('---')))
  for (const fight of input.fights) {
    for (const summary of [fight.role, fight.expectimax]) {
      lines.push(
        tableRow([
          fight.key,
          summary.policy,
          String(summary.wins),
          String(summary.games),
          pct(summary.rate),
          Math.max(0, summary.lower).toFixed(3),
          summary.upper.toFixed(3),
          summary.msPerGame.toFixed(1),
          String(summary.capped),
          String(summary.available),
          String(summary.used),
          String(summary.boosted),
          String(summary.attackedWhileBoosted),
          summary.positiveStage === undefined ? '-' : String(summary.positiveStage),
        ]),
      )
    }
  }
  lines.push('')

  lines.push('## AI voluntary switches', '')
  lines.push(tableRow(['Fight', 'Policy', 'AI switches', 'Our action on those turns']))
  lines.push(tableRow(Array(4).fill('---')))
  for (const fight of input.fights) {
    for (const summary of [fight.role, fight.expectimax]) {
      lines.push(
        tableRow([
          fight.key,
          summary.policy,
          String(summary.aiSwitches),
          switchBreakdown(summary),
        ]),
      )
    }
  }
  lines.push('')

  lines.push('## Baton Pass own boosts', '')
  lines.push(
    tableRow(['Fight', 'Policy', 'Own-boost step fired', 'Boost passes', 'Boost received']),
  )
  lines.push(tableRow(Array(5).fill('---')))
  for (const fight of input.fights) {
    for (const summary of [fight.role, fight.expectimax]) {
      lines.push(
        tableRow([
          fight.key,
          summary.policy,
          summary.policy === 'expectimax'
            ? '-'
            : summary.batonBoostFired === undefined
              ? '-'
              : String(summary.batonBoostFired),
          summary.batonBoostPasses === undefined ? '-' : String(summary.batonBoostPasses),
          summary.batonBoostReceived === undefined ? '-' : String(summary.batonBoostReceived),
        ]),
      )
    }
  }
  lines.push('')

  lines.push('## Team layer (role policy)', '')
  lines.push(
    tableRow([
      'Fight',
      ...TEAM_PURPOSES,
      'Team turns without switch',
      'Stay-test turns',
      'Stay with outspeeding KO',
      'Preserve fired on a stay turn',
    ]),
  )
  lines.push(tableRow(Array(TEAM_PURPOSES.length + 5).fill('---')))
  for (const fight of input.fights) {
    const summary = fight.role
    lines.push(
      tableRow([
        fight.key,
        ...TEAM_PURPOSES.map((purpose) =>
          summary.teamSwitches === undefined ? '-' : String(summary.teamSwitches[purpose] ?? 0),
        ),
        summary.teamTurnsWithoutSwitch === undefined
          ? '-'
          : purposeBreakdown(summary.teamTurnsWithoutSwitch),
        summary.teamStayTurns === undefined ? '-' : String(summary.teamStayTurns),
        summary.teamStayOutspeedTurns === undefined
          ? '-'
          : String(summary.teamStayOutspeedTurns),
        summary.teamStayPreserveFired === undefined
          ? '-'
          : String(summary.teamStayPreserveFired),
      ]),
    )
  }
  lines.push('')

  lines.push('## Turn 1 actions (role policy)', '')
  lines.push(tableRow(['Fight', 'Turn 1 action counts']))
  lines.push(tableRow(Array(2).fill('---')))
  for (const fight of input.fights) {
    const actions = fight.role.turn1Actions
    let cell = '-'
    if (actions !== undefined) {
      const entries = Object.entries(actions).sort((a, b) => b[1] - a[1])
      cell = entries.length === 0 ? 'none' : entries.map(([action, count]) => `${action}=${count}`).join(', ')
    }
    lines.push(tableRow([fight.key, cell]))
  }
  lines.push('')

  lines.push('## Classification', '')
  lines.push(tableRow(['Fight', 'Role rate', 'Expectimax rate', 'Classification']))
  lines.push(tableRow(Array(4).fill('---')))
  for (const fight of input.fights) {
    lines.push(
      tableRow([fight.key, pct(fight.role.rate), pct(fight.expectimax.rate), fight.classification]),
    )
  }
  lines.push('')

  const wilsonText = (summary: PolicySummary): string =>
    `[${Math.max(0, summary.lower).toFixed(3)}, ${summary.upper.toFixed(3)}]`
  const informative = input.fights.filter((fight) => fight.classification !== 'uninformative')
  const roleBehind = input.fights.filter((fight) => fight.classification === 'role<expectimax')
  lines.push('## Informative fights where the role policy wins less often', '')
  lines.push(`Informative fights (classification other than \`uninformative\`): ${informative.length}.`, '')
  if (roleBehind.length === 0) {
    lines.push('No informative fight has the role policy winning less often than expectimax.')
  } else {
    for (const fight of roleBehind) {
      const disjoint =
        fight.role.upper < fight.expectimax.lower || fight.expectimax.upper < fight.role.lower
      lines.push(
        `- ${fight.key}: role ${fight.role.wins}/${fight.role.games}, Wilson ${wilsonText(fight.role)}; expectimax ${fight.expectimax.wins}/${fight.expectimax.games}, Wilson ${wilsonText(fight.expectimax)}; intervals ${disjoint ? 'do not overlap' : 'overlap'}.`,
      )
    }
  }
  lines.push('')
  lines.push(
    'This checks only the "at least as often as expectimax on every informative fight" part of Step 2.0b. "Clearly more" on the stall fight and where Mr. Mime\'s boosts decide, and the reading of the battle logs, are not evaluated here; no overall verdict is given.',
  )
  lines.push('')

  lines.push('## Battle logs', '')
  if (input.fights.length === 0) {
    lines.push('- (none yet)')
  } else {
    for (const fight of input.fights) {
      for (const file of fight.logFiles) lines.push(`- ${fight.key}: \`${input.logDir}/${file}\``)
    }
  }
  lines.push('')
  return lines.join('\n')
}
