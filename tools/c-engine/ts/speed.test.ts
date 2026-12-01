import { readFileSync, writeFileSync } from 'node:fs'
import { it } from 'vitest'
import { homedir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const REPO = process.env.REPO_ROOT ?? resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const ER_HOME = process.env.ER_C_ENGINE_HOME ?? resolve(homedir(), 'er-c-engine')

// Speed bench, TS side. Policy: seeded uniform random over usable moves (no voluntary switches), forced replacement = first
// alive party slot, the game's own AI for the foe. Pass A times whole battles with no lookahead. Pass B times one lookahead
// decision (cloneSession + stepTurn per candidate move, K reseeded rollouts each) at every turn of random-policy battles.
const D = REPO + '/web/src/engine/sim/driver/'
const { loadSimData } = await import(D + 'loadSimData.ts')
const { buildFightSetup } = await import(D + 'policyComparison.ts')
const { playPolicyBattle } = await import(D + 'policyBattle.ts')
const { legalChoices } = await import(D + 'expectimax.ts')
const { cloneSession, beginTurn, stepTurn, firstLiveReplacement } = await import(D + 'session.ts')

const FIGHT = Number(process.env.FIGHT ?? 0)
const N = Number(process.env.N ?? 50)
const NDEC = Number(process.env.NDEC ?? 5)
const K = Number(process.env.K ?? 4)
const SEEDBASE = Number(process.env.SEEDBASE ?? 90000)
const MAXTURNS = Number(process.env.MAXTURNS ?? 100)
const OUT = process.env.OUT ?? ER_HOME + '/ts/speed_f' + FIGHT + '.json'

function mulberry32(a: number) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function partyHp(session: any): number {
  let s = 0
  for (const side of [0, 1]) for (const m of session.state.sides[side].party) if (m && m.speciesId !== null) s += m.hp
  return s
}

it('speed', () => {
  const data = loadSimData()
  const fixture = JSON.parse(readFileSync(REPO + '/docs/battle-sim/role-policy-test-fights.json', 'utf8'))
  const setup = buildFightSetup(data, fixture.fights[FIGHT])
  const base = {
    data: setup.data, playerParty: setup.party, opponentTrainer: setup.trainer, tier: setup.tier, leadIndex: setup.leadIndex,
    format: setup.fightSpec.format, inverseBattle: setup.fightSpec.inverseBattle, battleEvents: setup.fightSpec.battleEvents,
    startFieldEffects: setup.fightSpec.startFieldEffects, maxTurns: MAXTURNS,
    playerReplacement: (state: any, id: number) => firstLiveReplacement(state, id),
  }
  const randomPolicy = (rng: () => number, hook?: (session: any, moves: any[]) => void) => (session: any) => {
    const moves = legalChoices(session, 0).filter((c: any) => c.action.action !== 'SWITCH')
    hook?.(session, moves)
    if (moves.length === 0) return null
    return moves[Math.floor(rng() * moves.length)]
  }

  const load0 = readFileSync('/proc/loadavg', 'utf8').trim()
  for (let w = 0; w < 5; w++) playPolicyBattle({ ...base, seed: 1 + w, policy: randomPolicy(mulberry32(w + 1)) })

  const t0 = performance.now()
  playPolicyBattle({ ...base, seed: 1, maxTurns: 0, policy: () => null })
  const setupMs: number[] = []
  for (let i = 0; i < 20; i++) {
    const a = performance.now()
    playPolicyBattle({ ...base, seed: 1 + i, maxTurns: 0, policy: () => null })
    setupMs.push(performance.now() - a)
  }
  void t0

  const cpuA = process.cpuUsage()
  const wallA = performance.now()
  const battles: any[] = []
  for (let g = 0; g < N; g++) {
    const seed = SEEDBASE + g
    const a = performance.now()
    const r = playPolicyBattle({ ...base, seed, policy: randomPolicy(mulberry32(seed ^ 0x9e3779b9)) })
    const ms = performance.now() - a
    // B1: foe mons still alive at the end. Computed after `ms` is read, so it
    // does not affect the timing measurement.
    const foeAlive = r.session.state.sides[1].party.filter((m: any) => m && m.speciesId !== null && m.hp > 0).length
    battles.push({ seed, ms, turns: r.turns, outcome: r.outcome, foeAlive })
  }

  const cpuB = process.cpuUsage(cpuA)
  const wallB = performance.now() - wallA
  const decisions: any[] = []
  const decBattles: any[] = []
  for (let g = 0; g < NDEC; g++) {
    const seed = SEEDBASE + g
    let decMs = 0
    let ndec = 0
    let nroll = 0
    const hook = (session: any, moves: any[]) => {
      const a = performance.now()
      let acc = 0
      let k0 = 0
      for (let ci = 0; ci < moves.length; ci++) {
        for (let k = 0; k < K; k++) {
          const clone = cloneSession(session, (seed * 7919 + ndec * 131 + ci * 17 + k) >>> 0)
          const b = clone.state.battlers[0]
          if (b) b.monToSwitchIntoId = 6
          stepTurn(clone, moves[ci].action)
          acc += partyHp(clone)
          k0++
        }
      }
      const ms = performance.now() - a
      void acc
      decMs += ms
      ndec++
      nroll += k0
      decisions.push({ ms, rollouts: k0, candidates: moves.length })
    }
    const a = performance.now()
    const r = playPolicyBattle({ ...base, seed, policy: randomPolicy(mulberry32(seed ^ 0x9e3779b9), hook) })
    decBattles.push({ seed, wallMs: performance.now() - a, decMs, ndec, nroll, turns: r.turns, outcome: r.outcome })
  }
  const load1 = readFileSync('/proc/loadavg', 'utf8').trim()
  const out = { fight: FIGHT, trainer: fixture.fights[FIGHT].trainer, kind: fixture.fights[FIGHT].kind, level: setup.levelCap, tier: setup.tier, K, N, setupMs, battles, battlesCpuMs: (cpuB.user + cpuB.system) / 1000, battlesWallMs: wallB, decisions, decBattles, load0, load1 }
  writeFileSync(OUT, JSON.stringify(out))
  const mean = (x: number[]) => x.reduce((s, v) => s + v, 0) / Math.max(1, x.length)
  const med = (x: number[]) => { const y = [...x].sort((p, q) => p - q); return y[Math.floor(y.length / 2)] ?? 0 }
  console.log(`FIGHT ${FIGHT} ${out.trainer} ${out.kind} level=${out.level} tier=${out.tier}`)
  console.log(`  setup ${mean(setupMs).toFixed(2)} ms; battles n=${N}: mean ${mean(battles.map((b) => b.ms)).toFixed(1)} ms, median ${med(battles.map((b) => b.ms)).toFixed(1)} ms, mean turns ${mean(battles.map((b) => b.turns)).toFixed(1)}, ms/turn ${(battles.reduce((s, b) => s + b.ms, 0) / battles.reduce((s, b) => s + b.turns, 0)).toFixed(2)}`)
  console.log(`  outcomes ${JSON.stringify(battles.reduce((m: any, b) => ((m[b.outcome] = (m[b.outcome] ?? 0) + 1), m), {}))}`)
  console.log(`  decisions n=${decisions.length}: mean ${mean(decisions.map((d) => d.ms)).toFixed(2)} ms, mean rollouts ${mean(decisions.map((d) => d.rollouts)).toFixed(1)}, ms/rollout ${(decisions.reduce((s, d) => s + d.ms, 0) / Math.max(1, decisions.reduce((s, d) => s + d.rollouts, 0))).toFixed(3)}`)
  console.log(`  load ${load0} -> ${load1}`)
})
