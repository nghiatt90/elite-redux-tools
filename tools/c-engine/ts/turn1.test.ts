import { readFileSync, writeFileSync } from 'node:fs'
import { it } from 'vitest'
import { homedir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const REPO = process.env.REPO_ROOT ?? resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const ER_HOME = process.env.ER_C_ENGINE_HOME ?? resolve(homedir(), 'er-c-engine')

const R = REPO + '/web/src/engine/sim/driver/'
const OUT = ER_HOME + '/ts/turn1.json'
const { loadSimData } = await import(R + 'loadSimData.ts')
const { buildFightSetup } = await import(R + 'policyComparison.ts')
const { playPolicyBattle } = await import(R + 'policyBattle.ts')
const { legalChoices } = await import(R + 'expectimax.ts')

const FIGHT = Number(process.env.FIGHT ?? 0)
const N = Number(process.env.N ?? 200)

it('turn1', () => {
  const data = loadSimData()
  const fixture = JSON.parse(readFileSync(REPO + '/docs/battle-sim/role-policy-test-fights.json', 'utf8'))
  const fight = fixture.fights[FIGHT]
  const setup = buildFightSetup(data, fight)
  const lead = setup.party[setup.leadIndex] as any
  const results: any = { trainer: fight.trainer, level: setup.levelCap, lead: lead.speciesId, moves: lead.moves, runs: {} }
  for (const moveId of lead.moves) {
    if (process.env.ONLY && moveId !== process.env.ONLY) continue
    const recs: any[] = []
    for (let g = 0; g < N; g++) {
      let pre: any = null
      let step: any = null
      let chosen: any = null
      const policy = (session: any) => {
        const b0 = session.state.battlers[0]
        const b1 = session.state.battlers[1]
        pre = { me: b0.mon.hp, foe: b1.mon.hp, foeMax: b1.mon.maxHp, foeSpecies: b1.mon.speciesId, meMax: b0.mon.maxHp }
        const choices = legalChoices(session, 0)
        chosen = choices.find((c: any) => c.action.action === 'USE_MOVE' && (c.action.chosenMove?.id ?? c.action.moveToBeUsed?.id) === moveId) ?? null
        return chosen
      }
      const res = playPolicyBattle({
        data: setup.data,
        playerParty: setup.party,
        opponentTrainer: setup.trainer,
        tier: setup.tier,
        seed: 5000 + g,
        leadIndex: setup.leadIndex,
        format: setup.fightSpec.format,
        inverseBattle: setup.fightSpec.inverseBattle,
        battleEvents: setup.fightSpec.battleEvents,
        startFieldEffects: setup.fightSpec.startFieldEffects,
        policy,
        maxTurns: 1,
        onTurn: (_t: number, _c: any, s: any) => { step = s },
      })
      const st = res.session.state
      const b0 = st.battlers[0]
      const b1 = st.battlers[1]
      const oppAct = step.chosenActions[1]
      recs.push({
        legal: chosen !== null,
        pre,
        meAfter: b0?.mon.hp, foeAfter: b1?.mon.hp, foeSpeciesAfter: b1?.mon.speciesId, foeMaxAfter: b1?.mon.maxHp,
        first: step.outcome.actions[0]?.battlerId,
        oppAction: oppAct ? (oppAct.action + ':' + (oppAct.chosenMove?.id ?? oppAct.moveToBeUsed?.id ?? '')) : null,
        dmg: step.outcome.actions.map((a: any) => [a.battlerId, a.targetDamage, a.missed, a.isCriticalHit ?? null]),
      })
    }
    results.runs[moveId] = recs
  }
  writeFileSync(OUT, JSON.stringify(results))
})
