// Tests of what make merge asks for and sends. See test/scenarios/merge.md.
import assert from 'node:assert/strict'
import { readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { ask } from './ask.mjs'
import { leftToTick, questions, resultOfMain } from './merge.mjs'
import { passed, ready, stopped, work } from './merge-repo.mjs'
import { publishable } from './publish.mjs'
import { closedBy, oddLines, openIn, pointsIn, reportOf, review, writeBrief } from './review.mjs'
import { root } from './run.mjs'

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
  // The number that the reviewer gives is not that of the findings in the report.
  w.reviewed(`ต้องแก้ 1: a.go:1 ผิด\n**ต้องแก้ 2:** b.go:2 ผิด\n${passed}`, ['security-reviewer'])
  await stopped(w, /security-reviewer: จำนวนไม่ตรงกัน บรรทัดสรุปบอกว่าต้องแก้ 0 ข้อ แต่มีบรรทัด "ต้องแก้ <เลข>:" 2 บรรทัด ใน /)
  w.reviewed('ต้องแก้ 1: a.go:1 ผิด\nสรุป: ต้องแก้ 2 · จดไว้ 0\n', ['security-reviewer'])
  await stopped(w, /ยังมีข้อที่ต้องแก้ 2 ข้อ · จำนวนไม่ตรงกัน .* 1 บรรทัด ใน /)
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

test('merge/S16 a finding in another form is not passed over', async (t) => {
  const w = await ready(t)
  const forms = ['[ต้องแก้] a.go:12 ผิด', '**[ต้องแก้]** ยอดผิด', '> ต้องแก้ 1: a.go:12 ผิด', '1. ต้องแก้ 1: ผิด', '1. ต้องแก้ a.go:12', '- [ต้องแก้ 1] ผิด', '**ต้องแก้** `a.go:12` ผิด', '- **ต้องแก้ 1** — ผิด',
    '| ต้องแก้ 1 | ผิด |', '| 1 | ต้องแก้ | a.go:12 | ผิด |', '| a.go:12 | ต้องแก้ | ผิด |', '| **ต้องแก้** | ผิด | a.go:12 |', 'ต้องแก้: tools/a b.mjs:12 ผิด', 'ต้องแก้ 1 : ผิด', 'ต้องแก้ ๑: ผิด', 'ต้องแก้ข้อ 1: ผิด', 'ต้องแก้ 1. ผิด', '+ ต้องแก้ 1: ผิด', '[ต้องแก้] ไม่มีการตรวจสิทธิ์']
  for (const form of forms) assert.deepEqual(oddLines(`# ผล\n\n${form}\n${passed}`), [3], form)
  const said = ['ต้องแก้ 1 ปิดแล้ว', '- ต้องแก้ 1 ปิดแล้ว: ดู a.go:12', '**ต้องแก้ 1** ปิดแล้ว', 'ต้องแก้ 1, 2 และ 3 ของรอบก่อนปิดแล้ว', 'ต้องแก้ 2 ข้อของรอบก่อนปิดแล้ว', '| ต้องแก้ 1 | a.go:12 | ปิดแล้ว |', '| ต้องแก้ | จดไว้ |', '| ต้องแก้ | 0 |', '## ต้องแก้', '**ต้องแก้:** ไม่มี', '[ต้องแก้] ไม่มี', 'ข้อ [ต้องแก้] ของรอบก่อน: a.go:12 ปิดแล้ว', 'ปิดแล้ว: ต้องแก้ 1: a.go:12', 'สรุป: ต้องแก้ 0 · จดไว้ 2', 'ต้องแก้ <เลข>: คือรูปแบบ']
  for (const line of [...said, 'ต้องแก้ 1: a.go:12 ผิด', '- **ต้องแก้ 1:** a.go:12']) assert.deepEqual(oddLines(line), [], line)
  w.reviewed(`${forms[0]}\n\n${forms[2]}\n${passed}`, ['security-reviewer'])
  await stopped(w, /:\nsecurity-reviewer: รูปแบบของข้อที่ต้องแก้ผิดที่บรรทัด 1, 3 .*"ต้องแก้ <เลข>: ".* ใน \.verify/)
  w.reviewed(`${said.join('\n')}\n${passed}`)
  await w.merge()
})

test('merge/S17 the word without a number is a finding too, unless the line says it is closed', async (t) => {
  const open = ['**ต้องแก้** ยอดเงินผิด', '**ต้องแก้**: ไม่ตรวจสิทธิ์', 'ต้องแก้: ยอดผิดเมื่อคืนของ a.go:12', 'ต้องแก้ 1 ยอดเงินผิด', 'ต้องแก้ไข 1: a.go:12 ผิด', '### ต้องแก้ 1',
    '| 1 | ต้องแก้ | ยอดเงินผิด |', '| 1 | ต้องแก้ | สิทธิ์ |', '| 1 | **ต้องแก้ 1** | สิทธิ์ |', 'ข้อ 1 ต้องแก้: a.go:12 ผิด', 'ข้อที่ต้องแก้ 1: a.go:12', 'ระดับ: ต้องแก้ a.go:12', '- **ความรุนแรง:** ต้องแก้', 'a.go:12 [ต้องแก้] ผิด',
    // Closed in part, or closed only in what it says is wrong.
    'ต้องแก้ 1 ปิดแล้วบางส่วน ยังเหลือ a.go:12', 'ต้องแก้ 1 (a.go:12) ปิดแล้ว แต่ b.go:3 ค้าง', '| ต้องแก้ 1 | a.go:12 | ปิดแล้วบางส่วน |', 'ต้องแก้: บิลที่ปิดแล้วแก้ได้', '[ต้องแก้] a.go:12 ไม่กันบิลที่ปิดแล้ว', '| 1 | ต้องแก้ | บิลที่ปิดแล้ว |', '~~ต้องแก้ 1: ผิด~~ ปิดแล้วบางส่วน']
  for (const line of open) assert.deepEqual(oddLines(`# ผล\n\n${line}\n${passed}`), [3], line)
  const closed = ['ต้องแก้ 1 (a.go:12) ปิดแล้ว', 'ต้องแก้ 1 `web/src/a b.ts:12-14` ปิดแล้ว', 'ต้องแก้ 1 — แก้แล้ว', '~~ต้องแก้ 1: ผิด~~ ปิดแล้ว', '| ต้องแก้ 1 | a.go:12 | ปิดแล้วใน abc |', '| 1 | ต้องแก้ | a.go:12 | แก้แล้ว |', 'ข้อที่ต้องแก้ 1 (a.go:12) แก้แล้วใน abc']
  const other = ['## ต้องแก้ (2)', '## 2. ต้องแก้', '- ต้องแก้: 0', '| ข้อ | ต้องแก้ | สถานะ |\n|---|:---:|---|', '| code-review | ต้องแก้ 0 | จดไว้ 14 |', '- **ต้องแก้** = ความรุนแรงสูงขึ้นไป', 'ข้อที่ต้องแก้: ไม่มี', 'ไม่พบข้อที่ต้องแก้ก่อน merge', 'ต้องแก้ก่อน merge ทุกข้อ', '- รอบก่อนต้องแก้ 1 (สิทธิ์): **ปิด** ดู a.go:12']
  for (const line of [...closed, ...other]) assert.deepEqual(oddLines(line), [], line)
  // What the reviewers are told to follow is no finding itself.
  for (const file of ['.claude/skills/review-change/SKILL.md', '.claude/agents/security-reviewer.md']) assert.deepEqual(oddLines(readFileSync(join(root, file), 'utf8')), [], file)
  const w = await ready(t)
  w.reviewed(`${open[0]}\n${closed[0]}\n${passed}`, ['security-reviewer'])
  await stopped(w, /รูปแบบของข้อที่ต้องแก้ผิดที่บรรทัด 1 .*"ปิดแล้ว: ต้องแก้ <เลข>"/)
  w.reviewed(`${[...closed, ...other].join('\n')}\n${passed}`)
  await w.merge()
})

test('merge/S18 a line that only says the level belongs to the finding above it', async (t) => {
  const point = 'ต้องแก้ 1: a.go:12 ผิด'
  const level = '[ต้องแก้] (A06, A10)'
  const report = (n, ...lines) => `${lines.join('\n')}\nสรุป: ต้องแก้ ${n} · จดไว้ 3\nตรวจทานแล้ว: security-reviewer\n`
  const odd = (...lines) => oddLines(report(1, ...lines))
  for (const l of [level, '[ต้องแก้] (A06, A10 และกติกา "ค่าที่ไม่รู้เป็น null และแสดงว่า ไม่ทราบ")', '**[ต้องแก้]** (A06)', '`[ต้องแก้]` (A01 สิทธิ์ · A06:2025 ออกแบบ)', 'ต้องแก้ (A09 log)', '[ต้องแก้] (A06, A10 ผิดปกติ, สูง)']) {
    for (const between of [[], [''], ['เกิดเมื่อ: ค้นด้วยชื่อ']]) {
      assert.deepEqual(odd(point, ...between, l, 'หลักฐาน: a.go:12'), [], l)
      assert.deepEqual(pointsIn(report(1, point, ...between, l)), ['a.go:12 ผิด'], l)
      // The last line counts another number of findings than those with one.
      for (const n of [0, 2]) assert.deepEqual(oddLines(report(n, point, ...between, l)), [2 + between.length], l)
    }
    // Under nothing, too far away, and as the head of what follows.
    assert.deepEqual(odd(l, point), [1], l)
    assert.deepEqual(odd(point, '', 'ทำได้อย่างไร: ค้น', l), [4], l)
    assert.deepEqual(odd(point, l, 'b.go:3 ใครก็ลบได้'), [2], l)
  }
  // Another finding without a number, above the level or anywhere below it, however it names its file.
  const others = ['b.go:3 ใครก็ลบได้', 'Makefile:70 ใครก็รันได้', 'Dockerfile:3 รันเป็น root', 'web/src/routes/[id].tsx:3 ผิด', 'ไฟล์ b.go:3 ผิด', '`Makefile` บรรทัด 70 ผิด', 'ใครก็ลบบิลได้ที่ b.go:3', 'ใครก็ลบบิลได้', 'ข้อ 2: ใครก็ลบได้', '**ข้อ 2** ใครก็ลบได้', '2. ใครก็ลบได้', '- ใครก็ลบได้', '* Makefile:70 ผิด', '+ ผิด', '| 2 | Makefile:70 | ผิด |', '---', '### ใครก็ลบได้', '## Makefile:70 ผิด', '## จดไว้ Makefile:70', '## ขอบเขตของสิทธิ์ผิด', 'หลักฐาน a.go:12']
  for (const other of others) {
    assert.deepEqual(odd(point, other, level), [3], other)
    for (const under of [[], [''], ['หลักฐาน: a.go:12'], ['', 'ทำได้อย่างไร: ค้น', '- **หลักฐาน:** a.go:12', '']]) {
      assert.deepEqual(odd(point, '', level, ...under, other), [3], other)
      assert.equal(pointsIn(report(1, point, '', level, ...under, other)), undefined, other)
    }
  }
  for (const between of ['ปิดแล้ว: ต้องแก้ 2: a.go:12', 'จดไว้ 1: a.go:12', '[จดไว้] a.go:12', '## ข้อที่พบ', level]) assert.ok(odd(point, between, level).includes(3), between)
  // What ends the finding: the next one and the parts that a report has.
  for (const end of ['จดไว้ 1: Makefile:70 ช้า', '[จดไว้] b.go:3 ช้า', '- **จดไว้ 1:** ช้า', 'ปิดแล้ว: ต้องแก้ 2', '## จดไว้', '## ข้อที่ตรวจ', '## รายการอาจลดด่าน', '## ไม่ได้ตรวจ', '## ขอบเขต', '## ส่วนอื่นที่เปลี่ยน']) assert.deepEqual(odd(point, '', level, 'ทำได้อย่างไร: ค้น', '', end, 'b.go:3 ช้า'), [], end)
  assert.deepEqual(oddLines(report(2, point, '', level, 'หลักฐาน: a.go:12', '', 'ต้องแก้ 2: Makefile:70 ผิด', level)), [])
  assert.deepEqual(odd(point, 'ปิดแล้ว: ต้องแก้ 2', '', level), [4])
  for (const more of ['[ต้องแก้] (A06) ใครก็ลบได้', '[ต้องแก้] (A06 ใครก็ลบได้)', '[ต้องแก้] (A06, b.go:3)', '[ต้องแก้] (A06 และกติกา "b.go:3")', '[ต้องแก้] (A06 และกติกา "ห้ามลบ" ใครก็ลบได้)', '[ต้องแก้] ยอดผิด (A06)', '[ต้องแก้] (สิทธิ์)', '- [ต้องแก้] (A06)', '### ต้องแก้ (A06)', '[ต้องแก้]', '[ต้องแก้ 2] (A06)']) assert.deepEqual(odd(point, more), [2], more)
  const w = await ready(t)
  // The finding itself still counts, and a level without one stops with how to write it.
  w.reviewed(`${point}\n\n${level}\nสรุป: ต้องแก้ 1 · จดไว้ 0\n`, ['security-reviewer'])
  await stopped(w, (e) => /ยังมีข้อที่ต้องแก้ 1 ข้อ ใน /.test(e.message) && !e.message.includes('รูปแบบ'))
  w.reviewed(`${level}\n${passed}`, ['security-reviewer'])
  await stopped(w, /รูปแบบของข้อที่ต้องแก้ผิดที่บรรทัด 1 .*บอกระดับ.*ใต้บรรทัด/)
})

test('merge/S20 every way to name a file is read before the word', async (t) => {
  const places = ['a.go:70', 'Makefile:70', '`Makefile:70`', '- **Dockerfile:3**', 'web/src/routes/[id].tsx:3', '[id].tsx:3-9', 'ไฟล์ b.go:3', 'ไฟล์ Makefile:70', 'เอกสาร/ราคา.md:4', 'Makefile บรรทัด 70', 'Makefile:70 และ Dockerfile:3', 'Makefile:70, a.go:12', '> Makefile:70']
  for (const place of places) {
    for (const says of ['[ต้องแก้] ใครก็รันได้', '— **ต้องแก้** ผิด', 'ต้องแก้ 1: ผิด']) assert.deepEqual(oddLines(`${place} ${says}\n${passed}`), [1], place)
    for (const says of ['ใครก็รันได้', '[จดไว้] ผิด', 'ต้องแก้ 1 ปิดแล้ว', '[ต้องแก้] ไม่มี', 'ต้องแก้ก่อน merge']) assert.deepEqual(oddLines(`${place} ${says}\n${passed}`), [], `${place} ${says}`)
  }
  // A level that was read before a longer place was known is still read.
  for (const line of ['ระดับ:1 ต้องแก้', 'ข้อ:1 ต้องแก้', '10:30 ต้องแก้ ผิด']) assert.deepEqual(oddLines(line), [1], line)
  const w = await ready(t)
  w.reviewed(`Makefile:70 [ต้องแก้] ใครก็รันได้\n${passed}`, ['security-reviewer'])
  await stopped(w, /รูปแบบของข้อที่ต้องแก้ผิดที่บรรทัด 1 /)
})

test('merge/S15 an issue that people still have to check stays open', async (t) => {
  const w = await ready(t)
  const labels = { 5: ['bug'], 6: ['bug', 'needs-pharmacist'], 7: ['Needs-Hardware'], 8: [] }
  const read = []
  w.github.issue = (args) => { read.push(args[2]); return JSON.stringify({ labels: (labels[args[2]] ?? assert.fail('no such issue')).map((name) => ({ name })) }) }
  const say = (text, title = 'Add sale') => w.write('.verify/pr.md', `${title}\n\nWhat it does\n${text}\n`)
  // Nothing is sent, and GitHub is only asked about issues.
  const stops = async (why) => {
    w.calls.length = 0
    await assert.rejects(w.merge(), why)
    assert.equal(w.onGitHub('work'), '')
    assert.ok(w.calls.every((c) => c === 'issue'), w.calls.join())
  }
  // A report about the claims comes first, so this is the text that the reviewers were told about.
  const told = (...text) => { say(...text); w.reviewed() }
  told('Closes #5 and closes #6')
  await stops((e) => /#6 .*needs-pharmacist/.test(e.message) && /Part of #6/.test(e.message) && !e.message.includes('#5'))
  told('Closes https://github.com/somprasongd/pharmaflow/issues/7')
  await stops(/#7 .*needs-hardware/i)
  told('', 'Fix #7')
  await stops(/#7 .*needs-hardware/i)
  told('Closes #9')
  await stops(/ป้ายของ issue #9 ไม่ได้: .*no such issue/)
  for (const answer of ['no', '{}', '{"labels":[{}]}', 'null']) {
    const { issue } = w.github
    w.github.issue = () => answer
    await stops(/ป้ายของ issue #9 ไม่ได้: /)
    w.github.issue = issue
  }
  read.length = 0
  told('Closes #5\nPart of #6')
  await w.merge()
  assert.deepEqual(read, ['5', '5', '6'], 'the labels, and after the merge the boxes')

  const c = await ready(t)
  c.github.issue = w.github.issue
  c.git('commit', '--quiet', '--amend', '--message', 'Add sale\n\nResolves #6')
  await assert.rejects(c.merge(), /#6 .*needs-pharmacist/)
  assert.equal(c.onGitHub('work'), '')
})

test('merge/S12 a report counts when its reviewer has closed it', async (t) => {
  const w = await ready(t)
  const now = review(w.root)
  const [code, security] = ['code-review', 'security-reviewer'].map((who) => reportOf(now, who))
  // What a helper of either reviewer leaves behind, and what someone else signed.
  for (const [file, who, end] of [[code, 'code-review', ''], [security, 'security-reviewer', ''], [security, 'security-reviewer', 'ตรวจทานแล้ว: code-review\n']]) {
    w.reviewed()
    w.write(file, `${passed}${end}`)
    await stopped(w, (e) => e.message.includes(`${who}: ผู้รีวิวยังตรวจทานไม่จบ ${file}`) && e.message.includes(`รอ ${who} ตรวจทาน`) && !e.message.includes(`${who === 'code-review' ? 'security-reviewer' : 'code-review'}: `))
  }
  w.reviewed()
  // The same report still counts after main moved, and only when it is closed.
  w.write(code, passed)
  w.onMain({ 'docs/other.md': 'x\n' })
  await stopped(w, /code-review: ผู้รีวิวยังตรวจทานไม่จบ/)
  w.reviewed()
  await w.merge()
  assert.equal(openIn(`${passed}**ตรวจทานแล้ว: code-review**\r\n`), 0)
  assert.ok(closedBy(`${passed}**ตรวจทานแล้ว: code-review**\r\n`, 'code-review'))
  for (const text of [undefined, '', passed, `ตรวจทานแล้ว: code-review\n${passed}`, `${passed}ยังไม่ได้ตรวจทานแล้ว: code-review`, `${passed}ตรวจทานแล้ว: code-review\nเพิ่มทีหลัง`]) assert.ok(!closedBy(text, 'code-review'), text)
})

test('merge/S13 merge/S25 what GitHub found last in main is told and stops nothing', async (t) => {
  const run = (n, conclusion, status = 'completed') => ({ status, conclusion, url: `https://github.test/runs/${n}`, displayTitle: `Merge pull request #${n} from a/b` })
  const say = (...runs) => resultOfMain(() => JSON.stringify(runs))
  assert.match(say(run(8, 'success'), run(7, 'failure')), /ผ่าน: PR #8 https:\/\/github\.test\/runs\/8$/)
  assert.match(say(run(9, '', 'in_progress'), run(8, 'cancelled'), run(7, 'failure'), run(6, 'success')), /^เตือน: .*ไม่ผ่าน \(failure\): PR #7 https:\/\/github\.test\/runs\/7 · มีผลใหม่กว่าที่ยังรันอยู่/)
  for (const nothing of ['cancelled', 'skipped', 'neutral', 'stale']) {
    assert.match(say(run(8, nothing), run(7, 'failure')), /^เตือน: .*PR #7 /, nothing)
    assert.match(say(run(8, nothing)), /^ไม่ทราบผลตรวจของ main/, nothing)
  }
  assert.match(say(run(8, 'timed_out')), /ไม่ผ่าน/)
  assert.match(say({ ...run(8, 'failure'), displayTitle: 'Fix main' }), /"Fix main" https/)
  for (const text of [say(), say(run(9, '', 'queued')), resultOfMain(() => 'no'), resultOfMain(() => { throw new Error('away') })]) assert.match(text, /^ไม่ทราบผลตรวจของ main/)
  // merge/S25
  const stopped = (minutes) => ({ ...run(8, 'cancelled'), startedAt: '2027-01-01T06:19:22Z', updatedAt: new Date(Date.parse('2027-01-01T06:19:22Z') + minutes * 60_000).toISOString() })
  assert.match(say(stopped(15), run(7, 'success')), /^เตือน: .*ไม่ผ่าน \(ถูกหยุดก่อนจบ.*\): PR #8 /)
  assert.match(say(stopped(2), run(7, 'success')), /^ผลตรวจล่าสุดของ main ผ่าน: PR #7 /)
  const w = await ready(t)
  w.github.run = () => JSON.stringify([run(7, 'failure')])
  assert.equal((await w.merge()).number, 7)
  assert.ok(w.lines.findIndex((l) => l.startsWith('เตือน: ')) < w.lines.findIndex((l) => l.startsWith('merge แล้ว')))
  assert.match(w.lines.join('\n'), /ไม่ผ่าน \(failure\): PR #7/)
})

test('merge/S14 boxes that the PR ticked and the issue did not', async (t) => {
  const issues = { 5: '- [ ] ขายได้\n- [ ] คืนได้\n- [x] พิมพ์ได้\n', 6: '- [x] ครบ\n' }
  const asked = []
  const gh = (args) => { asked.push(args.slice(0, 2).join(' ')); return JSON.stringify({ body: issues[args[2]] ?? assert.fail('no such issue') }) }
  const some = leftToTick('Part of #5\n- [x] ขายได้\n- [ ] คืนได้\n- [x] พิมพ์ได้\n', gh)
  assert.match(some, /^#5 ยังไม่ติ๊ก 1 ข้อ[^\n]*\n- \[ \] ขายได้$/)
  assert.match(leftToTick('Fixes #5', gh), /#5 ยังไม่ติ๊ก 2 ข้อ[^\n]*\n- \[ \] ขายได้\n- \[ \] คืนได้$/)
  assert.match(leftToTick('Closes #6\n- [x] ครบ', gh), /^#6 ไม่มีข้อ[^\n]*$/)
  assert.match(leftToTick('Part of #5\n- [x] ขายได้แล้ว', gh), /ไม่มีข้อความเดียวกันใน issue[^\n]*\n- ขายได้แล้ว$/)
  assert.match(leftToTick('Part of #9\n- [x] ขายได้', gh), /^อ่าน issue #9 ไม่ได้[^\n]*$/)
  assert.match(leftToTick('no issue', gh), /ไม่รู้ว่าเป็นงานของ issue ใด/)
  assert.deepEqual([...new Set(asked)], ['issue view'])
  // An issue that cannot be read does not undo the merge.
  const w = work(t)
  w.write('.verify/pr.md', 'Add sale\n\nPart of #9\n- [x] ขายได้\n')
  await w.verify()
  w.reviewed()
  assert.equal((await w.merge()).asChecked, true)
  assert.match(w.lines.at(-1), /อ่าน issue #9 ไม่ได้/)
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

test('merge/S3 the word of the owner is about what the work changes', async (t) => {
  const w = await ready(t)
  const lines = Array.from({ length: 40 }, (_, i) => `line ${i}`)
  const tree = (changes) => {
    writeFileSync(join(w.root, 'tools/x.mjs'), Object.entries(changes).reduce((all, [i, text]) => all.with(Number(i), text), lines).join('\n'), 'latin1')
    w.git('add', '--all')
    return w.git('write-tree').trim()
  }
  const ask = (before, after) => questions(w.root, { base: tree(before), tree: tree({ ...before, ...after }), changed: ['tools/x.mjs'], weakened: ['tools/x.mjs: 1'] })[0]
  w.write('tools/a.mjs', 'x\n')
  const first = ask({}, { 20: 'mine' })
  assert.match(first, /^tools\/x\.mjs: 1 \[[0-9a-f]{12}\]$/)
  assert.equal(ask({ 2: 'main' }, { 20: 'mine' }), first, 'main changed another part of the file')
  assert.notEqual(ask({ 19: 'main' }, { 20: 'mine' }), first, 'main changed the line above')
  assert.notEqual(ask({ 22: 'main' }, { 20: 'mine' }), first, 'main changed a line just below')
  assert.notEqual(ask({}, { 20: 'other' }), first)
  assert.notEqual(ask({}, { 20: 'a\x80' }), ask({}, { 20: 'a\xff' }), 'other bytes that are not text')
  // Two places that look the same, as two jobs of a workflow do. The name of the function above is not looked at.
  const jobs = Object.fromEntries(lines.map((_, i) => [i, i % 10 ? `  - step ${i % 10}` : 'job:']))
  assert.notEqual(ask(jobs, { 15: '' }), ask(jobs, { 25: '' }), 'the same change in another place')
  // Another place like it, and the change now there: the number of such places tells them apart.
  const two = Object.fromEntries(lines.map((_, i) => [i, i < 10 ? `line ${i}` : jobs[i]]))
  assert.notEqual(ask(two, { 15: '' }), ask(jobs, { 5: '' }), 'main added a place that looks the same')
  // Git may be set to write an empty line of the file in another way.
  w.git('config', 'diff.suppressBlankEmpty', 'true')
  const blank = Object.fromEntries(lines.map((_, i) => [i, i % 10 === 4 ? '' : jobs[i]]))
  assert.notEqual(ask(blank, { 15: 'x' }), ask(blank, { 25: 'x' }), 'the same change in another place, next to an empty line')
  assert.notEqual(ask({}, { 20: 'a\r@@ -1 b' }), ask({}, { 20: 'a\r@@ -1 c' }), 'a line of the change that looks like the start of a part')
  assert.equal(ask({ ...jobs, 10: 'job(a):' }, { 15: '' }), ask(jobs, { 15: '' }), 'main changed the line that names this part')
  assert.notEqual(ask({}, { 20: 'mine', 30: 'more' }), first)
})

test('merge/S19 the questions for the owner are told and nothing is sent', async (t) => {
  const w = work(t, 'tools/a.mjs')
  w.write('tools/b.mjs', 'x()\n')
  w.commit('two')
  assert.throws(() => ask(w.root), /make verify/)
  await w.verify()
  w.reviewed()
  const state = () => [w.git('rev-parse', 'HEAD'), w.git('status', '--porcelain'), w.onGitHub('work'), w.onGitHub('main'), w.calls.join()]
  const before = state()
  const listed = (text) => text.split('\n').filter((l) => l.startsWith('- '))
  const items = listed(ask(w.root))
  assert.equal(items.length, 2)
  assert.deepEqual(items, listed((await w.merge().catch((e) => e)).message))
  // With the word of the owner make merge would go on. This does not.
  w.write('.verify/owner.md', `เจ้าของอนุญาต: ได้\n${items[0]}\n`)
  const [open, allowed] = ask(w.root).split('อนุญาตแล้ว')
  assert.deepEqual([listed(open), listed(allowed)], [[items[1]], [items[0]]])
  assert.deepEqual(listed(open), listed((await w.merge().catch((e) => e)).message))
  w.write('.verify/owner.md', `เจ้าของอนุญาต: ได้\n${items.join('\n')}\n`)
  assert.deepEqual(listed(ask(w.root)), items)
  assert.ok(!ask(w.root).includes('ขยับ'))
  w.onMain({ 'docs/other.md': 'x\n' })
  assert.match(ask(w.root), /main ขยับ.*อาจต่าง/)
  assert.deepEqual(listed(ask(w.root)), items)
  assert.deepEqual(state().toSpliced(3, 1), before.toSpliced(3, 1))
  w.git('remote', 'set-url', 'origin', `${w.remote}-gone`)
  assert.match(ask(w.root), /ติดต่อ GitHub ไม่ได้/)
  const none = await ready(t)
  assert.match(ask(none.root), /^ไม่มีรายการที่อาจลดด่าน/)
  none.git('reset', '--quiet', '--hard', 'origin/main')
  assert.throws(() => ask(none.root), /ไม่มีไฟล์ใดต่างจาก main/)
})

test('merge/S6 push, one PR with the evidence, merge', async (t) => {
  const w = await ready(t)
  w.github.merge = ((real) => (args) => { w.github.merge = real; throw new Error('GitHub is away') })(w.github.merge)
  await assert.rejects(w.merge(), /GitHub is away/)
  const pr = await w.merge()
  assert.deepEqual(w.calls, ['run', 'list', 'create', 'list', 'view', 'merge', 'run', 'list', 'edit', 'view', 'merge'])
  assert.equal(pr.asChecked, true)
  assert.equal(w.git('show', 'origin/main:internal/modules/sale/sale.go'), 'package sale\n')
  assert.match(w.sent(), /^What it does\n[\s\S]*ความเสี่ยง: สูง\n[\s\S]*ด่านที่ผ่าน: ของที่ห้ามเผยแพร่, /)
  assert.match(w.sent(), /ผู้รีวิว: code-review, security-reviewer/)

  const lost = await ready(t)
  lost.github.merge = () => ''
  await assert.rejects(lost.merge(), /main ยังไม่มี/)
})

test('merge/S10 what did not run is not among what passed', async (t) => {
  const go = work(t)
  const left = 'ข้าม แพ็กเกจ shop/other ที่เครื่องนี้ไม่มีไฟล์ให้รัน: a_linux.go'
  go.does.goTests = async () => `เฉพาะที่งานนี้กระทบ: other\n${left}`
  await go.verify()
  go.reviewed()
  await go.merge()
  assert.ok(go.sent().includes(`\n- การทดสอบ Go: ${left}\n`), go.sent())

  const w = work(t, 'docs/a.md')
  await w.verify()
  await w.merge()
  const [, ran] = /^- ด่านที่ผ่าน: (.+)$/m.exec(w.sent())
  assert.match(ran, /scenarios/)
  assert.ok(!ran.includes('ไม่ได้รัน'), ran)
  assert.match(w.sent(), /^- ไม่ได้รัน: การทดสอบ · งานนี้ไม่ได้แก้สิ่งที่การทดสอบเหล่านี้เห็น: Go และ เว็บ$/m)
})

test('merge/S11 what the PR says is done is what the reviewers were told', async (t) => {
  const w = work(t)
  const say = (text) => w.write('.verify/pr.md', `Add sale\n\n${text}\n`)
  say('Part of #7\n- [x] ขายได้\n- [ ] คืนได้')
  await w.verify()
  w.reviewed()
  const brief = `.verify/${review(w.root).tree}.review.md`
  say('Closes #7')
  await stopped(w, (e) => /code-review: .*ไม่ตรงกับใบสั่ง/.test(e.message) && e.message.includes('- เสร็จทุกข้อของ #7') && e.message.includes('- ยังไม่เสร็จ: คืนได้') && /make review/.test(e.message))
  // Another brief is not another review.
  utimesSync(join(w.root, brief), new Date(0), new Date(0))
  writeBrief(w.root, review(w.root))
  for (const who of ['code-review', 'security-reviewer']) utimesSync(join(w.root, reportOf(review(w.root), who)), new Date(1000), new Date(1000))
  await stopped(w, /code-review: .*เปลี่ยนหลังเขียนผล/)
  w.reviewed()
  w.github.issue = () => '{"labels":[]}'
  // The same brief again changes nothing.
  writeBrief(w.root, review(w.root))
  await w.merge()

  const none = await ready(t)
  none.remove(`.verify/${review(none.root).tree}.review.md`)
  await stopped(none, /ไม่มีใบสั่ง/)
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
