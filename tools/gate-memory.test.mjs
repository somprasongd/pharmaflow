// Tests of when an earlier result must not be used. See test/scenarios/gate.md.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { always, copyTools, isGo, repo, shop, verified } from './gate-repo.mjs'
import { root } from './run.mjs'
import { checks, everyStepReads, memory, reads } from './steps.mjs'
import { pass } from './verify.mjs'
import { realVitest, sameForAll, vitestRun, webTests } from './web-tests.mjs'

const quiet = () => {}

// Vitest writes in colour on GitHub and for a person, but not when an AI runs it. See gate/S28.
process.env.FORCE_COLOR = '1'

test('gate/S14 a result is not used when something the step reads changed', async (t) => {
  const r = shop(t)
  await verified(r)
  r.write('internal/a.go', 'package a\n\nconst A = 1\n')
  assert.deepEqual((await verified(r)).calls, [...always, 'generate', 'scenarios', 'lint', 'all web tests: sale.test.tsx stock.test.tsx', 'vulnerabilities', 'goTests', 'build'])
  for (const file of ['compose.yaml', 'something/new.txt', 'tools/steps.mjs']) {
    r.write(file, 'changed\n')
    assert.deepEqual((await verified(r)).calls, [...always, 'generate', 'scenarios', 'lint', 'all web tests: sale.test.tsx stock.test.tsx', 'vulnerabilities', 'goTests', 'build'], file)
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
  for (const f of ['compose.yaml', 'Makefile', '.gitattributes', 'new/thing.txt', 'tools/run.mjs', 'tools/pinned.mjs', 'tools/verify.mjs', 'tools/started.mjs', 'tools/web-tests.mjs', 'tools/impact.mjs']) assert.ok(everyStepReads(f), f)
  for (const f of ['docs/a.md', 'README.md', 'spikes/x/a.go', 'internal/a.go', 'web/src/a.ts', 'tools/guard.mjs', 'DESIGN.md']) assert.ok(!everyStepReads(f), f)
  for (const f of ['go.sum', 'db/migrations/1.sql', 'internal/modules/a/internal/adb/queries.sql', 'web/embed.go', 'test/cases/price.json', 'api/openapi.yaml', 'design-system/tokens.mjs']) assert.ok(reads.go(f), f)
  for (const f of ['api/openapi.yaml', 'sqlc.yaml', 'web/src/api/ops.ts', 'tools/gen.mjs', 'THIRD-PARTY-NOTICES.md', 'package-lock.json']) assert.ok(reads.generated(f), f)
  const r = repo(t)
  for (const f of ['tools/a.test.mjs', 'tools/b.test.mjs', 'tools/a.mjs']) r.write(f, '')
  const [a] = checks(r.root).filter((c) => c.name === 'tools/a.test.mjs')
  assert.deepEqual(['tools/a.test.mjs', 'tools/a.mjs', '.gitleaks.toml', 'tools/b.test.mjs'].map(a.reads), [true, true, true, false])

  const lint = checks(root).find((c) => c.name === 'tools/gate-lint.test.mjs')
  assert.deepEqual(['.golangci.yml', 'go.mod', 'tools/testdata/sql/sql.go', 'internal/platform/jobs/testdata/river/river.go', 'internal/a.go'].map(lint.reads), [true, true, true, true, false])

  const stop = checks(root).find((c) => c.name === 'tools/shortcuts.test.mjs')
  assert.deepEqual(['.claude/settings.json', 'tools/shortcuts.mjs', '.claude/skills/x/SKILL.md'].map(stop.reads), [true, true, false])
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

const checksA = "import { expect, test } from 'vitest'\nimport { a } from './a'\ntest('a', () => { expect(a).toBe(1) })\n"

// Runs make verify with the web tests as they are, and other gates that do nothing. The files are on main.
function vitestRepo(t, files) {
  const r = repo(t)
  symlinkSync(join(root, 'node_modules'), join(r.root, 'node_modules'), 'junction')
  r.write('.gitignore', '/.verify/\nnode_modules\n')
  for (const [f, text] of Object.entries(files)) r.write(f, text)
  r.commit('files')
  r.git('branch', '--force', 'main')
  const web = async (at = r.root) => {
    const { receipt, text } = await verified({ root: at }, {}, {}, { webTests })
    return { ok: Boolean(receipt), text: text.slice(text.indexOf('การทดสอบเว็บ')) }
  }
  return { ...r, web }
}

test('gate/S24 a web test that did not run does not count as passed', async (t) => {
  const r = vitestRepo(t, { 'web/src/a.test.ts': checksA, 'web/src/a.ts': 'export const a = 1\n', 'web/src/c.test.ts': checksA.replace('./a', './c'), 'web/src/c.ts': 'export const a = 1\n' })
  const link = `${r.root}-link`
  symlinkSync(r.root, link, 'junction')
  t.after(() => rmSync(link))
  for (const at of [r.root, link]) {
    r.write('web/src/a.ts', 'export const a = 2\n')
    const failed = await r.web(at)
    assert.equal(failed.ok, false)
    assert.match(failed.text, /FAIL +src\/a\.test\.ts/, at)
    r.write('web/src/a.ts', `export const a = 1\n// good again in ${at}\n`)
    const good = await r.web(at)
    assert.ok(good.ok && /รัน 2 ไฟล์/.test(good.text), good.text)
  }

  const missing = /Vitest ไม่ได้รัน web\/src\/a\.test\.ts$/m
  r.write('web/vitest.config.mjs', "export default { test: { exclude: ['**/a.test.ts'] } }\n")
  const left = await r.web()
  assert.ok(!left.ok && missing.test(left.text), left.text)
  r.write('web/src/c.ts', 'export const a = 2\n')
  const both = await r.web()
  assert.ok(!both.ok && /FAIL +src\/c\.test\.ts/.test(both.text) && missing.test(both.text), both.text)

  r.remove('web/src/a.test.ts', 'web/src/c.test.ts')
  const none = await r.web()
  assert.ok(none.ok && /รัน 0 ไฟล์/.test(none.text), 'the repo has no web test')
})

test('gate/S25 every web test runs again after a change in a file that a web test may read, and no other', async (t) => {
  const r = shop(t)
  r.write('web/src/features/sale/sale.test.tsx', "import './sale'\nread('../../../../docs/named.md', 'internal/named.go')\n")
  r.commit('files')
  r.git('branch', '--force', 'main')
  const ran = async (file) => {
    r.write(file, 'changed\n')
    const web = async () => (await verified(r)).calls.filter((c) => c.includes('web tests')).map((c) => c.split(': ')[1])
    assert.deepEqual(await web(), ['sale.test.tsx stock.test.tsx'], file)
    assert.deepEqual(await web(), [], `${file}, with nothing changed since`)
  }
  // These come first, so the change is only them.
  for (const file of ['docs/a.md', 'spikes/a/a.txt', 'internal/a.go', 'db/migrations/00001_a.sql', 'go.mod']) {
    r.write(file, `${file === 'go.mod' ? 'module github.com/somprasongd/pharmaflow\n\n' : ''}// changed\n`)
    const { calls, text } = await verified(r)
    assert.ok(!calls.some((c) => c.includes('web tests')) && /ไม่ได้แก้สิ่งที่การทดสอบเหล่านี้เห็น: .*เว็บ/.test(text), `${file}: ${calls}\n${text}`)
    r.git('checkout', '--quiet', '.')
    r.git('clean', '--quiet', '-d', '--force')
  }
  for (const file of ['docs/named.md', 'internal/named.go', 'tools/web-tests.mjs', 'web/src/features/sale/sale.tsx', 'web/src/new.ts', 'web/vite.config.ts', 'api/openapi.yaml', 'something/new.txt']) await ran(file)
})

test('gate/S55 a file that a web test names only in a comment', async (t) => {
  const r = shop(t)
  const ran = async (text) => {
    r.write('web/src/features/sale/sale.test.tsx', text)
    r.git('switch', '--quiet', '--force-create', 'main')
    r.commit('test')
    r.git('switch', '--quiet', '--force-create', 'work')
    r.write('DESIGN.md', `${text}\n`)
    return (await verified(r)).calls.some((c) => c.includes('web tests'))
  }
  assert.equal(await ran("import './sale'\n  // DESIGN.md, Known Gaps\n"), false)
  for (const text of ["read('../DESIGN.md') // as it is\n", "x() // DESIGN.md\n", '// @vitest-environment ./DESIGN.md\n', '/// <reference path="DESIGN.md" />\n']) assert.equal(await ran(text), true, text)
})

test('gate/S25 Vitest does not go on with an old style sheet', async (t) => {
  const r = vitestRepo(t, {
    'web/src/part.css': '.a { color: red }\n',
    'web/src/whole.css': "@import './part.css';\n",
    'web/src/whole.test.ts': "import { expect, test } from 'vitest'\nimport css from './whole.css?inline'\ntest('a', () => { expect(css).toContain('color'); expect(css).not.toContain('bad') })\n",
    'web/vitest.config.mjs': 'export default { test: { css: true } }\n',
  })
  r.write('docs/a.md', 'a\n')
  const good = await r.web()
  assert.ok(good.ok, good.text)
  r.write('web/src/part.css', '.bad { color: red }\n')
  assert.match((await r.web()).text, /FAIL +src\/whole\.test\.ts/)
})

test('gate/S28 the web tests give the same result and text, whoever runs them', async (t) => {
  const before = { ...process.env }
  const as = (env) => {
    for (const name of ['CI', 'UPDATE_SNAPSHOT', 'GITHUB_ACTIONS', 'AI_AGENT', 'CLAUDECODE', 'CLAUDE_CODE']) delete process.env[name]
    Object.assign(process.env, env)
  }
  t.after(() => as(before))
  const head = "import { expect, test } from 'vitest'\n"
  const bad = {
    'a test that fails': [`${head}test('a', () => { expect(1).toBe(2) })\n`, /FAIL +src\/a\.test\.ts/],
    'test.only, which hides a test that fails': [`${head}test.only('a', () => {})\ntest('b', () => { expect(1).toBe(2) })\n`, /Unexpected \.only modifier/],
    'a snapshot that is missing': [`${head}test('a', () => { expect(1).toMatchSnapshot() })\n`, /Snapshot .* mismatched/],
  }
  const r = vitestRepo(t, { 'web/src/a.test.ts': `${head}test('a', () => {})\n` })
  for (const [who, env] of Object.entries({ person: {}, 'one who saves snapshots': { UPDATE_SNAPSHOT: 'all' }, AI: { AI_AGENT: 'some-agent' }, GitHub: { CI: 'true', GITHUB_ACTIONS: 'true' } })) {
    as(env)
    for (const [what, [text, expected]] of Object.entries(bad)) {
      r.write('web/src/a.test.ts', text)
      const got = await r.web()
      assert.ok(!got.ok, `${who}: ${what}`)
      assert.match(got.text, expected, `${who}: ${what}: ${got.text}`)
      assert.ok(!got.text.includes('\x1b'), `${who}: ${JSON.stringify(got.text)}`)
      assert.ok(!/NO_COLOR|FORCE_COLOR/.test(got.text), `a warning about colours: ${got.text}`)
    }
  }
})

test('gate/S25 make test and npm test keep no web code on disk either', (t) => {
  const r = vitestRepo(t, { 'a.go': 'package a\n', 'web/src/a.test.ts': checksA, 'web/src/a.ts': 'export const a = 1\n' })
  copyTools(r.root)
  const kept = join(r.root, 'kept')
  mkdirSync(kept)
  // The database is never asked for.
  const env = { ...process.env, ...sameForAll, PF_DEV_DATABASE_URL: 'postgres://nowhere', VITEST_FS_MODULE_CACHE_PATH: kept }
  delete env.NODE_TEST_CONTEXT
  assert.match(spawnSync(process.execPath, ['tools/test.mjs'], { cwd: r.root, encoding: 'utf8', env }).stdout, /Test Files +1 passed/)
  assert.deepEqual(readdirSync(kept), [])
  const { scripts } = JSON.parse(readFileSync(join(root, 'web/package.json'), 'utf8'))
  assert.deepEqual(scripts.test.split(' '), ['vitest', ...vitestRun().slice(1)])
})

// A repository with the tools, and a way to run a program there as this machine or as GitHub does.
function zones(t, files) {
  const r = vitestRepo(t, files)
  copyTools(r.root)
  const { NODE_TEST_CONTEXT, GITHUB_ACTIONS, ...rest } = process.env
  const run = (github, file, ...args) => {
    const env = { ...rest, ...sameForAll, TZ: 'Asia/Tokyo', PF_DEV_DATABASE_URL: 'postgres://nowhere', ...(github && { GITHUB_ACTIONS: 'true' }) }
    const { status, stdout, stderr } = spawnSync(file, args, { cwd: r.root, encoding: 'utf8', env })
    return { ok: status === 0, text: stdout + stderr }
  }
  const script = (github, text) => run(github, process.execPath, '--input-type=module', '-e', text)
  // syscall: Go notices when a test reads a setting through os, but not when the clock does.
  const go = (file, zone) => r.write(file, `package a\n\nimport ("syscall"; "testing")\n\nfunc TestA(t *testing.T) { if tz, _ := syscall.Getenv("TZ"); tz != "${zone}" { t.Fatal("ran in " + tz) } }\n`)
  return { ...r, run, script, go }
}

test('gate/S60 the tests run in UTC here and in Thai time on GitHub, whatever the caller has', (t) => {
  const r = zones(t, {})
  for (const [github, zone, hour] of [[false, 'UTC', 0], [true, 'Asia/Bangkok', 7]]) {
    r.write('web/src/a.test.ts', `import { expect, test } from 'vitest'\ntest('a', () => { expect([process.env.TZ, new Date(0).getHours()]).toEqual(['${zone}', ${hour}]) })\n`)
    r.write('tools/a.test.mjs', `import assert from 'node:assert/strict'\nimport { test } from 'node:test'\ntest('a', () => assert.equal(process.env.TZ, '${zone}'))\n`)
    for (const file of ['a_test.go', 'tools/b_test.go']) r.go(file, zone)
    const all = r.run(github, process.execPath, 'tools/test.mjs')
    assert.ok(all.ok && /Test Files +1 passed/.test(all.text) && all.text.includes(`เขตเวลาของการทดสอบ: ${zone}\n`), all.text)
    const steps = r.script(github, `import { checks } from './tools/steps.mjs'
      import { realVitest } from './tools/web-tests.mjs'
      for (const name of ['tools/a.test.mjs', 'ขอบเขตส่วนงาน']) await checks(process.cwd()).find((c) => c.name === name).run()
      const { failure } = await realVitest(process.cwd(), ['web/src/a.test.ts'])
      if (failure) throw failure`)
    assert.ok(steps.ok, steps.text)
    const dev = r.script(github, "import { together } from './tools/run.mjs'; await together([[process.execPath, ['-p', 'process.env.TZ']]])")
    assert.equal(dev.text, 'Asia/Tokyo\n', 'what make dev starts')
  }
})

test('gate/S61 a result of another time zone is not used', (t) => {
  const r = zones(t, { 'web/src/a.test.ts': "import { test } from 'vitest'\ntest('a', () => {})\n" })
  const all = (github) => r.run(github, process.execPath, 'tools/test.mjs')
  // As make test ran them before it set a time zone.
  const before = () => r.run(false, 'go', 'test', '-json', './...')
  r.go('a_test.go', 'Asia/Tokyo')
  assert.ok(before().ok)
  assert.match(before().text, /\(cached\)/)
  for (const [github, zone] of [[false, 'UTC'], [true, 'Asia/Bangkok']]) assert.match(all(github).text, new RegExp(`ran in ${zone}`))
  // Each keeps its own.
  for (const [github, zone, other] of [[false, 'UTC', 'Asia/Bangkok'], [true, 'Asia/Bangkok', 'UTC']]) {
    r.go('a_test.go', zone)
    assert.ok(all(github).ok)
    assert.match(all(github).text, /\(cached\)/)
    const again = all(!github)
    assert.ok(!again.ok && again.text.includes(`ran in ${other}`), again.text)
  }
  const key = (github) => r.script(github, "import { memory } from './tools/steps.mjs'; console.log(memory(process.cwd(), 'HEAD', '2026-01-01').key('a', () => false))").text
  assert.match(key(false), /^[0-9a-f]{40}\n$/)
  assert.equal(key(false), key(false))
  assert.notEqual(key(false), key(true), 'make verify')
})

// make verify in such a repository, with the real round in Thai time and no other real step.
const verifies = `import { does } from './tools/gate-repo.mjs'
  import { inThaiTime } from './tools/thai-time.mjs'
  import { verify } from './tools/verify.mjs'
  const { ok, receipt } = await verify(process.cwd(), { main: 'main', does: { ...does().does, inThaiTime } })
  console.log(ok && receipt ? 'has a pass' : 'has no pass')`
const inZone = (zone) => ({
  go: (name) => `func ${name}(t *testing.T) { if tz, _ := syscall.Getenv("TZ"); tz != "${zone}" { t.Fatal("ran in " + tz) } }\n`,
  web: `import { expect, test } from 'vitest'\ntest('a', () => { expect(new Date(0).getHours()).toBe(${zone === 'UTC' ? 0 : 7}) })\n`,
  tool: `import assert from 'node:assert/strict'\nimport { test } from 'node:test'\ntest('a', () => assert.equal(process.env.TZ, '${zone}'))\n`,
})
const goHead = 'package a\n\nimport ("syscall"; "testing")\n\n'
const goRound = 'การทดสอบ Go ที่เพิ่มหรือแก้ ในเวลาไทย'
const onWindows = process.platform === 'win32' && 'Go does not read TZ there'

test('gate/S62 the tests that a change adds or changes run in Thai time too, and no other', (t) => {
  const r = zones(t, {})
  const [thai, utc] = [inZone('Asia/Bangkok'), inZone('UTC')]
  const other = process.platform === 'linux' ? 'windows' : 'linux'
  r.write('internal/a/old_test.go', goHead + utc.go('TestOld'))
  r.write('web/src/old.test.ts', utc.web)
  r.write('tools/old.test.mjs', utc.tool)
  r.git('switch', '--quiet', '--force-create', 'main')
  r.commit('tests that pass only in UTC')
  r.git('switch', '--quiet', '--force-create', 'work')
  r.write('internal/a/a.go', 'package a\n')
  const none = r.script(false, verifies)
  assert.ok(/has a pass/.test(none.text) && !/ในเวลาไทย/.test(none.text), none.text)

  r.write('internal/a/new_test.go', `${goHead}func TestMain(m *testing.M) { m.Run() }\n${thai.go('TestNew')}${thai.go('TestNewer')}`)
  r.write('internal/a/help_test.go', 'package a\n\nfunc help() {}\n')
  r.write(`internal/b/b_${other}_test.go`, goHead + utc.go('TestB'))
  r.write('web/src/new.test.ts', thai.web)
  r.write('tools/new.test.mjs', thai.tool)
  const { text } = r.script(false, verifies)
  assert.match(text, /has a pass/, text)
  if (!onWindows) {
    assert.ok(text.includes('รัน 2 ข้อใน internal/a/new_test.go\n'), text)
    assert.ok(text.includes(`ไม่มีการทดสอบให้เครื่องนี้รันใน internal/a/help_test.go, internal/b/b_${other}_test.go\n`), text)
  }
  assert.match(text, /^ผ่าน +การทดสอบเว็บที่เพิ่มหรือแก้ ในเวลาไทย .*\n +รัน web\/src\/new\.test\.ts$/m)
  assert.match(text, /^ผ่าน +tools\/new\.test\.mjs ในเวลาไทย /m)
  assert.doesNotMatch(text, /old/)
  const github = r.script(true, verifies)
  assert.ok(/has a pass/.test(github.text) && !/ในเวลาไทย/.test(github.text), github.text)
})

test('gate/S63 gate/S68 a new test that passes only in UTC gives no pass, and the next run goes on from there', (t) => {
  const r = zones(t, {})
  const [thai, utc] = [inZone('Asia/Bangkok'), inZone('UTC')]
  const files = { 'tools/a.test.mjs': 'tool', 'web/src/a.test.ts': 'web', ...(!onWindows && { 'internal/a/a_test.go': 'go' }) }
  const write = (file, zone) => r.write(file, files[file] === 'go' ? goHead + zone.go('TestA') : zone[files[file]])
  const step = { tool: 'tools/a.test.mjs ในเวลาไทย', web: 'การทดสอบเว็บที่เพิ่มหรือแก้ ในเวลาไทย', go: goRound }
  for (const file of Object.keys(files)) write(file, thai)
  for (const [file, kind] of Object.entries(files)) {
    write(file, utc)
    const bad = r.script(false, verifies)
    assert.ok(bad.text.includes('has no pass') && bad.text.split('ผ่านใน UTC แต่ไม่ผ่านในเวลาไทย (TZ=Asia/Bangkok)').length === 2, bad.text)
    assert.match(bad.text, new RegExp(`^ไม่ผ่าน ${step[kind].replaceAll('.', '\\.')} `, 'm'))
    const again = r.script(false, verifies)
    assert.match(again.text, new RegExp(`^ไม่ผ่าน ${step[kind].replaceAll('.', '\\.')} `, 'm'))
    // Those of the web come first, and when they fail the others do not begin (gate/S68).
    const others = Object.values(step).filter((s) => s !== step[kind] && (s !== goRound || !onWindows))
    if (kind === 'web') for (const name of others) assert.ok(!bad.text.includes(name) && !again.text.includes(name), `gate/S68 ${name}: ${again.text}`)
    for (const name of [...(kind === 'web' ? [] : others), 'การทดสอบเว็บ', 'ช่องโหว่']) assert.ok(again.text.includes(`ผ่าน    ${name} (ผลเดิม)`), `${name}: ${again.text}`)
    write(file, thai)
    assert.match(r.script(false, verifies).text, /has a pass/)
  }
})

test('gate/S26 a web test file in which every test was skipped did not pass', async (t) => {
  const r = vitestRepo(t, { 'web/src/a.ts': 'export const a = 1\n', 'web/src/b.ts': 'export const a = 1\n' })
  const skipped = /ข้ามทั้งไฟล์.*: web\/src\/a\.test\.ts$/m
  const body = '{ expect(a).toBe(2) }'
  for (const text of [`test('a', ({ skip }) => { skip(); expect(a).toBe(2) })`, `test('a', (ctx) => { ctx.skip(); expect(a).toBe(2) })`, `test.skip('a', () => ${body})`, `describe.skip('a', () => { test('a', () => ${body}) })`, "test.todo('a')", `beforeEach((ctx) => ctx.skip())\ntest('a', () => ${body})`]) {
    r.write('web/src/a.test.ts', `import { beforeEach, describe, expect, test } from 'vitest'\nimport { a } from './a'\n${text}\n`)
    const { ok, text: said } = await r.web()
    assert.ok(!ok && skipped.test(said), said)
  }
  r.write('web/src/b.test.ts', checksA.replace('./a', './b').replace('toBe(1)', 'toBe(2)'))
  const both = await r.web()
  assert.ok(!both.ok && /FAIL +src\/b\.test\.ts/.test(both.text) && skipped.test(both.text), both.text)
  r.remove('web/src/b.test.ts')
  r.write('web/src/a.test.ts', `${checksA}test.skip('b', () => {})\n`)
  const some = await r.web()
  assert.ok(some.ok, 'one test ran, and the skipped one is on the list for the owner')
})

test('gate/S31 the result of the web tests names those that were skipped', async (t) => {
  const r = vitestRepo(t, { 'web/src/a.ts': 'export const a = 1\n' })
  r.write('web/src/a.test.ts', `${checksA}test('b', (ctx) => ctx.skip())\ntest.todo('c')\nconst { fails } = test\nfails('d', () => { expect(a).toBe(2) })\n`)
  const { ok, text } = await r.web()
  assert.ok(ok && /^\s*ข้าม 3 ข้อใน web\/src\/a\.test\.ts: b, c, d$/m.test(text), text)
})

test('gate/S32 tests outside web run like those in it', async (t) => {
  const r = vitestRepo(t, { 'web/src/a.test.ts': checksA, 'web/src/a.ts': 'export const a = 1\n', 'tools/b.test.mjs': "throw new Error('not for Vitest')\n", 'spikes/c.test.ts': "throw new Error('not checked')\n" })
  cpSync(join(root, 'web/vite.config.ts'), join(r.root, 'web/vite.config.ts'))
  copyTools(r.root)
  r.write('a.go', 'package a\n')
  const env = { ...process.env, ...sameForAll, PF_DEV_DATABASE_URL: 'postgres://nowhere' }
  delete env.NODE_TEST_CONTEXT
  const { scripts } = JSON.parse(readFileSync(join(root, 'web/package.json'), 'utf8'))
  // make verify, make test and npm test.
  const all = async () => [
    (await r.web()),
    ...[[['tools/test.mjs'], r.root], [[join(root, 'node_modules/vitest/vitest.mjs'), ...scripts.test.split(' ').slice(1)], join(r.root, 'web')]].map(([args, cwd]) => {
      const { status, stdout, stderr } = spawnSync(process.execPath, args, { cwd, encoding: 'utf8', env })
      return { ok: status === 0, text: stdout + stderr }
    }),
  ]
  for (const [file, text] of Object.entries({ 'packages/rules/src/price.test.ts': checksA, 'design-system/tokens.test.mjs': checksA })) {
    r.write(file, text)
    r.write(file.replace(/[^/]+$/, 'a.ts'), 'export const a = 1\n')
  }
  for (const { ok, text } of await all()) assert.ok(ok && /รัน 3 ไฟล์|Test Files +3 passed/.test(text), text)
  r.write('packages/rules/src/a.ts', 'export const a = 2\n')
  for (const { ok, text } of await all()) assert.ok(!ok && /FAIL .*packages\/rules\/src\/price\.test\.ts/.test(text), text)
})

test('gate/S33 only a test that passes on the same code may be unsteady', async (t) => {
  const r = shop(t)
  const failing = { 'web/src/features/sale/sale.test.tsx': true }
  assert.equal((await verified(r, failing)).ok, false)
  r.write('docs/a.md', 'a\n')
  const after = await verified(r)
  assert.ok(after.ok && !after.text.includes('อาจไม่นิ่ง'), after.text)
  r.write('docs/a.md', 'b\n')
  assert.equal((await verified(r, failing)).ok, false)
  const same = await verified(r)
  assert.ok(same.ok && /sale\.test\.tsx: .*อาจไม่นิ่ง/.test(same.text), same.text)
  assert.ok(!/stock\.test\.tsx: /.test(same.text), same.text)
})

test('gate/S24 a file that Vitest ran twice passed only when it did both times', async (t) => {
  const r = vitestRepo(t, { 'web/src/a.test.ts': "import { expect, test } from 'vitest'\ntest('a', () => { expect(import.meta.env.MODE).toBe('good') })\n" })
  for (const modes of [['good', 'bad'], ['bad', 'good'], ['good', 'fine']]) {
    r.write('web/vitest.config.mjs', `export default { test: { projects: ${JSON.stringify(modes.map((mode) => ({ test: { name: mode, env: { MODE: mode } } })))} } }\n`)
    const { results } = await realVitest(r.root, ['web/src/a.test.ts'])
    assert.deepEqual([...results], [['web/src/a.test.ts', false]], modes.join())
  }
})

test('gate/S14 the tests of the web gate run again after an update of Vitest or a change of npm test', () => {
  const { reads } = checks(root).find((c) => c.name === 'tools/gate-memory.test.mjs')
  assert.ok(reads('package-lock.json') && reads('web/package.json'))
})
