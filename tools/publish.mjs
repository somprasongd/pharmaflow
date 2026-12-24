// The first gate: nothing that must stay private reaches this public repository. It reads every
// version of every file and every message the branch would push, not only the final state.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { gitleaks } from './pinned.mjs'
import { git, refuse, root as here, run } from './run.mjs'

// Files that are not text cannot be searched, so only these may be in the repository.
const allowedBinary = /\.(png|jpe?g|webp|ico|woff2)$/i
const forbiddenName = /\.(csv\.gz|xls[xmb]?|ods|mdb|accdb|bak|bacpac|sqlite3?|db|dump|backup|pfx|p12|jks|pem|key)$|(^|\/)\.env(?!\.example$)[^/]*$|TMTRF|(^|\/)\.gitleaksignore$/i

export const forbiddenFiles = (files) => files.filter((f) => forbiddenName.test(f))

const strictText = (data) => {
  if (data.includes(0)) return undefined
  try { return new TextDecoder('utf-8', { fatal: true }).decode(data) } catch { return undefined }
}

/** The pattern for a list of names, one on each line. */
export function namePattern(data) {
  const text = strictText(data)
  if (text === undefined) refuse('ตรวจไม่ได้: ไฟล์รายชื่อที่ห้ามเผยแพร่ต้องเป็น UTF-8')
  const names = text.replace(/^\ufeff/, '').split(/\r?\n/).map((t) => t.trim()).filter((t) => t && !t.startsWith('#'))
  if (!names.length) refuse('ตรวจไม่ได้: รายชื่อที่ห้ามเผยแพร่ว่างอยู่')
  return new RegExp(names.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '[\\s_-]*')).join('|'), 'i')
}

// Rules Gitleaks cannot express: a check digit, and the heading of a table.
export function licensedOrPersonal(file, text) {
  const found = []
  for (const [, n] of text.matchAll(/(?<![A-Za-z0-9])([1-8]\d{12})(?![A-Za-z0-9])/g)) {
    const sum = [...n.slice(0, 12)].reduce((s, d, i) => s + d * (13 - i), 0)
    if ((11 - (sum % 11)) % 10 === Number(n[12])) { found.push('เลขที่เหมือนเลขประจำตัวประชาชน'); break }
  }
  if (/\.(csv|tsv|txt)$/i.test(file) && /(^|[",;\t|])\s*(tmt\w*|(tpu?|gpu?|vtm|subs)[ _-]?(id|code)?)\s*($|[",;\t|])/i.test(text.split(/\r?\n/, 1)[0])) found.push('หัวตารางเหมือนข้อมูล TMT')
  // The name of the column, then codes on the same line or soon after: SQL, Markdown, CSV with notes above.
  const lines = text.split(/\r?\n/)
  const column = /(?<![a-z])(tmt[a-z_ -]*|(tpu?|gpu?|vtm|subs)[_ -]?)(id|code)(?![a-z])/i
  if (lines.some((l, i) => column.test(l) && /(?<![\w.#-])\d{5,8}(?![\w-])/.test(lines.slice(i, i + 10).join('\n').slice(l.search(column))))) found.push('คอลัมน์และรหัสเหมือนข้อมูล TMT')
  return found
}

// Every new version of a file in the commits, merges included, that is not already on main.
function newContent(root, base, snapshot) {
  const known = new Set(git(root, ['ls-tree', '-r', '-z', base]).split('\0').map((l) => l.split(/\s/, 3)[2]))
  const items = new Map()
  const commits = git(root, ['rev-list', 'HEAD', snapshot, '--not', base]).split('\n').filter(Boolean)
  for (const commit of commits) {
    const parts = git(root, ['diff-tree', '-r', '-m', '--root', '--raw', '--no-commit-id', '--no-renames', '--no-abbrev', '-z', commit]).split('\0')
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const [, mode, , blob] = parts[i].replace(/^:/, '').split(' ')
      const file = parts[i + 1]
      if (/^0+$/.test(blob)) continue
      if (mode === '160000') refuse(`${file} เป็น repo ซ้อน เอาออกหรือใส่ใน .gitignore`)
      const at = commit === snapshot ? '' : ` (commit ${commit.slice(0, 7)})`
      const key = `${blob} ${file}`
      if (!items.has(key) || !at) items.set(key, { file, at, blob, known: known.has(blob) })
    }
  }
  const messages = commits.filter((c) => c !== snapshot).map((c) => ({ file: 'ข้อความ commit', at: ` ${c.slice(0, 7)}`, text: git(root, ['log', '-1', '--format=%an %ae%n%cn %ce%n%B', c]) }))
  return [...readBlobs(root, [...items.values()]), ...messages]
}

function readBlobs(root, items) {
  if (!items.length) return []
  const out = execFileSync('git', ['cat-file', '--batch'], { cwd: root, input: items.map((i) => `${i.blob}\n`).join(''), maxBuffer: 1 << 30 })
  let at = 0
  return items.map(({ blob, ...item }) => {
    const end = out.indexOf(10, at)
    const [name, , size] = out.toString('utf8', at, end).split(' ')
    if (name !== blob || !size) throw new Error(`อ่าน ${item.file} จาก Git ไม่ได้`)
    at = end + 1 + Number(size) + 1
    return { ...item, data: out.subarray(end + 1, at - 1) }
  })
}

/** more: other texts that become public with the branch, as { file, at, text }. */
export async function publishable(root, { base, snapshot }, more = []) {
  let list
  try { list = git(root, ['config', '--type=path', '--get', 'pharmaflow.privateTerms']) } catch { /* not set */ }
  if (list) list = resolve(root, list)
  if (!list || !existsSync(list)) refuse('ตรวจไม่ได้: ยังไม่ได้ตั้งรายชื่อที่ห้ามเผยแพร่ (บรรทัดละชื่อ เก็บนอก repo)\nตั้งด้วย git config pharmaflow.privateTerms <ไฟล์>')
  const names = namePattern(readFileSync(list))

  const problems = new Set()
  const texts = []
  for (const item of [...newContent(root, base, snapshot), ...more]) {
    const { file, at, data } = item
    if (names.test(file)) { problems.add('ชื่อไฟล์มีชื่อที่ห้ามเผยแพร่'); continue }
    if (forbiddenFiles([file]).length) problems.add(`${file}${at}: ชนิดไฟล์ที่ห้าม`)
    // The name is new, the content is already public.
    if (item.known) continue
    const text = item.text ?? strictText(data)
    if (text === undefined) {
      if (!allowedBinary.test(file)) problems.add(`${file}${at}: ไม่ใช่ข้อความ UTF-8 จึงค้นไม่ได้`)
      continue
    }
    if (text.startsWith('version https://git-lfs.github.com/spec/')) problems.add(`${file}${at}: อยู่ใน Git LFS จึงตรวจเนื้อหาจริงไม่ได้`)
    if (names.test(text)) problems.add(`${file}${at}: มีชื่อที่ห้ามเผยแพร่`)
    for (const what of licensedOrPersonal(file, text)) problems.add(`${file}${at}: ${what}`)
    texts.push({ where: `${file}${at}`, text })
  }
  for (const p of await secrets(texts)) problems.add(p)
  if (problems.size) refuse([...problems].join('\n'))
}

// Gitleaks skips some file types, obeys marks inside files, and can report success after reading
// nothing. So it gets plain copies with neutral names, each with a planted secret on its last line
// that it must find. The empty first line stops it from taking a text for a binary format, and
// the line of symbols stops it from reading the planted secret as the value of a last "KEY=".
async function secrets(texts) {
  const dir = mkdtempSync(join(tmpdir(), 'pf-leaks-'))
  try {
    const planted = ['ghp', '_', 'R7qLw2ZxV9bNc4TdKf8YhJ3mPs6AgU1eQo5X'].join('')
    texts.forEach(({ text }, i) => writeFileSync(join(dir, `${i}.txt`), `\n${text}\n;;;;\n${planted}\n`))
    const last = texts.map(({ text }) => text.split('\n').length + 3)
    const report = join(dir, 'report.json')
    await run(dir, await gitleaks(), ['dir', '--no-banner', '--redact', '--exit-code=0', '--ignore-gitleaks-allow', '--config', join(here, '.gitleaks.toml'), '--report-format=json', '--report-path', report, '.'])
    const found = JSON.parse(readFileSync(report, 'utf8')).map((f) => ({ i: Number.parseInt(f.File.split(/[\\/]/).at(-1)), line: f.StartLine, rule: f.RuleID }))
    const isPlanted = (f) => f.line >= last[f.i]
    const read = new Set(found.filter(isPlanted).map((f) => f.i))
    const skipped = texts.filter((_, i) => !read.has(i)).map((t) => t.where)
    if (skipped.length) throw new Error(`Gitleaks ไม่ได้อ่าน ${skipped.join(', ')}`)
    return found.filter((f) => !isPlanted(f))
      .map((f) => ({ ...f, where: texts[f.i].where }))
      // Checksums look like keys to the general rule. The exact rules still apply to these files.
      .filter((f) => !(f.rule === 'generic-api-key' && /(^|\/)(go\.sum|package-lock\.json)( |$)/.test(f.where)))
      .map((f) => `${f.where}:${f.line - 1} ${f.rule}`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
