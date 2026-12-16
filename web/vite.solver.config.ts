import { defineConfig } from 'vite'

// Bundles the solver CLI and its worker into plain Node ESM under dist-solver/.
export default defineConfig({
  build: {
    ssr: true,
    outDir: 'dist-solver',
    emptyOutDir: true,
    target: 'node24',
    rollupOptions: {
      input: {
        solverCli: 'src/engine/sim/driver/solverCli.ts',
        solverWorker: 'src/engine/sim/driver/solverWorker.ts',
        cEngineBridgeServer: 'src/engine/sim/driver/cEngineBridgeServer.ts',
        trialSolveCli: 'src/engine/sim/driver/trialSolveCli.ts',
        trialWorker: 'src/engine/sim/driver/trialWorker.ts',
        runFixtureCli: 'src/engine/sim/driver/runFixtureCli.ts',
        evalFixtureCli: 'src/engine/sim/driver/evalFixtureCli.ts',
        searchFixtureLeadsCli: 'src/engine/sim/driver/searchFixtureLeadsCli.ts',
        searchFixtureSetsCli: 'src/engine/sim/driver/searchFixtureSetsCli.ts',
        searchFixtureRolesCli: 'src/engine/sim/driver/searchFixtureRolesCli.ts',
        distillPlaybookCli: 'src/engine/sim/driver/distillPlaybookCli.ts',
      },
      output: { entryFileNames: '[name].mjs', format: 'es' },
    },
  },
})
