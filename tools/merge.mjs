// make merge: sends the work on this branch to main, and only work that passed the gate, was reviewed
// and has the owner's word where it needs one (docs/design/11-ai-sdlc.md sections 2 and 4).
// What must hold is in test/scenarios/merge.md.
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDoc, isOrders, isTooling } from './impact.mjs'
import { publishable } from './publish.mjs'
import { callersIn, reportOf, review } from './review.mjs'
import { git, refuse, Refused, root as here } from './run.mjs'
import { changeSince, passFor, receiptFor, verify } from './verify.mjs'

const main = 'origin/main'
const read = (file) => (existsSync(file) ? readFileSync(file, 'utf8').replace(/^\ufeff/, '') : undefined)
const quietly = (run) => { try { return run() } catch { return undefined } }
const names = (text) => text.split('\0').filter(Boolean)
const list = (items) => items.map((i) => `- ${i}`).join('\n')

/** How many findings a report leaves open, or undefined without a clear last line. */
export function openIn(report) {
  const n = /^[\s*_`]*สรุป: ต้องแก้ (\d+) · จดไว้ \d+[\s*_`.]*$/.exec(report?.trim().split(/\r?\n/).at(-1) ?? '')?.[1]
  return n === undefined ? undefined : Number(n)
}

// What the reviewers wrote about other versions of the same work: Git makes this code out of that code and
// a newer main without help.
function earlier(root, work) {
  const files = readdirSync(join(root, '.verify')).map((f) => /^([0-9a-f]{40})\.([0-9a-f]{12})\.(.+)\.md$/.exec(f)).filter((m) => m && !work.base.startsWith(m[2]))
  const same = new Map()
  for (const [, tree, base] of files) {
    if (!same.has(tree + base)) same.set(tree + base, quietly(() => git(root, ['merge-tree', '--write-tree', `--merge-base=${base}^{tree}`, tree, `${work.base}^{tree}`])) === work.tree)
  }
  return files.filter(([, tree, base]) => same.get(tree + base)).map(([file, tree, base, who]) => ({ tree, base, who, open: openIn(read(join(root, '.verify', file))) }))
}

// Whether this reviewer is done. An earlier report counts when main changed nothing that the work changes,
// uses or is used by, and only as long as no report about the same work says otherwise.
function standing(root, work, who, before) {
  const report = read(join(root, reportOf(work, who)))
  const reports = report === undefined ? before.filter((r) => r.who === who) : [{ open: openIn(report) }]
  const bad = reports.find((r) => r.open !== 0)
  if (bad) return { problem: bad.open ? `ยังมีข้อที่ต้องแก้ ${bad.open} ข้อ` : 'บรรทัดสุดท้ายไม่ใช่ "สรุป: ต้องแก้ <จำนวน> · จดไว้ <จำนวน>"' }
  const good = report === undefined ? reports.find((r) => !touches(root, work, r.base)) : work
  return good ? { tree: good.tree } : { problem: `ยังไม่มีผลรีวิวของโค้ดชุดนี้ใน ${reportOf(work, who)}` }
}

function touches(root, { base, changed, callers }, since) {
  const moved = names(git(root, ['diff', '--name-only', '--no-renames', '-z', since, base]))
  const among = (files) => (f) => files.some((x) => x === f || (x.endsWith('/') && f.startsWith(x)))
  const isData = (f) => /^(db|api)\/|\.sql$/.test(f)
  if (moved.some(isTooling) || moved.some(among([...changed, ...callers])) || (moved.some(isData) && changed.some(isData))) return true
  if (changed.some(among(callersIn(root, moved)))) return true
  // Commands, settings and SQL name a file or its package without importing it. Documents may.
  const code = new Set(moved.filter((f) => !isDoc(f) || isOrders(f)))
  const words = new Set(changed.flatMap((f) => [basename(f), ...(f.endsWith('.go') ? [dirname(f)] : [])]))
  try {
    return names(git(root, ['grep', '--name-only', '--text', '-z', '-F', ...[...words].flatMap((w) => ['-e', w]), base])).some((f) => code.has(f.slice(base.length + 1)))
  } catch (e) {
    // 1 is Git's way to say that nothing was found.
    return e.status !== 1
  }
}

// What the owner is asked, each with a mark of the code it is about: other code is another question.
function questions(root, { base, tree, changed, weakened }) {
  const parts = names(git(root, ['diff', '--raw', '--no-renames', '--no-abbrev', '-z', base, tree]))
  const versions = new Map(parts.flatMap((p, i) => (i % 2 ? [[p, parts[i - 1]]] : [])))
  return weakened.map((w) => {
    const file = changed.filter((f) => w.startsWith(`${f}: `)).sort((a, b) => b.length - a.length)[0]
    return `${w} [${createHash('sha256').update(versions.get(file) ?? tree).digest('hex').slice(0, 12)}]`
  })
}

/** Everything that has to be there besides the pass. Returns what the PR says about it. */
export function evidence(root) {
  const work = review(root, main)
  const before = earlier(root, work)
  const reviewed = work.reviewers.map((who) => ({ who, ...standing(root, work, who, before) }))
  const problems = reviewed.filter((r) => r.problem).map((r) => `${r.who}: ${r.problem}`)
  if (problems.length) refuse(`รีวิวยังไม่ครบ ให้รัน make review แล้วทำตาม skill review-change:\n${problems.join('\n')}`)

  const word = (read(join(root, '.verify', 'owner.md')) ?? '').split(/\r?\n/).map((l) => l.trim().replace(/^- /, ''))
  const allowed = word.some((l) => /^เจ้าของอนุญาต:\s*(?!ไม่|<)\S/.test(l))
  const asked = questions(root, work)
  const missing = asked.filter((q) => !allowed || !word.includes(q))
  if (missing.length) refuse(`อาจลดด่าน ต้องถามเจ้าของก่อน แล้วเขียน .verify/owner.md เป็นบรรทัด "เจ้าของอนุญาต: " กับข้อความที่เจ้าของพิมพ์ ตามด้วยรายการที่อนุญาตทั้งบรรทัด:\n${list(missing)}`)
  return { ...work, before: [...new Set(reviewed.map((r) => r.tree))].filter((t) => t !== work.tree) }
}

function pullRequest(root) {
  const text = read(join(root, '.verify', 'pr.md'))?.trim()
  const [title, ...body] = (text ?? '').split(/\r?\n/)
  if (!title || !body.join('').trim()) refuse('ยังไม่มีข้อความ PR ให้เขียน .verify/pr.md บรรทัดแรกเป็นหัวเรื่อง ที่เหลือบอกว่าทำอะไร ลองอะไรแล้ว และยังไม่ได้ลองอะไร')
  return { title: title.replace(/^#+\s*/, ''), body: body.join('\n').trim() }
}

function describe({ body }, work, receipt) {
  return `${body}

## หลักฐานจาก \`make merge\`

- โค้ดที่ตรวจ (tree): \`${work.tree}\`
- ความเสี่ยง: ${{ low: 'ต่ำ', normal: 'ปกติ', high: 'สูง' }[work.risk]}
- ด่านที่ผ่าน: ${receipt.gates.map((g) => g.name).join(', ')}
- ผู้รีวิว: ${work.reviewers.length ? `${work.reviewers.join(', ')} ไม่มีข้อที่ต้องแก้ค้าง${work.before.length ? ` (รีวิวที่ tree ${work.before.map((t) => `\`${t}\``).join(', ')} ก่อนรวม main ซึ่งไม่ได้แก้อะไรที่เกี่ยวกับงานนี้)` : ''}` : 'ไม่ต้องมี'}
${work.weakened.length ? `\nอาจลดด่าน เจ้าของอนุญาตแล้ว\n${list(work.weakened)}\n` : ''}`
}

const isIn = (root, commit, branch) => quietly(() => git(root, ['merge-base', '--is-ancestor', commit, branch])) !== undefined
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

/**
 * gh(args): runs GitHub's own command and returns its output. does: the gates, for a test.
 * again(round): starts over after main came in, with the tools that came with it.
 */
export async function merge(root, options) {
  const { gh, does, log = console.log, wait = 3000, round = 1, again = (next) => merge(root, { ...options, round: next }) } = options
  if (round > 3) refuse('main ขยับตลอดเวลาที่ตรวจ ให้รันใหม่ภายหลัง')
  fetchMain(root)
  const branch = branchOf(root)
  const text = pullRequest(root)
  const next = () => {
    log('main ขยับ กำลังรวมแล้วตรวจใหม่')
    takeMain(root)
    return again(round + 1)
  }
  // Main came in a moment ago, so only the gate has to run again. Before that the author runs it.
  if (round > 1 && !receiptFor(root, changeSince(root, main)) && !(await verify(root, { main, does, log })).ok) refuse('ด่านไม่ผ่าน ยังไม่ได้ส่งอะไรขึ้น GitHub')
  const work = evidence(root)
  fetchMain(root)
  if (!isIn(root, main, 'HEAD')) return next()

  // Commits, their messages and what the PR will say all become public now.
  const head = git(root, ['rev-parse', 'HEAD'])
  const body = describe(text, work, receiptFor(root, work))
  const receipt = await passFor(root, main, [{ file: 'ข้อความ PR', at: '', text: `${text.title}\n${body}` }, { file: 'ชื่อ branch', at: '', text: branch }], does?.publishable ?? publishable)
  if (receipt?.tree !== work.tree || git(root, ['rev-parse', `${head}^{tree}`]) !== work.tree) refuse('โค้ดเปลี่ยนระหว่างตรวจ ให้รันใหม่')
  try {
    git(root, ['push', '--quiet', 'origin', `${head}:refs/heads/${branch}`])
  } catch (e) {
    refuse(`push ไม่ได้ ถ้า branch บน GitHub มี commit ที่เครื่องนี้ไม่มี ให้ดูว่าใครเขียน ห้ามเขียนทับ:\n${e.stderr || e.message}`)
  }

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
  if (!asChecked) log('main ขยับในจังหวะที่ merge โค้ดชุดที่ได้ยังไม่ได้ตรวจ ให้รัน make test และ make check กับ main ล่าสุด')
  return { ...pr, asChecked }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  // The installer of GitHub's command does not always put it on the path.
  const program = ['gh', 'C:/Program Files/GitHub CLI/gh.exe'].find((p) => quietly(() => execFileSync(p, ['--version'], { stdio: 'ignore' }) ?? true))
  try {
    if (!program) refuse('ไม่พบคำสั่ง gh ให้ลง GitHub CLI แล้วรัน gh auth login')
    await merge(here, {
      gh: (args) => execFileSync(program, args, { cwd: here, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }),
      round: Number(process.argv[2] ?? 1),
      again: (round) => { process.exitCode = spawnSync(process.execPath, [join(here, 'tools/merge.mjs'), String(round)], { cwd: here, stdio: 'inherit' }).status ?? 1 },
    })
  } catch (e) {
    console.error(e instanceof Refused ? `ยังไม่ merge\n${e.message}` : `ทำไม่สำเร็จ: ${e.stderr || e.message}`)
    process.exitCode = 1
  }
}
