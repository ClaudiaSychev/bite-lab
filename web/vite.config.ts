import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    proxy: {
      '/api': 'http://localhost:3001',
      // Old /r/:slug links: the api answers with a redirect to /u/:username/:slug.
      '^/r/': 'http://localhost:3001',
    },
  },
  test: {
    include: ['src/**/*.test.{ts,tsx}'],
  },
})
