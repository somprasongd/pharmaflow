import { build, type Rolldown } from 'vite'
import { expect, test } from 'vitest'

// What a shop gets: the same build as npm run build, kept in memory.
const { output } = await build({ logLevel: 'silent', build: { write: false } }) as Rolldown.RolldownOutput
// The files that make it, by name only. make verify sees here that this test depends on all of them.
const sources = Object.keys(import.meta.glob(['/index.html', '/src/**/*']))
const modules = output.flatMap((file) => (file.type === 'chunk' ? file.moduleIds : []))
const textOf = (file: (typeof output)[number]) => (file.type === 'asset' ? String(file.source) : '')

test('ui/S15 the sample page and the tests are not in the app that shops get', () => {
  expect(modules.some((file) => file.endsWith('/src/app/main.tsx'))).toBe(true)
  // Whatever comes from src is a file listed above, so nothing gets in without this test being run.
  const ours = modules.flatMap((file) => /\/web(\/src\/[^?\0]*)/.exec(file)?.[1] ?? [])
  expect(ours.length).toBeGreaterThan(10)
  expect(ours.filter((file) => !sources.includes(file))).toEqual([])
  expect(modules.filter((file) => /\/src\/(samples\/|ui\/testing|.*\.test\.)/.test(file))).toEqual([])
  expect(output.map((file) => file.fileName).filter((name) => name.endsWith('.html'))).toEqual(['index.html'])
  // A class that only the sample page has, and one that only a test names.
  for (const file of output) expect(textOf(file)).not.toMatch(/\.samples\b|\.text-red-600\b/)
})

test('ui/S12 the style sheet and the page that shops get load only their own files', () => {
  const read = output.filter((file) => /\.(css|html)$/.test(file.fileName)).map(textOf)
  expect(read.length).toBeGreaterThan(1)
  const loaded = read.flatMap((text) => [...text.matchAll(/(?:\burl\(\s*|\b(?:src|href)=)["']?([^"')\s>]+)/g)].map(([, url]) => url))
  expect(loaded.length).toBeGreaterThan(1)
  expect(loaded.filter((url) => !url?.startsWith('/assets/'))).toEqual([])
})
