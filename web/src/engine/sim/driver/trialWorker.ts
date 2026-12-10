// Worker thread for the trial runner CLI: loads data once, then plays one
// TrialGameJob per message using a per-worker PolicyFightSetup cache.

import { parentPort } from 'node:worker_threads'
import { resolve } from 'node:path'
import { loadSimData } from './loadSimData'
import type { PolicyFightSetup } from './policyComparison'
import { playTrialGame, type TrialGameJob } from './trialSolve'

const data = loadSimData({
  dataDir: process.env.ER_DATA_DIR ?? resolve(process.cwd(), 'data/v2.65beta'),
})
const cache = new Map<string, PolicyFightSetup>()

parentPort!.on('message', (msg: { id: number; job: TrialGameJob }) => {
  const result = playTrialGame(data, msg.job, cache)
  parentPort!.postMessage({ id: msg.id, result })
})
