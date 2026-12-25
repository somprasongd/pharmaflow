// Tests of make prove. See test/scenarios/chores.md.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { constants, cpSync, existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { repo } from './gate-repo.mjs'
import { prove, readBreaks, table, without } from './prove.mjs'
import { root } from './run.mjs'
import { checks } from './steps.mjs'
import { recordsOf } from './trial.mjs'

for (const name of ['PF_TRIALS', 'DOCKER_CONTEXT']) delete process.env[name]
// As in trial.test.mjs: nothing here may reach the real Docker.
process.env.DOCKER_HOST = 'unix:///nowhere/docker.sock'

/** Vitest, TypeScript and what they need, as npm would find them. A trial copies all of it every time. */
const { packages } = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'))
const needed = new Set()
for (const next of [['', 'vitest'], ['', 'typescript']]) needs(...next)
function needs(from, name) {
  const at = `${from && `${from}/`}node_modules/${name}`
  if (!packages[at]) return from && needs(from.split('/node_modules/').slice(0, -1).join('/node_modules/'), name)
  if (needed.has(at) || !existsSync(join(root, at))) return
  needed.add(at)
  for (const d of ['dependencies', 'optionalDependencies', 'peerDependencies']) for (const n of Object.keys(packages[at][d] ?? {})) if (!packages[at].peerDependenciesMeta?.[n]?.optional) needs(at, n)
}

/** A small program in Go, in the tools and in the web app, each with two tests under two numbers. */
function program(t, libraries = false) {
  const r = repo(t)
  if (libraries) for (const f of needed) cpSync(join(root, f), join(r.root, f), { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE })
  r.write('.gitignore', '/.verify/\nnode_modules\n')
  r.write('go.mod', 'module github.com/somprasongd/pharmaflow\n\ngo 1.27\n')
  r.write('internal/a/a.go', 'package a\n\nfunc One() int { return 1 }\n\nfunc Two() int { return 2 }\n\nfunc Three() int { return 3 }\n')
  r.write('internal/a/a_test.go', `package a

import "testing"

func TestA(t *testing.T) {
	t.Run("sale/S1 one", func(t *testing.T) {
		if One() != 1 {
			t.Error("not one")
		}
	})
	t.Run("sale/S10 two", func(t *testing.T) {
		if Two() != 2 {
			t.Fatal("not two")
		}
	})
}
`)
  const js = 'export const one = () => 1\nexport const two = () => 2\nexport const three = () => 3\n'
  r.write('tools/b.mjs', js)
  r.write('tools/b.test.mjs', "import assert from 'node:assert/strict'\nimport { test } from 'node:test'\nimport { one, two } from './b.mjs'\ntest('sale/S2 one', () => assert.equal(one(), 1))\ntest('sale/S20 two', () => assert.equal(two(), 2))\n")
  r.write('web/tsconfig.json', readFileSync(join(root, 'web/tsconfig.json'), 'utf8').replace('"vite/client"', ''))
  r.write('web/src/c.ts', js)
  r.write('web/src/c.test.ts', "import { describe, expect, test } from 'vitest'\nimport { one, two } from './c'\ndescribe('sale/S3', () => { test('one', () => { expect(one()).toBe(1) }) })\ntest('sale/S30 two', () => { expect(two()).toBe(2) })\n")
  return r
}
const go = (scenario, old, now, more) => ({ scenario, file: 'internal/a/a.go', old, new: now, ...more })
const js = (scenario, old, now, more) => ({ scenario, file: 'tools/b.mjs', old, new: now, ...more })
const web = (scenario, old, now, more) => ({ scenario, file: 'web/src/c.ts', old, new: now, ...more })
const quiet = { log: () => {} }
const proved = async (r, list, options) => (await prove(r.root, JSON.stringify(list), { ...quiet, ...options })).map((b) => b.result)

test('chores/S7 a list that cannot be used stops before anything runs', async (t) => {
  const r = program(t)
  const bad = [
    [js('sale/S2', 'three', ''), null],
    [js('sale/S2', 'one', 'two', { file: 'tools/none.mjs' }), /ไม่มีไฟล์ tools\/none\.mjs/],
    [js('sale/S2', 'one', 'two', { file: '../a.txt' }), /ไม่มีไฟล์/],
    [js('sale/S2', 'four', 'two'), /พบ 0 ครั้ง/],
    [js('sale/S2', 'export', 'two'), /พบ 3 ครั้ง/],
    [js('sale/S2', '', 'two'), /พบ 0 ครั้ง/],
    [js('sale/S2', 'three', 'three'), /เหมือนเดิม/],
    [js('sale/S4', 'three', 'x'), /ไม่มีการทดสอบที่อ้างเลขนี้/],
    [js('S2', 'three', 'x'), /scenario ต้องเป็นเลข/],
    [js('sale/S2', 'three', 'x', { test: '--exec=x' }), /test ต้องเป็น/],
    [js('sale/S2', 'three', undefined), /ต้องเป็นข้อความ/],
    [js('sale/S2', 'one(), 1', 'one(), 2', { file: 'tools/b.test.mjs' }), /ไม่ใช่การทดสอบ/],
    [go('sale/S1', 'One() != 1', 'One() != 2', { file: 'internal/a/a_test.go' }), /ไม่ใช่การทดสอบ/],
    [web('sale/S3', 'toBe(1)', 'toBe(2)', { file: 'web/src/c.test.ts' }), /ไม่ใช่การทดสอบ/],
  ]
  for (const [b, why] of bad) {
    if (why) assert.throws(() => readBreaks(r.root, JSON.stringify([b])), why)
    else assert.equal(readBreaks(r.root, JSON.stringify([b])).length, 1)
  }
  const said = []
  await assert.rejects(prove(r.root, JSON.stringify([bad[1][0], bad[3][0]]), { log: (l) => said.push(l) }), /ข้อ 1[\s\S]*ข้อ 2/)
  assert.deepEqual([said, existsSync(recordsOf(r.root))], [[], false])
  for (const text of ['', '{}', '[]']) assert.throws(() => readBreaks(r.root, text))
})

test('chores/S7 the tests are found by the number and by the file', (t) => {
  const r = program(t)
  r.write('tools/other.test.mjs', "test('sale/S1 seen from outside', () => {})\n")
  const targets = (b) => readBreaks(r.root, JSON.stringify([b]))[0].targets.sort()
  assert.deepEqual(targets(go('sale/S1', 'return 1', 'return 2')), ['./internal/a', 'tools/other.test.mjs'])
  assert.deepEqual(targets(go('sale/S2', 'return 1', 'return 2')), ['./internal/a', 'tools/b.test.mjs'])
  assert.deepEqual(targets(web('sale/S3', '=> 1', '=> 2')), ['web/src/c.test.ts'])
  assert.deepEqual(targets(js('sale/S1', '=> 1', '=> 2', { test: 'tools/b.test.mjs' })), ['tools/b.test.mjs'])
})

test('chores/S8 tests that do not pass before anything is broken prove nothing', async (t) => {
  const r = program(t)
  r.write('tools/b.mjs', 'export const one = () => 5\nexport const two = () => 2\n')
  await assert.rejects(proved(r, [js('sale/S20', '=> 2', '=> 3')]), /ไม่ผ่านอยู่แล้ว[\s\S]*tools\/b\.test\.mjs: sale\/S2 one/)
  r.write('tools/b.mjs', 'export const one = () => 1\nexport const two = () => 2\n')
  r.write('tools/b.test.mjs', "import { test } from 'node:test'\ntest('sale/S2 one', { skip: true }, () => {})\ntest('sale/S20 two', () => {})\n")
  await assert.rejects(proved(r, [js('sale/S2', '=> 1', '=> 3')]), /ถูกข้ามทั้งหมด: sale\/S2/)
  r.write('internal/a/a_test.go', 'package a\n\nimport "testing"\n\nfunc TestA(t *testing.T) { t.Run("sale/S1", func(t *testing.T) { t.Skip() }) }\n')
  await assert.rejects(proved(r, [go('sale/S1', 'return 1', 'return 3')]), /ถูกข้ามทั้งหมด: sale\/S1/)
  // The number is only in the message, so it is not in the name of what was skipped.
  r.write('internal/a/a_test.go', 'package a\n\nimport "testing"\n\nfunc TestOther(t *testing.T) {}\n\nfunc TestA(t *testing.T) {\n\tt.Run("one", func(t *testing.T) {\n\t\tt.Skip()\n\t\tt.Error("sale/S5 not one")\n\t})\n}\n')
  await assert.rejects(proved(r, [go('sale/S5', 'return 1', 'return 3')]), /ถูกข้ามทั้งหมด: sale\/S5/)
  assert.deepEqual(readdirSync(recordsOf(r.root)), [])
})

test('chores/S8 web code whose types are wrong already proves nothing', async (t) => {
  const r = program(t, true)
  r.write('web/src/d.ts', "export const d: number = 'x'\n")
  await assert.rejects(proved(r, [web('sale/S3', '=> 1', '=> 3')]), /ไม่ผ่านอยู่แล้ว[\s\S]*src\/d\.ts/)
})

test('chores/S9 caught, caught by another number, and missed, in every kind of test', async (t) => {
  const list = [[go, 'return 1', 'return 2', 'return 3', 'sale/S1'], [js, '=> 1', '=> 2', '=> 3', 'sale/S2'], [web, '=> 1', '=> 2', '=> 3', 'sale/S3']]
    .flatMap(([of, one, two, three, id]) => [of(id, one, one.replace('1', '7')), of(id, two, two.replace('2', '7')), of(id, three, three.replace('3', '7'))])
  // Only the web app needs the libraries, and every copy takes time.
  const [plain, app] = [list.filter((b) => b.scenario !== 'sale/S3'), list.filter((b) => b.scenario === 'sale/S3')]
  const breaks = [...await prove(program(t).root, JSON.stringify(plain), quiet), ...await prove(program(t, true).root, JSON.stringify(app), quiet)]
  assert.deepEqual(breaks.map((b) => `${b.scenario} ${b.result}`), ['sale/S1', 'sale/S2', 'sale/S3'].flatMap((id) => ['caught', 'other', 'missed'].map((x) => `${id} ${x}`)))
  assert.deepEqual(breaks[0].by, ['TestA/sale/S1_one'])
  const [, , ...rows] = table(breaks).split('\n')
  assert.equal(rows[0], '| sale/S1 | internal/a/a.go:3 | `return 1` → `return 7` | จับได้ | `TestA/sale/S1_one` |')
  assert.match(rows[1], /จับได้แต่ผิดข้อ \| `TestA\/sale\/S10_two`, `TestA` \|$/)
  assert.match(rows[2], /\| หลุด \| - \|$/)
})

test('chores/S9 a number in the message of a Go test counts', async (t) => {
  const r = program(t)
  r.write('internal/a/more_test.go', 'package a\n\nimport "testing"\n\nfunc TestThree(t *testing.T) {\n\tif Three() != 3 {\n\t\tt.Fatal("sale/S5 not three")\n\t}\n}\n')
  assert.deepEqual(await proved(r, [go('sale/S5', 'return 3', 'return 4'), go('sale/S5', 'return 1', 'return 4')]), ['caught', 'other'])
  // What a test only tells is not what it found.
  r.write('internal/a/more_test.go', 'package a\n\nimport "testing"\n\nfunc TestThree(t *testing.T) {\n\tt.Log("sale/S5 here")\n\tif Three() != 3 {\n\t\tt.Fatal("not three")\n\t}\n}\n')
  assert.deepEqual(await proved(r, [go('sale/S5', 'return 3', 'return 4')]), ['other'])
})

test('chores/S9 an error of the program itself is a catch', async (t) => {
  const r = program(t)
  r.write('tools/b.mjs', "export const one = () => '1'\nexport const two = () => 2\n")
  r.write('tools/b.test.mjs', "import assert from 'node:assert/strict'\nimport { test } from 'node:test'\nimport { one } from './b.mjs'\ntest('sale/S2 one', () => assert.equal(JSON.parse(one()), 1))\n")
  assert.deepEqual(await proved(r, [js('sale/S2', "'1'", "'{'")]), ['caught'])
})

test('chores/S9 the table says what was added, removed and changed', () => {
  const row = (old, now) => table([{ scenario: 'sale/S1', file: 'a.go', line: 1, old, new: now, result: 'missed', by: [] }]).split('\n')[2].split(' | ')[2]
  assert.equal(row('a()\nc()', 'a()\nb()\nc()'), 'เพิ่ม `b()`')
  assert.equal(row('a()', 'a()\nb()'), 'เพิ่ม `b()`')
  assert.equal(row('a()\nb()\nc()', 'a()\nc()'), 'ลบ `b()`')
  assert.equal(row('a()\nb()', 'a()\nd()'), '`b()` → `d()`')
})

/** make prove as a command, in a copy of the tools. */
function command(r) {
  cpSync(join(root, 'tools'), join(r.root, 'tools'), { recursive: true, filter: (f) => !/\.\w+$/.test(f) || (f.endsWith('.mjs') && !f.endsWith('.test.mjs')) })
  return (...list) => {
    r.write('.verify/breaks.json', JSON.stringify(list))
    // As the Makefile hands it over when nobody gave a file.
    return spawnSync(process.execPath, ['tools/prove.mjs'], { cwd: r.root, encoding: 'utf8', env: { ...process.env, FILE: '' } })
  }
}

test('chores/S9 the command fails unless every break is caught by its own number', (t) => {
  const r = program(t)
  const ran = command(r)
  const good = js('sale/S2', '=> 1', '=> 3', { note: 'บอกผิด | หนึ่ง' })
  const all = ran(good)
  assert.equal(all.status, 0, all.stderr)
  assert.match(all.stdout, /^\| scenario .*\n\|---.*\n\| sale\/S2 \| tools\/b\.mjs:1 \| บอกผิด \\\| หนึ่ง \| จับได้ \| `sale\/S2 one` \|\n\nจับได้ 1 จาก 1 ข้อ$/m)
  for (const [bad, said] of [[js('sale/S2', '=> 2', '=> 3'), 'ผิดข้อ'], [js('sale/S2', '=> 3', '=> 4'), 'หลุด'], [js('sale/S2', '=> 3', '=> ('), 'ไม่นับ']]) {
    const { status, stdout } = ran(good, bad)
    assert.equal(status, 1)
    assert.ok(stdout.includes(said) && stdout.includes('จับได้ 1 จาก 2 ข้อ'), stdout)
  }
})

test('chores/S10 code that does not compile or run is not caught, whatever else fails', async (t) => {
  const r = program(t)
  // This one passes the compiler of its own package and stops that of the test.
  assert.deepEqual(await proved(r, [
    go('sale/S1', 'return 1', 'return "1"'),
    go('sale/S1', 'func One() int { return 1 }', 'func One() string { return "1" }'),
    go('sale/S1', 'package a\n', 'package a\n\nimport "os"\n\nfunc init() { os.Exit(3) }\n'),
    js('sale/S2', '() => 1', '() => {'),
    js('sale/S2', '() => 1', '() => nothing'),
    js('sale/S2', 'export const one', 'process.exit(3); export const one'),
    js('sale/S2', 'export const one', 'missing(); export const one'),
    js('sale/S2', 'export const one', 'const one'),
  ]), Array(8).fill('broken'))
  assert.deepEqual(await proved(program(t, true), [
    web('sale/S3', '() => 1', '() => {'),
    web('sale/S3', '() => 1', '() => nothing'),
    web('sale/S3', 'export const one', "import './none'; export const one"),
    web('sale/S3', 'export const one', "import { afterAll } from 'vitest'; afterAll(() => { throw new Error('late') }); export const one"),
    web('sale/S3', '() => 1', "(): number => 'x'"),
    web('sale/S3', '() => 1', '() => (1).nothing()'),
    web('sale/S3', "export const one = () => 1", 'const unused = 1; export const one = () => 5'),
  ]), [...Array(6).fill('broken'), 'caught'])
})

test('chores/S10 a test that did not run, or not to its end, did not notice anything', async (t) => {
  const r = program(t)
  // Another test fails, and then the program ends before the test with the number.
  r.write('internal/a/a_test.go', 'package a\n\nimport (\n\t"os"\n\t"testing"\n)\n\nfunc TestA(t *testing.T) {\n\tif One() != 1 {\n\t\tt.Error("no")\n\t}\n}\n\nfunc TestB(t *testing.T) {\n\tif One() != 1 {\n\t\tos.Exit(1)\n\t}\n}\n\nfunc TestC(t *testing.T) { t.Run("sale/S1", func(t *testing.T) {}) }\n')
  assert.deepEqual(await proved(r, [go('sale/S1', 'return 1', 'return 5')]), ['broken'])
  const tests = (more) => r.write('tools/b.test.mjs', `import assert from 'node:assert/strict'\nimport { test } from 'node:test'\nimport { one } from './b.mjs'\n${more}`)
  for (const code of [0, 3]) {
    tests(`test('sale/S20 other', () => assert.equal(one(), 1))\ntest('ends', () => { if (one() !== 1) process.exit(${code}) })\ntest('sale/S2 one', () => assert.equal(one(), 1))\n`)
    assert.deepEqual(await proved(r, [js('sale/S2', '=> 1', '=> 5')]), ['broken'], String(code))
  }
  tests("test('sale/S2 one', () => assert.equal(one(), 1))\ntest('waits', async () => { while (one() !== 1) await new Promise((done) => setTimeout(done, 100)) })\n")
  assert.deepEqual(await proved(r, [js('sale/S2', '=> 1', '=> 5')], { limit: 3000 }), ['broken'])
})

test('chores/S10 one test caught it, but another package does not compile', async (t) => {
  const r = program(t)
  r.write('internal/b/b_test.go', 'package b\n\nimport (\n\t"testing"\n\n\t"github.com/somprasongd/pharmaflow/internal/a"\n)\n\nfunc TestB(t *testing.T) {\n\tvar one int = a.One()\n\tt.Log("sale/S6", one)\n}\n')
  r.write('internal/a/a_test.go', 'package a\n\nimport (\n\t"fmt"\n\t"testing"\n)\n\nfunc TestA(t *testing.T) {\n\tt.Run("sale/S1", func(t *testing.T) {\n\t\tif fmt.Sprint(One()) != "1" {\n\t\t\tt.Error("no")\n\t\t}\n\t})\n}\n')
  const to = { test: ['./internal/a', './internal/b'] }
  assert.deepEqual(await proved(r, [go('sale/S1', 'return 1', 'return 5', to), go('sale/S1', 'One() int { return 1 }', 'One() string { return "5" }', to)]), ['caught', 'broken'])
  // One package notices, and the other ends before its test does.
  r.write('internal/b/b_test.go', 'package b\n\nimport (\n\t"os"\n\t"testing"\n\n\t"github.com/somprasongd/pharmaflow/internal/a"\n)\n\nfunc TestB(t *testing.T) {\n\tif a.One() == 5 {\n\t\tos.Exit(1)\n\t}\n}\n')
  assert.deepEqual(await proved(r, [go('sale/S1', 'return 1', 'return 5', to), go('sale/S1', 'return 1', 'return 6', to)]), ['broken', 'caught'])
})

test('chores/S11 every break starts from the same code, and the worktree does not change', async (t) => {
  const r = program(t)
  // A test that leaves a file behind, and one that fails when it sees it.
  r.write('tools/b.test.mjs', "import assert from 'node:assert/strict'\nimport { existsSync, writeFileSync } from 'node:fs'\nimport { test } from 'node:test'\nimport { one } from './b.mjs'\ntest('sale/S2 one', () => { if (one() !== 1) writeFileSync('left.txt', ''); assert.equal(one(), 1) })\ntest('sale/S20 clean', () => assert.equal(existsSync('left.txt') && one() === 1, false))\n")
  const before = r.git('status', '--porcelain')
  const list = [js('sale/S2', '=> 1', '=> 7'), js('sale/S2', '=> 2', '=> 7'), js('sale/S2', '=> 1', '=> 8'), js('sale/S2', '=> 3', '=> 7')]
  assert.deepEqual(await proved(r, list, { workers: 1 }), ['caught', 'missed', 'caught', 'missed'])
  // The same with a file that Git ignores, among the libraries, and with the break in a commit.
  r.write('node_modules/x/index.js', '')
  for (const leaves of ["mkdirSync('.verify', { recursive: true }); writeFileSync('.verify/left.txt', '')", "writeFileSync('node_modules/x/left.txt', '')", "execFileSync('git', ['-c', 'user.name=a', '-c', 'user.email=a@localhost', 'commit', '--quiet', '--all', '--message', 'x'])"]) {
    r.write('tools/b.test.mjs', `import assert from 'node:assert/strict'\nimport { execFileSync } from 'node:child_process'\nimport { existsSync, mkdirSync, writeFileSync } from 'node:fs'\nimport { test } from 'node:test'\nimport { one, two } from './b.mjs'\ntest('sale/S2 one', () => { if (two() !== 2) { ${leaves} } assert.equal(two(), 2) })\ntest('sale/S20 clean', () => assert.ok(two() !== 2 || !['.verify/left.txt', 'node_modules/x/left.txt'].some((f) => existsSync(f))))\n`)
    assert.deepEqual(await proved(r, [js('sale/S2', '=> 2', '=> 7'), js('sale/S20', '=> 3', '=> 7')], { workers: 1 }), ['caught', 'missed'], leaves)
  }
  r.remove('node_modules/x/index.js')
  assert.equal(r.git('status', '--porcelain'), before)
  assert.deepEqual(readdirSync(recordsOf(r.root)), [])
})

test('chores/S11 somebody changes the worktree while it runs', async (t) => {
  const r = program(t)
  // After the first look at the tests, one() would not be 1 for whoever reads the worktree again.
  const log = () => r.write('tools/b.mjs', 'export const one = () => 9\nexport const two = () => 2\nexport const three = () => 3\n')
  assert.deepEqual(await proved(r, [js('sale/S2', '=> 3', '=> 7'), js('sale/S2', '=> 1', '=> 7')], { workers: 1, log }), ['missed', 'caught'])
})

test('chores/S18 scenarios of this change that no break is written for are named', (t) => {
  const r = program(t)
  r.write('test/scenarios/sale.md', 'S1 a\nS2 b\nS3 c\n')
  r.commit('before')
  r.git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  assert.deepEqual(without(r.root, []), [])
  // S2 changed, S4 and stock/S1 are new, a person looks at S5, and S3 went.
  r.write('test/scenarios/sale.md', 'S1 a\nS2 bb\nS4 d\nS5 e (manual: x.md)\n')
  r.commit('sale')
  r.write('test/scenarios/stock.md', 'S1 a\n')
  assert.deepEqual(without(r.root, [{ scenario: 'sale/S1' }]), ['sale/S2', 'sale/S4', 'stock/S1'])
  assert.deepEqual(without(r.root, [{ scenario: 'sale/S2' }, { scenario: 'stock/S1' }]), ['sale/S4'])
  const { status, stdout } = command(r)(js('sale/S2', '=> 1', '=> 3'))
  assert.equal(status, 0, 'it is only said')
  assert.match(stdout, /จับได้ 1 จาก 1 ข้อ\n.*: sale\/S4, stock\/S1$/m)
})

test('chores/S19 without main nobody can say which scenarios have no break, and it says so', (t) => {
  const r = program(t)
  r.write('test/scenarios/sale.md', 'S1 a\nS2 b\n')
  r.commit('sale')
  const said = /^ตรวจไม่ได้ว่า scenario ใดขาดในรายการ .*git fetch origin main$/m
  const broken = js('sale/S2', '=> 1', '=> 3')
  const none = command(r)(broken)
  assert.equal(none.status, 0, 'it is only said')
  assert.match(none.stdout, said)
  assert.ok(!none.stdout.includes('แต่ไม่มีในรายการ'), none.stdout)
  // A main that shares no commit with this branch.
  r.git('update-ref', 'refs/remotes/origin/main', r.git('commit-tree', '-m', 'other', 'HEAD^{tree}').trim())
  assert.match(command(r)(broken).stdout, said)
  r.git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  assert.doesNotMatch(command(r)(broken).stdout, said)
})

test('gate/S14 these tests run again after an update of Vitest or of what TypeScript asks for', () => {
  for (const f of ['package-lock.json', 'web/tsconfig.json']) assert.ok(checks(root).find((c) => c.name === 'tools/prove.test.mjs').reads(f), f)
})
