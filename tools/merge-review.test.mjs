// Tests of which review results make merge accepts after main moved. See test/scenarios/merge.md.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ready, stopped } from './merge-repo.mjs'
import { review } from './review.mjs'

const byHand = (w, ...options) => {
  w.git('fetch', '--quiet', 'origin')
  w.git('merge', '--quiet', '--no-edit', ...options, 'origin/main')
}

test('merge/S5 when an earlier review still counts', async (t) => {
  for (const [files, again] of [
    [{ 'docs/other.md': 'x\n' }, false],
    [{ 'internal/server/server.go': 'package server\n\nimport _ "github.com/somprasongd/pharmaflow/internal/modules/sale"\n\nconst A = 1\n' }, true],
    [{ 'web/src/a.mjs': 'x()\n' }, false],
    [{ 'web/src/a.mjs': "run('internal/modules/sale/sale.go')\n" }, true],
    [{ 'tools/a.mjs': 'x()\n' }, true],
    [{ 'scripts/a.sh': 'go run ./internal/modules/sale\n' }, true],
    [Object.fromEntries(Array.from({ length: 700 }, (_, i) => [`web/src/${'long'.repeat(12)}${i}.mjs`, i === 350 ? "run('sale.go')\n" : 'x()\n'])), true],
  ]) {
    const w = await ready(t)
    const { tree } = review(w.root)
    w.onMain(files)
    if (again) await stopped(w, /code-review: ยังไม่มีผล/)
    else {
      await w.merge()
      assert.ok(w.sent().includes(`รีวิวที่ tree \`${tree}\``))
    }
  }
})

test('merge/S5 no report about the same work may say otherwise', async (t) => {
  // An earlier review was clean, and the one after main came in was not.
  const o = await ready(t)
  o.onMain({ 'docs/other.md': 'x\n' })
  await o.merge({ again: () => {} })
  await o.verify()
  o.reviewed('สรุป: ต้องแก้ 2 · จดไว้ 0\n', ['code-review'])
  await stopped(o, /code-review: ยังมีข้อที่ต้องแก้ 2 ข้อ/)
  // A last line that cannot be read is not the same as no report.
  o.reviewed('สรุป: ต้องแก้ 2 ข้อ · จดไว้ 0\n', ['code-review'])
  await stopped(o, /code-review: .*สรุป/)
  // Main moves once more, so the newest code has no report of its own.
  o.onMain({ 'docs/two.md': 'x\n' })
  byHand(o)
  await o.verify()
  await stopped(o, /code-review: .*สรุป/)
  o.reviewed()
  await o.merge()

  // A conflict that was settled by keeping this side: the same files, but now they undo what main did.
  const k = await ready(t)
  k.onMain({ 'internal/modules/sale/sale.go': 'package sale\n\nconst Fix = 1\n' })
  const { tree } = review(k.root)
  byHand(k, '--strategy=ours')
  await k.verify()
  assert.equal(review(k.root).tree, tree)
  await stopped(k, /code-review: ยังไม่มีผล/)

  // Someone brought main in by hand and changed a line on the way.
  const w = await ready(t)
  w.onMain({ 'docs/other.md': 'x\n' })
  byHand(w)
  w.write('internal/modules/sale/more.go', 'package sale\n')
  w.commit('more')
  await w.verify()
  await stopped(w, /code-review: ยังไม่มีผล/)
})
