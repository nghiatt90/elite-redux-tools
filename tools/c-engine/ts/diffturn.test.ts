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
/** Must match diffturn_c.py's SEEDSTRIDE (see seed_for's doc): the C reseeds
 * gRngValue and advances it once per frame until the damage roll, and the
 * frame count depends on the player's move slot. With the historical stride 1
 * the upper bits of the LCG move too little between seeds, collapsing one
 * slot's rolls onto a few values. */
const SEEDSTRIDE = Number(process.env.SEEDSTRIDE ?? 1)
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

/** Form species -> the base species a fresh session holds. The C snapshot's
 * party carries a Mega/primal species (the C writes the evolved species back
 * into gPlayerParty / gEnemyParty), while a fresh TS party starts from the
 * fixture's species. A mega/primal record's `from` is the exact pre-evolution
 * species -- the same field `loadSimData` builds its megaEvolutionMap from --
 * so it is preferred over `formOf` (ALAKAZAM_MEGA_REDUX.from is
 * ALAKAZAM_REDUX; its formOf is ALAKAZAM). */
const baseSpecies = new Map<string, string>()
for (const s of data.speciesById.values()) {
  const fromMega = Array.isArray(s.megas) ? s.megas.find((m: any) => m && m.from)?.from : undefined
  const fromPrimal = Array.isArray(s.primals) ? s.primals.find((p: any) => p && p.from)?.from : undefined
  const from = fromMega ?? fromPrimal ?? (typeof s.formOf === 'string' ? s.formOf : undefined)
  if (typeof s.id === 'string' && typeof from === 'string') baseSpecies.set(s.id, from)
}

function snapPath(name: string): string {
  if (name.endsWith('.json') && name.includes('/')) return name
  return `${ER_HOME}/diff/states/${name}.json`
}

const initialSnap: any = JSON.parse(readFileSync(snapPath(SNAP), 'utf8'))
const fightIndex = Number(initialSnap?.meta?.fight ?? 0)
const spec = fixture.fights[fightIndex]
if (!spec) throw new Error(`diffturn: no fixture fight ${fightIndex}`)
const setup = buildFightSetup(data, spec)

type PlayerReplacement = (state: any, battlerId?: number) => number

/** A fresh TS session built exactly the way playPolicyBattle builds one
 * (policyBattle.ts:69-82): same data/party/trainer/tier/rng/lead/replacement/
 * inverse/events/field inputs. A caller that must match the C harness's forced
 * replacement passes its own `playerReplacement`. */
function freshSession(seed: number, playerReplacement?: PlayerReplacement): any {
  return createSession({
    data: setup.data,
    playerParty: setup.party,
    opponentTrainer: setup.trainer,
    tier: setup.tier,
    rng: createRandomSource(seed),
    leadIndex: setup.leadIndex,
    playerReplacement: playerReplacement ?? createHeuristicPlayerReplacement(setup.data, setup.fightSpec.inverseBattle),
    inverseBattle: setup.fightSpec.inverseBattle,
    battleEvents: setup.fightSpec.battleEvents,
    startFieldEffects: setup.fightSpec.startFieldEffects,
    format: setup.fightSpec.format,
  })
}

/** policy.py's mscore (policy.py:29-37): a move's raw power x accuracy x
 * effectiveness, with a 1.5x same-type bonus. Uses the committed raw move /
 * species / type data, exactly the tables policy.py reads through
 * build2.MOVJ / team.SPJ / build2.TYPEJ. */
function moveScore(moveId: string, userSpeciesId: string, foeTypes: string[]): number {
  const move = data.movesById.get(moveId)
  if (!move || !move.power) return 0
  const accuracy = move.accuracy ? move.accuracy : 100
  let score = (move.power * accuracy) / 100
  const moveType = String(move.type ?? '').replace('TYPE_', '')
  for (const defenderType of foeTypes) {
    score *= data.typeChart[moveType]?.[String(defenderType).replace('TYPE_', '')] ?? 1
  }
  const userTypes: string[] = data.speciesById.get(userSpeciesId)?.types ?? []
  if (userTypes.includes(move.type)) score *= 1.5
  return score
}

/** policy.set_bench_pref (policy.py:89-99): the species order the C harness's
 * HarnessChooseMon uses for a forced send-out this turn. The C computes it
 * BEFORE the player's action, from the pre-turn party's HP/maxHP and moves and
 * the foe's current species, sorting candidates by
 * `-max(mscore(move)) * (0.5 + hp/maxHp)` (policy.py:94-99). It excludes
 * `cur = gBattlerPartyIndexes[0]` (policy.py:96-97).
 *
 * A singles turn cannot change a bench mon, so this pre-turn fixed order is
 * exactly the harness's post-faint choice: HarnessChooseMon takes the first
 * pref species that is alive and not active (harness_entry.patch:99-104). */
function benchPreference(state: any): string[] {
  const party = (state.sides?.[0]?.party ?? []) as any[]
  const activeIndex = state.battlers?.[0]?.partyIndex
  const foeSpecies = state.battlers?.[1]?.mon?.speciesId ?? null
  const foeTypes: string[] = foeSpecies ? (data.speciesById.get(foeSpecies)?.types ?? []) : []
  const candidates = party
    .map((mon, index) => ({ mon, index }))
    .filter(({ mon, index }) => Boolean(mon && mon.speciesId && mon.hp > 0 && index !== activeIndex))
    .map(({ mon, index }) => {
      const best = ((mon.moves ?? []) as (string | null)[]).reduce((max, moveId) => {
        if (!moveId) return max
        const value = moveScore(moveId, mon.speciesId, foeTypes)
        return value > max ? value : max
      }, 0)
      return { index, species: mon.speciesId as string, score: best * (0.5 + mon.hp / Math.max(1, mon.maxHp)) }
    })
  // Both sorts are stable, so ties keep party order (policy.py's cands.sort).
  candidates.sort((a, b) => b.score - a.score)
  return candidates.map((c) => c.species)
}

/** The TS counterpart of the harness pref: first matching species in the C's
 * order, else the lowest live non-active slot (HarnessChooseMon's last loop,
 * harness_entry.patch:105-106). */
function createBenchPreferenceReplacement(prefSpecies: string[]): PlayerReplacement {
  return (state: any, battlerId = 0): number => {
    const side = state.sides[battlerId & 1]
    const activeIndex = state.battlers[battlerId]?.partyIndex
    const party = (side?.party ?? []) as any[]
    const usable = (index: number): boolean => {
      const mon = party[index]
      return Boolean(mon && mon.speciesId && mon.hp > 0 && index !== activeIndex)
    }
    for (const species of prefSpecies) {
      for (let index = 0; index < party.length; index++) {
        if (usable(index) && party[index].speciesId === species) return index
      }
    }
    for (let index = 0; index < party.length; index++) {
      if (usable(index)) return index
    }
    return PARTY_SIZE
  }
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
  const preState = stripRng(bridge.applySnapshot(base.state, initialSnap, undefined, baseSpecies))
  // The C harness answers the forced send-out with policy.set_bench_pref; use
  // the same pre-turn preference order so both engines share one player policy.
  const benchReplacement = createBenchPreferenceReplacement(benchPreference(preState))

  if (CIN) {
    const COUT = process.env.COUT ?? `${ER_HOME}/diff/turn/${SNAP}.c.jsonl`
    writeFileSync(COUT, '')
    emit(COUT, { kind: 'pre', snap: SNAP, fight: fightIndex, state: preState })
    let count = 0
    for (const line of readFileSync(CIN, 'utf8').split('\n')) {
      if (!line.trim()) continue
      const raw = JSON.parse(line)
      if (!raw.snapshot) throw new Error(`diffturn: C line for slot ${raw.slot} has no snapshot (stop=${raw.stop})`)
      const converted = bridge.applySnapshot(base.state, raw.snapshot, undefined, baseSpecies)
      emit(COUT, {
        kind: 'run', slot: raw.slot, seed: raw.seed, stop: raw.stop,
        first: raw.first ?? null, foeMove: raw.foeMove ?? 'NONE', sentIn: raw.sentIn ?? null,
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
      const seed = SEEDBASE + i * SEEDSTRIDE
      const session0 = freshSession(seed, benchReplacement)
      // applySnapshot returns a fresh state in C party order; cloneSession then
      // rebuilds turnDeps / chooseAiDeps around THAT state (the session stores
      // them outside `state`) and gives it a fresh rng seeded from `seed`.
      let applied = bridge.applySnapshot(session0.state, initialSnap, undefined, baseSpecies)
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
