// Tests of make merge when main moves. See test/scenarios/merge.md.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ready, stopped, work } from './merge-repo.mjs'
import { reportOf, review } from './review.mjs'

test('merge/S4 main is brought in and everything is checked again', async (t) => {
  const w = await ready(t)
  w.onMain({ 'internal/modules/stock/stock.go': 'package stock\n\nconst A = 1\n' })
  w.ran.length = 0
  w.git('config', 'merge.ff', 'only')
  // The gate that came with main has to be read again, so nothing is checked before a new start.
  await w.merge({ again: () => assert.deepEqual(w.ran, []) })
  assert.match(w.git('log', '-1', '--format=%P'), / /)
  await w.merge({ round: 2 })
  assert.ok(w.ran.includes('publishable') && w.ran.includes('goTests'))
  assert.match(w.git('show', 'origin/main:internal/modules/stock/stock.go'), /A = 1/)
  assert.equal(w.git('show', 'origin/main:internal/modules/sale/sale.go'), 'package sale\n')
})

test('merge/S4 a conflict or a gate that fails stops the merge', async (t) => {
  const w = await ready(t)
  w.onMain({ 'internal/modules/sale/sale.go': 'package other\n' })
  const head = w.git('rev-parse', 'HEAD')
  await stopped(w, /รวม main เองไม่ได้[\s\S]*sale\.go/)
  assert.equal(w.git('rev-parse', 'HEAD'), head)
  assert.equal(w.git('status', '--porcelain'), '')

  const f = await ready(t)
  f.onMain({ 'internal/modules/stock/stock.go': 'package stock\n\nconst A = 1\n' })
  f.does.goTests = async () => { throw new Error('broken by main') }
  await stopped(f, /ด่านไม่ผ่าน/)
})

test('merge/S23 main comes in before the reviews are asked for, so they look once', async (t) => {
  // It changes what the job has to do with, so a review of before would not count.
  const main = { 'web/src/a.mjs': "run('internal/modules/sale/sale.go')\n" }
  const w = await ready(t)
  const before = review(w.root)
  for (const who of before.reviewers) w.remove(reportOf(before, who))
  w.onMain(main)
  await stopped(w, /รีวิวยังไม่ครบ[\s\S]*code-review: ยังไม่มีผล/)
  assert.equal(w.git('show', 'HEAD:web/src/a.mjs'), main['web/src/a.mjs'])
  assert.notEqual(review(w.root).tree, before.tree)
  w.reviewed()
  await w.merge()

  const c = await ready(t)
  const own = review(c.root)
  for (const who of own.reviewers) c.remove(reportOf(own, who))
  c.onMain({ 'internal/modules/sale/sale.go': 'package other\n' })
  const head = c.git('rev-parse', 'HEAD')
  await stopped(c, /รวม main เองไม่ได้[\s\S]*sale\.go/)
  assert.deepEqual([c.git('rev-parse', 'HEAD'), c.git('status', '--porcelain')], [head, ''])

  // The author has not run the gate, so nobody waits for it here either.
  const n = work(t)
  n.onMain(main)
  const mine = n.git('rev-parse', 'HEAD')
  await stopped(n, /make verify ก่อน/)
  assert.deepEqual([n.git('rev-parse', 'HEAD'), n.ran], [mine, []])
})

test('merge/S8 others who push at the same time', async (t) => {
  const w = await ready(t)
  const mine = w.git('rev-parse', 'HEAD').trim()
  const theirs = w.git('commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'theirs').trim()
  w.git('push', '--quiet', 'origin', `${theirs}:refs/heads/work`)
  await assert.rejects(w.merge(), /push ไม่ได้/)
  assert.equal(w.onGitHub('work'), theirs)
  assert.deepEqual(w.calls, [])
  assert.equal(w.git('rev-parse', 'HEAD').trim(), mine)

  // While the gates run.
  const s = await ready(t)
  let once = true
  const { goTests } = s.does
  s.onMain({ 'internal/modules/stock/stock.go': 'package stock\n\nconst A = 1\n' })
  s.does.goTests = async (...args) => { if (once) { once = false; s.onMain({ 'docs/two.md': 'x\n' }) } return goTests(...args) }
  assert.equal((await s.merge()).asChecked, true)
  assert.equal(s.git('show', 'origin/main:docs/two.md'), 'x\n')
  assert.equal(s.lines.filter((l) => l.startsWith('main ขยับ กำลัง')).length, 2)

  // Here, after the check.
  const c = await ready(t)
  const { publishable } = c.does
  c.does.publishable = async (...args) => { await publishable(...args); c.write('docs/later.md', 'x\n'); c.commit('later') }
  const checked = c.git('rev-parse', 'HEAD').trim()
  await c.merge().catch(() => {})
  assert.ok(['', checked].includes(c.onGitHub('work')))

  // In the moment of the merge itself.
  const m = await ready(t)
  m.github.view = () => { m.onMain({ 'docs/two.md': 'x\n' }); return '{"mergeable":"MERGEABLE"}' }
  assert.equal((await m.merge()).asChecked, false)
  assert.match(m.lines.at(-1), /ยังไม่ได้ตรวจ/)
})

test('gate/S38 make merge waits only before a gate runs again, and takes in main after that', async (t) => {
  const still = await ready(t)
  await still.merge({ turn: () => assert.fail('waited for nothing') })
  const w = await ready(t)
  w.onMain({ 'docs/one.md': 'x\n' })
  w.ran.length = 0
  let turns = 0
  // Another work is merged meanwhile. The turn stays, so it is not asked for again.
  await w.merge({ turn: async () => { if (turns++) return false; assert.deepEqual(w.ran, []); w.onMain({ 'docs/two.md': 'x\n' }); return true } })
  assert.equal(turns, 1)
  assert.equal(w.git('show', 'origin/main:docs/two.md'), 'x\n')
  const dirty = await ready(t)
  dirty.onMain({ 'docs/one.md': 'x\n' })
  await assert.rejects(dirty.merge({ turn: async () => { dirty.write('docs/later.md', 'x\n'); return true } }), /ยังไม่ commit/)
  assert.equal(dirty.git('diff', '--cached', '--name-only'), '')
  // Whatever turn() says: it can give up waiting too.
  for (const change of [(m) => m.git('switch', '--quiet', '--create', 'other'), (m) => { m.write('docs/later.md', 'x\n'); m.commit('later') }]) {
    const m = await ready(t)
    m.onMain({ 'docs/one.md': 'x\n' })
    await assert.rejects(m.merge({ turn: async () => { change(m); return false } }), /เปลี่ยนไประหว่างรอ/)
    assert.deepEqual([m.calls, m.onGitHub('work'), m.onGitHub('other')], [[], '', ''])
  }
})
