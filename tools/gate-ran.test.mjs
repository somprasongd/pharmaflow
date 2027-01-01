// Tests of what counts as a test that ran. See test/scenarios/gate.md.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { copyTools, repo, verified } from './gate-repo.mjs'
import { goResults } from './go-results.mjs'
import { goLimit, goTimeout } from './run.mjs'
import { checks, memory } from './steps.mjs'
import { gatesFor } from './verify.mjs'

const go = (body, more = '') => `package a\n\nimport ("os"; "testing")\n\nvar _ = os.Args\n${more}\n${body}\n`
const later = 't.Skip("later")'

test('gate/S31 a Go package in which no test ran did not pass', async (t) => {
  const r = repo(t)
  copyTools(r.root)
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

  const says = `package a\n\nimport ("fmt"; "os"; "testing")\n\nfunc TestMain(m *testing.M) { fmt.Println("before"); code := m.Run(); fmt.Println("ok  \tpassword"); os.Exit(code) }\nfunc TestA(t *testing.T) {`
  r.write('bad/a_test.go', `${says} }\n`)
  const quiet = run()
  assert.ok(quiet.ok && /^ok\s+shop\/bad\s/m.test(quiet.text) && !/before|password/.test(quiet.text), quiet.text)
  r.write('bad/a_test.go', `${says} t.Fatal() }\n`)
  assert.match(run().text, /before\n[^]*password/, 'of a package that failed')

  r.write('bad/a_test.go', go(`func TestA(t *testing.T) { t.Run("b", func(t *testing.T) { ${later} }); t.Run("c", func(t *testing.T) {}) }`))
  const some = run()
  assert.ok(some.ok && /^ข้าม 1 ข้อใน shop\/bad: TestA\/b$/m.test(some.text), some.text)
  r.write('other/a.go', 'package a\n')
  r.write(`other/a_${process.platform === 'win32' ? 'linux' : 'windows'}_test.go`, go('func TestA(t *testing.T) {}'))
  const change = r.change()
  const step = gatesFor(r.root, change, { go: 'all' }, memory(r.root, change.tree)).flat().find((g) => g.name === 'การทดสอบ Go')
  const before = { ...process.env }
  Object.assign(process.env, env)
  delete process.env.NODE_TEST_CONTEXT
  const one = gatesFor(r.root, change, { go: ['other'] }, memory(r.root, change.tree)).flat().find((g) => g.name === 'การทดสอบ Go')
  const [note, onlyOne] = await step.run().then(async (all) => [all, await one.run()]).finally(() => Object.assign(process.env, before))
  assert.ok(/^เฉพาะที่งานนี้กระทบ: other\n/.test(onlyOne) && !/shop\/bad/.test(onlyOne), onlyOne)
  assert.equal(note.replace(/\d+ แพ็กเกจ/g, 'n แพ็กเกจ').replace(/a_(linux|windows)_/, 'a_x_'), 'ทุกแพ็กเกจ\nรัน n แพ็กเกจ · ใช้ผลเดิม n แพ็กเกจ\nข้าม 1 ข้อใน shop/bad: TestA/b\nข้าม 1 ไฟล์ทดสอบที่เครื่องนี้ไม่รันใน shop/other: a_x_test.go')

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

test('gate/S53 a Go package without a file for this machine is left out and named', (t) => {
  const r = repo(t)
  copyTools(r.root)
  r.write('go.mod', 'module shop\n\ngo 1.27\n')
  r.write('good/a_test.go', go('func TestGood(t *testing.T) {}'))
  const file = `a_${process.platform === 'win32' ? 'linux' : 'windows'}.go`
  r.write(`other/${file}`, 'package a\n')
  const env = { ...process.env, PF_DEV_DATABASE_URL: 'postgres://nowhere' }
  delete env.NODE_TEST_CONTEXT
  const run = (...packages) => { const { status, stdout, stderr } = spawnSync(process.execPath, ['tools/test.mjs', 'nobody', ...packages], { cwd: r.root, encoding: 'utf8', env }); return { ok: status === 0, text: stdout + stderr } }
  const left = `ข้าม แพ็กเกจ shop/other ที่เครื่องนี้ไม่มีไฟล์ให้รัน: ${file}\n`
  const both = run('./good', './other')
  assert.ok(both.ok && /^ok\s+shop\/good\s/m.test(both.text) && both.text.includes(left), both.text)
  const only = run('./other')
  assert.ok(only.ok && only.text === left, only.text)
  const all = run()
  assert.ok(all.ok && /^ok\s+shop\/good\s/m.test(all.text) && all.text.split(left).length === 2, `gate/S54 ${all.text}`)
  // Wrong code and a folder that is gone are no reason to leave a package out.
  r.write('other/b.go', 'package a\n\nfunc (\n')
  for (const packages of [['./good', './other'], ['./good', './gone']]) assert.ok(!run(...packages).ok, packages[1])
})

test('gate/S58 a Go package that takes too long says which tests took the time', async (t) => {
  const r = repo(t)
  copyTools(r.root)
  r.write('go.mod', 'module shop\n\ngo 1.27\n')
  r.write('slow/a_test.go', `package a\n\nimport ("testing"; "time")\n\nfunc TestQuick(t *testing.T) {}\nfunc TestLast(t *testing.T) { time.Sleep(time.Minute) }\n`)
  // The one place that has the limit, and what the machine says of it does not count (gate/S66).
  r.write('tools/run.mjs', readFileSync(join(r.root, 'tools/run.mjs'), 'utf8').replace('goLimit = 1200', 'goLimit = 2'))
  const env = { ...process.env, PF_DEV_DATABASE_URL: 'postgres://nowhere', GOFLAGS: '-timeout=10m' }
  delete env.NODE_TEST_CONTEXT
  const { status, stdout } = spawnSync(process.execPath, ['tools/test.mjs', 'nobody'], { cwd: r.root, encoding: 'utf8', env })
  assert.notEqual(status, 0)
  assert.match(stdout, /^ช้า shop\/slow ใช้ \d+ วินาที go test ตัดที่ 2 วินาที .*: TestLast \d+\.\d \(ยังไม่จบ\), TestQuick \d+\.\d$/m) // a busy machine takes longer

  const read = async (lines) => {
    const all = []
    assert.ok(await goResults(Readable.from(lines.map((one) => JSON.stringify({ Package: 'shop/a', ...one }) + '\n')), (text) => all.push(text)))
    return all
  }
  const said = (seconds) => read([{ Action: 'run', Test: 'TestA' }, { Action: 'run', Test: 'TestA/b' }, { Action: 'pass', Test: 'TestA/b', Elapsed: 9 }, { Action: 'pass', Test: 'TestA', Elapsed: 8 }, { Action: 'output', Output: 'ok\n' }, { Action: 'pass', Elapsed: seconds }])
  assert.deepEqual(await said(300), ['ok'])
  assert.deepEqual(await said(301), ['ok', 'ช้า shop/a ใช้ 301 วินาที go test ตัดที่ 1200 วินาที ข้อที่นานที่สุด: TestA 8.0'], 'also of one that passed')

  const at = (seconds) => new Date(seconds * 1000).toISOString()
  const ended = [3, 1, 5, 2, 4].flatMap((seconds) => [{ Action: 'run', Test: `Test${seconds}`, Time: at(0) }, { Action: 'pass', Test: `Test${seconds}`, Elapsed: seconds }])
  const cut = await read([...ended, { Action: 'run', Test: 'TestCut', Time: at(15) }, { Action: 'output', Test: 'TestCut', Output: 'panic: test timed out after 20s\n' }, { Action: 'fail', Elapsed: 20, Time: at(19.5) }])
  assert.match(cut.at(-1), /^ช้า shop\/a ใช้ 20 วินาที .*: Test5 5\.0, TestCut 4\.5 \(ยังไม่จบ\), Test4 4\.0, Test3 3\.0, Test2 2\.0$/)

  const waits = ['TestDone', 'TestNow', 'TestQueued'].flatMap((Test) => [{ Action: 'run', Test, Time: at(0) }, { Action: 'pause', Test, Time: at(0) }])
  const goes = (Test, seconds) => ({ Action: 'cont', Test, Time: at(seconds) })
  const beside = await read([...waits, goes('TestDone', 1), { Action: 'pass', Test: 'TestDone', Elapsed: 15 }, goes('TestNow', 16), { Action: 'output', Test: 'TestNow', Output: 'panic: test timed out after 20s\n' }, { Action: 'fail', Elapsed: 20, Time: at(20) }])
  assert.match(beside.at(-1), /: TestDone 15\.0, TestNow 4\.0 \(ยังไม่จบ\)$/, 'and not one that never began')
})

test('gate/S66 every step that runs the Go tests gives a package the same 20 minutes', () => {
  assert.deepEqual([goLimit, goTimeout], [1200, '-timeout=1200s'])
  for (const file of ['test', 'steps', 'thai-time']) {
    const calls = readFileSync(new URL(`./${file}.mjs`, import.meta.url), 'utf8').split("['test', ").slice(1)
    assert.ok(calls.length && calls.every((one) => one.split(']')[0].includes('goTimeout')), file)
  }
})

test('gate/S59 one setting is enough for the Go tests, and they say which', async (t) => {
  const r = repo(t)
  copyTools(r.root)
  r.write('go.mod', 'module shop\n\ngo 1.27\n')
  const says = (address) => r.write('good/a_test.go', `package a\n\nimport ("os"; "testing")\n\nfunc TestA(t *testing.T) { if os.Getenv("PF_TEST_DATABASE_URL") != "${address}" { t.Fatal("another database") } }\n`)
  // With PF_TRIALS a command that would start the shared database stops instead.
  const { NODE_TEST_CONTEXT, PF_TEST_DATABASE_URL, PF_DEV_DATABASE_URL, ...rest } = process.env
  const run = (settings) => { const { status, stdout, stderr } = spawnSync(process.execPath, ['tools/test.mjs', 'nobody'], { cwd: r.root, encoding: 'utf8', env: { ...rest, PF_TRIALS: '1', ...settings } }); return { ok: status === 0, text: stdout + stderr } }
  const [test, dev] = ['postgres://a:secret@localhost/tests', 'postgres://a:secret@localhost:5433/mine?sslmode=disable']
  for (const [settings, from, address] of [
    [{ PF_TEST_DATABASE_URL: test }, 'PF_TEST_DATABASE_URL', test],
    [{ PF_DEV_DATABASE_URL: dev }, 'PF_DEV_DATABASE_URL', 'postgres://a:secret@localhost:5433/postgres?sslmode=disable'],
    [{ PF_DEV_DATABASE_URL: 'postgres://a:secret@%2Frun%2Fpg' }, 'PF_DEV_DATABASE_URL', 'postgres://a:secret@%2Frun%2Fpg'],
    [{ PF_TEST_DATABASE_URL: test, PF_DEV_DATABASE_URL: dev }, 'PF_TEST_DATABASE_URL', test],
  ]) {
    says(address)
    const { ok, text } = run(settings)
    assert.ok(ok && text.includes(`ฐานข้อมูลของการทดสอบ Go: ${from}\n`) && !text.includes('secret'), text)
  }
  const none = run({})
  assert.ok(!none.ok && /DB=1/.test(none.text), none.text)

  const before = { ...process.env }
  delete process.env.PF_DEV_DATABASE_URL
  process.env.PF_TEST_DATABASE_URL = test
  const { text } = await verified(r).finally(() => { delete process.env.PF_TEST_DATABASE_URL; Object.assign(process.env, before) })
  assert.match(text, /ฐานข้อมูลของการทดสอบ Go: PF_TEST_DATABASE_URL$/m)
  assert.doesNotMatch(text, /secret/)
})

// Runs the step that make check has for one test of the tools.
async function step(r, text) {
  r.write('tools/a.test.mjs', "import { describe, test } from 'node:test'\n" + text)
  const one = checks(r.root).find((c) => c.name === 'tools/a.test.mjs')
  const context = process.env.NODE_TEST_CONTEXT
  delete process.env.NODE_TEST_CONTEXT
  try { return await one.run().then(() => 'passed', (e) => e.message) } finally { if (context) process.env.NODE_TEST_CONTEXT = context }
}

test('gate/S31 a test file of the tools in which no test ran did not pass', async (t) => {
  const r = repo(t)
  const off = '{ skip: true }'
  assert.equal(await step(r, "test('a', () => {})"), 'passed')
  assert.equal(await step(r, `test('a', ${off}, () => {})\ntest('b', () => {})`), 'passed')
  assert.equal(await step(r, `test('a', async (t) => { await t.test('b', ${off}, () => {}); await t.test('c', () => {}) })`), 'passed')
  for (const text of ['', "describe('a', () => {})", `test('a', ${off}, () => {})`, `describe('a', () => { test('b', ${off}, () => {}) })`, `test('a', async (t) => { await t.test('b', async (t) => { await t.test('c', ${off}, () => {}) }); await t.test('d', ${off}, () => {}) })`, "test.todo('a', () => { throw new Error() })"]) {
    assert.match(await step(r, text), /ไม่มีการทดสอบใดได้รันใน .*a\.test\.mjs/, text)
  }
  assert.match(await step(r, "test('a', () => { throw new Error('wrong total') })"), /wrong total/)
})

test('gate/S35 a test of the tools that opens a file its step does not know about', async (t) => {
  const r = repo(t)
  r.write('api/a.yaml', 'a: 1\n')
  r.write('.gitignore', '/.verify/\n/kept/\n')
  r.write('kept/a.txt', 'one\n')
  const opens = (...how) => step(r, `import fs from 'node:fs'\nimport { readFile } from 'node:fs/promises'\ntest('a', async () => { ${how.join('; ')} })`)
  for (const how of ["fs.readFileSync('api/a.yaml')", "fs.closeSync(fs.openSync(new URL('../api/a.yaml', import.meta.url)))", "await readFile('api/a.yaml')", "fs.cpSync('api', 'kept/api', { recursive: true })"]) {
    assert.match(await opens(how), /tools\/a\.test\.mjs เปิดไฟล์ที่ขั้นของมันไม่รู้ว่าอ่าน ให้เพิ่มใน alsoRead ของ tools\/steps\.mjs: api\/a\.yaml/, how)
  }
  // Every step reads a file that nobody knows, and what Git ignores is not in the repo.
  assert.equal(await opens("fs.readFileSync('a.txt')", "fs.readFileSync('kept/a.txt')", "fs.readFileSync('tools/a.test.mjs')", "fs.existsSync('api/a.yaml')", 'fs.readFileSync(process.execPath)'), 'passed')
})

test('gate/S49 the tests of the tools run only for a change in what they read', async (t) => {
  const r = repo(t)
  for (const f of ['tools/a.test.mjs', 'tools/b.test.mjs', 'tools/a.mjs', 'tools/finish.test.mjs', 'design-system/.gitignore']) r.write(f, 'one\n')
  r.git('switch', '--quiet', 'main')
  r.commit('tools')
  r.git('switch', '--quiet', '--force-create', 'work')
  const ran = []
  // The real steps, with their real lists of files, that only say that they ran.
  const own = checks(r.root).filter((c) => c.name.startsWith('tools/')).map((c) => ({ ...c, run: () => { ran.push(c.name) } }))
  const lint = { name: 'lint', reads: () => false, run: () => { ran.push('lint') } }
  const run = async (file) => {
    ran.length = 0
    r.git('checkout', '--quiet', '.')
    r.git('clean', '--quiet', '--force', '-d')
    rmSync(join(r.root, '.verify'), { recursive: true, force: true })
    r.write(file, 'two\n')
    const { ok, receipt } = await verified(r, {}, {}, { checks: () => [lint, ...own] })
    assert.ok(ok, file)
    return { ran: [...ran], left: receipt.gates.find((g) => g.name === 'การทดสอบของเครื่องมือที่ไม่ได้รัน')?.note ?? '' }
  }
  const [a, b, finish] = ['tools/a.test.mjs', 'tools/b.test.mjs', 'tools/finish.test.mjs']

  const shop = await run('internal/a.go')
  assert.deepEqual(shop.ran, ['lint'], 'the other steps still run')
  assert.match(shop.left, /ไม่ได้รัน 3 ไฟล์/)
  for (const name of [a, b, finish]) assert.ok(shop.left.includes(name), 'the pass names it')
  assert.deepEqual((await run('docs/a.md')).ran, ['lint'])

  const one = await run(a)
  assert.deepEqual([one.ran, one.left.includes(a), one.left.includes(b)], [['lint', a], false, true], 'its own file')
  assert.deepEqual((await run('design-system/.gitignore')).ran, ['lint', finish], 'a file outside tools/ that it reads')
  // A tool that they share, the runner of the steps, and a file that nobody knows.
  for (const file of ['tools/a.mjs', 'tools/steps.mjs', 'compose.yaml', '.gitleaks.toml']) assert.deepEqual(await run(file), { ran: ['lint', a, b, finish], left: '' }, file)
})

test('gate/S49 a removed file counts as a change', async (t) => {
  const r = repo(t)
  r.write('tools/a.test.mjs', '')
  r.write('tools/a.mjs', '')
  r.git('switch', '--quiet', 'main')
  r.commit('tools')
  r.git('switch', '--quiet', '--force-create', 'work')
  r.remove('tools/a.mjs')
  let ran = false
  const own = checks(r.root).filter((c) => c.name === 'tools/a.test.mjs').map((c) => ({ ...c, run: () => { ran = true } }))
  assert.ok((await verified(r, {}, {}, { checks: () => own })).ok)
  assert.ok(ran)
})
