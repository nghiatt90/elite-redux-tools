import { defineConfig } from 'vitest/config'

export default defineConfig({
  server: { fs: { strict: false } },
  test: { include: ['*.test.ts'], environment: 'node', testTimeout: 3_000_000, hookTimeout: 3_000_000, reporters: ['basic'] },
})
