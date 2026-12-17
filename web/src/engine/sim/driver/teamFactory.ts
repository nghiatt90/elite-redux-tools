import type { BattlerState, BattleState } from '../state'
import type { PlayerChoice } from './expectimax'
import type { PolicyTraceEntry } from './policyBattle'
import {
  DEFAULT_SAFETY_PCT,
  chooseRoleAction,
  moveIdOf,
  readPredictions,
  type RoleMemory,
  type RoleName,
  type RoleParams,
} from './rolePolicy'
import { firstLiveReplacement, type BattleSession } from './session'
import {
  livingBenchSlots,
  pickBestBench,
  predictedAgainstCandidate,
  preserveSlotFor,
  scoreBench,
  type BenchScore,
  type TeamGenes,
  type TeamPurpose,
} from './teamBench'
import { counterCommitHolds, type CounterCommit } from './counterCommit'
import { ruleEntryAbility } from './teamEntry'
import { ruleSacrifice, sacrificeTraceChoice } from './teamFodder'
import { DEFAULT_TEAM_GENES, TEAM_PURPOSES } from './teamGenes'
import {
  PP_LOOP_STALL_LIMIT,
  ppLoopSnapshot,
  rulePpLoop,
  type PpLoopSnapshot,
} from './teamPpCore'
import { ruleCounter, ruleDoubleSwitch, ruleSupport } from './teamRules'
import { rulePreserve, stayTest } from './teamStay'

// ---------------------------------------------------------------------------
// The layer
// ---------------------------------------------------------------------------

/** Sorted comparison of two purpose lists, so the permutation check is one
 * expression and reads as the developer error it is. */
function isPermutation(order: readonly TeamPurpose[]): boolean {
  if (order.length !== TEAM_PURPOSES.length) return false
  const sorted = [...order].sort()
  const expected = [...TEAM_PURPOSES].sort()
  return sorted.every((purpose, i) => purpose === expected[i])
}

/** The trace line the layer writes for a firing purpose. `moveIdOf` and
 * `switchTo` are read the same way `chooseRoleAction` reads them, so the two
 * layers' traces are comparable in a battle log. */
function describePurpose(purpose: TeamPurpose, choice: PlayerChoice): string {
  const moveId = moveIdOf(choice)
  const parts = [`team:${purpose}`]
  if (moveId) parts.push(moveId)
  if (choice.switchTo !== undefined) parts.push(`-> ${choice.switchTo}`)
  return parts.join(' ')
}

/** The sacrifice purpose's remembered designated counter: who was meant to
 * faint (`sacrificeSlot`), who was active when the purpose fired (`fromSlot`),
 * their active party index at that moment (`theirSlot`), and the turn. */
interface PendingSacrifice {
  counterSlot: number
  sacrificeSlot: number
  fromSlot: number
  theirSlot: number
  turn: number
}

/** Builds the team layer. `roles` is indexed by party index (the same array a
 * solver passes to `chooseRoleAction`); the returned `policy` decides the turn
 * and `replacement` answers a faint, so both can be handed straight to
 * `playPolicyBattle` (`policy` and `playerReplacement`). */
export function createTeamLayer(config: {
  roles: RoleName[]
  roleParams?: RoleParams[]
  genes?: Partial<TeamGenes>
  chip?: boolean
}): {
  policy: (session: BattleSession, turn: number, trace: PolicyTraceEntry[]) => PlayerChoice | null
  replacement: (state: BattleState, battlerId: number) => number
  genes: TeamGenes
} {
  // Read by the chip branch in a later task; false keeps today's behaviour.
  const chip = config.chip ?? false
  void chip
  const genes: TeamGenes = {
    ...DEFAULT_TEAM_GENES,
    ...config.genes,
    purposeOrder: [...(config.genes?.purposeOrder ?? DEFAULT_TEAM_GENES.purposeOrder)],
    purposeFlags: { ...DEFAULT_TEAM_GENES.purposeFlags, ...config.genes?.purposeFlags },
    switchInSafety: config.genes?.switchInSafety ?? DEFAULT_TEAM_GENES.switchInSafety,
    otherMoveKoRisk: config.genes?.otherMoveKoRisk ?? DEFAULT_TEAM_GENES.otherMoveKoRisk,
    sacrificePriority: [
      ...(config.genes?.sacrificePriority ?? DEFAULT_TEAM_GENES.sacrificePriority),
    ],
    sacrificeFallback: config.genes?.sacrificeFallback ?? DEFAULT_TEAM_GENES.sacrificeFallback,
    entryAbilitySkipsPreserve:
      config.genes?.entryAbilitySkipsPreserve ?? DEFAULT_TEAM_GENES.entryAbilitySkipsPreserve,
  }
  // A purpose order that is not a permutation of TEAM_PURPOSES is a developer
  // error (a GA gene builder bug), so it throws rather than silently dropping a
  // purpose or checking one twice.
  if (!isPermutation(genes.purposeOrder)) {
    throw new Error(
      `createTeamLayer: purposeOrder must be a permutation of TEAM_PURPOSES (got ${genes.purposeOrder.join(', ')})`,
    )
  }

  const roles = config.roles
  const roleParams = config.roleParams
  // Role memory belongs to one battler OBJECT, not a party index: every
  // switch-in builds a fresh battler (`state.battlers[battlerId] = newBattler`,
  // switchIn.ts:232) and the game clears the last move there
  // (`gLastResultingMoves[gActiveBattler] = 0`, battle_main.c:2903). An identity
  // check also covers a faint replacement, a new game on a reused layer, and a
  // mon that left and came back between two calls with an unchanged party index.
  let memoryOwner: BattlerState | null = null
  let memory: RoleMemory = { turn: 0, lastMove: null }

  // The replacement callback receives only the state (session.ts:268-274), so
  // the last session `policy` saw is kept here and the faint's state is spliced
  // into it: `predictAi` / `cloneSession` rebuild their deps from the state
  // they are handed, so `{ ...lastSession, state }` is a valid probe.
  let lastSession: BattleSession | null = null

  // The sacrifice purpose's remembered designated counter, so the fodder's
  // faint hands it a free entry instead of re-scoring the bench. A probe clone
  // shares this callback, so only the live session's own state may read or
  // clear it (the identity check in `replacement`).
  let pendingSacrifice: PendingSacrifice | null = null

  // The mon the counter purpose last switched in and the foe slot it committed
  // to; while both are still active, the sacrifice purpose leaves it alone.
  let counterCommit: CounterCommit | null = null

  // Foe party indices a sacrifice has already been paid against. A party index
  // survives mega evolution, so it guards the same foe across a form change.
  const sacrificedFoeIndices = new Set<number>()

  // The PP loop's stall tracker, updated on EVERY policy call before the
  // purpose loop (whichever purpose fires), as decision 14's stop rule needs.
  let ppLoopStallCount = 0
  // Latched once the stop rule fires: the turn AFTER a stop is never a stalled
  // double switch (our role rule moves, our PP drops), so without the latch the
  // count would reset and the loop would fire again -- four swaps, one role
  // turn, four swaps, forever.
  let ppLoopStopped = false
  let ppLoopPrevious: PpLoopSnapshot | null = null

  const observePpLoopStall = (session: BattleSession, turn: number): void => {
    const current = ppLoopSnapshot(session, turn)
    if (ppLoopPrevious !== null) {
      // A non-consecutive turn is the "new game on a reused layer" signal, and
      // it is the ONLY thing that clears the latch. One stalled turn: the next
      // turn in sequence, BOTH actives changed, and neither side's HP or PP
      // moved. Anything else resets the count -- but leaves the latch set.
      if (turn !== ppLoopPrevious.turn + 1) ppLoopStopped = false
      const stalled =
        turn === ppLoopPrevious.turn + 1 &&
        current.ourPartyIndex !== ppLoopPrevious.ourPartyIndex &&
        current.theirPartyIndex !== ppLoopPrevious.theirPartyIndex &&
        current.ourHp === ppLoopPrevious.ourHp &&
        current.theirHp === ppLoopPrevious.theirHp &&
        current.ourPp === ppLoopPrevious.ourPp &&
        current.theirPp === ppLoopPrevious.theirPp
      ppLoopStallCount = stalled ? ppLoopStallCount + 1 : 0
      if (ppLoopStallCount >= PP_LOOP_STALL_LIMIT) ppLoopStopped = true
    }
    ppLoopPrevious = current
  }

  // Drops a guarded foe index once that foe has fainted; a foe that switched
  // out and back in alive stays guarded. Runs on the live session only.
  const pruneSacrificedFoes = (session: BattleSession): void => {
    const party = session.state.sides[1].party
    for (const index of sacrificedFoeIndices) {
      const foe = party[index]
      if (!foe || foe.speciesId === null || foe.hp <= 0) sacrificedFoeIndices.delete(index)
    }
  }

  // Clears the remembered counter at the start of every `policy` call when the
  // position moved on without it: a new game on a reused layer, their active
  // changing, or our active being neither the mon meant to faint nor the mon
  // that fired the sacrifice. When our active IS the sacrifice target, the
  // record's `fromSlot` becomes that slot, so a later return to the old mon
  // counts as another switch.
  const resetPendingSacrifice = (session: BattleSession, turn: number): void => {
    const pending = pendingSacrifice
    if (pending === null) return
    const ourSlot = session.state.battlers[0]?.partyIndex ?? -1
    const theirSlot = session.state.battlers[1]?.partyIndex ?? -1
    if (
      turn <= pending.turn ||
      theirSlot !== pending.theirSlot ||
      (ourSlot !== pending.sacrificeSlot && ourSlot !== pending.fromSlot)
    ) {
      pendingSacrifice = null
      return
    }
    if (ourSlot === pending.sacrificeSlot) pending.fromSlot = pending.sacrificeSlot
  }

  // Sets the record on a sacrifice firing, or clears it on any other switch.
  const recordPendingSacrifice = (
    session: BattleSession,
    turn: number,
    choice: PlayerChoice | null,
    counterSlot: number | null,
  ): void => {
    if (counterSlot !== null) {
      if (choice === null) return
      const active = session.state.battlers[0]
      if (!active) return
      sacrificedFoeIndices.add(session.state.battlers[1]?.partyIndex ?? -1)
      const switches = choice.switchTo !== undefined
      pendingSacrifice = {
        counterSlot,
        sacrificeSlot: switches ? choice.switchTo! : active.partyIndex,
        fromSlot: active.partyIndex,
        theirSlot: session.state.battlers[1]?.partyIndex ?? -1,
        turn,
      }
      return
    }
    if (choice !== null && (choice.action.action === 'SWITCH' || choice.switchTo !== undefined)) {
      pendingSacrifice = null
    }
  }

  const policy = (
    session: BattleSession,
    turn: number,
    trace: PolicyTraceEntry[],
  ): PlayerChoice | null => {
    lastSession = session
    observePpLoopStall(session, turn)
    pruneSacrificedFoes(session)
    resetPendingSacrifice(session, turn)
    const ourActiveIndex = session.state.battlers[0]?.partyIndex ?? -1
    const theirActiveIndex = session.state.battlers[1]?.partyIndex ?? -1
    if (!counterCommitHolds(counterCommit, ourActiveIndex, theirActiveIndex)) counterCommit = null
    // The fodder a sacrifice just switched in, still active against the same foe:
    // its stay completes that sacrifice rather than being a second one.
    const pending = pendingSacrifice
    const continuation =
      pending !== null &&
      (session.state.battlers[0]?.partyIndex ?? -1) === pending.sacrificeSlot &&
      (session.state.battlers[1]?.partyIndex ?? -1) === pending.theirSlot
    const active = session.state.battlers[0]
    if (!active || active.mon.hp <= 0) return null
    // A new battler object means a switch-in: start the memory over.
    if (active !== memoryOwner) {
      memoryOwner = active
      memory = { turn: 0, lastMove: null }
    }
    // One prediction per call, at the role layer's own safety line, shared by
    // every purpose (decision 14: the same view feeds every rule).
    const view = readPredictions(session, DEFAULT_SAFETY_PCT)
    const stay = stayTest(session, view)

    if (!stay.stay || !stay.outspeedsWithKo) {
      for (const purpose of genes.purposeOrder) {
        if (!genes.purposeFlags[purpose]) continue
        if (stay.stay && purpose !== 'preserve') continue
        let choice: PlayerChoice | null = null
        let sacrificeCounterSlot: number | null = null
        let sacrificeCounterFallback = false
        switch (purpose) {
          case 'preserve':
            choice = rulePreserve(session, view, genes)
            break
          case 'sacrifice': {
            if (counterCommitHolds(counterCommit, ourActiveIndex, theirActiveIndex)) break
            const fired = ruleSacrifice(session, view, genes, sacrificedFoeIndices, continuation)
            choice = fired?.choice ?? null
            sacrificeCounterSlot = fired?.counterSlot ?? null
            sacrificeCounterFallback = fired?.counterFallback ?? false
            break
          }
          case 'counter': {
            choice = ruleCounter(session, view, genes)
            if (choice !== null && choice.switchTo !== undefined) {
              counterCommit = { ourSlot: choice.switchTo, theirSlot: theirActiveIndex }
            }
            break
          }
          case 'doubleSwitch':
            choice = ruleDoubleSwitch(session, view, genes)
            break
          case 'entryAbility':
            choice = ruleEntryAbility(session, view, genes)
            break
          case 'support':
            choice = ruleSupport(session, view, genes, roles)
            break
          case 'ppLoop':
            choice = rulePpLoop(session, view, ppLoopStopped)
            break
        }
        if (choice) {
          // A purpose-decided move is this battler's last move too, or the next
          // call's `usedProtectionLastTurn` fallback would see the stale one.
          memory.turn = session.state.turnCount + 1
          memory.lastMove = moveIdOf(choice)
          recordPendingSacrifice(session, turn, choice, sacrificeCounterSlot)
          const described = describePurpose(purpose, choice)
          const traceChoice = sacrificeCounterSlot !== null
            ? sacrificeTraceChoice(described, sacrificeCounterSlot, sacrificeCounterFallback)
            : described
          trace.push({ turn, choice: traceChoice, tags: ['team', purpose] })
          return choice
        }
      }
    }

    const partyIndex = active.partyIndex
    const roleChoice = chooseRoleAction(
      session,
      roles[partyIndex] ?? 'attacker',
      roleParams?.[partyIndex] ?? {},
      memory,
      trace,
    )
    recordPendingSacrifice(session, turn, roleChoice, null)
    return roleChoice
  }

  const replacement = (state: BattleState, battlerId: number): number => {
    const session = lastSession
    // A faint before the first `policy` call (the lead faints on turn 1 before
    // the layer has seen a position): with no probe session the fallback is the
    // first live non-active slot, which is where the game's heuristic ends too
    // (createHeuristicPlayerReplacement, expectimax.ts:1427-1429).
    if (!session) return firstLiveReplacement(state, battlerId)
    // The unsubstituted state: the fainted battler 0 is still on the field, so
    // `livingBenchSlots` / `scoreBench` see the same party-slot bookkeeping the
    // live position has (the substituted states put a candidate in slot 0,
    // which would make that slot read as active instead of benched).
    const probe: BattleSession = { ...session, state }

    // The callback is used for non-faint switches too (Eject Button, Emergency
    // Exit, a SWITCH with no slot set): those clear the remembered counter and
    // score as usual. A clone probe shares this callback but its state is not
    // the live one, so it may neither consume nor clear the record.
    if (state === session.state) {
      const isFaint = (state.battlers[battlerId]?.mon.hp ?? 0) <= 0
      if (!isFaint) {
        pendingSacrifice = null
      } else {
        const pending = pendingSacrifice
        pendingSacrifice = null
        if (pending !== null) {
          const faintedSlot = state.battlers[battlerId]?.partyIndex ?? -1
          const theirSlot = state.battlers[1]?.partyIndex ?? -1
          if (
            (faintedSlot === pending.sacrificeSlot || faintedSlot === pending.fromSlot) &&
            theirSlot === pending.theirSlot &&
            livingBenchSlots(probe).includes(pending.counterSlot)
          ) {
            return pending.counterSlot
          }
        }
      }
    }

    const candidates: BenchScore[] = []
    for (const slot of livingBenchSlots(probe)) {
      const reserve = state.sides[0].party[slot]
      if (!reserve || reserve.speciesId === null) continue
      // The AI chooses its move FOR ITS TARGET, so the prediction has to be
      // made with the candidate standing in at battler 0 (decision 14: "a
      // fresh 3-sample prediction against each candidate").
      const predicted = predictedAgainstCandidate(session, state, slot)
      const scored = scoreBench(probe, slot, predicted, genes.switchInSafety)
      if (scored) candidates.push(scored)
    }
    if (candidates.length === 0) return firstLiveReplacement(state, battlerId)

    let pool = candidates
    const preserve = preserveSlotFor(probe, genes)
    if (preserve !== null) {
      const otherAcceptable = candidates.some(
        (candidate) => candidate.slot !== preserve && candidate.acceptable,
      )
      // Skip the preserve member only while another candidate is acceptable;
      // when it is the only option it is used.
      if (otherAcceptable) pool = candidates.filter((candidate) => candidate.slot !== preserve)
    }
    const best = pickBestBench(pool)
    return best ? best.slot : firstLiveReplacement(state, battlerId)
  }

  return { policy, replacement, genes }
}
