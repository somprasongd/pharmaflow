// What the rules of a sale must not use (test/scenarios/gate.md).
import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { root } from './run.mjs'
import { checks } from './steps.mjs'

const types = 'ชนิดของกติกาขาย'
const lint = 'lint กติกาขาย'
const outside = [
  "import { useState } from 'react'\nexport const a = useState", "import * as fs from 'node:fs'\nexport const a = fs", "export * from 'zod'", "import type { A } from '@/ui/a'\nexport type B = A",
  "import { a } from '../../../../web/src/a'\nexport const b = a", "import { a } from './../../../web/src/a'\nexport const b = a", "export const a = await import('react')",
]
const around = ['Date.now()', 'new Date()', 'globalThis.Date', 'new Intl.DateTimeFormat().format()']
const unknown = ['performance.now()', "fetch('/api/health')", 'document.title', 'localStorage.length', "require('node:fs')", 'process.env']

test('gate/S56 the rules of a sale know no screen, network, database or clock', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pf-rules-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const at = join(dir, 'packages/rules')
  mkdirSync(join(at, 'src/price'), { recursive: true })
  for (const f of ['.oxlintrc.json', 'tsconfig.json']) copyFileSync(join(root, 'packages/rules', f), join(at, f))
  const write = (f, text) => writeFileSync(join(at, 'src', f), `${text}\n`)
  const run = async (name) => checks(dir).find((c) => c.name === name).run().then(() => '', (e) => e.full ?? e.message)

  write('index.ts', "export { one } from './price/one'")
  write('version.ts', 'export const version = 1')
  write('price/one.ts', "import { version } from '../version'\nimport { two } from './two'\n\nexport const one = version + two")
  write('price/two.ts', 'export const two = 2')
  write('price/one.test.ts', "import { expect, test } from 'vitest'\nimport file from '../../../../test/cases/line-price.json'\n\ntest('one', () => expect(file.at < Date()).toBe(true))")
  assert.deepEqual([await run(types), await run(lint)], ['', ''])

  const linted = [...outside, ...around.map((x) => `export const a = ${x}`)]
  linted.forEach((text, i) => write(`price/lint${i}.ts`, text))
  unknown.forEach((x, i) => write(`price/type${i}.ts`, `export const a = ${x}`))
  const [said, typed] = [await run(lint), await run(types)]
  for (const [i, text] of linted.entries()) assert.match(said, new RegExp(`price/lint${i}\\.ts`), text)
  for (const [i, text] of unknown.entries()) assert.match(typed, new RegExp(`price/type${i}\\.ts`), text)
})
