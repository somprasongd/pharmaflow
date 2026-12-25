// Tests of what counts as a test that ran. See test/scenarios/gate.md.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { repo } from './gate-repo.mjs'
import { root } from './run.mjs'
import { checks, memory } from './steps.mjs'
import { gatesFor } from './verify.mjs'

const go = (body, more = '') => `package a\n\nimport ("os"; "testing")\n\nvar _ = os.Args\n${more}\n${body}\n`
const later = 't.Skip("later")'

test('gate/S31 a Go package in which no test ran did not pass', async (t) => {
  const r = repo(t)
  cpSync(join(root, 'tools'), join(r.root, 'tools'), { recursive: true, filter: (f) => !/\.\w+$/.test(f) || f.endsWith('.mjs') })
  r.write('go.mod', 'module shop\n\ngo 1.27\n')
  r.write('none/a.go', 'package a\n')
  r.write('good/a_test.go', go('func TestGood(t *testing.T) { t.Log("nobody reads this") }'))
  const env = { ...process.env, PF_DEV_DATABASE_URL: 'postgres://nowhere' }
  delete env.NODE_TEST_CONTEXT
  // As make verify runs it. The name keeps the web tests out.
  const run = () => { const { status, stdout, stderr } = spawnSync(process.execPath, ['tools/test.mjs', 'nobody'], { cwd: r.root, encoding: 'utf8', env }); return { ok: status === 0, text: stdout + stderr } }
  const good = run()
  assert.ok(good.ok && /^ok\s+shop\/good\s/m.test(good.text), good.text)
  assert.ok(!/nobody reads this|no test ran|ข้าม|RUN/.test(good.text), good.text)
  assert.match(run().text, /^ok\s+shop\/good\s+\(cached\)$/m)

  for (const [what, text] of Object.entries({
    'the only test': go(`func TestA(t *testing.T) { ${later} }`),
    'every part': go(`func TestA(t *testing.T) { for _, n := range []string{"b", "c"} { t.Run(n, func(t *testing.T) { ${later} }) } }`),
    'an end before the tests': go('func TestA(t *testing.T) { t.Fatal() }', 'func TestMain(m *testing.M) { os.Exit(0) }'),
  })) {
    r.write('bad/a_test.go', text)
    const bad = run()
    assert.ok(!bad.ok && /ไม่มีการทดสอบใดได้รันใน shop\/bad$/m.test(bad.text), `${what}: ${bad.text}`)
  }

  r.write('bad/a_test.go', go(`func TestA(t *testing.T) { t.Run("b", func(t *testing.T) { ${later} }); t.Run("c", func(t *testing.T) {}) }`))
  const some = run()
  assert.ok(some.ok && /^ข้าม 1 ข้อใน shop\/bad: TestA\/b$/m.test(some.text), some.text)
  const change = r.change()
  const step = gatesFor(r.root, change, {}, memory(r.root, change.tree)).flat().find((g) => g.name === 'การทดสอบ Go')
  const before = { ...process.env }
  Object.assign(process.env, env)
  delete process.env.NODE_TEST_CONTEXT
  const note = await step.run().finally(() => Object.assign(process.env, before))
  assert.equal(note.replace(/\d+ แพ็กเกจ/g, 'n แพ็กเกจ'), 'รัน n แพ็กเกจ · ใช้ผลเดิม n แพ็กเกจ\nข้าม 1 ข้อใน shop/bad: TestA/b')

  r.write('bad/a_test.go', go('func TestA(t *testing.T) { t.Log("why"); t.Error("wrong total") }\nfunc TestB(t *testing.T) { t.Log("nobody reads this") }'))
  const failed = run()
  assert.ok(!failed.ok && /TestA\n.*why\n.*wrong total\n--- FAIL: TestA[^]*^FAIL\s+shop\/bad\s/m.test(failed.text), failed.text)
  assert.ok(!/nobody reads this/.test(failed.text), failed.text)
  r.write('bad/a_test.go', go('func TestA(t *testing.T) { var p *int; *p = 1 }'))
  const died = run()
  assert.ok(!died.ok && /nil pointer/.test(died.text), died.text)
  r.write('bad/a_test.go', go('func TestA(t *testing.T) { nothing() }'))
  const broken = run()
  assert.ok(!broken.ok && /undefined: nothing/.test(broken.text), broken.text)
})

test('gate/S31 a test file of the tools in which no test ran did not pass', async (t) => {
  const r = repo(t)
  const head = "import { describe, test } from 'node:test'\n"
  const step = async (text) => {
    r.write('tools/a.test.mjs', head + text)
    const one = checks(r.root).find((c) => c.name === 'tools/a.test.mjs')
    const context = process.env.NODE_TEST_CONTEXT
    delete process.env.NODE_TEST_CONTEXT
    try { return await one.run().then(() => 'passed', (e) => e.message) } finally { if (context) process.env.NODE_TEST_CONTEXT = context }
  }
  const off = '{ skip: true }'
  assert.equal(await step("test('a', () => {})"), 'passed')
  assert.equal(await step(`test('a', ${off}, () => {})\ntest('b', () => {})`), 'passed')
  for (const text of ['', `test('a', ${off}, () => {})`, `describe('a', () => { test('b', ${off}, () => {}) })`, "test.todo('a', () => { throw new Error() })"]) {
    assert.match(await step(text), /ไม่มีการทดสอบใดได้รันใน .*a\.test\.mjs/, text)
  }
  assert.match(await step("test('a', () => { throw new Error('wrong total') })"), /wrong total/)
})
