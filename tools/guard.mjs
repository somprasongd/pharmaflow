// Lists what a change takes away from the gate, so that the owner decides
// (docs/design/11-ai-sdlc.md sections 3 and 4).
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isGenerated, isOrders, isTooling } from './impact.mjs'
import { parseScenarios } from './scenarios.mjs'

const off = [
  ['ปิดกติกา lint', /\/[/*]\s*nolint|#nosec|(oxlint|eslint)-disable|@ts-(ignore|expect-error|nocheck)/],
  ['ปิดการสแกนรหัสผ่าน', /gitleaks:allow/],
  // Also outside the tests, where a helper can skip for them: whatever holds the word, takes it out or hands it on.
  ['ข้ามการทดสอบ', /\.(Skip(f|Now)?|skip|only|todo|fixme|fails|skipIf|runIf)\b(?!-[a-z])|\[\s*['"`](skip|only|todo|fails)['"`]|(?<![\w$.])skip\s*(\?\.\s*)?\(|[{,]\s*skip\s*(?=[,}=])|^\s*skip\s*,?\s*$/],
]
// The same as an option of a test, or as a field in a table of cases.
const option = /(?<![-\w])(skip|todo|only|fails):\s*(?!false\b)[^\s,}]/
// Outside the tests a message can hold the same words. A test file is never excused: a line alone does
// not tell a comment or a text from code, because either may begin or end on another line.
const message = /(['"])(?:[^'"`{},\\]|\\[nrt])*\1|(?<=`)[^'"`{},\\$]*(?=\$\{|`)/g
function skipsByOption(file, line) {
  if (!option.test(line)) return false
  if (isTest(file) || !/^(cmd|internal|web\/src)\/.+\.(go|tsx?)$/.test(file) || /\/\*|\*\/|[\r\u2028\u2029](?!$)/.test(line)) return true
  const code = line.replace(message, '0')
  const [before, ...note] = code.split('//')
  return option.test(/[/'"`]|:\s*$/.test(before) || /`|\$\{/.test(note.join()) ? code : before)
}
const anyText = /(['"`])(?:\\.|(?!\1).)*\1/g
const generated = /^\s*\/\/ Code generated\b/i
const buildTag = /^\/\/go:build\b/
const declared = /\bfunc (Test|Fuzz)\w*\(|\b(test|it)(\.each\([^)]*\))?\(\s*['"`]/
const asserted = /\bassert\b|\bexpect\(|\bt\.(Error|Fatal)f?\(/
const imported = /^\s*(import\b.*|(\w+ )?"[\w./-]+")\s*$/
const isComment = (line) => /^\s*(\/\/|\*|\/\*|#)/.test(line)
const isTest = (f) => /(_test\.go|\.(test|spec)\.\w+)$/.test(f)
// What a test reads as examples of what is right and wrong. Of the gate, every line is shown already.
const isExample = (f) => /(^|\/)testdata\//.test(f) && !isGate(f)
// What tests let through and what they forbid. One line more can be all it takes, so each is shown.
const isExceptions = (f) => /(^|\/)exceptions_test\.go$/.test(f)
// Go reads from the end of a name where a file runs (go help buildconstraint). Go itself has the list.
let systems
function forSystem(file) {
  const [, end] = /_([a-z0-9]+)_test\.go$/.exec(file) ?? []
  if (!end) return false
  systems ??= new Set(readFileSync(join(execFileSync('go', ['env', 'GOROOT'], { encoding: 'utf8' }).trim(), 'src/internal/syslist/syslist.go'), 'utf8').match(/(?<=^\s*")\w+(?=":\s*true)/gm))
  if (!systems.has('windows')) throw new Error('อ่านรายชื่อระบบของ Go ไม่ได้')
  return systems.has(end)
}
// What is installed and the start of the development server do not decide what is checked.
const isGate = (f) => isTooling(f) && !/(^|\/)package-lock\.json$|^(go\.sum|compose\.yaml|tools\/dev\.mjs)$/.test(f)
const isVersion = (file, line) =>
  (file === 'go.mod' && /^\s*(require\s+)?[\w./~-]+\s+v\d\S*(\s+\/\/ indirect)?\s*$|^(go|toolchain)\s+\S+\s*$/.test(line)) ||
  (file.endsWith('package.json') && /^\s*"[^"]+":\s*"[~^]?\d[\w.+-]*",?\s*$/.test(line))
const exception = /"(off|allow)"|disable|exclu|allowlist|ignore|continue-on-error|\|\| *true/i

/** The lines of a that b does not have, or has fewer times. Where they are, their spaces and the name of a test do not count. */
function without(a, b) {
  const plain = (l) => l.trim().replace(/\s+/g, ' ').replace(/\bfunc (Test|Fuzz)\w*(?=\()|(?<=\b(test|it)\()(['"`]).*?\3/, 'a test')
  const left = new Map()
  for (const l of b) left.set(plain(l), (left.get(plain(l)) ?? 0) + 1)
  return a.filter((l) => {
    const n = left.get(plain(l)) ?? 0
    left.set(plain(l), n - 1)
    return plain(l) && n < 1
  })
}

/** How many lines were added and removed, when a line that has only other spaces where it was does not count. */
function changedLines(removed, added) {
  const [old, now] = [removed, added].map((lines) => lines.map((l) => l.trim().replace(/\s+/g, ' ')).filter(Boolean))
  // The most lines that both have in the same order.
  let row = [0, ...now.map(() => 0)]
  for (const l of old) {
    const next = [0]
    for (const [i, n] of now.entries()) next.push(l === n ? row[i] + 1 : Math.max(next[i], row[i + 1]))
    row = next
  }
  return [now.length - row.at(-1), old.length - row.at(-1)]
}

/** diff: [{ file, created, deleted, added: [text], removed: [text], hunks: [{ added, removed }] }]. Never repeats a line of code: it may hold a secret. */
export function weakened(diff) {
  const found = []
  for (const { file, created, deleted, added, removed, hunks = [{ added, removed }] } of diff) {
    const add = (what) => found.push(`${file}: ${what}`)
    // The rules above and the examples in their test have to spell out the words they look for.
    const example = (line, isOff) => (file === 'tools/guard.mjs' && /^ {2}\['|^const buildTag/.test(line)) || (file === 'tools/gate.test.mjs' && line.includes('change(') && !isOff(line.replace(anyText, '0')))
    if (!isGenerated(file) && added.some((l) => generated.test(l))) add('อ้างว่าเป็นโค้ดที่สร้างอัตโนมัติ lint จะไม่ตรวจ')
    if (!file.endsWith('.md')) {
      for (const [what, rule] of off) {
        const isOff = (l) => rule.test(l) || (what === 'ข้ามการทดสอบ' && skipsByOption(file, l))
        const lines = added.filter((l) => isOff(l) && !example(l, isOff)).length
        if (lines) add(`${what} ${lines} บรรทัด`)
      }
    }
    // One new line can end a check early, and no rule can read that. A comment counts too: it can hold a directive.
    const count = (lines) => lines.filter((l) => l.trim() && !isVersion(file, l)).length
    const more = count(added)
    const except = added.some((l) => exception.test(l)) ? ' มีข้อยกเว้น' : ''
    if (isOrders(file)) {
      // A new line can tell a reviewer to look away, and no rule can read that. In Markdown * and # are not comments.
      const changed = [...added, ...removed].filter((l) => l.trim()).length
      if (deleted) add('ลบคำสั่งของ AI')
      else if (changed) add(`แก้คำสั่งของ AI ${changed} บรรทัด`)
    } else if (isExceptions(file)) {
      // A line that moves can go from one list to another, so only what stays where it was cancels out.
      const [more, less] = hunks.map((h) => changedLines(h.removed, h.added)).reduce(([a, b], [c, d]) => [a + c, b + d], [0, 0])
      if (more + less) add(`แก้สิ่งที่การทดสอบยกเว้นหรือห้าม เพิ่ม ${more} ลบ ${less} บรรทัด`)
    } else if (isTest(file) || isExample(file)) {
      const lost = (...rules) => Math.max(0, [removed, added].map((lines) => lines.filter((l) => rules.every((rule) => rule.test(l)) && !isComment(l)).length).reduce((a, b) => a - b))
      if (added.some((l) => buildTag.test(l)) || (created && forSystem(file))) add('จำกัดเงื่อนไขที่จะรันการทดสอบ')
      if (deleted) add('ลบไฟล์ทดสอบ')
      else {
        if (lost(declared)) add(`การทดสอบลดลง ${lost(declared)} รายการ`)
        if (lost(asserted)) add(`จุดตรวจผลลดลง ${lost(asserted)} จุด`)
        // The two counts above hide what went when as much was added. A line can be in both.
        const gone = without(removed, added).filter((l) => /[\p{L}\p{N}]/u.test(l) && !isComment(l) && !imported.test(l)).length
        const andMore = isGate(file) && more
        const told = Math.max(lost(declared), lost(asserted), lost(declared) + lost(asserted) - lost(declared, asserted))
        if (gone > told) add(`แก้หรือลบของเดิมในการทดสอบ ${gone} บรรทัด${andMore ? ` เพิ่ม ${more} บรรทัด` : ''}`)
        else if (andMore) add(`เพิ่มในการทดสอบของด่าน ${more} บรรทัด`)
      }
    } else if (file.startsWith('test/cases/')) {
      if (removed.length) add(`แก้หรือลบกรณีทดสอบเดิม ${removed.length} บรรทัด`)
    } else if (/^test\/scenarios\/.+\.md$/.test(file)) {
      const now = new Map(parseScenarios(added.join('\n')).map((s) => [s.id, s.line]))
      for (const s of parseScenarios(removed.join('\n'))) {
        if (!now.has(s.id)) add(`ลบ ${s.id} · ${s.line}`)
        else if (now.get(s.id) !== s.line) add(`แก้ ${s.id} จาก "${s.line}" เป็น "${now.get(s.id)}"`)
      }
    } else if (isGate(file)) {
      if (deleted) add('ลบไฟล์ของด่าน')
      else if (count(removed)) add(`แก้หรือลบของเดิมในด่าน ${count(removed)} บรรทัด${more ? ` เพิ่ม ${more} บรรทัด` : ''}${except}`)
      else if (more) add(`เพิ่มในด่าน ${more} บรรทัด${except}`)
    }
  }
  return found
}

export function parseDiff(text) {
  const files = []
  let hunk = false
  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) {
      hunk = false
      files.push({ file: /^diff --git a\/(.+) b\/\1\r?$/.exec(line)?.[1] ?? line, created: false, deleted: false, added: [], removed: [], hunks: [] })
    } else if (line.startsWith('@@')) {
      hunk = true
      files.at(-1).hunks.push({ added: [], removed: [] })
    }
    else if (!hunk) {
      if (line.startsWith('deleted file')) files.at(-1).deleted = true
      if (line.startsWith('new file')) files.at(-1).created = true
    }
    else if (/^[+-]/.test(line)) for (const to of [files.at(-1), files.at(-1).hunks.at(-1)]) to[line[0] === '+' ? 'added' : 'removed'].push(line.slice(1))
  }
  return files
}
