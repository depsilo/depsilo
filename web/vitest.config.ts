import { fileURLToPath } from 'node:url'

export default {
  // The same `@` alias as vite.config.ts, so unit tests can render shared
  // components that import through it.
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  test: {
    environment: 'node',
    include: ['unit/**/*.test.ts'],
  },
}
