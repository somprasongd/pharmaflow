// What the tests of the gate share: a small Git repository for each test, and gates that do nothing.
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Refused, root as ours } from './run.mjs'
import './turn.mjs' // Keeps what a test starts out of the queue of this machine.
import { changeSince, verify } from './verify.mjs'
import { webTests } from './web-tests.mjs'

// Starting Git many times is slow on Windows, so the first repository is made once and copied.
const first = make(mkdtempSync(join(tmpdir(), 'pf-gate-first-')))
process.on('exit', () => rmSync(first.root, { recursive: true, force: true }))

export function repo(t) {
  // On macOS the temporary folder is a link, and Vitest finds and names files by where they really are.
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pf-gate-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  cpSync(first.root, root, { recursive: true })
  return tools(root)
}

// The tools of this repo in another one, to run them there. Without their tests, which would run again when one changes.
export const copyTools = (to) => cpSync(join(ours, 'tools'), join(to, 'tools'), { recursive: true, filter: (f) => !/\.\w+$/.test(f) || (f.endsWith('.mjs') && !f.endsWith('.test.mjs')) })

function make(root) {
  const r = tools(root)
  r.git('init', '--quiet', '--initial-branch=main')
  r.write('.git/terms.txt', 'Other Pharm\n')
  r.write('.git/config', `[core]
	repositoryformatversion = 0
	autocrlf = false
[user]
	name = test
	email = test@localhost
[commit]
	gpgsign = false
[pharmaflow]
	privateTerms = .git/terms.txt
`)
  r.write('.gitignore', '/.verify/\n')
  r.write('go.mod', 'module github.com/somprasongd/pharmaflow\n')
  r.write('a.txt', 'one\n')
  r.commit('start')
  r.git('switch', '--quiet', '--create', 'work')
  return r
}

export function tools(root) {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  return {
    root,
    git,
    write: (file, text) => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), text) },
    remove: (...files) => { for (const f of files) rmSync(join(root, f)) },
    commit: (message) => { git('add', '--all'); git('commit', '--quiet', '--message', message) },
    change: () => changeSince(root, 'main'),
  }
}

export const isGo = (f) => /^(internal|db)\//.test(f) || f.endsWith('.go')

// Gates that only write down that they were called.
export function does(fail = {}, notes = {}) {
  const calls = []
  const called = (name) => {
    calls.push(name)
    if (fail[name]) throw fail[name] === true ? new Refused(`${name} failed`) : new Error(fail[name])
    return notes[name]
  }
  const does = Object.fromEntries(['publishable', 'sameAsRepo', 'generate', 'goTests', 'vulnerabilities', 'build'].map((name) => [name, async () => called(name)]))
  does.checks = () => [{ name: 'scenarios', run: () => called('scenarios') }, { name: 'lint', reads: isGo, run: () => called('lint') }]
  does.inThaiTime = () => []
  does.webTests = (root, memory, since, passed) => webTests(root, memory, since, passed, async (_, tests) => {
    calls.push(`${since ? 'changed' : 'all'} web tests: ${tests.map((t) => t.split('/').at(-1)).join(' ')}`)
    const results = new Map(tests.map((t) => [t, !fail[t]]))
    return { results, errors: 0, failure: [...results.values()].every(Boolean) ? undefined : new Refused('web tests failed') }
  })
  return { does, calls }
}

/** Runs make verify with those gates. */
export async function verified(r, fail, notes, other) {
  const lines = []
  const { does: gates, calls } = does(fail, notes)
  Object.assign(gates, other)
  const result = await verify(r.root, { main: 'main', does: gates, log: (l) => lines.push(l) })
  return { ...result, calls, text: lines.join('\n') }
}
/** The gates that run every time. */
export const always = ['publishable', 'sameAsRepo']

// A shop program with two features, on a branch that changed both, and one passed run of nothing yet.
export function shop(t) {
  const r = repo(t)
  r.write('internal/a.go', 'package a\n')
  r.write('web/src/features/sale/sale.tsx', "import '@/ui/button'\n")
  r.write('web/src/features/stock/stock.tsx', "import '@/ui/button'\n")
  r.write('web/src/ui/button.tsx', '')
  r.write('web/src/features/sale/sale.test.tsx', "import './sale'\n")
  r.write('web/src/features/stock/stock.test.tsx', "import './stock'\n")
  r.write('compose.yaml', 'db\n')
  return r
}
