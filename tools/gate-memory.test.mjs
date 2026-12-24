// Tests of when an earlier result must not be used. See test/scenarios/gate.md.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { always, isGo, repo, shop, verified } from './gate-repo.mjs'
import { root } from './run.mjs'
import { checks, everyStepReads, memory, reads } from './steps.mjs'
import { pass } from './verify.mjs'
import { readsOfTests, realVitest, webTests } from './web-tests.mjs'

const quiet = () => {}

test('gate/S14 a result is not used when something the step reads changed', async (t) => {
  const r = shop(t)
  await verified(r)
  r.write('internal/a.go', 'package a\n\nconst A = 1\n')
  assert.deepEqual((await verified(r)).calls, [...always, 'generate', 'scenarios', 'lint', 'goTests', 'vulnerabilities', 'build'])
  for (const file of ['compose.yaml', 'something/new.txt', 'tools/steps.mjs']) {
    r.write(file, 'changed\n')
    assert.deepEqual((await verified(r)).calls, [...always, 'generate', 'scenarios', 'lint', 'goTests', 'all web tests: sale.test.tsx stock.test.tsx', 'vulnerabilities', 'build'], file)
  }
})

test('gate/S14 the name of a result', (t) => {
  const r = shop(t)
  const { tree } = r.change()
  const today = memory(r.root, tree, '2026-01-01')
  const key = today.key('lint', isGo)
  today.keep(key, true)
  assert.equal(memory(r.root, tree, '2026-01-01').passed(key), true)
  assert.notEqual(today.key('test', isGo), key)
  assert.notEqual(today.key('lint', isGo, 'other base'), key)
  const url = process.env.PF_DATABASE_URL
  process.env.PF_DATABASE_URL = 'postgres://other'
  assert.notEqual(memory(r.root, tree, '2026-01-01').key('lint', isGo), key, 'another database')
  if (url === undefined) delete process.env.PF_DATABASE_URL
  else process.env.PF_DATABASE_URL = url
  const tomorrow = memory(r.root, tree, '2026-01-02')
  assert.notEqual(tomorrow.key('lint', isGo), key)
  assert.deepEqual(readdirSync(join(r.root, '.verify', 'steps')), [], 'yesterday is gone')
})

test('gate/S14 which files a step reads', (t) => {
  for (const f of ['compose.yaml', 'Makefile', '.gitattributes', 'new/thing.txt', 'tools/run.mjs', 'tools/pinned.mjs', 'tools/verify.mjs', 'tools/web-tests.mjs', 'tools/impact.mjs']) assert.ok(everyStepReads(f), f)
  for (const f of ['docs/a.md', 'README.md', 'spikes/x/a.go', 'internal/a.go', 'web/src/a.ts', 'tools/guard.mjs', 'DESIGN.md']) assert.ok(!everyStepReads(f), f)
  for (const f of ['go.sum', 'db/migrations/1.sql', 'internal/modules/a/internal/adb/queries.sql', 'web/embed.go', 'test/cases/price.json', 'api/openapi.yaml']) assert.ok(reads.go(f), f)
  for (const f of ['api/openapi.yaml', 'sqlc.yaml', 'web/src/api/ops.ts', 'tools/gen.mjs', 'THIRD-PARTY-NOTICES.md', 'package-lock.json']) assert.ok(reads.generated(f), f)
  const r = repo(t)
  for (const f of ['tools/a.test.mjs', 'tools/b.test.mjs', 'tools/a.mjs']) r.write(f, '')
  const [a] = checks(r.root).filter((c) => c.name === 'tools/a.test.mjs')
  assert.deepEqual(['tools/a.test.mjs', 'tools/a.mjs', '.gitleaks.toml', 'tools/b.test.mjs'].map(a.reads), [true, true, true, false])

  const lint = checks(root).find((c) => c.name === 'tools/gate-lint.test.mjs')
  assert.deepEqual(['.golangci.yml', 'go.mod', 'tools/testdata/sql/sql.go', 'internal/a.go'].map(lint.reads), [true, true, true, false])

  const stop = checks(root).find((c) => c.name === 'tools/shortcuts.test.mjs')
  assert.deepEqual(['.claude/settings.json', 'tools/shortcuts.mjs', '.claude/skills/x/SKILL.md'].map(stop.reads), [true, true, false])

  const files = { 'web/src/a.test.ts': "import './a'", 'web/src/a.ts': '', 'web/src/b.ts': '', 'web/src/c.test.ts': "import './c'", 'web/src/c.ts': "import.meta.glob('./*.ts')", 'web/src/a.css': '', 'web/vite.config.ts': '' }
  for (const [f, text] of Object.entries(files)) r.write(f, `${text}\n`)
  const tests = readsOfTests(r.root, Object.keys(files))
  const of = (test) => Object.keys(files).filter(tests.get(test))
  assert.deepEqual(of('web/src/a.test.ts'), ['web/src/a.test.ts', 'web/src/a.ts', 'web/src/a.css', 'web/vite.config.ts'])
  assert.deepEqual(of('web/src/c.test.ts'), Object.keys(files), 'the paths do not show what it reads')
  for (const text of ["import './b.js'", 'import(`./b.ts`)', "import fs from 'fs'", "import { b, // the shop's own\n} from './b'", "vi.mock('./b')", "new URL('./b.ts', import.meta.url)"]) {
    r.write('web/src/a.ts', text)
    assert.ok(readsOfTests(r.root, Object.keys(files)).get('web/src/a.test.ts')('web/src/b.ts'), text)
  }
  r.write('web/src/a.ts', '')
  r.write('web/vite.config.ts', "test: { setupFiles: ['./src/b.ts'] }")
  assert.ok(readsOfTests(r.root, Object.keys(files)).get('web/src/a.test.ts')('web/src/b.ts'), 'set up for every test')
})

test('gate/S14 results are not kept when the code moves or the web tests end in an error', async (t) => {
  const r = shop(t)
  const change = r.change()
  const remember = memory(r.root, change.tree)
  const moved = await pass(r.root, change, [[{ name: 'edit', key: 'k', run: async (parts) => { parts.push({ key: 'part', ok: true }); r.write('internal/a.go', 'package b\n') } }]], {}, quiet, remember)
  assert.deepEqual([moved.ok, remember.passed('k'), remember.passed('part')], [false, false, false])
  const parts = []
  await assert.rejects(webTests(r.root, remember, undefined, parts, async (_, tests) => ({ errors: 1, results: new Map(tests.map((f) => [f, true])) })))
  assert.deepEqual(parts, [])
  await assert.rejects(webTests(r.root, remember, undefined, parts, async (_, tests) => ({ errors: 0, results: new Map(tests.map((f) => [f, false])) })), /ไม่มีการทดสอบในไฟล์/)
  assert.ok(parts.every((p) => !p.ok))
  await assert.rejects(webTests(r.root, remember, undefined, parts, async () => ({ errors: 0, results: new Map() })), /ไม่ได้รัน/)
})

test('gate/S14 results are not kept when a file changed and changed back', async (t) => {
  const r = shop(t)
  const change = r.change()
  const remember = memory(r.root, change.tree)
  const gate = (key, run, writes) => pass(r.root, change, [[{ name: key, key, writes, run }]], {}, quiet, remember)
  const there = async () => {
    const text = readFileSync(join(r.root, 'internal/a.go'), 'utf8')
    r.write('internal/a.go', 'package good\n')
    await new Promise((resolve) => setTimeout(resolve, 20))
    r.write('internal/a.go', text)
  }
  assert.equal((await gate('and back', there)).ok, false)
  assert.equal(remember.passed('and back'), false)
  assert.equal((await gate('writes it itself', there, (f) => f === 'internal/a.go')).ok, true)
})

test('gate/S14 Vitest reports errors outside the tests', async (t) => {
  const r = repo(t)
  symlinkSync(join(root, 'node_modules'), join(r.root, 'node_modules'), 'junction')
  const head = "import { expect, test } from 'vitest'\n"
  r.write('web/a.test.ts', `${head}test('a', () => { expect(1).toBe(2) })\n`)
  r.write('web/b.test.ts', `${head}test('b', () => { expect(1).toBe(1) })\n`)
  const tests = ['web/a.test.ts', 'web/b.test.ts']
  const first = await realVitest(r.root, tests)
  assert.deepEqual([first.errors, [...first.results].sort()], [0, [['web/a.test.ts', false], ['web/b.test.ts', true]]])
  assert.ok(first.failure)
  r.write('web/b.test.ts', `${head}test('b', async () => { Promise.reject(new Error('late')); await new Promise((r) => setTimeout(r, 50)) })\n`)
  assert.equal((await realVitest(r.root, tests)).errors, 1)
  r.write('web/a.test.ts', 'export {}\n')
  r.write('web/b.test.ts', `${head}test('b', () => {})\n`)
  const empty = await realVitest(r.root, tests)
  assert.deepEqual([...empty.results].sort(), [['web/a.test.ts', false], ['web/b.test.ts', true]], 'a file without tests did not pass')
})

test('gate/S24 a web test that was not found does not count as passed', async (t) => {
  const r = repo(t)
  symlinkSync(join(root, 'node_modules'), join(r.root, 'node_modules'), 'junction')
  const link = `${r.root}-link`
  symlinkSync(r.root, link, 'junction')
  t.after(() => rmSync(link))
  const tests = ['web/a.test.ts']
  r.write('web/a.test.ts', "import { expect, test } from 'vitest'\nimport { a } from './a'\ntest('a', () => { expect(a).toBe(1) })\n")
  r.write('web/a.ts', 'export const a = 1\n')
  r.commit('a')
  const since = r.git('rev-parse', 'HEAD').trim()
  const ran = async (root) => { const { failure, results } = await realVitest(root, tests, since); return [failure?.message, [...results]] }

  r.write('web/b.ts', 'export {}\n')
  for (const at of [r.root, link]) assert.deepEqual(await ran(at), [undefined, []], 'no test has to do with the change')

  r.write('web/a.ts', 'export const a = 2\n')
  for (const at of [r.root, link]) {
    const [failure, results] = await ran(at)
    assert.deepEqual(results, [['web/a.test.ts', false]], at)
    assert.ok(failure, at)
  }

  r.write('web/vitest.config.mjs', "export default { test: { exclude: ['**/a.test.ts'] } }\n")
  const [failure, results] = await ran(r.root)
  assert.deepEqual(results, [])
  assert.match(failure ?? 'passed', /หาไฟล์ทดสอบไม่พบ: web\/a\.test\.ts/)
})
