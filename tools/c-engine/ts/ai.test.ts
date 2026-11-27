import { readFileSync, writeFileSync } from 'node:fs'
import { it } from 'vitest'
import { homedir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const REPO = process.env.REPO_ROOT ?? resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const ER_HOME = process.env.ER_C_ENGINE_HOME ?? resolve(homedir(), 'er-c-engine')

const R = REPO + '/web/src/engine/sim/'
const OUT = ER_HOME + '/ts/ai.json'
const { loadSimData } = await import(R + 'driver/loadSimData.ts')
const { buildFightSetup } = await import(R + 'driver/policyComparison.ts')
const { playPolicyBattle } = await import(R + 'driver/policyBattle.ts')
const { legalChoices } = await import(R + 'driver/expectimax.ts')
const { computeBattleAiScores } = await import(R + 'ai/aiPipeline.ts')
const { battleAiSetupFlags } = await import(R + 'ai/aiFlags.ts')

const FIGHT = Number(process.env.FIGHT ?? 0)
const M1 = process.env.M1 ?? 'MOVE_FURY_SWIPES'
const M2 = process.env.M2 ?? 'MOVE_CUT'
const N = Number(process.env.N ?? 200)

it('ai', () => {
  const data = loadSimData()
  const fixture = JSON.parse(readFileSync(REPO + '/docs/battle-sim/role-policy-test-fights.json', 'utf8'))
  const setup = buildFightSetup(data, fixture.fights[FIGHT])
  const recs: any[] = []
  for (let g = 0; g < N; g++) {
    const rec: any = {}
    const policy = (session: any, turn: number) => {
      const want = turn === 1 ? M1 : M2
      if (turn === 2) {
        const b1 = session.state.battlers[1]
        const mon = b1.mon
        rec.foe = { sp: mon.speciesId, level: mon.level, moves: mon.moves, pp: mon.pp, item: mon.itemId, abilities: mon.abilities, nature: mon.nature, evs: mon.evs, hp: mon.hp, maxHp: mon.maxHp,
                    status1: mon.status1, stages: mon.statStages, rawStats: mon.rawStats }
        rec.me = { sp: session.state.battlers[0].mon.speciesId, hp: session.state.battlers[0].mon.hp }
        const flagged = { ...session.state, aiFlags: battleAiSetupFlags(session.trainer, session.state.battleTypeFlags) }
        try {
          const r = computeBattleAiScores(flagged, 1, 0, session.chooseAiDeps)
          rec.scores = r.scores
          rec.aiFlags = flagged.aiFlags
        } catch (e: any) { rec.scoreErr = String(e) }
      }
      return legalChoices(session, 0).find((c: any) => c.action.action === 'USE_MOVE' && (c.action.chosenMove?.id ?? c.action.moveToBeUsed?.id) === want) ?? null
    }
    playPolicyBattle({
      data: setup.data, playerParty: setup.party, opponentTrainer: setup.trainer, tier: setup.tier, seed: 8000 + g, leadIndex: setup.leadIndex,
      format: setup.fightSpec.format, inverseBattle: setup.fightSpec.inverseBattle, battleEvents: setup.fightSpec.battleEvents,
      startFieldEffects: setup.fightSpec.startFieldEffects, policy, maxTurns: 2,
      onTurn: (t: number, _c: any, step: any) => { if (t === 2) { const o = step.chosenActions[1]; rec.pick = o ? (o.action + ':' + (o.chosenMove?.id ?? o.moveToBeUsed?.id ?? '')) : null } },
    })
    recs.push(rec)
  }
  writeFileSync(OUT, JSON.stringify(recs))
})
