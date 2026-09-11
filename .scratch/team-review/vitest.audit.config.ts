import { defineConfig } from 'vitest/config'

export default defineConfig({
  cacheDir: '/tmp/daluo-vite-cache',
  test: {
    include: ['packages/*/test/**/*.test.ts'],
  },
})
