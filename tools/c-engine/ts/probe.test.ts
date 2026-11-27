import { readFileSync, writeFileSync } from 'node:fs'
import { it } from 'vitest'
import { homedir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const REPO = process.env.REPO_ROOT ?? resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const ER_HOME = process.env.ER_C_ENGINE_HOME ?? resolve(homedir(), 'er-c-engine')

const R = REPO + '/web/src/engine/sim/driver/'
const OUT = ER_HOME + '/ts/probe.out'
const { loadSimData } = await import(R + 'loadSimData.ts')
const { buildFightSetup } = await import(R + 'policyComparison.ts')

it('probe', () => {
  const data = loadSimData()
  const fixture = JSON.parse(readFileSync(REPO + '/docs/battle-sim/role-policy-test-fights.json', 'utf8'))
  const lines: string[] = []
  for (const fight of fixture.fights) {
    const setup = buildFightSetup(data, fight)
    lines.push(`${setup.key} levelCap ${setup.levelCap} lead ${setup.leadIndex} stats ` + setup.party.map((m: any) => `${m.speciesId}:${m.maxHp}`).join(" "))
    const m0 = setup.party[0] as any
  }
  writeFileSync(OUT, lines.join('\n'))
})
