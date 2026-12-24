// Lists what a change takes away from the gate, so that the owner decides
// (docs/design/11-ai-sdlc.md sections 3 and 4).
import { isOrders, isTooling } from './impact.mjs'
import { parseScenarios } from './scenarios.mjs'

const off = [
  ['ปิดกติกา lint', /\/[/*]\s*nolint|#nosec|(oxlint|eslint)-disable|@ts-(ignore|expect-error|nocheck)/],
  ['ปิดการสแกนรหัสผ่าน', /gitleaks:allow/],
  ['ข้ามการทดสอบ', /\bt\.(Skip(f|Now)?|skip|todo)\(|\b(test|it|describe)\.(skip|only|todo|fixme|skipIf|runIf)\b|\b(skip|todo|only):\s*[^\s,}f]/],
]
const buildTag = /^\/\/go:build\b/
const declared = /\bfunc (Test|Fuzz)\w*\(|\b(test|it)(\.each\([^)]*\))?\(\s*['"`]/
const asserted = /\bassert\b|\bexpect\(|\bt\.(Error|Fatal)f?\(/
const isComment = (line) => /^\s*(\/\/|\*|\/\*|#)/.test(line)
const isTest = (f) => /(_test\.go|\.(test|spec)\.\w+)$/.test(f)
// Versions of libraries and the start of the development server do not decide what is checked.
const isGate = (f) => isTooling(f) && !/(^|\/)(package(-lock)?\.json|go\.(mod|sum)|compose\.yaml)$|^tools\/dev\.mjs$/.test(f)

/** diff: [{ file, deleted, added: [text], removed: [text] }]. Never repeats a line of code: it may hold a secret. */
export function weakened(diff) {
  const found = []
  for (const { file, deleted, added, removed } of diff) {
    const add = (what) => found.push(`${file}: ${what}`)
    // The rules above and the examples in their test have to spell out the words they look for.
    const example = (line) => (file === 'tools/guard.mjs' && /^ {2}\['|^const buildTag/.test(line)) || (file === 'tools/gate.test.mjs' && line.includes('change('))
    if (!file.endsWith('.md')) for (const [what, rule] of off) if (added.some((l) => rule.test(l) && !example(l))) add(what)
    if (isOrders(file)) {
      // A new line can tell a reviewer to look away, and no rule can read that. In Markdown * and # are not comments.
      const changed = [...added, ...removed].filter((l) => l.trim()).length
      if (deleted) add('ลบคำสั่งของ AI')
      else if (changed) add(`แก้คำสั่งของ AI ${changed} บรรทัด`)
    } else if (isTest(file)) {
      const lost = (rule) => [removed, added].map((lines) => lines.filter((l) => rule.test(l) && !isComment(l)).length).reduce((a, b) => a - b)
      if (added.some((l) => buildTag.test(l))) add('จำกัดเงื่อนไขที่จะรันการทดสอบ')
      if (deleted) add('ลบไฟล์ทดสอบ')
      else {
        if (lost(declared) > 0) add(`การทดสอบลดลง ${lost(declared)} รายการ`)
        if (lost(asserted) > 0) add(`จุดตรวจผลลดลง ${lost(asserted)} จุด`)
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
      const changed = removed.filter((l) => l.trim() && !isComment(l)).length
      if (deleted) add('ลบไฟล์ของด่าน')
      else if (changed) add(`แก้หรือลบของเดิมในด่าน ${changed} บรรทัด`)
      else if (!file.endsWith('.mjs') && added.some((l) => /"(off|allow)"|disable|exclu|allowlist|ignore|continue-on-error|\|\| *true/i.test(l) && !isComment(l))) add('เพิ่มข้อยกเว้น')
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
      files.push({ file: /^diff --git a\/(.+) b\/\1\r?$/.exec(line)?.[1] ?? line, deleted: false, added: [], removed: [] })
    } else if (line.startsWith('@@')) hunk = true
    else if (!hunk) { if (line.startsWith('deleted file')) files.at(-1).deleted = true }
    else if (line[0] === '+') files.at(-1).added.push(line.slice(1))
    else if (line[0] === '-') files.at(-1).removed.push(line.slice(1))
  }
  return files
}
