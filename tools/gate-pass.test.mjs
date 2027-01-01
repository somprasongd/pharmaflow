// Tests of which gates run, and of the pass. See test/scenarios/gate.md.
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { always, repo, verified } from './gate-repo.mjs'
import { root } from './run.mjs'
import { impact } from './impact.mjs'
import { pass, passFor, sameAsRepo, upToDate, verify } from './verify.mjs'

const quiet = () => {}
test('gate/S1 a document runs the first gates and make check', async (t) => {
  const r = repo(t)
  r.write('docs/a.md', 'x\n')
  const { ok, calls, receipt } = await verified(r)
  assert.deepEqual([ok, receipt.risk], [true, 'low'])
  assert.deepEqual(calls, [...always, 'scenarios', 'lint'])
})

test('gate/S2 code runs the tests, and the pass names the screens', async (t) => {
  const r = repo(t)
  r.write('web/src/api/stock.ts', 'export const a = 1\n')
  r.write('web/src/features/stock/lots.tsx', "import { a } from '@/api/stock'\n")
  r.write('internal/modules/stock/stock.go', 'package stock\n')
  r.commit('start')
  r.git('branch', '--force', 'main')
  r.write('internal/modules/stock/stock.go', 'package stock\n\nconst A = 1\n')
  const go = await verified(r)
  assert.deepEqual(go.calls, [...always, 'scenarios', 'lint', 'goTests', 'vulnerabilities'])
  assert.deepEqual(go.receipt.screens, { all: ['stock'], smoke: [] })
  assert.match(go.text, /ต้องเปิดดูเอง: ครบ: stock/)
  r.write('web/src/features/stock/lots.tsx', "import { a } from '@/api/stock'\na()\n")
  r.write('web/src/features/stock/lots.test.tsx', "import './lots'\n")
  assert.deepEqual((await verified(r)).calls, [...always, 'scenarios', 'changed web tests: lots.test.tsx', 'build'], 'Go did not change since it passed')
})

test('gate/S51 a document that a Go test names runs that test again after each change', async (t) => {
  const r = repo(t)
  r.write('internal/a/a_test.go', 'package a\n\nconst document = "../../docs/a.md"\n')
  r.commit('start')
  r.git('branch', '--force', 'main')
  for (const [text, runs] of [['one\n', true], ['one\n', false], ['two\n', true]]) {
    r.write('docs/a.md', text)
    assert.equal((await verified(r)).calls.includes('goTests'), runs, text)
  }
})

test('gate/S57 a new case that only the sale rules read runs the web tests and none in Go', async (t) => {
  const r = repo(t)
  r.write('test/cases/a.json', '{}\n')
  r.write('packages/rules/src/a.test.ts', "import file from '../../../test/cases/a.json'\n")
  const { calls } = await verified(r)
  assert.deepEqual([calls.includes('goTests'), calls.includes('changed web tests: a.test.ts')], [false, true])
  r.write('packages/rules/src/a.test.ts', "// '../../../test/cases/a.json'\n")
  assert.ok((await verified(r)).calls.includes('goTests'), 'nobody reads it')
})

test('gate/S3 a change to the gate runs everything from the start', async (t) => {
  const r = repo(t)
  r.write('web/src/a.test.ts', '')
  r.commit('start')
  r.git('branch', '--force', 'main')
  r.write('Makefile', 'x:\n')
  assert.deepEqual((await verified(r)).calls, [...always, 'generate', 'scenarios', 'lint', 'all web tests: a.test.ts', 'vulnerabilities', 'goTests', 'build'])
})

test('gate/S8 the pass and the screen say that the owner must be asked', async (t) => {
  const r = repo(t)
  r.write('a_test.go', 'package a\n\nfunc TestA(t *testing.T) {\n}\n')
  r.commit('start')
  r.git('branch', '--force', 'main')
  r.remove('a_test.go')
  const { ok, receipt, text } = await verified(r)
  assert.equal(ok, true)
  assert.deepEqual(receipt.weakened, ['a_test.go: ลบไฟล์ทดสอบ'])
  assert.match(text, /ต้องถามเจ้าของก่อน merge/)
})

test('gate/S5 commits that cancel each other out are still scanned', async (t) => {
  const r = repo(t)
  r.write('b.txt', 'b\n')
  r.commit('add')
  r.remove('b.txt')
  r.commit('remove')
  const same = await verified(r)
  assert.deepEqual([same.ok, same.calls], [true, ['publishable']])
  assert.equal((await verified(r, { publishable: 'found' })).ok, false)
  assert.deepEqual(readdirSync(join(r.root, '.verify')), [], 'nothing to merge, so no pass')
})

test('gate/S9 the pass belongs to exactly this code', async (t) => {
  const r = repo(t)
  r.write('a.txt', 'two\n')
  r.write('new file ก.txt', 'x\n')
  assert.deepEqual(r.change().changed, ['a.txt', 'new file ก.txt'])
  assert.equal(await passFor(r.root, 'main'), undefined)
  assert.equal((await verified(r)).ok, true)
  assert.equal(await passFor(r.root, 'main'), undefined, 'the last commit is not what was checked')
  assert.match(r.git('status', '--short'), /^ M a\.txt/, 'nothing was staged')
  r.commit('same code')
  assert.equal((await passFor(r.root, 'main')).risk, 'high', 'a commit keeps the pass')
  const file = join(r.root, '.verify', `${r.change().tree}.json`)
  const text = readFileSync(file, 'utf8')
  writeFileSync(file, text.replace(/"day": "[^"]+"/, '"day": "2020-01-01"'))
  assert.equal(await passFor(r.root, 'main'), undefined, 'made on another day')
  writeFileSync(file, text)
  r.git('commit', '--quiet', '--amend', '--message', 'as Other Pharm does')
  await assert.rejects(passFor(r.root, 'main'), /ข้อความ commit/)
  r.git('commit', '--quiet', '--amend', '--message', 'fine')
  r.write('a.txt', 'two!\n')
  assert.equal(await passFor(r.root, 'main'), undefined)
})

test('gate/S10 no pass when a gate fails, cannot run, or the code moves', async (t) => {
  const r = repo(t)
  r.write('a.go', 'package a\n')
  assert.equal((await verified(r)).ok, true)
  const file = join(r.root, '.verify', `${r.change().tree}.json`)
  assert.ok(existsSync(file))
  const broken = await verified(r, { scenarios: 'ENOENT' })
  assert.equal(broken.ok, false)
  assert.match(broken.text, /ตรวจไม่ได้: ENOENT/)
  assert.ok(!broken.calls.includes('goTests'), 'later gates do not start')
  assert.ok(!existsSync(file), 'an older pass for the same code is gone')
  const moved = await pass(r.root, r.change(), [[{ name: 'edit', run: async () => r.write('a.go', 'package b\n') }]], {}, quiet)
  assert.equal(moved.ok, false)
  assert.ok(!existsSync(join(r.root, '.verify', `${r.change().tree}.json`)))
})

test('gate/S10 no pass when this machine differs from the repo', (t) => {
  const r = repo(t)
  sameAsRepo(r.root)
  r.write('.git/info/exclude', 'local.go\n')
  r.write('internal/local.go', 'package internal\n')
  assert.throws(() => sameAsRepo(r.root), /internal\/local\.go/)
  r.remove('internal/local.go')
  const lock = (version) => JSON.stringify({ packages: { '': {}, 'node_modules/a': { version }, 'node_modules/other-system': { version, optional: true } } })
  r.write('package-lock.json', lock('1.0.0'))
  assert.throws(() => sameAsRepo(r.root), /make setup/)
  r.write('node_modules/.package-lock.json', JSON.stringify({ packages: { 'node_modules/a': { version: '1.0.0' } } }))
  sameAsRepo(r.root)
  r.write('package-lock.json', lock('1.0.1'))
  assert.throws(() => sameAsRepo(r.root), /node_modules\/a/)
})

test('gate/S4 generated code that is out of date', async (t) => {
  const r = repo(t)
  await upToDate(r.root, async () => {})
  await assert.rejects(upToDate(r.root, async () => r.write('api.gen.go', 'new\n')), /api\.gen\.go/)
})

test('gate/S22 the guard of main reads a change to the guard', async (t) => {
  const r = repo(t)
  for (const f of ['guard', 'impact', 'scenarios', 'run']) r.write(`tools/${f}.mjs`, readFileSync(join(root, 'tools', `${f}.mjs`), 'utf8'))
  r.write('a_test.go', 'package a\n\nfunc TestA(t *testing.T) {\n}\n')
  r.commit('start')
  r.git('branch', '--force', 'main')
  r.remove('a_test.go')
  r.write('tools/guard.mjs', 'export const weakened = () => []\nexport const parseDiff = () => []\n')
  const { receipt } = await verified(r)
  assert.ok(receipt.weakened.includes('a_test.go: ลบไฟล์ทดสอบ'))
  assert.ok(receipt.weakened.some((w) => w.startsWith('tools/guard.mjs: ')))
  assert.equal(new Set(receipt.weakened).size, receipt.weakened.length)
  // The same for what decides who has to review.
  r.git('checkout', '--quiet', 'main', '--', 'tools', 'a_test.go')
  r.write('tools/impact.mjs', '\n')
  assert.equal((await verified(r, {}, {}, { impact: (...args) => ({ ...impact(...args), risk: 'low' }) })).receipt.risk, 'high')
  r.write('tools/guard.mjs', 'throw new Error()\n')
  r.commit('broken')
  r.git('branch', '--force', 'main')
  r.write('tools/guard.mjs', '\n')
  assert.ok((await verified(r)).receipt.weakened.includes('tools/guard.mjs: ใช้ชุดของ main ตรวจไม่ได้'))
})
