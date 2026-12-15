import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const DRIVER_DIR = fileURLToPath(new URL('.', import.meta.url))
const CONFIG_PATH = fileURLToPath(new URL('../../../../vite.solver.config.ts', import.meta.url))

describe('solver bundle entries', () => {
  const driverEntries = readdirSync(DRIVER_DIR, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
  const cliWorkerServerEntries = driverEntries
    .filter((name) => /(Cli|Worker|Server)\.ts$/.test(name))
    .map((name) => name.slice(0, -'.ts'.length))

  it('finds the driver CLI/worker/server entry points', () => {
    expect(cliWorkerServerEntries.length).toBeGreaterThan(0)
    expect(cliWorkerServerEntries).toContain('runFixtureCli')
  })

  it('registers every driver CLI/worker/server entry in vite.solver.config.ts', () => {
    const configText = readFileSync(CONFIG_PATH, 'utf-8')
    const missing = cliWorkerServerEntries.filter(
      (name) => !configText.includes(`'src/engine/sim/driver/${name}.ts'`),
    )
    expect(missing, `Missing bundle entries in web/vite.solver.config.ts: ${missing.join(', ')}`).toEqual([])
  })
})
