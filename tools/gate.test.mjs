// Tests of the rules behind make verify. The scenarios are in test/scenarios/gate.md.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { parseDiff, weakened } from './guard.mjs'
import { repo } from './gate-repo.mjs'
import { goPackages, impact, importsOf, namedInGo, readGoPackages, readWebCases } from './impact.mjs'
import { forbiddenFiles, licensedOrPersonal, namePattern } from './publish.mjs'
import { root } from './run.mjs'
import { checkScenarios } from './scenarios.mjs'
import { calledVulnerabilities, newProblems, seriousPackages } from './verify.mjs'

// A made-up shop program: sale calls stock, and the sale screen reads through web/src/local.
const code = {
  goImports: new Map(Object.entries({
    db: [],
    'internal/platform/db': ['db'],
    'internal/modules/stock': ['internal/platform/db'],
    'internal/modules/sale': ['internal/modules/stock'],
    'internal/modules/report': ['internal/platform/db'],
    'internal/server': ['internal/modules/sale', 'internal/modules/stock', 'internal/modules/report'],
  })),
  webImports: new Map(Object.entries({
    'web/src/api/stock.ts': [],
    'web/src/api/report.ts': [],
    'web/src/ui/button.tsx': [],
    'web/src/local/queue.ts': [],
    'web/src/features/stock/lots.tsx': ['web/src/api/stock.ts', 'web/src/ui/button.tsx'],
    'web/src/features/purchase/receive.tsx': ['web/src/api/stock.ts'],
    'web/src/features/sale/sale.tsx': ['web/src/local/queue.ts'],
    'web/src/features/report/daily.tsx': ['web/src/api/report.ts'],
    'web/src/app/app.tsx': ['web/src/features/sale/sale.tsx'],
  })),
}
const of = (...files) => impact(files, code)

test('gate/S1 documents need only the first gates', () => {
  const r = of('docs/design/02-flows-rules.md', 'README.md', 'test/scenarios/POS-06.md')
  assert.deepEqual([r.docsOnly, r.full, r.generate, r.build, r.web], [true, false, false, false, 'none'])
  assert.equal(of('docs/a.md', 'internal/modules/sale/post.go').docsOnly, false)
})

test('gate/S2 a module reaches its own screen, the screens on its API, and its callers', () => {
  const r = of('internal/modules/stock/lots.go')
  assert.deepEqual(r.screens, { all: ['purchase', 'stock'], smoke: ['sale'] })
  assert.equal(r.full, false)
})

const goCode = new Map(Object.entries({
  db: [[], ['internal/platform/db'], []],
  'internal/platform/db': [['db'], [], []],
  'internal/platform/db/dbtest': [['internal/platform/db'], [], []],
  'internal/modules/stock': [['internal/platform/db'], ['internal/platform/db/dbtest'], ['docs/rights.md', 'test/cases']],
  'internal/modules/sale': [['internal/modules/stock'], [], []],
  'internal/modules/report': [[], ['internal/platform/db/dbtest'], []],
  'internal/modules/plain': [[], [], []],
  'internal/server': [['internal/modules/sale', 'internal/modules/plain'], [], []],
}).map(([dir, [code, tests, names]]) => [dir, { code: new Set(code), tests: new Set(tests), names: new Set(names) }]))
const goOf = (...files) => goPackages(files, goCode).toString().replaceAll('internal/', '').replaceAll('modules/', '')

test('gate/S51 only the Go packages that a change can reach are tested', () => {
  assert.equal(goOf('internal/modules/plain/a.go'), 'plain,server')
  assert.equal(goOf('internal/modules/stock/lots.go'), 'sale,stock,server', 'callers of callers')
  assert.equal(goOf('internal/modules/stock/lots_test.go'), 'stock', 'nobody calls a test')
  assert.equal(goOf('internal/modules/stock/internal/stockdb/queries.sql', 'internal/modules/plain/testdata/a.json'), 'plain,sale,stock,server')
  assert.equal(goOf('internal/platform/db/dbtest/new.go'), 'report,stock,platform/db/dbtest', 'whoever uses it in a test, and not their callers')
  assert.equal(goOf('db/migrations/00012_stock_a.sql'), 'db,report,sale,stock,platform/db,platform/db/dbtest,server', 'every package with a database')
  assert.equal(goOf('docs/rights.md'), 'stock', 'a document that a test names')
  assert.equal(goOf('test/cases/a.json'), 'stock', 'a file in a folder that a test names')
  assert.equal(goOf('docs/a.md', 'web/src/a.tsx', 'tools/gen.mjs', 'CLAUDE.md', '.golangci.yml', 'tools/boundaries/boundaries.go'), '')
  for (const file of ['go.mod', 'tools/test.mjs', 'tools/run.mjs', 'compose.yaml', 'Makefile', 'something/new.txt', 'internal/gone/a.go']) assert.equal(goOf(file, 'docs/a.md'), 'all', file)
})

test('gate/S51 the settings of the database run every Go test, also when one of them reads the file', () => {
  const packages = new Map([...goCode, ['internal/reads', { code: new Set(), tests: new Set(), names: new Set(['compose.yaml']) }]])
  assert.equal(goPackages(['compose.yaml', 'docs/a.md'], packages), 'all')
})

test('gate/S51 a test that reads the whole repository runs after every change, and hides nothing', () => {
  const packages = new Map([...goCode, ['internal/all', { code: new Set(), tests: new Set(), names: new Set(['.', 'go.mod']) }]])
  assert.deepEqual([['docs/a.md'], ['go.mod'], ['something/new.txt']].map((f) => goPackages(f, packages)), [['internal/all'], 'all', 'all'])
})

test('gate/S51 the packages are read from the code of this repo, for both systems and with the files that tests name', (t) => {
  const r = repo(t)
  r.write('internal/a/a.go', 'package a\n')
  r.write('internal/b/b_windows.go', 'package b\n\nimport _ "github.com/somprasongd/pharmaflow/internal/a"\n')
  r.write('internal/b/b_linux.go', 'package b\n')
  r.write('internal/b/b_test.go', 'package b_test\n\nimport _ "github.com/somprasongd/pharmaflow/internal/c"\n\nconst document = "../../docs/a.md"\n\nvar wrong = []string{"..", "../"}\n')
  r.write('internal/all/all_test.go', 'package all\n\nconst whole = "../.."\n')
  r.write('internal/c/c.go', 'package c\n')
  const packages = readGoPackages(r.root)
  assert.deepEqual([['internal/a/a.go'], ['internal/c/c.go'], ['docs/a.md'], ['docs/b.md']].map((f) => goPackages(f, packages)), [['internal/a', 'internal/all', 'internal/b'], ['internal/all', 'internal/b', 'internal/c'], ['internal/all', 'internal/b'], ['internal/all']])
  assert.deepEqual([...packages.get('internal/b').names], ['docs/a.md'], 'a wrong name that a test tries out is no file')
  assert.deepEqual(['docs/a.md', 'docs/b.md'].map(namedInGo(new Map([['internal/b', packages.get('internal/b')]]))), [true, false])
})

test('gate/S57 a case that only a test of the web or of the sale rules reads runs no Go test', (t) => {
  const r = repo(t)
  const go = (dir, name, code) => r.write(`internal/${dir}/${name}.go`, `package ${dir}\n\n${code}\n`)
  const goOf = (...files) => goPackages(files, readGoPackages(r.root), readWebCases(r.root))
  for (const name of ['web', 'rules', 'both', 'nobody', 'said', 'typed', 'code']) r.write(`test/cases/${name}.json`, '{}')
  r.write('web/src/a/a.test.tsx', "import file from '../../../test/cases/web.json'\n")
  r.write('web/src/a/a.ts', "import file from '../../../test/cases/code.json'\n")
  r.write('packages/rules/src/b.test.ts', ['rules', 'both', 'gone'].map((n) => `import ${n} from '../../../test/cases/${n}.json'\n`).join('') + "// import a from '../../../test/cases/said.json'\nimport type b from '../../../test/cases/typed.json'\n")
  go('a', 'a', '// a reads test/cases/web.json in "test/cases"\nconst address, why = "http://a", "no cases" /* "cases/" */')
  go('b', 'b_test', 'const file = "../../test/cases/both.json"')
  assert.deepEqual(goOf('test/cases/web.json', 'test/cases/rules.json', 'web/src/a/a.ts', 'test/scenarios/POS-02.md'), [])
  assert.deepEqual(goOf('test/cases/web.json', 'internal/a/a.go'), ['internal/a'], 'what else changed counts as before')
  assert.deepEqual(goOf('test/cases/web.json', 'test/cases/both.json'), ['internal/b'], 'a test in Go names it')
  r.write('api/api_test.go', 'package api\n\nconst file = "../test/cases/rules.json"\n')
  assert.deepEqual(goOf('test/cases/rules.json'), ['api'], 'the folder of the API holds Go too')
  r.write('api/api_test.go', 'package api\n')
  for (const f of ['nobody', 'said', 'typed', 'code', 'gone']) assert.equal(goOf('test/cases/web.json', `test/cases/${f}.json`), 'all', f)
  assert.equal(goOf('test/cases/web.json', 'something/new.txt'), 'all')
  go('all', 'all_test', 'const whole = "../.."')
  assert.deepEqual(goOf('test/cases/web.json'), ['internal/all'])
  for (const code of ['"../../test/cases/%s.json"', '`../../test/cases/*.json`', '"cases"', '"test/cases/" + name', '"../../test/" + name', '"../../test/cases/w" + "eb.json"', '"http://a", "test/cases"', '`..\\cases\\` + name', '"web.json"']) {
    go('c', 'c', `var file = []any{${code}}`)
    assert.equal(goOf('test/cases/web.json'), 'all', code)
  }
})

test('gate/S2 a migration belongs to the module in its name', () => {
  assert.deepEqual(of('db/migrations/00012_stock_add_backorder.sql').screens, { all: ['purchase', 'stock'], smoke: ['report', 'sale'] })
})

test('gate/S2 shared code reaches every screen behind it', () => {
  assert.deepEqual(of('web/src/ui/button.tsx').screens, { all: [], smoke: ['stock'] })
  assert.deepEqual(of('web/src/local/queue.ts').screens, { all: ['sale'], smoke: [] })
  assert.deepEqual(of('internal/server/server.go').screens.smoke, ['purchase', 'report', 'sale', 'stock'])
  assert.deepEqual(of('web/src/app/app.tsx').screens.smoke, ['purchase', 'report', 'sale', 'stock'])
})

test('gate/S2 imports are read, except those only for types', () => {
  const text = `import type { Lot } from '@/api/types'
import { type Lot, useLots } from '@/api/stock'
import {
  Button,
} from '../../ui/button'
import './lots.css'
export { a } from './a'
const page = lazy(() => import('./page'))
import react from 'react'
import { a, // the shop's own
} from './own'
export type Name = keyof typeof routes
const Sale = lazy(() => import('../sale/sale'))`
  assert.deepEqual(importsOf('web/src/features/stock/lots.tsx', text), [
    'web/src/api/stock', 'web/src/ui/button', 'web/src/features/stock/lots.css', 'web/src/features/stock/a', 'web/src/features/stock/page', 'web/src/features/stock/own', 'web/src/features/sale/sale',
  ])
})

test('gate/S3 the gate, the tools, a lockfile or an unknown file runs everything', () => {
  for (const f of ['tools/verify.mjs', 'package-lock.json', 'go.sum', '.golangci.yml', 'web/.oxlintrc.json', '.github/workflows/ci.yml', '.gitattributes', 'design-system/lint.mjs', 'something/new.txt']) {
    const r = of(f)
    assert.deepEqual([r.full, r.generate, r.build, r.web, r.screens.all.length], [true, true, true, 'all', 4], f)
  }
})

test('gate/S4 a generated file changed by hand is generated again', () => {
  for (const f of ['api/openapi.yaml', 'internal/modules/sale/internal/saledb/queries.sql', 'internal/modules/sale/internal/saledb/queries.sql.go', 'internal/modules/sale/internal/saleapi/saleapi.gen.go', 'web/src/api/stock.ts', 'THIRD-PARTY-NOTICES.md']) assert.equal(of(f).generate, true, f)
  assert.equal(of('internal/modules/sale/post.go').generate, false)
})

test('gate/S11 risk comes from the files', () => {
  for (const f of ['internal/modules/sale/post.go', 'db/migrations/00002_org_staff.sql', 'packages/rules/src/price/a.ts', 'web/src/local/queue.ts', 'web/src/features/sale/sale.tsx', 'web/src/features/stock/lots.tsx', 'web/src/features/unheard_of/a.tsx', 'internal/modules/unheard_of/a.go', 'tools/verify.mjs', 'CLAUDE.md']) assert.equal(of(f).risk, 'high', f)
  for (const f of ['web/src/features/report/daily.tsx', 'internal/modules/report/daily.go', 'web/src/ui/button.tsx']) assert.equal(of(f).risk, 'normal', f)
  assert.equal(of('docs/a.md').risk, 'low')
  assert.equal(of('docs/a.md', 'internal/modules/sale/post.go').risk, 'high')
})

test('gate/S7 every scenario has a test and every name exists', () => {
  const scenarios = new Map([['test/scenarios/POS-06.md', '# POS-06\nS1 a → b\nS2 c → d\nS3 print → paper (manual: printer.md)\n']])
  // Joined here, so the checker does not take these examples for names of real scenarios.
  const tests = (...ids) => new Map([['a_test.go', ids.map(([code, n]) => `${code}/S${n}`).join(' ')]])
  const both = [['POS-06', 1], ['POS-06', 2]]
  assert.deepEqual(checkScenarios(scenarios, tests(...both, ['https://x', 3]), ['printer.md']), [])
  assert.match(checkScenarios(scenarios, tests(both[0]), ['printer.md']).join(), /POS-06.S2: ยังไม่มีการทดสอบ/)
  assert.match(checkScenarios(scenarios, tests(...both, ['POS-06', 9]), ['printer.md']).join(), /POS-06.S9 ที่ไม่มี/)
  assert.match(checkScenarios(scenarios, tests(...both, ['POS-07', 1]), ['printer.md']).join(), /POS-07.S1 ที่ไม่มี/)
  assert.match(checkScenarios(scenarios, tests(...both)).join(), /ไม่มีไฟล์ test.manual.printer.md/)
  assert.match(checkScenarios(new Map([['test/scenarios/sale.md', 'S1 a']]), new Map([['a.test.ts', `  // test('${['sale', 'S1'].join('/')} later')`]])).join(), /ยังไม่มีการทดสอบ/, 'commented out')
  assert.match(checkScenarios(new Map([['test/scenarios/sale.md', 'S1 a\nS1 b']]), tests(['sale', 1])).join(), /เลข S1 ซ้ำ/)
})

test('gate/S8 a weaker gate is listed', () => {
  const change = (file, removed, added, deleted = false) => weakened([{ file, removed, added, deleted }])
  const listed = (...args) => assert.equal(change(...args).length, 1, args.flat().join(' '))
  const fine = (...args) => assert.deepEqual(change(...args), [], args.flat().join(' '))
  listed('internal/a.go', [], ['x() //nolint:errcheck // reason']) // change(
  listed('web/src/a.ts', [], ['// oxlint-disable-next-line no-x']) // change(
  listed('docs/../a.yaml', [], ['key: x # gitleaks:allow']) // change(
  listed('a_test.go', [], ['	t.Skip("later")']) // change(
  listed('a.test.ts', [], ["test.skip('a', () => {"]) // change(
  listed('a.test.ts', [], ["test.skipIf(true)('a', () => {"]) // change(
  listed('a.test.ts', [], ["test('a', { timeout: 5, skip: true }, () => {"]) // change(
  listed('a_test.go', [], ['//go:build never'])
  listed('a_test.go', ['func TestA(t *testing.T) {'], [])
  listed('a_test.go', ['func TestA(t *testing.T) {'], [], true)
  listed('a.test.ts', ["test('a', () => {"], ["// test('a', () => {"])
  listed('a.test.ts', ['  expect(total).toBe(100)'], ['  total()'])
  listed('test/cases/price.json', ['{ "want": 100 }'], ['{ "want": 90 }'])
  listed('test/scenarios/POS-06.md', ['S1 a → b'], ['S1 a → c'])
  listed('test/scenarios/POS-06.md', ['S1 a → b'], [])
  listed('.golangci.yml', ['    - gosec'], [])
  listed('web/.oxlintrc.json', [], ['    "no-debugger": "allow",'])
  listed('web/tsconfig.json', ['    "strict": true,'], ['    "strict": false,'])
  listed('tools/check.mjs', ["  [await golangciLint(), ['run', './...']],"], [])
  listed('tools/boundaries/modules.txt', ['cash:     org'], ['cash:     org ops'])
  listed('.github/workflows/ci.yml', [], [], true)
  fine('a_test.go', ['func TestA(t *testing.T) {'], ['func TestB(t *testing.T) {'])
  fine('test/cases/price.json', [], ['{ "want": 90 }'])
  fine('test/scenarios/POS-06.md', [], ['S4 new → result'])
  fine('docs/a.md', [], ['ห้ามใช้ t.Skip( และ //nolint']) // change(
  fine('package-lock.json', ['"version": "1.0.0"'], ['"version": "1.0.1"'])
  assert.ok(!change('internal/a.go', [], ['key := "hidden" //nolint:gosec // x']).join().includes('hidden'), 'the line may hold a secret')
})

test('gate/S18 whatever is added to the gate is listed', () => {
  const change = (file, added) => weakened([{ file, removed: [], added, deleted: false }])
  for (const [file, line] of [
    ['tools/publish.mjs', '  return []'],
    ['tools/guard.mjs', '  return []'],
    ['tools/check.mjs', '*/ process.exit()'],
    ['tools/new.mjs', 'export const x = 1'],
    ['tools/boundaries/boundaries.go', '	return nil'],
    ['tools/boundaries/boundaries.go', '//go:build never'],
    ['design-system/lint.mjs', 'process.exit()'],
    ['.github/workflows/ci.yml', '    if: false'],
    ['.golangci.yml', '  tests: false'],
    ['web/tsconfig.json', '    "strict": false,'],
    ['.golangci.toml', 'run = 1'],
    ['web/tsconfig.build.json', '{'],
    ['web/.oxlintrc.jsonc', '{'],
    ['go.mod', '	./internal/server'],
    ['web/package.json', '    "build": "true",'],
    ['web/vitest.config.mts', 'export default {}'],
    ['GNUmakefile', 'verify:'],
    ['go.work', 'use ./other'],
  ]) assert.deepEqual(change(file, [line, '']), [`${file}: เพิ่มในด่าน 1 บรรทัด`])
  assert.deepEqual(weakened([{ file: 'tools/publish.mjs', removed: ['a()'], added: ['b()', 'c()'], deleted: false }]), ['tools/publish.mjs: แก้หรือลบของเดิมในด่าน 1 บรรทัด เพิ่ม 2 บรรทัด'])
  for (const [file, line] of [['tools/gate.test.mjs', 'process.exit(0)'], ['tools/boundaries/boundaries_test.go', '	return']]) assert.deepEqual(change(file, [line]), [`${file}: เพิ่มในการทดสอบของด่าน 1 บรรทัด`])
  assert.deepEqual(change('.github/workflows/ci.yml', ['    continue-on-error: true']), ['.github/workflows/ci.yml: เพิ่มในด่าน 1 บรรทัด มีข้อยกเว้น'])
  assert.deepEqual(weakened([{ file: '.gitattributes', removed: ['*.go text eol=lf'], added: [], deleted: false }]), ['.gitattributes: แก้หรือลบของเดิมในด่าน 1 บรรทัด'])
  assert.deepEqual(change('internal/a.go', ['x() //nolint:gosec // a', 'y() //nolint:gosec // b']), ['internal/a.go: ปิดกติกา lint 2 บรรทัด']) // change(
  assert.equal(change('internal/a.go', ['// Code generated by hand. DO NOT EDIT.']).length, 1)
  assert.deepEqual(change('web/src/api/ops.gen.ts', ['// Code generated by orval. DO NOT EDIT.']), [])
  assert.equal(change('internal/modules/a/internal/adb/a_test.go', ['	t.Skip()']).length, 1) // change(
  assert.equal(change('tools/gate.test.mjs', ["test.skip('gate/S1', () => { // " + 'change(']).length, 2, 'the exception for examples is no way around')
  assert.deepEqual(change('tools/publish.mjs', ['']), [])
  for (const [file, line] of [['go.mod', '	github.com/jackc/pgx/v5 v5.13.0'], ['go.mod', '	github.com/google/uuid v1.6.0 // indirect'], ['go.mod', 'go 1.27.6'], ['web/package.json', '    "react": "^19.2.0",'], ['go.sum', 'x']]) assert.deepEqual(change(file, [line]), [], line)
  assert.deepEqual(change('tools/dev.mjs', ['x()']), [])
})

test('gate/S20 words in a message are not an option of a test', () => {
  const change = (file, line) => weakened([{ file, removed: [], added: [line], deleted: false }])
  for (const [file, line] of [
    ['internal/a.go', 'log.Printf("read only: %s", name)'], // change(
    ['internal/a.go', '	return errors.New("skip: no printer")'], // change(
    ['web/src/a.ts', "console.warn('read only: ' + name)"], // change(
    ['web/src/a.ts', 'const s = `you can only: ${name}`'], // change(
    ['web/src/a.ts', '// read only: the shop is offline'], // change(
    ['web/src/a.ts', "close('a') // read only: the shop is offline"], // change(
  ]) assert.deepEqual(change(file, line), [], line)
  for (const line of ["test('read', { only: true }, () => {", "test('a', { skip: 'later' }, () => {", "test('a', { skip: forNow }, () => {", '  todo: true,']) // change(
    assert.equal(change('web/src/a.test.ts', line).length, 1, line)
  for (const [file, line] of [
    ['internal/a_test.go', '		{name: "price", skip: true},'], // change(
    ['test/cases/price.yaml', 'skip: true'], // change(
    ['web/src/a.test.ts', "/* x */ test('a', { skip: true }, () => {"], // change(
    ['web/src/a.test.ts', 'b`, { skip: true }, () => { expect(`x`)'], // change(
    ['web/src/a.test.ts', "test(/'/.source, { skip: true }, () => { f('a')"], // change(
    ['web/src/a.test.ts', 'test(`${f({ skip: true })}`, () => {'], // change(
    ['web/src/a.test.ts', '// b`, { skip: true }, () => {'], // change(
    ['web/src/a.test.ts', 'a // b`, { skip: true }, () => {'], // change(
    ['web/src/a.test.ts', 'skip: // until the API is ready'], // change(
    ['web/src/a.test.ts', '/* a // b */ skip: true,'], // change(
    ['web/src/a.test.ts', 'match: /[ //]/, skip: true,'], // change(
    ['web/src/a.test.ts', '// */ { skip: true },'], // change(
    ['web/src/a.test.ts', "/* the shop's */ skip: 'until #12',"], // change(
    ['web/src/a.test.ts', '/* ` */ skip: `later`,'], // change(
    ['web/src/a.test.ts', '// later\r { skip: true },'], // change(
    ['web/src/a.test.ts', "  expect(text).toBe('read only: a')"], // change(
    ['internal/a_test.go', '/* a // b */ {skip: true},'], // change(
    ['web/src/test/options.ts', 'export const later = { skip: true }'], // change(
    ['web/src/test/options.ts', "/* the shop's */ skip: 'until #12',"], // change(
    ['web/src/test/options.ts', '  skip: // until the API is ready'], // change(
    ['web/src/test/options.ts', 'match: /[ //]/, skip: true,'], // change(
    ['web/src/test/options.ts', '// ${f({ skip: true })}'], // change(
    ['web/src/test/options.ts', 'skip: true,\r'], // change(
    ['web/src/test/options.ts', "match: /'/, skip: true, name: 'a'"], // change(
  ]) assert.equal(change(file, line).length, 1, line)
  assert.deepEqual(change('web/src/a.test.ts', "test('a', { skip: false }, () => {"), []) // change(
})

test('gate/S27 a skip while the test runs is listed, whatever holds it', () => {
  const change = (file, line) => weakened([{ file, removed: [], added: [line], deleted: false }])
  for (const [file, line] of [
    ['web/src/a.test.ts', "test('a', ({ skip }) => skip())"], // change(
    ['web/src/a.test.ts', "test('a', async ({ task, skip }) => {"], // change(
    ['web/src/a.test.ts', "  skip('later')"], // change(
    ['web/src/a.test.ts', '  skip?.()'], // change(
    ['web/src/a.test.ts', '  skip,'], // change(
    ['web/src/a.test.ts', '  ctx.skip()'], // change(
    ['web/src/a.test.ts', '  ctx?.skip(offline)'], // change(
    ['web/src/a.test.ts', '  offline && later(ctx.skip)'], // change(
    ['web/src/a.test.ts', "  ctx['skip']()"], // change(
    ['web/src/a.test.ts', "test.concurrent.skip('a', () => {"], // change(
    ['web/src/a.test.ts', "test.concurrent.only('a', () => {"], // change(
    ['web/src/test/later.ts', 'export const later = (ctx) => ctx.skip()'], // change(
    ['internal/a_test.go', '	tb.Skip("later")'], // change(
    ['internal/a_test.go', '	f.SkipNow()'], // change(
    ['internal/a_test.go', '	later(tb.Skip)'], // change(
    ['web/src/test/later.ts', '  ctx.skip?.()'], // change(
    ['web/src/test/later.ts', 'export const later = ({ skip }) => skip()'], // change(
    ['web/src/ui/later.ts', 'export const later = ({ skip }) => skip()'], // change(
    ['web/src/test/later.ts', "  c['skip']()"], // change(
    ['internal/testdb/testdb.go', '	later := tb.Skip'], // change(
    ['web/src/a.test.ts', "test.fails('a', () => {"], // change(
    ['web/src/a.test.ts', "test.concurrent.fails('a', () => {"], // change(
    ['web/src/a.test.ts', "test('a', { fails: true }, () => {"], // change(
    ['web/src/test/later.ts', 'export const later = test.fails'], // change(
    ['internal/testdb/testdb.go', '	tb.Skipf("no %s", name)'], // change(
  ]) assert.deepEqual(change(file, line), [`${file}: ข้ามการทดสอบ 1 บรรทัด`], line)
  const node = change('tools/a.test.mjs', "test('a', (ctx) => ctx.skip())") // change(
  assert.ok(node.some((l) => l.includes('ข้ามการทดสอบ')), node.join())
  for (const [file, line] of [
    ['web/src/a.test.ts', "test('ui/S1 the menu can skip to the page', () => {"],
    ['web/src/a.test.ts', "  expect(link).toHaveAttribute('href', '#skipped')"],
    ['web/src/a.test.ts', '  expect(skipped(rows)).toEqual([])'],
    ['internal/a.go', '	opts.SkipRows = 2'],
    ['internal/a_test.go', '	rows := skipped(list)'],
  ]) assert.deepEqual(change(file, line), [], line)
})

test('gate/S29 every change in what the tests let through and forbid is listed', (t) => {
  const change = (removed, added, deleted = false) => weakened([{ file: 'internal/platform/audit/exceptions_test.go', removed, added, deleted }])
  const line = '	"stock.box: delete": "nobody asked",'
  assert.deepEqual(change([], [line, '', '	or true']), ['internal/platform/audit/exceptions_test.go: แก้สิ่งที่การทดสอบยกเว้นหรือห้าม เพิ่ม 2 ลบ 0 บรรทัด'])
  assert.deepEqual(change([line], []), ['internal/platform/audit/exceptions_test.go: แก้สิ่งที่การทดสอบยกเว้นหรือห้าม เพิ่ม 0 ลบ 1 บรรทัด'])
  assert.deepEqual(change(['	"a": "x",'], ['	"a":                "x",', line]), ['internal/platform/audit/exceptions_test.go: แก้สิ่งที่การทดสอบยกเว้นหรือห้าม เพิ่ม 1 ลบ 0 บรรทัด'], 'gofmt moved the other one')
  assert.equal(change([line], [], true).length, 1)
  // Each with more than one entry: gofmt writes an empty list on one line, and then more than the entry changes.
  const file = 'internal/platform/audit/exceptions_test.go'
  const lists = (shown, hidden) => `package audit_test\n\nvar shown = map[string]string{\n${shown.join('\n')}\n}\n\n// a\n// b\n// c\n\nvar hidden = map[string]string{\n${hidden.join('\n')}\n}\n`
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((x) => `	"org.shop.${x}": "why",`)
  const between = (from, to) => {
    const r = repo(t)
    r.write(file, from)
    r.commit('before')
    r.write(file, to)
    return weakened(parseDiff(r.git('diff', '-U0', '--', file)))
  }
  const says = (more, less) => [`${file}: แก้สิ่งที่การทดสอบยกเว้นหรือห้าม เพิ่ม ${more} ลบ ${less} บรรทัด`]
  assert.deepEqual(between(lists([a, b], [c, d]), lists([a, b, c], [d])), says(1, 1), 'from hidden to shown')
  assert.deepEqual(between(lists([a, b], [c, d]), lists([a, b, d], [c])), says(1, 1), 'from the end of one to the end of the other')
  assert.deepEqual(between(lists([a, b], [c, d]), lists([a, b, d], [c, b.replace('b"', 'new"')])), says(2, 1), 'and one is added')
  assert.deepEqual(between(lists([a, b], [c]), lists([b, a], [c])), says(1, 1), 'the order of the lines of a query counts')
  const wide = (l) => l.replace(': ', ':       ')
  assert.deepEqual(between(lists([a, b], [c]), lists([wide(b), wide(a)], [c])), says(1, 1), 'also when the spaces change')
  assert.deepEqual(between(lists([a, b], [c]), lists([wide(a), wide(b)], [c])), [])
  // The lists themselves are where the gate looks.
  for (const [file, names] of [['server', ['open']], ['platform/audit', ['untraced', 'shown', 'hidden', 'unwatched', 'emptying', 'undecided', 'named', 'kept', 'careless', 'ofEntity', 'raises', 'countRaises']], ['platform/db', ['changed', 'ownRules', 'doors', 'sharedTables', 'doorsNow', 'reachable', 'filled', 'noRowSecurity', 'openPolicy', 'readsAsOwner', 'emptied', 'homeless', 'callable', 'mixed', 'inexact', 'compared']]]) {
    const text = readFileSync(join(root, `internal/${file}/exceptions_test.go`), 'utf8')
    for (const name of names) assert.match(text, new RegExp(`^(var|const|func) ${name}\\b`, 'm'), name)
  }
})

test('gate/S30 a line that a test had and lost is listed, whatever is added', () => {
  const change = (file, removed, added, more) => weakened([{ file, removed, added, deleted: false, ...more }])
  const check = '	if got != want { t.Errorf("got %v", got) }'
  for (const [file, removed, added, lines] of [
    ['internal/a_test.go', ['		{"price of nothing", 0, "refused"},'], [], 1],
    ['internal/a_test.go', ['		{"price", 100},'], ['		{"price", 90},'], 1],
    ['internal/a/testdata/b/b.go', ['	_ = list.Where(sql) // want'], ['	_ = list.Exec(sql) // want'], 1],
    ['internal/a_test.go', ['func TestA(t *testing.T) {', '	total := sum()', check, '}'], ['func TestB(t *testing.T) {', '	other := sum()', check, check, '}'], 1],
    ['web/src/a.test.ts', ["test('a', () => { expect(total).toBe(100) })"], ["test('b', () => { expect(total).toBe(0) })"], 1],
    ['web/src/a.test.ts', ["  'ไม่ทราบ',"], ["  '0',"], 1],
    ['web/src/a.test.ts', ['  expect(total).toBe(100)', '  expect(rest).toBe(5)'], ['  expect(total).toBe(0)', '  expect(rest).toBe(0)', '  expect(a).toBe(1)'], 2],
  ]) assert.deepEqual(change(file, removed, added), [`${file}: แก้หรือลบของเดิมในการทดสอบ ${lines} บรรทัด`], removed.join())
  for (const [file, removed, added] of [
    ['internal/a_test.go', ['	// the old reason', '}', ''], []],
    ['internal/a_test.go', ['	a:   1,'], ['	a:         1,', '	longName:  2,']],
    ['internal/a_test.go', ['	total := sum()', '	rest := 1'], ['	rest := 1', '	total := sum()', check]],
    ['internal/a_test.go', [], [check]],
    ['web/src/a.test.ts', ["test('a', () => { expect(1).toBe(1) })"], ["test('b', () => { expect(1).toBe(1) })"]],
    ['internal/a_test.go', ['func TestA(t *testing.T) {'], ['func TestLonger(t *testing.T) {']],
  ]) assert.deepEqual(change(file, removed, added), [], removed.join())
  assert.deepEqual(change('web/src/a.test.ts', ["test('a', () => { expect(1).toBe(1) })", "  'ไม่ทราบ',"], []),
    ['การทดสอบลดลง 1 รายการ', 'จุดตรวจผลลดลง 1 จุด', 'แก้หรือลบของเดิมในการทดสอบ 2 บรรทัด'].map((what) => `web/src/a.test.ts: ${what}`), 'one line is a test and a check')
  assert.equal(change('internal/a/testdata/b/b.go', [], ['	x()']).length, 0)
  assert.equal(change('tools/testdata/b/b.go', [], ['	x()']).length, 1, 'of the gate')
  assert.equal(change('internal/a_test.go', ['	x()'], ['	x()', '	x()']).length, 0)
  assert.equal(change('internal/a_test.go', ['	x()', '	x()'], ['	x()']).length, 1, 'one of two is gone')
})

test('gate/S30 a test file that only some systems run is listed when it is new', () => {
  const of = (file, more = 'new file mode 100644\n') => weakened(parseDiff(`diff --git a/${file} b/${file}\n${more}--- /dev/null\n+++ b/${file}\n@@ -0,0 +1 @@\n+package a\n`))
  for (const f of ['internal/a_windows_test.go', 'internal/a_linux_arm64_test.go', 'internal/a_wasm_test.go', 'internal/a_zos_test.go', 'internal/a_riscv_test.go', 'internal/a_nacl_test.go']) {
    assert.deepEqual(of(f), [`${f}: จำกัดเงื่อนไขที่จะรันการทดสอบ`])
    assert.deepEqual(of(f, ''), [], 'it was there')
  }
  for (const f of ['internal/a_test.go', 'internal/windows_test.go', 'internal/a_unix_test.go', 'internal/a_price_test.go', 'internal/a_windows.go']) assert.deepEqual(of(f), [], f)
})

test('gate/S30 a name in a style sheet is not a skipped test', () => {
  const change = (line) => weakened([{ file: 'web/src/a.css', removed: [], added: [line], deleted: false }])
  assert.deepEqual(change('.skip-link:focus { top: 0 }'), [])
  assert.deepEqual(change('.only-print { display: none }'), [])
  assert.deepEqual(change('.focus\\:not-sr-only:focus{clip-path:none}'), [])
  assert.equal(change('later(ctx.skip)').length, 1) // change(
})

test('gate/S6 forbidden files and private names', () => {
  const no = ['a.xlsx', 'a.ods', 'x/TMTRFull.csv', 'web/.env', '.env.local', 'keys/a.pem', 'sub/.gitleaksignore']
  assert.deepEqual(forbiddenFiles([...no, '.env.example', 'b.md', 'src/env.ts']), no)
  const names = namePattern(Buffer.from('\ufeff# note\r\nOther Pharm\r\nร้านสมมติ\r\n'))
  for (const text of ['like other-pharm does', 'OTHERPHARM', 'ที่ร้านสมมติ']) assert.ok(names.test(text), text)
  assert.ok(!names.test('a pharmacy'))
  assert.throws(() => namePattern(Buffer.from('# only a note\n')), /ว่างอยู่/)
  assert.throws(() => namePattern(Buffer.from('Other Pharm', 'utf16le')), /UTF-8/)
  assert.throws(() => namePattern(Buffer.from([0xc3, 0xe9, 0xd2, 0xb9])), /UTF-8/, 'Thai Windows code page')
})

test('gate/S5 citizen numbers and TMT tables', () => {
  // Made up: only the check digit is right.
  const citizen = ['1234567', '890121'].join('')
  assert.equal(licensedOrPersonal('a.json', `{"id":"${citizen}"}`).length, 1)
  assert.equal(licensedOrPersonal('a.json', `{"id":"${citizen.slice(0, 12)}2"}`).length, 0)
  for (const head of ['tmt_id,name', '"TPUID","FSN"', 'code;GPU_ID']) assert.equal(licensedOrPersonal('a.csv', `${head}\n1,x`).length, 1, head)
  const code = ['101', '2345'].join('')
  for (const text of [`INSERT INTO drug (tmt_id, name)\nVALUES (${code}, 'x')`, `| tmt_id | name |\n|---|---|\n| ${code} | x |`, `# note\nTMTID(TPU),FSN\n${code},x`]) assert.equal(licensedOrPersonal('a.sql', text).length, 1, text)
  for (const text of ['tmt_id text not null', `total ${code}\ntmt_id`, 'a tmt_id in 2569']) assert.equal(licensedOrPersonal('a.sql', text).length, 0, text)
  for (const head of ['ingredient,name', 'type,gpurchase']) assert.equal(licensedOrPersonal('a.csv', `${head}\n1,x`).length, 0, head)
})

test('gate/S12 only new vulnerabilities stop the work', async () => {
  const vuln = new Map([['GO-1', 'GO-1 example']])
  assert.equal(await newProblems(new Map(), () => assert.fail('nothing to compare')), '')
  assert.match(await newProblems(vuln, async () => vuln), /เปิดงานด่วน/)
  await assert.rejects(newProblems(vuln, async () => new Map()), /เพิ่มเข้ามา/)
})

test('gate/S12 scanner results', () => {
  const json = (...items) => items.map((i) => JSON.stringify(i, null, 2)).join('\n')
  const finding = (osv, extra) => ({ finding: { osv, fixed_version: 'v1.1.0', trace: [{ module: 'example.com/m', version: 'v1.0.0', ...extra }] } })
  const text = json({ config: {} }, { osv: { id: 'GO-1', summary: 'bad' } }, finding('GO-1', {}), finding('GO-1', { function: 'F' }), finding('GO-2', {}))
  assert.deepEqual([...calledVulnerabilities(text).keys()], ['GO-1'])
  assert.throws(() => calledVulnerabilities(''), /อ่านผล/)
  const advisory = (severity) => ({ url: `https://example.com/${severity}`, name: 'p', title: 't', severity })
  assert.deepEqual([...seriousPackages({ vulnerabilities: { p: { severity: 'high', via: [advisory('high'), advisory('low'), 'q'] }, q: { severity: 'low', via: [advisory('low')] } } }).keys()], ['https://example.com/high'])
  assert.throws(() => seriousPackages({ message: 'offline' }), /offline/)
})
