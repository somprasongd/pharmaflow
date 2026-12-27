import { createHash } from 'node:crypto'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [react(), tailwindcss(), {
    // Nothing is drawn before the program has put on the colours of this device (app/look.ts). Vite drops this from index.html.
    name: 'colours-first', apply: 'build', transformIndexHtml: { order: 'post', handler: (page) => page.replace('<script type="module"', '<script type="module" blocking="render"') },
  }, {
    // Tells src/sw.ts which files this build has. PF_WITHDRAW_OFFLINE=1 builds a release that takes the worker off every machine (docs/design/06 section 2).
    name: 'files-to-keep', apply: 'build', generateBundle: { order: 'post', handler: (_, bundle) => {
      const { 'sw.js': worker, ...rest } = bundle
      if (worker?.type !== 'chunk') throw new Error('src/sw.ts was not built')
      const files = process.env.PF_WITHDRAW_OFFLINE ? [] : Object.values(rest).map((file) => [
        file.fileName === 'index.html' ? '/' : `/${file.fileName}`,
        `sha256-${createHash('sha256').update(file.type === 'asset' ? file.source : file.code).digest('base64')}`,
      ])
      worker.code = worker.code.replace('PAGE_FILES', JSON.stringify(Object.fromEntries(files)))
    } },
  }],
  resolve: { alias: { '@': `${import.meta.dirname}/src` } },
  build: {
    assetsInlineLimit: 0,
    rolldownOptions: {
      input: { index: `${import.meta.dirname}/index.html`, sw: `${import.meta.dirname}/src/sw.ts` },
      // Always at the same address, where browsers look for the next version.
      output: {
        entryFileNames: ({ name }) => (name === 'sw' ? 'sw.js' : 'assets/[name]-[hash].js'),
        // By its whole hash, from which src/sw.ts knows a file of another version.
        assetFileNames: ({ source }) => `assets/[name]-${createHash('sha256').update(source).digest('base64url')}[extname]`,
      },
    },
  },
  test: {
    // Without this Vitest reads every style sheet as empty, and source.test.ts checks them.
    css: true,
    // The clock only stops a test that hangs: on a busy machine a good one takes ten times as long. Code that got slow
    // is found by ui/S15, which measures the page with every component against other work on the same machine.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // The tests of the design system and of the packages run with those of the screens.
    dir: `${import.meta.dirname}/..`,
    include: ['{web,design-system,packages}/**/*.{test,spec}.?(c|m)[jt]s?(x)'],
  },
  server: { host: '127.0.0.1', port: 5173, strictPort: true, proxy: { '/api': 'http://127.0.0.1:8080' } },
})
