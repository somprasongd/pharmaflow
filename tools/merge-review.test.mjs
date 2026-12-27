// Tests of which review results make merge accepts after main moved. See test/scenarios/merge.md.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { touches } from './merge.mjs'
import { passed, ready, stopped, work } from './merge-repo.mjs'
import { closing, reportOf, review } from './review.mjs'

const byHand = (w, ...options) => {
  w.git('fetch', '--quiet', 'origin')
  w.git('merge', '--quiet', '--no-edit', ...options, 'origin/main')
}

test('merge/S5 when an earlier review still counts', async (t) => {
  for (const [files, again] of [
    [{ 'docs/other.md': 'x\n' }, false],
    [{ 'web/src/a.mjs': "run('internal/modules/sale/sale.go')\n" }, true],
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

test('merge/S5 what main may change without another review', async (t) => {
  const w = await ready(t)
  const work = review(w.root)
  const head = w.git('rev-parse', 'HEAD').trim()
  const run = (command) => ({ 'scripts/a.sh': `${command}\n` })
  for (const [files, again] of [
    [{ 'internal/server/server.go': 'package server\n\nimport _ "github.com/somprasongd/pharmaflow/internal/modules/sale"\n\nconst A = 1\n' }, true],
    [{ 'web/src/a.mjs': 'x()\n' }, false],
    [{ Makefile: 'x:\n' }, true],
    [Object.fromEntries(Array.from({ length: 700 }, (_, i) => [`web/src/${'long'.repeat(12)}${i}.mjs`, i === 350 ? "run('sale.go')\n" : 'x()\n'])), true],
    [run('go run ./internal/modules/sale'), true],
    [run('go run .\\internal\\modules\\sale'), true],
    [run('go test github.com/somprasongd/pharmaflow/...'), true],
    [{ 'web/src/a.mjs': "import './sales'\n" }, false],
    [run('go test ./internal/modules/...'), true],
    [run('go test ./...'), true],
    [run('cd internal && go test ./modules/...'), true],
    [run('cd internal/modules && go run ./sale'), true],
    [{ 'web/src/a.mjs': "run('.\\\\internal\\\\modules\\\\sale')\n" }, true],
    [run('go test ./internal/platform/...'), false],
    [run('go run ./internal/modules/stock'), false],
    [{ 'db/migrations/00005_platform_roles.sql': 'grant usage on schema sale to pf_app;\n' }, true],
    [{ 'db/migrations/00005_org_shops.sql': 'select 1;\n' }, true],
    [{ 'internal/platform/db/internal/accountdb/queries.sql.go': 'package accountdb\n' }, true],
    [{ 'internal/platform/clock/clock.go': 'package clock\n' }, false],
    [{ 'db/migrations/00005_stock_lots.sql': 'select 1;\n' }, false],
  ]) {
    w.git('checkout', '--quiet', '--detach', work.base)
    for (const [f, text] of Object.entries(files)) w.write(f, text)
    w.commit('main')
    const base = w.git('rev-parse', 'HEAD').trim()
    w.git('merge', '--quiet', '--no-edit', head)
    assert.equal(touches(w.root, { ...work, base }, work.base), again, JSON.stringify(files).slice(0, 120))
    // Which shops are seen matters to a migration as much as to code.
    if ('internal/platform/db/internal/accountdb/queries.sql.go' in files) assert.ok(touches(w.root, { ...work, base, changed: ['db/migrations/00005_sale_lines.sql'], callers: [] }, work.base))
  }
  // main took away a use of this work that the reviewers saw. A migration is a part of the package that embeds it.
  const since = (before, after, changed) => {
    const [from, to] = [before, after].map((text) => {
      w.git('checkout', '--quiet', '--detach', work.base)
      w.write('scripts/b.sh', `${text}\n`)
      w.commit('main')
      return w.git('rev-parse', 'HEAD').trim()
    })
    return touches(w.root, { ...work, base: to, changed, callers: [] }, from)
  }
  assert.ok(since('go run ./internal/modules/sale', 'true', ['internal/modules/sale/sale.go']))
  assert.ok(since('true', 'go test ./db/...', ['db/migrations/00005_sale_lines.sql']))
  assert.ok(since('true', 'go test ./db', ['db/migrations/00005_sale_lines.sql']))
  for (const [file, use] of [
    ['web/embed.go', 'go vet github.com/somprasongd/pharmaflow/web'],
    ['db/migrations.go', 'go vet github.com/somprasongd/pharmaflow/db'],
    ['db/migrations/00005_sale_lines.sql', 'go vet github.com/somprasongd/pharmaflow/db'],
    ['internal/modules/sale/queries.sql', 'go test ./internal/modules/sale'],
    ['internal/modules/sale/sale.go', 'ab: sale.go missing'],
  ]) assert.ok(since('true', use, [file]), use)
  assert.ok(!since('true', 'npm run web', ['web/embed.go']))
  // A folder of one word is a word in much else.
  assert.ok(!since('true', "import '@/api/client'", ['api/openapi.yaml']))
  assert.ok(since('true', 'lint api/openapi.yaml', ['api/openapi.yaml']))
  // More names than fit in one command of Windows.
  assert.ok(!since('true', 'echo', Array.from({ length: 60 }, (_, i) => `internal/modules/${'long'.repeat(10)}${i}/a/b/c.go`)))
  assert.ok(!since('true', 'go test ./cmd/...', ['db/migrations/00005_sale_lines.sql']))
})

test('merge/S2 the newest report about the same work counts', async (t) => {
  // An earlier review was clean, and the one after main came in was not.
  const o = await ready(t)
  o.onMain({ 'docs/other.md': 'x\n' })
  await o.merge({ again: () => {} })
  await o.verify()
  o.reviewed('สรุป: ต้องแก้ 2 · จดไว้ 0\n', ['code-review'])
  await stopped(o, /code-review: ยังมีข้อที่ต้องแก้ 2 ข้อ .*\.verify\/[0-9a-f]{40}\.[0-9a-f]{12}\.code-review\.md/)
  // A last line that cannot be read is not the same as no report.
  o.reviewed('สรุป: ต้องแก้ 2 ข้อ · จดไว้ 0\n', ['code-review'])
  await stopped(o, /code-review: .*สรุป/)
  // Main moves once more, so the newest code has no report of its own.
  o.onMain({ 'docs/two.md': 'x\n' })
  byHand(o)
  await o.verify()
  await stopped(o, /code-review: .*สรุป/)
  // The reviewer takes the finding back. It does not return when main moves again.
  o.reviewed()
  o.onMain({ 'docs/three.md': 'x\n' })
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

test('merge/S18 what main changes in the tools is judged by the gate that ran with them', async (t) => {
  const w = await ready(t)
  const { tree } = review(w.root)
  w.onMain({ 'tools/a.mjs': 'x()\n', 'docs/other.md': 'x\n' })
  await w.merge()
  const why = new RegExp(`รีวิวที่ tree \`${tree}\` ก่อนรวม main ใช้ต่อได้เพราะ.*ทุกตัวอักษร.*ด่านผ่าน`)
  assert.match(w.sent(), why)
  assert.match(w.lines.join('\n'), why)

  const u = await ready(t)
  const { base } = review(u.root)
  const after = (files, changed) => {
    u.git('checkout', '--quiet', '--detach', base)
    for (const [f, text] of Object.entries(files)) u.write(f, text)
    u.commit('main')
    return touches(u.root, { base: u.git('rev-parse', 'HEAD').trim(), changed, callers: [] }, base)
  }
  const [go, tool] = [['internal/modules/sale/sale.go'], ['tools/b.mjs']]
  assert.equal(after({ 'tools/a.mjs': 'x()\n' }, go), false)
  assert.equal(after({ 'tools/a.mjs': 'x()\n' }, tool), true)
  assert.equal(after({ 'tools/a.mjs': "run('sale.go')\n" }, go), true)
  for (const rule of ['REVIEW.md', 'CLAUDE.md', 'docs/design/11-ai-sdlc.md', '.claude/agents/security-reviewer.md', '.claude/skills/review-change/SKILL.md', 'tools/CLAUDE.md', 'go.mod', '.github/workflows/ci.yml']) assert.equal(after({ [rule]: 'module github.com/somprasongd/pharmaflow // x\n' }, go), true, rule)
})

test('merge/S19 when an earlier review does not count although main is far away', async (t) => {
  const [code, security] = ['code-review', 'security-reviewer']
  const moved = async (w, files = { 'docs/other.md': 'x\n' }) => { w.onMain(files); byHand(w); await w.verify() }
  const why = (tree, text) => (e) => e.message.includes(`ใช้ผลเดิมของ tree ${tree} ไม่ได้ เพราะ`) && text.test(e.message)

  // One of them never saw that version, saw something open in it, or only left a draft. The other one is asked again too.
  for (const text of [undefined, 'ต้องแก้ 1: a.go:1 ผิด\nสรุป: ต้องแก้ 1 · จดไว้ 0\n', passed]) {
    const w = await ready(t)
    const old = review(w.root)
    if (text) w.write(reportOf(old, security), text === passed ? passed : `${text}${closing(security)}\n`)
    else w.remove(reportOf(old, security))
    await moved(w)
    w.reviewed(passed, [security])
    await stopped(w, why(old.tree, /code-review: ยังไม่มีผล.*security-reviewer ยังไม่ได้ตรวจชุดนั้น/))
    w.reviewed(passed, [code])
    await w.merge()
  }

  // Main made one of the changes of the job itself, so what is left of the job is another part.
  const s = work(t)
  s.write('docs/a.md', 'x\n')
  s.commit('two')
  await s.verify()
  s.reviewed()
  const two = review(s.root)
  await moved(s, { 'docs/a.md': 'x\n' })
  assert.deepEqual(review(s.root).changed, ['internal/modules/sale/sale.go'])
  await stopped(s, why(two.tree, /ไม่เหมือนเดิมทุกตัวอักษร/))

  // The same part of the program: its module, its screen and its tables.
  for (const file of ['internal/modules/sale/internal/a/a.go', 'web/src/features/sale/page.tsx', 'db/migrations/00005_sale_lines.sql']) {
    const w = await ready(t)
    const { tree } = review(w.root)
    await moved(w, { [file]: 'package a\n' })
    await stopped(w, why(tree, /main แก้/))
  }

  // What the API says can change without a change in the code that is made from it, and a screen that calls it uses it.
  const a = await ready(t)
  a.write('web/src/api/stock.ts', 'export const a = 1\n')
  a.write('web/src/features/report/page.ts', "import { a } from '@/api/stock'\n")
  a.write('web/src/ui/button.ts', "import './text'\n")
  a.commit('screens')
  const uses = (changed, files) => {
    const from = a.git('rev-parse', 'HEAD').trim()
    for (const [f, text] of Object.entries(files)) a.write(f, text)
    a.commit('main')
    return touches(a.root, { base: a.git('rev-parse', 'HEAD').trim(), changed: [changed], callers: [] }, from)
  }
  assert.equal(uses('web/src/features/report/page.ts', { 'api/openapi.yaml': 'maxLength: 3\n' }), true)
  assert.equal(uses('web/src/features/report/page.ts', { 'web/src/api/stock.ts': 'export const a = 2\n' }), true)
  assert.equal(uses('web/src/ui/button.ts', { 'api/openapi.yaml': 'maxLength: 4\n' }), false)
  assert.equal(uses('internal/server/server.go', { 'db/migrations/00006_sale_more.sql': 'select 1;\n' }), true, 'the server calls that module')
  assert.equal(uses('internal/modules/stock/stock.go', { 'db/migrations/00007_sale_more.sql': 'select 1;\n' }), false)

  // The pass of that version says how risky it was. Without it nobody can tell.
  const r = await ready(t)
  const { tree } = review(r.root)
  const file = `.verify/${tree}.json`
  const pass = JSON.parse(readFileSync(join(r.root, file), 'utf8'))
  await moved(r)
  for (const text of [undefined, { ...pass, risk: 'normal' }, { ...pass, risk: undefined }, { ...pass, base: 'f'.repeat(40) }, 'no']) {
    if (text) r.write(file, typeof text === 'string' ? text : JSON.stringify(text))
    else r.remove(file)
    await stopped(r, why(tree, /ความเสี่ยง/))
  }
  r.write(file, JSON.stringify(pass))
  await r.merge()
})
