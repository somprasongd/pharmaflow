import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': `${import.meta.dirname}/src` } },
  build: { assetsInlineLimit: 0 },
  test: {
    // Without this Vitest reads every style sheet as empty, and source.test.ts checks them.
    css: true,
    // The tests of the design system and of the packages run with those of the screens.
    dir: `${import.meta.dirname}/..`,
    include: ['{web,design-system,packages}/**/*.{test,spec}.?(c|m)[jt]s?(x)'],
  },
  server: { host: '127.0.0.1', port: 5173, strictPort: true, proxy: { '/api': 'http://127.0.0.1:8080' } },
})
