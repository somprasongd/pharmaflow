// Tests of the rules behind make verify. The scenarios are in test/scenarios/gate.md.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { weakened } from './guard.mjs'
import { impact, importsOf } from './impact.mjs'
import { forbiddenFiles, licensedOrPersonal, namePattern } from './publish.mjs'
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
