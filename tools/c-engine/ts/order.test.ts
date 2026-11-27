import { readFileSync, writeFileSync } from 'node:fs'
import { it } from 'vitest'
import { homedir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const REPO = process.env.REPO_ROOT ?? resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const ER_HOME = process.env.ER_C_ENGINE_HOME ?? resolve(homedir(), 'er-c-engine')

const R = REPO + '/web/src/engine/sim/driver/'
const OUT = ER_HOME + '/ts/order.json'
const { loadSimData } = await import(R + 'loadSimData.ts')
const { buildFightSetup } = await import(R + 'policyComparison.ts')
const { playPolicyBattle } = await import(R + 'policyBattle.ts')
const { legalChoices } = await import(R + 'expectimax.ts')

const FIGHT = Number(process.env.FIGHT ?? 5)
const MOVE = process.env.MOVE ?? 'MOVE_WISH'
const N = Number(process.env.N ?? 200)

it('order', () => {
  const data = loadSimData()
  const fixture = JSON.parse(readFileSync(REPO + '/docs/battle-sim/role-policy-test-fights.json', 'utf8'))
  const setup = buildFightSetup(data, fixture.fights[FIGHT])
  const recs: any[] = []
  for (let g = 0; g < N; g++) {
    let pre: any = null
    let step: any = null
    const policy = (session: any) => {
      const [b0, b1] = [session.state.battlers[0], session.state.battlers[1]]
      const view = (b: any) => ({ sp: b.mon.speciesId, spe: b.mon.rawStats.spe, stage: b.mon.statStages[3], item: b.mon.itemId, abil: b.mon.abilities, status1: b.mon.status1, hp: b.mon.hp })
      pre = { me: view(b0), foe: view(b1), field: JSON.stringify(session.state.field.statuses), weather: session.state.field.weather ?? null }
      return legalChoices(session, 0).find((c: any) => c.action.action === 'USE_MOVE' && (c.action.chosenMove?.id ?? c.action.moveToBeUsed?.id) === MOVE) ?? null
    }
    const res = playPolicyBattle({
      data: setup.data, playerParty: setup.party, opponentTrainer: setup.trainer, tier: setup.tier, seed: 5000 + g, leadIndex: setup.leadIndex,
      format: setup.fightSpec.format, inverseBattle: setup.fightSpec.inverseBattle, battleEvents: setup.fightSpec.battleEvents,
      startFieldEffects: setup.fightSpec.startFieldEffects, policy, maxTurns: 1, onTurn: (_t: number, _c: any, s: any) => { step = s },
    })
    recs.push({ pre, order: step.outcome.order.battlerByTurnOrder, firstActor: step.outcome.actions[0]?.battlerId, chosen: step.chosenActions.map((a: any) => a ? a.action + ':' + (a.chosenMove?.id ?? a.moveToBeUsed?.id ?? '') : null) })
  }
  writeFileSync(OUT, JSON.stringify(recs))
})
