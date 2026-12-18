// Worker thread for the solver CLI: scores one team per message against a fixed fight,
// or against a fixed no-heal chain when `workerData.chain` is set.

import { parentPort, workerData } from 'node:worker_threads'
import { resolve } from 'node:path'
import type { ChainSpec } from './chains'
import { fightSpecFor } from './fightSpec'
import { loadSimData } from './loadSimData'
import { scoreChain, scoreTeam, type StageEvents, type Team } from './solver'

const { trainerId, tier, defeated, chain, stageEvents, levelCap, ignoreCap } = workerData as {
  trainerId?: string
  tier: 'ace' | 'elite' | 'hell'
  defeated?: string[]
  chain?: ChainSpec
  stageEvents?: StageEvents
  levelCap?: number
  ignoreCap?: boolean
}
const data = loadSimData({ dataDir: process.env.ER_DATA_DIR ?? resolve(process.cwd(), 'data/v2.65beta') })
const trainer = chain ? undefined : data.trainersById.get(trainerId!)
if (!chain && !trainer) throw new Error(`unknown trainer ${trainerId}`)
const fightSpec = chain
  ? undefined
  : fightSpecFor(data, trainerId!, { defeated: new Set(defeated ?? []) })

parentPort!.on('message', (msg: { id: number; team: Team; games: number; seedOffset?: number }) => {
  const fitness = chain
    ? scoreChain(data, chain, tier, msg.team, msg.games, undefined, msg.seedOffset ?? 0, stageEvents)
    : scoreTeam(data, trainer!, tier, msg.team, msg.games, undefined, msg.seedOffset ?? 0, undefined, {
        levelCap,
        ignoreCap,
        fightSpec,
      })
  parentPort!.postMessage({ id: msg.id, fitness })
})
