// make merge: sends the work on this branch to main, and only work that passed the gate, was reviewed
// and has the owner's word where it needs one (docs/design/11-ai-sdlc.md sections 2 and 4).
// What must hold is in test/scenarios/merge.md.
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { boxesOf } from './finish.mjs'
import { isDoc, isOrders, isTooling, partOf } from './impact.mjs'
import { publishable } from './publish.mjs'
import { briefed, callersIn, closedBy, closesIn, closing, issuesIn, oddLines, openIn, plain, pointLines, pointsOfIssue, reportOf, review } from './review.mjs'
import { needsPeople, soon } from './ready.mjs'
import { git, refuse, Refused, root as here } from './run.mjs'
import { takeTurn } from './turn.mjs'
import { changeSince, passFor, receiptFor, verify } from './verify.mjs'

const main = 'origin/main'
const read = (file) => (existsSync(file) ? readFileSync(file, 'utf8').replace(/^\ufeff/, '') : undefined)
const quietly = (run) => { try { return run() } catch { return undefined } }
const names = (text) => text.split('\0').filter(Boolean)
const list = (items) => items.map((i) => `- ${i}`).join('\n')

// What the reviewers wrote about other versions of the same work: Git makes this code out of that code and
// a newer main without help.
function earlier(root, work) {
  const files = readdirSync(join(root, '.verify')).map((f) => /^([0-9a-f]{40})\.([0-9a-f]{12})\.(.+)\.md$/.exec(f)).filter((m) => m && !work.base.startsWith(m[2]))
  const same = new Map()
  for (const [, tree, base] of files) {
    if (!same.has(tree + base)) same.set(tree + base, quietly(() => git(root, ['merge-tree', '--write-tree', `--merge-base=${base}^{tree}`, tree, `${work.base}^{tree}`])) === work.tree)
  }
  return files.filter(([, tree, base]) => same.get(tree + base)).map(([file, tree, base, who]) => ({ file: `.verify/${file}`, tree, base, who, ...resultIn(read(join(root, '.verify', file)), who) }))
}

const resultIn = (report, who) => ({ open: openIn(report), lines: pointLines(report), odd: oddLines(report), closed: closedBy(report, who) })

const isClean = (r) => r.closed && r.open === 0 && !r.lines && !r.odd.length

/**
 * Why the reports about an earlier version do not hold for this code, which Git made out of that version and a newer main
 * without a conflict. Undefined when they do. The gate has passed on this code by now. Whoever is not sure asks for a review.
 */
function lapsed(root, work, { tree, base: short }, before) {
  const missing = work.reviewers.filter((who) => !before.some((r) => r.tree === tree && r.base === short && r.who === who && isClean(r)))
  if (missing.length) return `${missing.join(' และ ')} ยังไม่ได้ตรวจชุดนั้นจนไม่มีข้อที่ต้องแก้ค้าง`
  // The files and what they were before the job, letter by letter. Main can have made a change of the job itself.
  const part = (from, to) => git(root, ['diff', '--raw', '--no-abbrev', '--no-renames', '-z', from, to])
  const base = quietly(() => git(root, ['rev-parse', '--verify', '--quiet', `${short}^{commit}`]))
  if (!base || !isIn(root, base, work.base) || part(base, tree) !== part(work.base, work.tree)) return 'ส่วนของงานไม่เหมือนเดิมทุกตัวอักษร'
  const then = quietly(() => JSON.parse(read(join(root, '.verify', `${tree}.json`))))
  const level = (risk) => ['high', 'normal', 'low'].indexOf(risk)
  if (then?.base !== base || level(then.risk) < 0 || level(work.risk) < level(then.risk)) return 'ความเสี่ยงสูงขึ้น หรือไม่มีใบผ่านของชุดนั้นให้เทียบ'
  if (touches(root, work, base)) return 'main แก้ส่วนงานเดียวกัน ของที่งานนี้ใช้หรือถูกใช้ หรือกติกาที่ใช้ตัดสิน'
}

// Whether this reviewer is done. Without a report about this code the newest one about the same work counts, unless it has lapsed.
function standing(root, work, who, before) {
  const file = reportOf(work, who)
  const report = read(join(root, file))
  const mine = before.filter((r) => r.who === who)
  const newest = mine.filter((r) => !mine.some((o) => o.base !== r.base && isIn(root, r.base, o.base)))
  const reports = report === undefined ? newest : [{ file, tree: work.tree, ...resultIn(report, who) }]
  const waits = reports.find((r) => !r.closed)
  if (waits) return { problem: `ผู้รีวิวยังตรวจทานไม่จบ ${waits.file} ไม่มีบรรทัดสุดท้าย "${closing(who)}" ให้รอ ${who} ตรวจทานทั้งไฟล์แล้วใส่เอง ห้ามใส่แทน` }
  const bad = reports.find((r) => !isClean(r))
  if (bad && bad.open === undefined) return { problem: `บรรทัดก่อนบรรทัดปิดท้ายไม่ใช่ "สรุป: ต้องแก้ <จำนวน> · จดไว้ <จำนวน>" ใน ${bad.file}` }
  if (bad) return { problem: [bad.open && `ยังมีข้อที่ต้องแก้ ${bad.open} ข้อ`, bad.open !== bad.lines && `จำนวนไม่ตรงกัน บรรทัดสรุปบอกว่าต้องแก้ ${bad.open} ข้อ แต่มีบรรทัด "ต้องแก้ <เลข>:" ${bad.lines} บรรทัด`, bad.odd.length && `รูปแบบของข้อที่ต้องแก้ผิดที่บรรทัด ${bad.odd.join(', ')} ให้ผู้รีวิวขึ้นต้นบรรทัดของข้อที่ยังไม่ปิดด้วย "ต้องแก้ <เลข>: " ของข้อที่ปิดแล้วด้วย "ปิดแล้ว: ต้องแก้ <เลข>" และของบรรทัดที่ไม่ใช่ข้อค้างด้วยคำอื่น บรรทัดบอกระดับเขียนแค่ข้อ OWASP เช่น "[ต้องแก้] (A06)" ติดใต้บรรทัดของข้อที่ยังไม่ปิด`].filter(Boolean).join(' · ') + ` ใน ${bad.file}` }
  const judged = reports.map((r) => ({ ...r, why: r.base && lapsed(root, work, r, before) }))
  const good = judged.find((r) => !r.why)
  return good ? { tree: good.tree, problem: toldOther(root, work, good) } : { problem: [`ยังไม่มีผลรีวิวของโค้ดชุดนี้ใน ${file}`, ...judged.map((r) => `ใช้ผลเดิมของ tree ${r.tree} ไม่ได้ เพราะ${r.why}`)].join(' · ') }
}

// Whether the reviewer was told that something else is done than the PR says now.
function toldOther(root, { claims }, report) {
  const { file, claims: told, at } = briefed(root, report.tree)
  if (!told) return `ไม่มีใบสั่ง ${file} ที่ผู้รีวิวใช้ ให้รัน make review แล้วให้ผู้รีวิวเขียนผลใหม่`
  const only = (a, b) => a.filter((c) => !b.includes(c))
  const [added, gone] = [only(claims, told), only(told, claims)]
  if (added.length || gone.length) return `ข้อที่บอกว่าเสร็จใน .verify/pr.md ไม่ตรงกับใบสั่ง ${file}${added.length ? `\nมีแต่ใน pr.md:\n${list(added)}` : ''}${gone.length ? `\nมีแต่ในใบสั่ง:\n${list(gone)}` : ''}\nให้แก้ pr.md ให้ตรงกับใบสั่ง หรือรัน make review แล้วให้ผู้รีวิวดูข้อที่เปลี่ยนและเขียนผลใหม่`
  if (at > statSync(join(root, report.file)).mtime) return `ข้อที่บอกว่าเสร็จในใบสั่ง ${file} เปลี่ยนหลังเขียนผล ให้ผู้รีวิวดูใบสั่งนั้นแล้วเขียนผลใหม่`
}

// The ways to name a file, or the Go package it is in or embedded in: from the top or from a folder on the
// way, by itself or with others as in ./internal/..., and with the backslashes of Windows, which code
// writes twice.
function namesOf(file) {
  if (!/\.go$|^(cmd|internal|db)\//.test(file)) return [basename(file)]
  const parts = dirname(file).split('/')
  const found = [basename(file), './...', 'pharmaflow/...']
  // A folder of one word, like db, is a word in much else.
  found.push(parts.length > 1 ? dirname(file) : `pharmaflow/${dirname(file)}`)
  if (parts[0] === 'db') found.push('./db', 'pharmaflow/db')
  for (let i = 0; i < parts.length; i++) {
    found.push(`./${parts.slice(i).join('/')}`)
    for (let j = i + 1; j <= parts.length; j++) found.push(`${i ? './' : ''}${parts.slice(i, j).join('/')}/...`)
  }
  return found.flatMap((n) => [n, n.replaceAll('/', '\\'), n.replaceAll('/', '\\\\')])
}

/** Whether main changed something since then that the reviewers of this work have to see. */
export function touches(root, { base, changed, callers }, since) {
  const moved = names(git(root, ['diff', '--name-only', '--no-renames', '-z', since, base]))
  const among = (files) => (f) => files.some((x) => x === f || (x.endsWith('/') && f.startsWith(x)))
  const isData = (f) => /^(db|api)\/|\.sql$/.test(f)
  // The gate ran again with the tools of main, and what a reviewer judges by is no tool.
  if (moved.some((f) => isTooling(f) && (isOrders(f) || !/^tools\//.test(f)))) return true
  const parts = new Set(changed.map(partOf).filter(Boolean))
  if (moved.some((f) => parts.has(partOf(f)))) return true
  if (moved.some(among([...changed, ...callers])) || (moved.some(isData) && changed.some(isData))) return true
  // These decide which shops everything sees, and nothing names or imports all of them.
  if (moved.some((f) => /^(db\/migrations\/\d+_(platform|org)_|internal\/platform\/db\/)/.test(f))) return true
  // What the API promises can change while the code that is made from it stays the same.
  const made = moved.includes('api/openapi.yaml') ? names(git(root, ['ls-tree', '-r', '--name-only', '-z', base, 'web/src/api/', 'internal/modules/'])).filter((f) => /^web\/src\/api\/|\/internal\/[a-z]+api\//.test(f)) : []
  if (changed.some(among(callersIn(root, [...moved, ...made])))) return true
  // Commands, settings and SQL name a file or its package without importing it, now or when it was reviewed.
  // Documents may.
  const code = moved.filter((f) => !isDoc(f) || isOrders(f)).flatMap((f) => [`${since}:${f}`, `${base}:${f}`])
  if (!code.length) return false
  const words = [...new Set(changed.flatMap(namesOf))].map((w) => w.replace(/[\\.^$*+?()[\]{}|]/g, '\\$&'))
  const text = execFileSync('git', ['cat-file', '--batch', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 29, input: `${code.join('\0')}\0` })
  // Git says of a file that is not there: <commit>:<file> missing.
  const missing = new Set(code.map((f) => `${f} missing`))
  return new RegExp(`(?<![\\w-])(${words.join('|')})(?![\\w-])`).test(text.split('\n').filter((l) => !missing.has(l)).join('\n'))
}

/**
 * What the owner is asked, each with a mark of what the work changes there and the lines around it: another
 * change is another question, and what main changes elsewhere in the file is not.
 */
export function questions(root, { base, tree, changed, weakened }) {
  return weakened.map((w) => {
    const file = changed.filter((f) => w.startsWith(`${f}: `)).sort((a, b) => b.length - a.length)[0]
    return `${w} [${createHash('sha256').update(file ? changeIn(root, base, tree, file) : tree).digest('hex').slice(0, 12)}]`
  })
}

// The change to one file without line numbers. Each part says instead which one it is of the places that
// look the same, as two jobs of a workflow can: moving a change there is another change.
function changeIn(root, base, tree, file) {
  // One character for each byte, so that no two files read the same.
  const bytes = (...args) => execFileSync('git', args, { cwd: root, encoding: 'latin1', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] })
  const before = (quietly(() => bytes('cat-file', 'blob', `${base}:${file}`)) ?? '').split('\n')
  const [head, ...parts] = bytes('-c', 'diff.suppressBlankEmpty=false', 'diff', '--text', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-color', '--unified=3', '--src-prefix=a/', '--dst-prefix=b/', base, tree, '--', `:(literal)${file}`).split(/(?<=\n)(?=@@ )/)
  return [head.replace(/(?<=\n)index [^\n]*\n/, ''), ...parts.map((part) => {
    const [at, ...lines] = part.split('\n')
    const start = Number(/^@@ -(\d+)/.exec(at)[1]) - 1
    const old = lines.filter((l) => /^[ -]/.test(l)).map((l) => l.slice(1))
    const same = before.flatMap((_, i) => (old.length && old.every((l, n) => before[i + n] === l) ? [i] : []))
    return `@@ ${same.indexOf(start)} of ${same.length}\n${lines.join('\n')}`
  })].join('')
}

/** Everything that has to be there besides the pass. Returns what the PR says about it. */
export function evidence(root) {
  const work = review(root, main)
  const before = earlier(root, work)
  const reviewed = work.reviewers.map((who) => ({ who, ...standing(root, work, who, before) }))
  const problems = reviewed.filter((r) => r.problem).map((r) => `${r.who}: ${r.problem}`)
  if (problems.length) refuse(`รีวิวยังไม่ครบ ให้รัน make review แล้วทำตาม skill review-change:\n${problems.join('\n')}`)

  const { missing } = ownerSaid(root, work)
  if (missing.length) refuse(`อาจลดด่าน ต้องถามเจ้าของก่อน แล้วเขียน .verify/owner.md เป็นบรรทัด "เจ้าของอนุญาต: " กับข้อความที่เจ้าของพิมพ์ ตามด้วยรายการที่อนุญาตทั้งบรรทัด:\n${list(missing)}`)
  return { ...work, before: [...new Set(reviewed.map((r) => r.tree))].filter((t) => t !== work.tree) }
}

/** What the owner is asked about this work, and what of it .verify/owner.md does not allow yet. */
export function ownerSaid(root, work) {
  const word = (read(join(root, '.verify', 'owner.md')) ?? '').split(/\r?\n/).map((l) => l.trim().replace(/^- /, ''))
  const allowed = word.some((l) => /^เจ้าของอนุญาต:\s*(?!ไม่|<)\S/.test(l))
  const asked = questions(root, work)
  return { asked, missing: asked.filter((q) => !allowed || !word.includes(q)) }
}

// Said on the screen and in the PR when no reviewer looked at this very code.
const reused = (trees) => `รีวิวที่ tree ${trees.map((t) => `\`${t}\``).join(', ')} ก่อนรวม main ใช้ต่อได้เพราะ Git รวมเองโดยไม่ชน ส่วนของงานเหมือนเดิมทุกตัวอักษร main ไม่ได้แก้อะไรที่เกี่ยวกับงานนี้ ความเสี่ยงไม่สูงขึ้น และด่านผ่านบนโค้ดที่รวมแล้ว`

function pullRequest(root) {
  const text = read(join(root, '.verify', 'pr.md'))?.trim()
  const [title, ...body] = (text ?? '').split(/\r?\n/)
  if (!title || !body.join('').trim()) refuse('ยังไม่มีข้อความ PR ให้เขียน .verify/pr.md บรรทัดแรกเป็นหัวเรื่อง ที่เหลือบอกว่าทำอะไร ลองอะไรแล้ว และยังไม่ได้ลองอะไร')
  return { title: title.replace(/^#+\s*/, ''), body: body.join('\n').trim() }
}

function describe({ body }, work, receipt) {
  // These steps only say which tests this change does not need, and why.
  const left = receipt.gates.filter((g) => g.name.endsWith('ที่ไม่ได้รัน'))
  const skipped = (receipt.gates.find((g) => g.name === 'การทดสอบ Go')?.note ?? '').split('\n').filter((l) => l.startsWith('ข้าม '))
  return `${body}

## หลักฐานจาก \`make merge\`

- โค้ดที่ตรวจ (tree): \`${work.tree}\`
- ความเสี่ยง: ${{ low: 'ต่ำ', normal: 'ปกติ', high: 'สูง' }[work.risk]}
- ด่านที่ผ่าน: ${receipt.gates.filter((g) => !left.includes(g)).map((g) => g.name).join(', ')}
${left.map((g) => `- ไม่ได้รัน: ${g.name.replace('ที่ไม่ได้รัน', '')} · ${g.note.replace(/^ไม่ได้รัน /, '')}\n`).join('')}${skipped.map((l) => `- การทดสอบ Go: ${l}\n`).join('')}- ผู้รีวิว: ${work.reviewers.length ? `${work.reviewers.join(', ')} ไม่มีข้อที่ต้องแก้ค้าง${work.before.length ? ` (${reused(work.before)})` : ''}` : 'ไม่ต้องมี'}
${work.weakened.length ? `\nอาจลดด่าน เจ้าของอนุญาตแล้ว\n${list(work.weakened)}\n` : ''}`
}

/** Whether a branch has this commit. */
export const isIn = (root, commit, branch) => quietly(() => git(root, ['merge-base', '--is-ancestor', commit, branch])) !== undefined
const fetchMain = (root) => git(root, ['fetch', '--quiet', 'origin', 'main'])

// Brings main into the branch, or leaves the branch as it was.
function takeMain(root) {
  const before = git(root, ['rev-parse', 'HEAD'])
  // Git takes a file with other line endings for a change until it has looked at it again.
  git(root, ['add', '--all'])
  try {
    git(root, ['merge', '--quiet', '--no-ff', '--no-edit', main])
  } catch (e) {
    const files = git(root, ['diff', '--name-only', '--diff-filter=U'])
    quietly(() => git(root, ['merge', '--abort']))
    if (git(root, ['rev-parse', 'HEAD']) !== before) throw e
    refuse(`รวม main เองไม่ได้ ให้รวม origin/main แล้วรัน make verify และรีวิวใหม่:\n${files || e.stderr || e.message}`)
  }
}

function branchOf(root) {
  const branch = quietly(() => git(root, ['symbolic-ref', '--short', 'HEAD']))
  if (!branch || branch === 'main') refuse('ต้องอยู่บน branch ของงาน ไม่ใช่ main')
  if (git(root, ['rev-parse', 'HEAD^{tree}']) !== changeSince(root, main).tree) refuse('มีไฟล์ที่ยังไม่ commit')
  return branch
}

/** What GitHub found last in main. It only tells: work that repairs main has to come in. */
export function resultOfMain(gh) {
  const runs = quietly(() => JSON.parse(gh(['run', 'list', '--workflow', 'ci.yml', '--branch', 'main', '--event', 'push', '--limit', '20', '--json', 'status,conclusion,url,displayTitle'], soon)))
  if (!Array.isArray(runs)) return 'ไม่ทราบผลตรวจของ main: อ่านจาก GitHub ไม่ได้'
  // Stopped or left out says nothing about the code.
  const last = runs.findIndex((r) => r.status === 'completed' && !['cancelled', 'skipped', 'neutral', 'stale'].includes(r.conclusion))
  const running = runs.slice(0, last < 0 ? undefined : last).some((r) => r.status !== 'completed') ? ' · มีผลใหม่กว่าที่ยังรันอยู่ ไม่ได้รอ' : ''
  if (last < 0) return `ไม่ทราบผลตรวจของ main: ยังไม่มีผลที่จบแล้ว${running}`
  const { conclusion, displayTitle, url } = runs[last]
  const pr = /^Merge pull request (#\d+) /.exec(displayTitle)?.[1]
  const which = plain(`${pr ? `PR ${pr}` : `"${displayTitle}"`} ${url}`)
  return conclusion === 'success' ? `ผลตรวจล่าสุดของ main ผ่าน: ${which}${running}` : `เตือน: ผลตรวจล่าสุดของ main ไม่ผ่าน (${conclusion}): ${which}${running}\nmerge ต่อได้ แต่ต้องมีคนแก้ main`
}

/** Refuses when a merge of this text would close an issue that has to stay open. GitHub reads the commits too. */
function staysOpen(text, gh) {
  const { held, unread } = needsPeople(text, gh)
  if (unread.length) refuse(`${unread.join('\n')}\nงานนี้จะปิด issue นั้น จึงต้องรู้ป้ายก่อน`)
  if (held) refuse(held)
}

/** The boxes that the PR says are done and the issue does not. Nobody ticks them here. */
export function leftToTick(body, gh) {
  const issues = issuesIn(body)
  if (!issues.length) return 'ไม่รู้ว่าเป็นงานของ issue ใด ให้ติ๊กข้อ "เสร็จเมื่อ" เอง'
  const done = pointsOfIssue(body).filter((b) => b.done).map((b) => b.what)
  const found = issues.map((issue) => ({ issue, boxes: boxesOf(gh, issue) }))
  const lines = found.flatMap(({ issue, boxes }) => {
    if (!boxes) return [`อ่าน issue #${issue} ไม่ได้ ให้เทียบข้อ "เสร็จเมื่อ" เอง`]
    const left = boxes.filter((b) => !b.done && (closesIn(body).includes(issue) || done.includes(b.what))).map((b) => `- [ ] ${b.what}`)
    return left.length ? [`#${issue} ยังไม่ติ๊ก ${left.length} ข้อที่ PR บอกว่าเสร็จ ติ๊กเฉพาะที่ทำจริง:`, ...left] : [`#${issue} ไม่มีข้อที่ PR บอกว่าเสร็จแต่ยังไม่ติ๊ก`]
  })
  const lost = found.every((f) => f.boxes) ? done.filter((what) => !found.some((f) => f.boxes.some((b) => b.what === what))) : []
  return [...lines, ...(lost.length ? [`PR ติ๊กข้อที่ไม่มีข้อความเดียวกันใน issue ให้เทียบเอง:\n${list(lost)}`] : [])].join('\n')
}

/**
 * gh(args, more): runs GitHub's own command and returns its output. more: options of execFileSync. does: the gates, for a test.
 * again(round): starts over after main came in, with the tools that came with it.
 * turn(): waits for the other gates. Only when a gate has to run again, and before main comes in: it can move meanwhile.
 */
export async function merge(root, options) {
  const { gh, does, turn = () => takeTurn('make merge'), log = console.log, wait = 3000, round = 1, again = (next) => merge(root, { ...options, round: next }) } = options
  if (round > 3) refuse('main ขยับตลอดเวลาที่ตรวจ ให้รันใหม่ภายหลัง')
  fetchMain(root)
  const branch = branchOf(root)
  const began = git(root, ['rev-parse', 'HEAD'])
  const text = pullRequest(root)
  const next = async () => {
    log('main ขยับ กำลังรวมแล้วตรวจใหม่')
    await turn()
    if (branchOf(root) !== branch || git(root, ['rev-parse', 'HEAD']) !== began) refuse('branch หรือ commit เปลี่ยนไประหว่างรอ ให้รัน make merge ใหม่')
    fetchMain(root)
    takeMain(root)
    return again(round + 1)
  }
  // Main came in a moment ago, so only the gate has to run again. Before that the author runs it.
  if (round > 1 && !receiptFor(root, changeSince(root, main)) && !(await verify(root, { main, does, log })).ok) refuse('ด่านไม่ผ่าน ยังไม่ได้ส่งอะไรขึ้น GitHub')
  const work = evidence(root)
  fetchMain(root)
  if (!isIn(root, main, 'HEAD')) return next()
  if (work.before.length) log(`ใช้ผลรีวิวเดิม: ${reused(work.before)}`)

  // Commits, their messages and what the PR will say all become public now.
  const head = git(root, ['rev-parse', 'HEAD'])
  const body = describe(text, work, receiptFor(root, work))
  staysOpen(`${text.title}\n${body}\n${git(root, ['log', '--format=%B', `${work.base}..${head}`])}`, gh)
  const receipt = await passFor(root, main, [{ file: 'ข้อความ PR', at: '', text: `${text.title}\n${body}` }, { file: 'ชื่อ branch', at: '', text: branch }], does?.publishable ?? publishable)
  if (receipt?.tree !== work.tree || git(root, ['rev-parse', `${head}^{tree}`]) !== work.tree) refuse('โค้ดเปลี่ยนระหว่างตรวจ ให้รันใหม่')
  try {
    git(root, ['push', '--quiet', 'origin', `${head}:refs/heads/${branch}`])
  } catch (e) {
    refuse(`push ไม่ได้ ถ้า branch บน GitHub มี commit ที่เครื่องนี้ไม่มี ให้ดูว่าใครเขียน ห้ามเขียนทับ:\n${e.stderr || e.message}`)
  }

  log(resultOfMain(gh))
  const file = join(root, '.verify', 'pr.sent.md')
  writeFileSync(file, body)
  // Anyone can open a PR from a copy of the repository with the same branch name.
  const mine = () => JSON.parse(gh(['pr', 'list', '--head', branch, '--base', 'main', '--state', 'open', '--json', 'number,url,isCrossRepository'])).find((p) => !p.isCrossRepository)
  const open = mine()
  if (open) gh(['pr', 'edit', String(open.number), '--title', text.title, '--body-file', file])
  else gh(['pr', 'create', '--base', 'main', '--head', branch, '--title', text.title, '--body-file', file])
  const pr = open ?? mine()
  if (!pr) throw new Error('เปิด PR แล้วแต่หาไม่เจอ')
  // GitHub needs a moment to see whether a new PR can be merged.
  for (let i = 0; i < 10 && JSON.parse(gh(['pr', 'view', String(pr.number), '--json', 'mergeable'])).mergeable === 'UNKNOWN'; i++) await new Promise((done) => setTimeout(done, wait))
  gh(['pr', 'merge', String(pr.number), '--merge', '--match-head-commit', head])

  fetchMain(root)
  if (!isIn(root, head, main)) throw new Error(`GitHub บอกว่า merge แล้ว แต่ main ยังไม่มี ${head} ดูที่ ${pr.url}`)
  const asChecked = git(root, ['rev-parse', `${main}^{tree}`]) === work.tree
  log(`merge แล้ว ${pr.url}`)
  log(leftToTick(text.body, gh))
  if (!asChecked) log('main ขยับในจังหวะที่ merge โค้ดชุดที่ได้ยังไม่ได้ตรวจ ให้รัน make test และ make check กับ main ล่าสุด')
  return { ...pr, asChecked }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  // The installer of GitHub's command does not always put it on the path.
  const program = ['gh', 'C:/Program Files/GitHub CLI/gh.exe'].find((p) => quietly(() => execFileSync(p, ['--version'], { stdio: 'ignore' }) ?? true))
  try {
    if (!program) refuse('ไม่พบคำสั่ง gh ให้ลง GitHub CLI แล้วรัน gh auth login')
    await merge(here, {
      gh: (args, more) => execFileSync(program, args, { cwd: here, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...more }),
      round: Number(process.argv[2] ?? 1),
      again: (round) => { process.exitCode = spawnSync(process.execPath, [join(here, 'tools/merge.mjs'), String(round)], { cwd: here, stdio: 'inherit' }).status ?? 1 },
    })
  } catch (e) {
    console.error(e instanceof Refused ? `ยังไม่ merge\n${e.message}` : `ทำไม่สำเร็จ: ${e.stderr || e.message}`)
    process.exitCode = 1
  }
}
