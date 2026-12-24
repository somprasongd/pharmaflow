// Every line in test/scenarios/ needs a test that names it, such as POS-06/S3, and every name a test
// uses must exist (docs/design/11-ai-sdlc.md section 2).
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'

const isTest = (f) => /(_test\.go|\.(test|spec)\.(ts|tsx|mjs))$/.test(f) || f.startsWith('test/cases/')

export function parseScenarios(text) {
  return [...text.matchAll(/^S(\d+)\s+(.+?)\s*$/gm)].map(([, n, line]) => ({ id: `S${n}`, line, manual: /\(manual:\s*([^)]+?)\s*\)/.exec(line)?.[1] }))
}

/** scenarios: file → text, tests: file → text, manual: names of the files in test/manual/ */
export function checkScenarios(scenarios, tests, manual = []) {
  const problems = []
  const known = new Map()
  for (const [file, text] of scenarios) {
    const code = basename(file, '.md')
    if (!/^([A-Z]{3}-\d{2}|[a-z]+)$/.test(code)) problems.push(`${file}: ตั้งชื่อไฟล์เป็นรหัสฟีเจอร์ เช่น POS-06.md หรือชื่อส่วนงาน`)
    const list = parseScenarios(text)
    if (!list.length) problems.push(`${file}: ไม่มี scenario (ขึ้นต้นบรรทัดด้วย S1, S2, …)`)
    for (const s of list) {
      const id = `${code}/${s.id}`
      if (known.has(id)) problems.push(`${file}: เลข ${s.id} ซ้ำ`)
      known.set(id, s)
      if (s.manual && !manual.includes(s.manual)) problems.push(`${id}: ไม่มีไฟล์ test/manual/${s.manual}`)
    }
  }
  const files = new Set([...known.keys()].map((id) => id.split('/')[0]))
  const used = new Set()
  for (const [file, text] of tests) {
    // A test that is commented out does not count.
    for (const [id, code] of text.replace(/^\s*(\/\/|\*|\/\*).*$/gm, '').matchAll(/\b([A-Z]{3}-\d{2}|[a-z]+)\/S\d+\b/g)) {
      used.add(id)
      // A lower-case word may be part of an address or a path, so it only counts when the file exists.
      if (!known.has(id) && (files.has(code) || /^[A-Z]/.test(code))) problems.push(`${file}: อ้าง ${id} ที่ไม่มีใน test/scenarios/`)
    }
  }
  for (const [id, s] of known) if (!s.manual && !used.has(id)) problems.push(`${id}: ยังไม่มีการทดสอบที่อ้างเลขนี้ · ${s.line}`)
  return [...new Set(problems)]
}

export function scenarioProblems(root) {
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ':!spikes'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 })
    .split('\0').filter((f) => f && existsSync(join(root, f)))
  const read = (list) => new Map(list.map((f) => [f, readFileSync(join(root, f), 'utf8')]))
  return checkScenarios(
    read(files.filter((f) => /^test\/scenarios\/[^/]+\.md$/.test(f))),
    read(files.filter(isTest)),
    files.filter((f) => f.startsWith('test/manual/')).map((f) => f.slice('test/manual/'.length)),
  )
}
