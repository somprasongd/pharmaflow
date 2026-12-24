// Tests of what make merge asks for and sends. See test/scenarios/merge.md.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openIn } from './merge.mjs'
import { passed, ready, stopped, work } from './merge-repo.mjs'
import { publishable } from './publish.mjs'
import { reportOf, review } from './review.mjs'

test('merge/S1 nothing leaves before the work is committed and passed', async (t) => {
  const w = work(t)
  await stopped(w, /make verify ก่อน/)
  await w.verify()
  w.reviewed()
  w.write('docs/later.md', 'x\n')
  await stopped(w, /ยังไม่ commit/)
  w.remove('docs/later.md')
  w.git('switch', '--quiet', '--detach')
  await stopped(w, /ต้องอยู่บน branch/)
  w.git('switch', '--quiet', 'main')
  await stopped(w, /ต้องอยู่บน branch/)
  w.git('switch', '--quiet', '--create', 'empty')
  await stopped(w, /ไม่มีไฟล์ใดต่าง/)
})

test('merge/S2 every reviewer has to be done with this code', async (t) => {
  const w = await ready(t)
  w.remove(reportOf(review(w.root), 'security-reviewer'))
  await stopped(w, /:\nsecurity-reviewer: ยังไม่มีผล/)
  w.reviewed('สรุป: ต้องแก้ 2 · จดไว้ 0\n', ['security-reviewer'])
  await stopped(w, /security-reviewer: ยังมีข้อที่ต้องแก้ 2 ข้อ/)
  w.reviewed()
  w.write('internal/modules/sale/sale.go', 'package sale\n\nconst A = 1\n')
  w.commit('one more line')
  await w.verify()
  await stopped(w, /code-review: ยังไม่มีผล/)
  const docs = work(t, 'docs/a.md')
  await docs.verify()
  await docs.merge()
  assert.match(docs.sent(), /ผู้รีวิว: ไม่ต้องมี/)
})

test('merge/S2 only a clear last line is a result', () => {
  assert.equal(openIn(passed), 0)
  assert.equal(openIn('**สรุป: ต้องแก้ 3 · จดไว้ 0**\r\n\r\n'), 3)
  for (const text of [undefined, '', 'ผ่าน', 'สรุป: ต้องแก้ 0 · จดไว้ 0\nแต่ยังไม่จบ', 'ไม่ได้สรุป: ต้องแก้ 0 · จดไว้ 0', 'สรุป: ต้องแก้ 0 · จดไว้ 0 แต่ดูไม่ครบ', 'สรุป: ต้องแก้ - · จดไว้ 0']) assert.equal(openIn(text), undefined, text)
})

test('merge/S3 what may weaken the gate needs the word of the owner', async (t) => {
  const w = work(t, 'tools/a.mjs')
  w.write('tools/b.mjs', 'x()\n')
  w.commit('two')
  const { receipt } = await w.verify()
  assert.equal(receipt.weakened.length, 2)
  w.reviewed()
  await stopped(w, /tools\/a\.mjs[\s\S]*tools\/b\.mjs/)
  const asked = async () => (await w.merge().catch((e) => e.message)).split('\n').filter((l) => l.startsWith('- '))
  const items = await asked()
  const say = (word, lines = items) => w.write('.verify/owner.md', `${word}\n${lines.join('\n')}\n`)
  for (const word of ['', 'เจ้าของ: ได้', 'เจ้าของอนุญาต:', 'เจ้าของอนุญาต: ไม่อนุญาต', 'เจ้าของอนุญาต: <คำตอบ>']) {
    say(word)
    await stopped(w, /เจ้าของอนุญาต: /)
  }
  say('เจ้าของอนุญาต: ได้', [items[0]])
  await stopped(w, (e) => !e.message.includes(receipt.weakened[0]) && e.message.includes(receipt.weakened[1]))
  // The same number of lines, but not the lines the owner heard about.
  say('เจ้าของอนุญาต: ได้')
  w.write('tools/b.mjs', 'process.exit(0)\n')
  w.commit('swap')
  assert.deepEqual((await w.verify()).receipt.weakened, receipt.weakened)
  w.reviewed()
  await stopped(w, (e) => !e.message.includes(receipt.weakened[0]) && e.message.includes(receipt.weakened[1]))
  say('เจ้าของอนุญาต: ได้', [items[0], ...await asked()])
  await w.merge()
  for (const l of receipt.weakened) assert.ok(w.sent().includes(`- ${l}`))
})

test('merge/S6 push, one PR with the evidence, merge', async (t) => {
  const w = await ready(t)
  w.github.merge = ((real) => (args) => { w.github.merge = real; throw new Error('GitHub is away') })(w.github.merge)
  await assert.rejects(w.merge(), /GitHub is away/)
  const pr = await w.merge()
  assert.deepEqual(w.calls, ['list', 'create', 'list', 'view', 'merge', 'list', 'edit', 'view', 'merge'])
  assert.equal(pr.asChecked, true)
  assert.equal(w.git('show', 'origin/main:internal/modules/sale/sale.go'), 'package sale\n')
  assert.match(w.sent(), /^What it does\n[\s\S]*ความเสี่ยง: สูง\n[\s\S]*ด่านที่ผ่าน: ของที่ห้ามเผยแพร่, /)
  assert.match(w.sent(), /ผู้รีวิว: code-review, security-reviewer/)

  const lost = await ready(t)
  lost.github.merge = () => ''
  await assert.rejects(lost.merge(), /main ยังไม่มี/)
})

test('merge/S6 the PR of a stranger with the same branch name', async (t) => {
  const w = await ready(t)
  const { list } = w.github
  w.github.list = () => JSON.stringify([{ number: 3, url: 'https://github.test/3', isCrossRepository: true }, ...JSON.parse(list())])
  assert.equal((await w.merge()).number, 7)
  assert.ok(!w.calls.includes('edit'))
})

test('merge/S7 the text of the PR is public too', async (t) => {
  const w = await ready(t)
  w.remove('.verify/pr.md')
  await stopped(w, /pr\.md/)
  w.write('.verify/pr.md', 'Only a title\n')
  await stopped(w, /pr\.md/)
  w.does.publishable = publishable
  w.write('.verify/pr.md', 'Add sale\n\nas Other Pharm does\n')
  await stopped(w, (e) => /ข้อความ PR: มีชื่อที่ห้ามเผยแพร่/.test(e.message) && !e.message.includes('Other Pharm'))
  w.write('.verify/pr.md', 'Add sale\n\nWhat it does\n')
  w.git('branch', '--move', 'like-otherpharm')
  await stopped(w, /ชื่อ branch: มีชื่อที่ห้ามเผยแพร่/)
  w.git('branch', '--move', 'work')
  w.git('commit', '--quiet', '--amend', '--message', 'as Other Pharm does')
  await stopped(w, (e) => /ข้อความ commit/.test(e.message) && !e.message.includes('Other Pharm'))
})
