// A3: distributional one-turn diff runner, TS side.
//
// Two modes, selected by env:
//   RUN   (no CIN): run the TS sim's next turn N times per player move slot from
//         the same C between-turns snapshot and write {slot, seed, state, first,
//         foeMove} per run to OUT, plus one {kind:"pre"} line.
//   CONVERT (CIN set): read a raw C JSONL from diffturn_c.py, map every post-turn
//         snapshot into TS BattleState shape with bridge.ts applySnapshot, and
//         write the same {slot, seed, state, first, foeMove} shape to COUT, plus
//         the same {kind:"pre"} line. No sim runs.
//
// The pre line is the initial snapshot in TS shape, so diffturn_compare.py reads
// exactly the same record shape from both engines and can use one feature function.

import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { it } from 'vitest'

const REPO = process.env.REPO_ROOT ?? resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const ER_HOME = process.env.ER_C_ENGINE_HOME ?? resolve(homedir(), 'er-c-engine')
const R = REPO + '/web/src/engine/sim/driver/'
const SNAP = process.env.SNAP ?? 'f0_t1'
const N = Number(process.env.N ?? 100)
const SEEDBASE = Number(process.env.SEEDBASE ?? 100000)
const SLOTS = (process.env.SLOTS ?? '0,1,2,3').split(',').map((s) => Number(s.trim()))
const BREAK = process.env.BREAK ?? ''
const CIN = process.env.CIN ?? ''

const { loadSimData } = await import(R + 'loadSimData.ts')
const { buildFightSetup } = await import(R + 'policyComparison.ts')
const { createSession, beginTurn, stepTurn, cloneSession } = await import(R + 'session.ts')
const { createRandomSource } = await import(REPO + '/web/src/engine/sim/rng.ts')
const { legalChoices, createHeuristicPlayerReplacement } = await import(R + 'expectimax.ts')
const { PARTY_SIZE } = await import(REPO + '/web/src/engine/sim/constants.ts')
const bridge = await import('./bridge.ts')

const data = loadSimData()
const fixture = JSON.parse(readFileSync(REPO + '/docs/battle-sim/role-policy-test-fights.json', 'utf8'))

function snapPath(name: string): string {
  if (name.endsWith('.json') && name.includes('/')) return name
  return `${ER_HOME}/diff/states/${name}.json`
}

const initialSnap: any = JSON.parse(readFileSync(snapPath(SNAP), 'utf8'))
const fightIndex = Number(initialSnap?.meta?.fight ?? 0)
const spec = fixture.fights[fightIndex]
if (!spec) throw new Error(`diffturn: no fixture fight ${fightIndex}`)
const setup = buildFightSetup(data, spec)

/** A fresh TS session built exactly the way playPolicyBattle builds one
 * (policyBattle.ts:69-82): same data/party/trainer/tier/rng/lead/replacement/
 * inverse/events/field inputs. */
function freshSession(seed: number): any {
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
  })
}

/** bridge.applySnapshot needs the base party's species order to line up with the
 * snapshot's for its species-match permutation. A post-turn C snapshot carries
 * the MEGA-evolved species in `sides[*].party` (the C mutates gEnemyParty /
 * gPlayerParty on Mega), while a fresh session's party holds the base species,
 * so the match throws. Align the base party's *species identifiers* to the
 * snapshot's own order first: that makes the permutation the identity and lets
 * applySnapshot write every mapped leaf (it overwrites the species anyway).
 * This is a conversion-side workaround, not a bridge change -- see REPORT.md. */
function convertSnapshot(baseState: any, snap: any): any {
  const align = (side: number) => {
    const orig = baseState.sides[side]
    const party = orig.party.map((m: any) => (m ? { ...m } : m))
    const cParty = (snap.sides?.[side]?.party ?? []) as any[]
    for (let i = 0; i < cParty.length && i < party.length; i++) {
      const sp = cParty[i]?.species
      if (sp && party[i]) party[i].speciesId = sp
    }
    return { ...orig, party }
  }
  const aligned = { ...baseState, sides: [align(0), align(1)] }
  return bridge.applySnapshot(aligned, snap)
}

function stripRng(state: any): any {
  const { rng, ...rest } = state
  void rng
  return rest
}

function emit(handle: string, rec: any): void {
  appendFileSync(handle, JSON.stringify(rec) + '\n')
}

/** BREAK=<stat> multiplies one raw stat by 1.5 after the snapshot is applied
 * (both the active battler and its party row, so every reader sees the boosted
 * stat). `foeAtk` / `foeSpAtk` raise the damage the foe deals; `foeDef` /
 * `foeSpDef` lower the damage the player deals to it; `playerAtk` /
 * `playerSpAtk` raise the damage the player deals.
 *
 * Note: a *foe* stat break is silently overwritten on this snapshot because the
 * foe Mega-evolves during the turn and the sim recomputes its rawStats from the
 * Mega species (REPORT.md). A player stat break survives, so acceptance 3 uses
 * BREAK=playerAtk. */
function applyBreak(state: any): void {
  if (!BREAK) return
  const statMap: Record<string, string> = {
    foeAtk: 'atk', foeSpAtk: 'spatk', foeDef: 'def', foeSpDef: 'spdef',
    playerAtk: 'atk', playerSpAtk: 'spatk',
  }
  const stat = statMap[BREAK]
  if (!stat) throw new Error(`diffturn: unknown BREAK=${BREAK}`)
  const playerSide = BREAK.startsWith('player')
  const battlerId = playerSide ? 0 : 1
  const battler = state.battlers[battlerId]
  if (!battler) throw new Error(`diffturn: BREAK set but there is no battler ${battlerId}`)
  battler.mon.rawStats[stat] = Math.round(battler.mon.rawStats[stat] * 1.5)
  const partyMon = state.sides[battlerId & 1].party[battler.partyIndex]
  if (partyMon?.rawStats) partyMon.rawStats[stat] = Math.round(partyMon.rawStats[stat] * 1.5)
}

it('diffturn', () => {
  const base = freshSession(Number(initialSnap?.meta?.seed ?? 0))
  const preState = stripRng(convertSnapshot(base.state, initialSnap))

  if (CIN) {
    const COUT = process.env.COUT ?? `${ER_HOME}/diff/turn/${SNAP}.c.jsonl`
    writeFileSync(COUT, '')
    emit(COUT, { kind: 'pre', snap: SNAP, fight: fightIndex, state: preState })
    let count = 0
    for (const line of readFileSync(CIN, 'utf8').split('\n')) {
      if (!line.trim()) continue
      const raw = JSON.parse(line)
      if (!raw.snapshot) throw new Error(`diffturn: C line for slot ${raw.slot} has no snapshot (stop=${raw.stop})`)
      const converted = convertSnapshot(base.state, raw.snapshot)
      emit(COUT, {
        kind: 'run', slot: raw.slot, seed: raw.seed, stop: raw.stop,
        first: raw.first ?? null, foeMove: raw.foeMove ?? 'NONE',
        state: stripRng(converted),
      })
      count++
    }
    console.log(`diffturn convert: ${count} C snapshots -> ${COUT}`)
    return
  }

  const OUT = process.env.OUT ?? `${ER_HOME}/diff/turn/${SNAP}.ts.jsonl`
  writeFileSync(OUT, '')
  emit(OUT, { kind: 'pre', snap: SNAP, fight: fightIndex, state: preState })
  let runs = 0
  let illegal = 0
  for (const slot of SLOTS) {
    for (let i = 0; i < N; i++) {
      const seed = SEEDBASE + i
      const session0 = freshSession(seed)
      // applySnapshot returns a fresh state in C party order; cloneSession then
      // rebuilds turnDeps / chooseAiDeps around THAT state (the session stores
      // them outside `state`) and gives it a fresh rng seeded from `seed`.
      let applied = convertSnapshot(session0.state, initialSnap)
      applyBreak(applied)
      const session = cloneSession({ ...session0, state: applied }, seed)
      beginTurn(session)
      const b0 = session.state.battlers[0]
      const moveId = b0?.mon.moves[slot] ?? null
      let choice: any = null
      if (moveId) {
        choice = legalChoices(session, 0).find(
          (c: any) => c.action.action === 'USE_MOVE' &&
            (c.action.chosenMove?.id ?? c.action.moveToBeUsed?.id) === moveId,
        ) ?? null
      }
      if (!choice) illegal++
      const battler = session.state.battlers[0]
      if (battler) battler.monToSwitchIntoId = choice?.switchTo ?? PARTY_SIZE
      const step = stepTurn(session, choice ? choice.action : null)
      const acted = step.outcome.actions.find(
        (a: any) => a.action === 'USE_MOVE' && !a.skippedBecauseFainted && !a.battleOver,
      )
      const foeAct = step.chosenActions[1]
      const foeMove = foeAct?.action === 'SWITCH'
        ? 'SWITCH'
        : foeAct?.action === 'USE_MOVE'
          ? (foeAct.chosenMove?.id ?? foeAct.moveToBeUsed?.id ?? 'NONE')
          : 'NONE'
      emit(OUT, {
        kind: 'run', slot, seed, break: BREAK || null, legal: choice !== null,
        first: acted ? acted.battlerId : null, foeMove,
        state: stripRng(session.state),
      })
      runs++
    }
  }
  console.log(`diffturn run: ${runs} TS runs (${SLOTS.length} slots x ${N}), ${illegal} illegal slot picks, break=${BREAK || 'none'} -> ${OUT}`)
})
