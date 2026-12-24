// Tests of the first gate: what must not reach a public repository. See test/scenarios/gate.md.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { repo } from './gate-repo.mjs'
import { publishable } from './publish.mjs'

// Put together here, so this file does not hold what the scanner looks for.
const token = ['ghp', '_', 'Zk4mTq8WbX2vRn6LcJ9dYf3HsP7gAe5Uo1Ki'].join('')
const barcode = `88${'5'}1234567890`
const refused = (r, ...where) => assert.rejects(publishable(r.root, r.change()), (e) => {
  for (const w of where) assert.ok(e.message.includes(w), `${w} in ${e.message}`)
  for (const secret of [token, barcode, '1234567']) assert.ok(!e.message.includes(secret), 'the value is not shown')
  assert.ok(!/other.?pharm/i.test(e.message), 'the name is not shown')
  return true
})

test('gate/S5 found before the commit, after it, and after it was deleted again', async (t) => {
  const r = repo(t)
  r.write('b.txt', 'fine\n')
  r.write('.env.example', 'PF_API_KEY=')
  r.write('c.yaml', 'password:\n')
  await publishable(r.root, r.change())
  const files = { 'token.txt': token, 'lock/package-lock.json': token, 'logo.svg': `<svg>${token}</svg>`, 'marked.md': `${token} gitleaks${':allow'}`, 'tmt.txt': `tmt${'_id'}: 1234567`, 'ean.txt': `ean_${barcode}` }
  for (const [file, text] of Object.entries(files)) r.write(file, `${text}\n`)
  await refused(r, ...Object.keys(files))
  r.commit('add')
  r.remove(...Object.keys(files))
  r.commit('remove')
  await refused(r, ...Object.keys(files), '(commit ')
})

test('gate/S5 what Git settings in the repo cannot hide', async (t) => {
  const r = repo(t)
  // Git warns about the first line, and shows no difference for the second.
  r.write('.gitattributes', '!vendor/** binary\n*.gen.txt -diff\n')
  r.write('a.gen.txt', `${token}\n`)
  await refused(r, 'a.gen.txt')
})

test('gate/S5 text that looks like another format, and files kept elsewhere', async (t) => {
  const r = repo(t)
  const starts = { 'a.csv': 'MZ1,', 'b.txt': '{\\rtf ', 'c.txt': '%PDF-1.4 ', 'd.txt': 'BZh9 ' }
  for (const [file, start] of Object.entries(starts)) r.write(file, `${start}x\n${token}\n`)
  r.write('big.txt', 'x y\n'.repeat(200_000) + token)
  r.write('e.csv', `version ${'https://git-lfs.github.com'}/spec/v1\noid sha256:0\nsize 1\n`)
  await refused(r, 'a.csv:2', 'b.txt:2', 'c.txt:2', 'd.txt:2', 'big.txt:200001', 'e.csv: อยู่ใน Git LFS')
})

test('gate/S6 a new name for content that is already on main', async (t) => {
  const r = repo(t)
  r.git('mv', 'a.txt', 'Other-Pharm.txt')
  r.write('.env.local', 'one\n')
  await refused(r, 'ชื่อไฟล์', '.env.local')
})

test('gate/S5 a secret that only a merge commit holds', async (t) => {
  const r = repo(t)
  r.write('b.txt', 'work\n')
  r.commit('work')
  r.git('switch', '--quiet', 'main')
  r.write('c.txt', 'main\n')
  r.commit('main')
  r.git('switch', '--quiet', 'work')
  r.git('merge', '--quiet', '--no-ff', '--no-commit', 'main')
  r.write('c.txt', `main ${token}\n`)
  r.commit('merge')
  r.write('c.txt', 'main\n')
  r.commit('clean')
  await refused(r, 'c.txt', '(commit ')
})

test('gate/S5 a secret in a commit message', async (t) => {
  const r = repo(t)
  r.write('b.txt', 'b\n')
  r.commit(`Use ${token}`)
  await refused(r, 'ข้อความ commit')
})

test('gate/S6 private names in files, file names and messages', async (t) => {
  const r = repo(t)
  r.write('note.md', 'as OtherPharm does\n')
  r.write('other-pharm.md', 'x\n')
  await refused(r, 'note.md', 'ชื่อไฟล์')
  r.remove('note.md', 'other-pharm.md')
  r.write('b.txt', 'b\n')
  r.commit('Copy from Other Pharm')
  await refused(r, 'ข้อความ commit')
  r.git('commit', '--quiet', '--amend', '--message', 'Add b')
  await publishable(r.root, r.change())
})

test('gate/S6 files that cannot be searched, and no list of names', async (t) => {
  const r = repo(t)
  r.write('logo.png', Buffer.from([0x89, 0x50, 0]))
  await publishable(r.root, r.change())
  r.write('stock.xlsx', 'x')
  r.write('utf16.csv', Buffer.from('Other Pharm', 'utf16le'))
  await refused(r, 'stock.xlsx', 'utf16.csv')
  r.remove('stock.xlsx', 'utf16.csv')
  r.git('config', '--unset', 'pharmaflow.privateTerms')
  await refused(r, 'ยังไม่ได้ตั้งรายชื่อ')
})
