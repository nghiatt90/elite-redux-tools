import { defineConfig } from 'vitest/config'

export default defineConfig({
  server: { fs: { strict: false } },
  test: { include: ['*.test.ts'], environment: 'node', testTimeout: 3000000, hookTimeout: 3000000 },
})
