// Tests of how a tool knows that it was started. See test/scenarios/chores.md.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { globSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { copyTools } from './gate-repo.mjs'
import { root } from './run.mjs'

const tools = globSync('tools/*.mjs', { cwd: root }).map((f) => f.replaceAll('\\', '/')).filter((f) => !f.endsWith('.test.mjs')).sort()
const code = (f) => readFileSync(join(root, f), 'utf8').replace(/^\s*(\/\/|\*|\/\*).*$/gm, '')
// started.mjs is the way itself. turn.mjs imports nothing of ours, and node-reads.mjs asks for the name of a test.
const own = ['tools/node-reads.mjs', 'tools/started.mjs', 'tools/turn.mjs']
const looksItself = (text) => /argv\s*\[\s*1\s*\]|argv\.at\(\s*1\s*\)|import\.meta\.main|===?\s*import\.meta\.(url|filename)|import\.meta\.(url|filename)\s*===?|\[\s*,\s*\w+[^\]]*\]\s*=\s*(process\.)?argv/.test(text)

test('chores/S25 a tool that is called through a link does the same', (t) => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'pf-started-')))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  // Not a repository, so none of them can do its work. Each says so, or refuses what it is given.
  const dir = join(folder, 'here')
  copyTools(dir)
  const link = join(folder, 'link')
  symlinkSync(dir, link, 'junction') // on Windows no right is needed for this kind
  const env = { ...process.env, GIT_CEILING_DIRECTORIES: folder, GATE_TURN: 'none' }
  delete env.NODE_TEST_CONTEXT
  const run = (from, file) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [join(from, file)], { cwd: dir, encoding: 'utf8', env, input: '', timeout: 60_000 })
    return { status, said: stdout + stderr }
  }
  const all = tools.filter((f) => /\bstarted\(import\.meta\)/.test(code(f)))
  assert.ok(all.length >= 12, all.join())
  for (const f of [...all, 'tools/turn.mjs']) {
    const [direct, linked] = [run(dir, f), run(link, f)]
    assert.ok(direct.said.trim(), `${f} says nothing`)
    assert.ok(linked.said.trim(), `${f} says nothing through a link`)
    assert.equal(linked.status, direct.status, `${f}\n${linked.said}`)
  }
  // To the file itself. A right is needed for this kind on Windows.
  if (process.platform !== 'win32') {
    symlinkSync(join(dir, 'tools/shortcuts.mjs'), join(folder, 'other.mjs'))
    assert.deepEqual(run(folder, 'other.mjs'), run(dir, 'tools/shortcuts.mjs'))
  }
})

test('chores/S25 no tool finds out by itself whether it was started', () => {
  assert.deepEqual(tools.filter((f) => !own.includes(f) && looksItself(code(f))), [], 'use started(import.meta) from tools/started.mjs')
  for (const line of [
    "if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {", 'if (import.meta.main) {', 'if (realpathSync(process.argv.at(1)) === import.meta.filename) {',
    'const [, file] = process.argv; if (file === import.meta.filename) {', 'const { argv } = process\nif (argv[1]) {',
    'const [, file] = process.argv; if (file === fileURLToPath(import.meta.url)) {',
  ]) assert.ok(looksItself(line), line)
  for (const line of ['if (started(import.meta)) {', "if (process.argv[2] === 'clean') {", 'const root = dirname(import.meta.dirname)']) assert.ok(!looksItself(line), line)
})
