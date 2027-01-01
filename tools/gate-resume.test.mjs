// Tests of going on after a failure. See test/scenarios/gate.md.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { always, does, repo, shop, verified } from './gate-repo.mjs'
import { memory } from './steps.mjs'
import { gatesFor, pass } from './verify.mjs'

test('gate/S13 after a fix, only what did not pass or reads the fix runs again', async (t) => {
  const r = shop(t)
  const stockTest = 'web/src/features/stock/stock.test.tsx'
  const first = await verified(r, { [stockTest]: true })
  assert.equal(first.ok, false)
  assert.deepEqual(first.calls, [...always, 'generate', 'scenarios', 'lint', 'all web tests: sale.test.tsx stock.test.tsx', 'vulnerabilities'], 'the others in the group finish, and the Go tests wait for those of the web (gate/S67)')
  r.write('web/src/features/stock/stock.tsx', "import '@/ui/button'\nfixed()\n")
  const second = await verified(r)
  assert.deepEqual(second.calls, [...always, 'scenarios', 'all web tests: sale.test.tsx stock.test.tsx', 'goTests', 'build'])
  assert.deepEqual(second.receipt.gates.filter((g) => g.reused).map((g) => g.name), ['โค้ดที่สร้างอัตโนมัติ', 'lint', 'ช่องโหว่'])
  assert.match(second.text, /lint \(ผลเดิม\)/)
  assert.match(second.text, /รัน 2 ไฟล์/)
  assert.deepEqual((await verified(r)).calls, [...always, 'scenarios'], 'nothing changed')
  r.write('web/src/ui/button.tsx', 'x()\n')
  assert.ok((await verified(r)).calls.includes('all web tests: sale.test.tsx stock.test.tsx'), 'both use the button')
})

test('gate/S67 the Go tests begin once those of the web have ended, and at once when there are none', async (t) => {
  const r = shop(t)
  const order = []
  const slowly = (name) => async () => { order.push(`${name} begins`); await new Promise((done) => setTimeout(done, 20)); order.push(`${name} ends`); return { results: new Map(), errors: 0 } }
  const other = { webTests: slowly('web'), goTests: slowly('go'), vulnerabilities: slowly('libraries') }
  assert.ok((await verified(r, {}, {}, other)).ok)
  assert.deepEqual(order, ['web begins', 'libraries begins', 'web ends', 'libraries ends', 'go begins', 'go ends'])

  const change = r.change()
  const groups = (changed) => gatesFor(r.root, { ...change, changed }, { go: ['internal'] }, memory(r.root, change.tree), does().does).map((group) => group.map((one) => one.name)).filter((names) => names.includes('การทดสอบ Go') || names.includes('การทดสอบเว็บ'))
  assert.deepEqual(groups(['internal/a.go']), [['การทดสอบ Go', 'การทดสอบที่ไม่ได้รัน', 'ช่องโหว่']])
  assert.deepEqual(groups(['internal/a.go', 'web/src/ui/button.tsx']), [['การทดสอบเว็บ', 'ช่องโหว่'], ['การทดสอบ Go']])
})

test('gate/S13 a run that is stopped halfway keeps what had passed', async (t) => {
  const r = repo(t)
  const change = r.change()
  const remember = memory(r.root, change.tree)
  let busy
  const run = pass(r.root, change, [[
    { name: 'quick', key: 'quick', run: async () => {} },
    { name: 'slow', key: 'slow', run: () => new Promise((resolve) => { busy = resolve }) },
  ]], {}, () => {}, remember)
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.deepEqual([remember.passed('quick'), remember.passed('slow')], [true, false])
  busy()
  assert.equal((await run).ok, true)
  const lateRun = await pass(r.root, change, [], {}, () => {}, memory(r.root, change.tree, '2026-01-01'))
  assert.equal(lateRun.receipt.day, '2026-01-01', 'a run that goes past midnight belongs to the day it started')
})

test('gate/S13 a step that did not pass runs again even when no file changed', async (t) => {
  const r = shop(t)
  assert.equal((await verified(r, { goTests: true })).ok, false)
  assert.deepEqual((await verified(r, { goTests: true })).calls, [...always, 'scenarios', 'goTests'])
})

test('gate/S15 publishing and this machine are looked at every time', async (t) => {
  const r = shop(t)
  await verified(r)
  assert.equal((await verified(r, { publishable: true })).ok, false)
  assert.equal((await verified(r, { sameAsRepo: true })).ok, false)
})

test('gate/S16 a step that passes after it failed with the same files', async (t) => {
  const r = shop(t)
  await verified(r, { goTests: true })
  const { ok, receipt } = await verified(r)
  assert.equal(ok, true)
  assert.match(receipt.gates.find((g) => g.name === 'การทดสอบ Go').note, /อาจไม่นิ่ง/)
})

test('gate/S16 warnings stay when the result is used again', async (t) => {
  const r = shop(t)
  const stockTest = 'web/src/features/stock/stock.test.tsx'
  await verified(r, { [stockTest]: true })
  await verified(r, { goTests: true })
  const web = await verified(r, { build: true }, { vulnerabilities: 'open an issue' })
  assert.match(web.text, /stock\.test\.tsx: .*อาจไม่นิ่ง/)
  const { receipt } = await verified(r)
  const note = (name) => receipt.gates.find((g) => g.name === name).note
  assert.match(note('การทดสอบ Go'), /อาจไม่นิ่ง/)
  assert.match(note('การทดสอบเว็บ'), /stock\.test\.tsx: .*อาจไม่นิ่ง/)
})

test('gate/S12 a known vulnerability is still told when the result is used again', async (t) => {
  const r = shop(t)
  await verified(r, { goTests: true }, { vulnerabilities: 'open an issue' })
  const { receipt } = await verified(r)
  assert.match(receipt.gates.find((g) => g.name === 'ช่องโหว่').note, /open an issue/)
})
