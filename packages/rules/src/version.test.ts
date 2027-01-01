import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { rulesVersion } from './index'

// What the rules were when rulesVersion last went up. While a version is not in main yet, more changes need no other
// one: empty the code here, and the test tells the new one.
const recorded = { version: 25, code: 'ae8dc4195120b44b' }

/** The code without comments and spaces, so that only a change of what it does counts. Strings stay as they are. */
const bare = (code: string) => code.replace(/(['"`])(?:\\[^]|(?!\1)[^\\])*\1|\/\*[^]*?\*\/|\/\/.*|\s+/g, (part, quote) => (quote ? part : ''))
const codeOf = (files: [string, string][]) => createHash('sha256').update(JSON.stringify(files.map(([name, code]) => [name, bare(code)]))).digest('hex').slice(0, 16)

/** What to do, or nothing. */
function toDo(version: number, code: string, was: typeof recorded) {
  if (code === was.code && version === was.version) return ''
  if (version <= was.version && was.code) return `กติกาขายเปลี่ยนแล้ว แต่ rulesVersion ใน packages/rules/src/index.ts ยังไม่เพิ่ม บิลทุกใบอ้างเลขนี้ ให้เพิ่มเป็น ${was.version + 1} แล้วรันการทดสอบนี้อีกครั้ง`
  return `จดรุ่นใหม่ใน packages/rules/src/version.test.ts: const recorded = { version: ${version}, code: '${code}' }`
}

test('POS-02/S17 the rules change only with their version', () => {
  const src = new URL('.', import.meta.url)
  const names = readdirSync(src, { recursive: true, encoding: 'utf8' }).map((f) => f.replaceAll('\\', '/')).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts')).toSorted()
  expect(names).toContain('price/line-price.ts')
  expect(toDo(rulesVersion, codeOf(names.map((f) => [f, readFileSync(new URL(f, src), 'utf8')])), recorded)).toBe('')
})

test('POS-02/S17 what counts as a change', () => {
  const code = "const a = 'x // y' // one\n/** two */\nexport const b = `/* ${a} */`\n"
  const now = codeOf([['a.ts', code]])
  const was = { version: 2, code: now }
  const after = (changed: string, version = 2) => toDo(version, codeOf([['a.ts', changed]]), was)
  for (const same of [code, code.replace('one', 'three'), code.replace('/** two */', ''), code.replaceAll('\n', '\r\n\r\n')]) expect(after(same)).toBe('')
  for (const other of [code.replace('// y', '// z'), code.replace('/* $', '/*$'), code.replace('b =', 'c =')]) {
    expect(after(other)).toMatch(/ยังไม่เพิ่ม .* ให้เพิ่มเป็น 3 /)
    expect(after(other, 3)).toMatch(/^จดรุ่นใหม่ใน .*version: 3, code: '\w{16}'/)
  }
  expect(toDo(2, codeOf([['b.ts', code]]), was)).toMatch(/ยังไม่เพิ่ม/)
  expect(toDo(3, now, was)).toMatch(/^จดรุ่นใหม่/)
})
