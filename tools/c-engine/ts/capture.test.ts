import { readFileSync, writeFileSync } from 'node:fs'
import { it } from 'vitest'
import { homedir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const REPO = process.env.REPO_ROOT ?? resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const ER_HOME = process.env.ER_C_ENGINE_HOME ?? resolve(homedir(), 'er-c-engine')

const R = REPO + '/web/src/engine/sim/driver/'
const OUT = ER_HOME + '/ts/capture.json'
const { loadSimData } = await import(R + 'loadSimData.ts')
const { buildFightSetup } = await import(R + 'policyComparison.ts')
const { playPolicyBattle } = await import(R + 'policyBattle.ts')
const { DEFAULT_EXPECTIMAX, chooseExpectimaxAction, createHeuristicPlayerReplacement } = await import(R + 'expectimax.ts')

const FIGHT = Number(process.env.FIGHT ?? 0)
const WANT = Number(process.env.WANT ?? 10)
const MAXG = Number(process.env.MAXG ?? 80)

it('capture', () => {
  const data = loadSimData()
  const fixture = JSON.parse(readFileSync(REPO + '/docs/battle-sim/role-policy-test-fights.json', 'utf8'))
  const setup = buildFightSetup(data, fixture.fights[FIGHT])
  const games: any[] = []
  let wins = 0
  let played = 0
  for (let g = 1; g <= MAXG && wins < WANT; g++) {
    const seed = g * 1000
    const actions: any[] = []
    const repl: string[] = []
    const heur = createHeuristicPlayerReplacement(setup.data, setup.fightSpec.inverseBattle)
    const policy = (session: any, turn: number) => {
      const c = chooseExpectimaxAction(session, DEFAULT_EXPECTIMAX, (seed * 31 + turn) >>> 0)
      const b0 = session.state.battlers[0]
      const b1 = session.state.battlers[1]
      const rec: any = { turn, me: b0.mon.speciesId, meHp: b0.mon.hp, foe: b1.mon.speciesId, foeHp: b1.mon.hp }
      if (!c) rec.kind = 'none'
      else if (c.action.action === 'USE_MOVE') { rec.kind = 'move'; rec.move = c.action.chosenMove?.id ?? c.action.moveToBeUsed?.id }
      else { rec.kind = 'switch'; rec.species = setup.party[c.switchTo ?? 0]?.speciesId; rec.raw = c.action.action }
      actions.push(rec)
      return c
    }
    const res = playPolicyBattle({
      data: setup.data, playerParty: setup.party, opponentTrainer: setup.trainer, tier: setup.tier, seed, leadIndex: setup.leadIndex,
      format: setup.fightSpec.format, inverseBattle: setup.fightSpec.inverseBattle, battleEvents: setup.fightSpec.battleEvents,
      startFieldEffects: setup.fightSpec.startFieldEffects, policy,
      playerReplacement: (state: any, id: number) => { const s = heur(state, id); repl.push(setup.party[s]?.speciesId); return s },
      maxTurns: 200,
      onTurn: (turn: number, _c: any, step: any) => {
        const o = step.chosenActions[1]
        const a = actions[turn - 1]
        if (a) a.foeAct = o ? o.action + ':' + (o.chosenMove?.id ?? o.moveToBeUsed?.id ?? '') : null
      },
    })
    played++
    if (res.outcome === 'WON') {
      wins++
      games.push({ seed, turns: res.turns, actions, repl })
    }
  }
  writeFileSync(OUT, JSON.stringify({ trainer: setup.key, played, wins, games }))
})
