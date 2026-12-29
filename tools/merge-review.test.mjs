// Tests of which review results make merge accepts after main moved. See test/scenarios/merge.md.
import assert from 'node:assert/strict'
import { execSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { related, touches } from './merge.mjs'
import { passed, ready, stopped } from './merge-repo.mjs'
import { wrongIn } from './report.mjs'
import { closing, reportOf, review, writeBrief } from './review.mjs'
import { root } from './run.mjs'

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
    [{ 'tools/a.mjs': 'x()\n' }, true],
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

test('merge/S22 what main changed that needs another look, and the order for only that', async (t) => {
  const w = await ready(t)
  const confirmations = () => readdirSync(join(w.root, '.verify')).filter((f) => f.includes('.confirm-'))
  w.onMain({ 'web/src/a.mjs': "run('internal/modules/sale/sale.go')\n", 'web/src/$(touch made).mjs': "run('sale.go')\n", 'web/src/b.mjs': 'nothing()\n' })
  const pair = 'web/src/a.mjs ↔ internal/modules/sale/sale.go · ไฟล์ของ main เอ่ยชื่อไฟล์หรือแพ็กเกจที่งานนี้แก้'
  await stopped(w, (e) => e.message.includes(`- ${pair}\n`) && !/b\.mjs/.test(e.message) && /ไม่ต้องรัน make review/.test(e.message))
  const work = review(w.root)
  assert.deepEqual(confirmations().sort(), work.reviewers.map((who) => `${work.tree}.confirm-${who}.md`).sort())
  for (const who of work.reviewers) {
    const order = readFileSync(join(w.root, `.verify/${work.tree}.confirm-${who}.md`), 'utf8')
    for (const part of [`- ${pair}\n`, 'โค้ดของงานนี้ไม่เปลี่ยน', `${who}: ${work.root}/${reportOf(work, who)}\n`, `\`${closing(who)}\``]) assert.ok(order.includes(part), `${part} is not in\n${order}`)
    const command = /^ที่ main เปลี่ยน [^:]*: (.+)$/m.exec(order)[1]
    assert.ok(!command.includes('touch') && /ต้องเปิดดูเอง[^\n]*touch made/.test(order), order)
    assert.deepEqual(execSync(command, { cwd: tmpdir(), encoding: 'utf8' }).match(/^\+\+\+ .*$/gm), ['+++ b/web/src/a.mjs'])
  }
  // Without the new reports it stays stopped, and one is not enough.
  await stopped(w, /ยังไม่มีผล/)
  const write = (who) => w.write(reportOf(work, who), `${passed}${closing(who)}\n`)
  write(work.reviewers[0])
  await stopped(w, (e) => e.message.includes(work.reviewers[1]) && !e.message.includes(`${work.reviewers[0]}: `))
  write(work.reviewers[1])
  await w.merge()

  // A change of the job itself is for a whole review.
  const c = await ready(t)
  c.write('internal/modules/sale/sale.go', 'package sale\n\nconst A = 1\n')
  c.commit('more')
  await c.verify()
  await stopped(c, (e) => /ให้รัน make review/.test(e.message) && !/↔/.test(e.message))
  assert.ok(!readdirSync(join(c.root, '.verify')).some((f) => f.includes('.confirm-')))
})

test('merge/S24 a new brief removes the short orders about other code, and nothing else', async (t) => {
  const w = await ready(t)
  const now = review(w.root)
  const other = 'a'.repeat(40)
  const old = now.reviewers.map((who) => `${other}.confirm-${who}.md`)
  const stay = [`${now.tree}.confirm-code-review.md`, `${other}.review.md`, `${other}.${'b'.repeat(12)}.code-review.md`, `${other}.json`, `${other}.confirm-mine.md`, 'x.confirm-code-review.md', 'owner.md', 'task.md', 'notes.md']
  for (const file of [...old, ...stay]) w.write(`.verify/${file}`, 'x\n')
  const before = readdirSync(join(w.root, '.verify'))
  writeBrief(w.root, now)
  assert.equal(old.length, 2)
  assert.deepEqual(readdirSync(join(w.root, '.verify')), before.filter((f) => !old.includes(f)))
})

test('merge/S22 the short order is only for a job that says the same is done as the reviewers were told', async (t) => {
  const pr = (w, ...done) => w.write('.verify/pr.md', `Add sale\n\n${done.map((d) => `- [x] ${d}\n`).join('')}`)
  const confirmations = (w) => readdirSync(join(w.root, '.verify')).filter((f) => f.includes('.confirm-'))
  const whole = (e) => /ให้รัน make review/.test(e.message) && /มีแต่ใน pr\.md:\n- .*คืนได้/.test(e.message) && !/ไม่ต้องรัน|↔|ใบสั่งยืนยัน/.test(e.message)
  const told = async () => {
    const w = await ready(t)
    pr(w, 'ขายได้')
    writeBrief(w.root, review(w.root))
    w.reviewed()
    w.onMain({ 'web/src/a.mjs': "run('internal/modules/sale/sale.go')\n" })
    await stopped(w, /ไม่ต้องรัน make review/)
    assert.equal(confirmations(w).length, 2)
    return w
  }
  // Changed after the first stop. The order of before is gone, and asking again does not make it right.
  const w = await told()
  pr(w, 'ขายได้', 'คืนได้')
  for (let i = 0; i < 2; i++) {
    await stopped(w, whole)
    assert.deepEqual(confirmations(w), [])
  }
  // As they were told, the short way is open again.
  pr(w, 'ขายได้')
  await stopped(w, /ไม่ต้องรัน make review/)

  // Changed after one or both wrote what they found with the short order.
  for (const count of [1, 2]) {
    const c = await told()
    const work = review(c.root)
    for (const who of work.reviewers.slice(0, count)) c.write(reportOf(work, who), `${passed}${closing(who)}\n`)
    pr(c, 'ขายได้', 'คืนได้')
    for (let i = 0; i < 2; i++) await stopped(c, whole)
    // Main moves once more.
    c.onMain({ 'web/src/a.mjs': "run('internal/modules/sale/sale.go') // again\n" })
    for (let i = 0; i < 2; i++) await stopped(c, whole)
    assert.deepEqual(confirmations(c).filter((f) => f.startsWith(review(c.root).tree)), [])
  }

  // Nobody knows what they were told.
  const n = await told()
  for (const f of readdirSync(join(n.root, '.verify'))) if (f.endsWith('.review.md')) rmSync(join(n.root, '.verify', f))
  await stopped(n, (e) => /ไม่มีใบสั่ง/.test(e.message) && /ให้รัน make review/.test(e.message) && !/ใบสั่งยืนยัน/.test(e.message))
})

test('merge/S22 each file of main is named with the files of the job it has to do with', async (t) => {
  const w = await ready(t)
  const put = (files) => { for (const [f, text] of Object.entries(files)) w.write(f, text); w.commit('x'); return w.git('rev-parse', 'HEAD').trim() }
  const uses = (name) => `package x\n\nimport _ "github.com/somprasongd/pharmaflow/internal/modules/${name}"\n`
  const changed = ['db/migrations/00005_sale_lines.sql', 'docs/a.md', 'internal/modules/sale/sale.go', 'internal/modules/user/user.go']
  const since = put({ 'internal/modules/user/user.go': uses('stock') })
  const base = put({
    'docs/a.md': 'x\n', 'docs/b.md': 'sale.go\n', 'tools/a.mjs': 'x()\n', 'internal/server/server.go': uses('sale'), 'internal/modules/stock/stock.go': 'package stock\n\nconst A = 1\n',
    'db/migrations/00006_stock_lots.sql': 'select 1;\n', 'db/migrations/00007_org_shops.sql': 'select 1;\n',
  })
  const found = related(w.root, { base, changed, callers: ['internal/server/server.go'] }, since)
  const [migration, doc, sale, user] = changed
  const of = (theirs, why) => found.filter((p) => p.theirs === theirs && p.why.includes(why)).flatMap((p) => p.ours)
  assert.deepEqual(of('tools/a.mjs', 'ตัวด่าน'), changed)
  assert.deepEqual(of('docs/a.md', 'ไฟล์เดียวกัน'), [doc])
  assert.deepEqual(of('internal/server/server.go', 'เรียกใช้ของที่งานนี้แก้'), [migration, sale])
  assert.deepEqual(of('db/migrations/00006_stock_lots.sql', 'ทั้งคู่'), [migration])
  assert.deepEqual(of('db/migrations/00007_org_shops.sql', 'สาขาใด'), changed)
  assert.deepEqual(of('internal/modules/stock/stock.go', 'งานนี้เรียกใช้'), [user])
  assert.deepEqual(of('internal/server/server.go', 'เอ่ยชื่อ'), [sale])
  assert.deepEqual(of('docs/b.md', ''), [])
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

test('merge/S21 a reviewer learns what make merge cannot read in the report', (t) => {
  const who = 'code-review'
  const said = (body, end = closing(who)) => wrongIn(`${body}\n${end}\n`, who)
  assert.deepEqual(said('ต้องแก้ 1: ยอดผิด\nสรุป: ต้องแก้ 1 · จดไว้ 0'), [])
  assert.deepEqual(said('ปิดแล้ว: ต้องแก้ 1 ยอดผิด\nต้องแก้: ไม่มี\nสรุป: ต้องแก้ 0 · จดไว้ 0'), [])
  for (const [body, end, ...wrong] of [
    ['สรุป: ต้องแก้ 0 · จดไว้ 0', closing('security-reviewer'), /บรรทัดสุดท้าย/],
    ['ไม่มีข้อที่พบ', closing(who), /ไม่มีบรรทัด "สรุป/],
    ['ต้องแก้ 1: ก\nต้องแก้ 2: ข\nสรุป: ต้องแก้ 1 · จดไว้ 0', closing(who), /ต้องแก้ 1 แต่มี.* 2 บรรทัด/],
    ['**ต้องแก้** ยอดผิด\nสรุป: ต้องแก้ 0 · จดไว้ 0', closing(who), /^บรรทัด 1 .*ยอดผิด/],
  ]) {
    const found = said(body, end)
    assert.equal(found.length, wrong.length, found.join('\n'))
    wrong.forEach((w, i) => assert.match(found[i], w))
  }

  const folder = mkdtempSync(join(tmpdir(), 'pf-report-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const file = join(folder, `abc.def.${who}.md`)
  const text = `สรุป: ต้องแก้ 0 · จดไว้ 0\n${closing(who)}\n`
  writeFileSync(file, text)
  const run = (...args) => spawnSync(process.execPath, [join(root, 'tools/report.mjs'), ...args], { cwd: folder, encoding: 'utf8' })
  assert.deepEqual([run(file).status, run(file).stdout], [0, 'make merge อ่านไฟล์นี้ได้\n'])
  assert.equal(run().status, 1)
  writeFileSync(file, 'ร่าง\n')
  assert.equal(run(file).status, 1)
  assert.deepEqual([readdirSync(folder).length, readFileSync(file, 'utf8')], [1, 'ร่าง\n'])
})
