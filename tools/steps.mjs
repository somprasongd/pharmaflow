// The steps of make check, and what every step of make verify reads. make verify keeps a result
// until one of those files changes, so a second run goes on from what did not pass.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, globSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { golangciLint } from './pinned.mjs'
import { bin, git, goTimeout, refuse, run, testZone } from './run.mjs'
import { scenarioProblems } from './scenarios.mjs'

const go = (f) => /^(cmd|internal|db|api|test\/cases|tools\/boundaries)\/|\.go$|^go\.(mod|sum)$|^design-system\/tokens\.mjs$/.test(f)
const npm = (f) => /^package(-lock)?\.json$/.test(f)
const web = (f) => /^(web|design-system|packages|assets|test\/cases)\//.test(f) || npm(f)
// What a test of the tools reads besides the tools. node-reads.mjs fails the test when a file that it opens itself is
// missing here. What a program that it starts reads, such as golangci-lint, is known only from this list.
const alsoRead = {
  'tools/finish.test.mjs': /^design-system\/\.gitignore$/,
  'tools/gate.test.mjs': /(^|\/)exceptions_test\.go$/,
  'tools/gate-lint.test.mjs': /^(\.golangci\.yml|go\.(mod|sum)|internal\/platform\/jobs\/testdata\/.*)$/,
  'tools/gate-memory.test.mjs': /^(package-lock\.json|web\/(package\.json|vite\.config\.ts))$/,
  'tools/gate-rules.test.mjs': /^(package-lock\.json|packages\/rules\/(\.oxlintrc|tsconfig)\.json)$/,
  'tools/merge.test.mjs': /^\.claude\/(agents\/security-reviewer\.md|skills\/review-change\/SKILL\.md)$/,
  'tools/notices.test.mjs': /^(THIRD-PARTY-NOTICES\.md|go\.(mod|sum))$/,
  'tools/prove.test.mjs': /^(package-lock|web\/tsconfig)\.json$/,
  'tools/shortcuts.test.mjs': /^\.claude\/settings\.json$/,
}
const isTest = (f) => /\.test\.mjs$/.test(f)
export const testReads = (test) => (f) => f === test || f === '.gitleaks.toml' || (/^tools\//.test(f) && !isTest(f)) || alsoRead[test]?.test(f) === true

export const reads = {
  generated: (f) => go(f) || npm(f) || /^(api|web\/src\/api)\/|^web\/(orval\.config\.ts|package\.json|tsconfig\.json)$|^design-system\/package\.json$|^sqlc\.yaml$|^tools\/(gen|claimed|notices|started)\.mjs$|^THIRD-PARTY-NOTICES\.md$/.test(f),
  go,
  libraries: (f) => go(f) || npm(f),
  build: (f) => go(f) || web(f),
}

// A shop runs the server on either. Lint leaves out the files that are not for the system it looks at.
export const systems = ['windows', 'linux']
export async function lintGo(root, system, ...args) {
  const here = system === (process.platform === 'win32' ? 'windows' : process.platform)
  return run(root, await golangciLint(), ['run', '--allow-parallel-runners', ...args], { env: { ...process.env, GOOS: system, ...(here ? {} : { CGO_ENABLED: '0' }) } })
}

/** { name, reads, run, ofTools }. A step without reads runs every time. ofTools: a test of the tools, see untouched. */
export function checks(root, zone = testZone) {
  const alsoRan = ['--test-reporter=spec', '--test-reporter-destination=stdout', `--test-reporter=${new URL('./node-results.mjs', import.meta.url).href}`, '--test-reporter-destination=stderr']
  const env = () => ({ ...process.env, ...zone })
  const node = (cwd, ...args) => () => run(join(root, cwd), process.execPath, args, { env: env() })
  return [
    { name: 'รูปแบบโค้ด Go', run: () => gofmt(root) },
    { name: 'test scenario', run: () => { const p = scenarioProblems(root); if (p.length) refuse(p.join('\n')) } },
    ...systems.map((system) => ({ name: `lint โค้ด Go สำหรับ ${system}`, reads: (f) => go(f) || f === '.golangci.yml', run: () => lintGo(root, system, './...') })),
    // Reads the whole repo through other commands, which the Go cache does not notice.
    { name: 'ขอบเขตส่วนงาน', reads: go, run: () => run(root, 'go', ['test', goTimeout, '-count=1', './tools/...'], { env: env() }) },
    { name: 'ชนิดของโค้ดเว็บ', reads: web, run: () => node('web', bin('typescript', 'tsc'), '--noEmit')() },
    { name: 'lint โค้ดเว็บ', reads: web, run: () => node('web', bin('oxlint'), '--config', '.oxlintrc.json', '--deny-warnings', 'src')() },
    // The two steps above allow what a screen may use. The rules of a sale know no screen, network, database or clock.
    { name: 'ชนิดของกติกาขาย', reads: web, run: () => node('packages/rules', bin('typescript', 'tsc'), '--noEmit')() },
    { name: 'lint กติกาขาย', reads: web, run: () => node('packages/rules', bin('oxlint'), '--config', '.oxlintrc.json', '--deny-warnings', 'src')() },
    // Also reads every document that DESIGN.md links to.
    { name: 'DESIGN.md', run: node('.', 'design-system/lint.mjs') },
    ...globSync('tools/*.test.mjs', { cwd: root }).sort().map((file) => file.replaceAll('\\', '/')).map((file) => ({
      name: file,
      ofTools: true,
      reads: testReads(file),
      run: node('.', `--import=${new URL('./node-reads.mjs', import.meta.url).href}`, '--test', ...alsoRan, file),
    })),
  ]
}

async function gofmt(root) {
  const files = git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '*.go', ':!spikes']).split('\0').filter((f) => f && existsSync(join(root, f)))
  const unformatted = files.length ? (await run(root, 'gofmt', ['-l', ...files])).trim() : ''
  if (unformatted) refuse(`ยังไม่ได้จัดรูปแบบด้วย gofmt:\n${unformatted}`)
}

// Files that no step reads. Any other file that no step names counts as read by every step.
const unread = (f) => /^(docs|spikes|\.github|\.claude|test\/(scenarios|manual))\//.test(f) || (/^[^/]*(\.md|LICENSE|\.env\.example)$/.test(f) && f !== 'DESIGN.md' && f !== 'THIRD-PARTY-NOTICES.md')
const known = (f) => reads.build(f) || reads.generated(f) || /^tools\/[^/]+\.mjs$/.test(f) || ['DESIGN.md', '.golangci.yml', '.gitleaks.toml'].includes(f)
const runsSteps = (f) => /^tools\/(steps|verify|claimed|web-tests|web-reporter|go-results|node-results|node-reads|impact|run|pinned|started|test|thai-time|turn)\.mjs$/.test(f)
export const everyStepReads = (f) => runsSteps(f) || (!known(f) && !unread(f))

/** Whether a web test can see a file. The other tools are left out: they have tests of their own. */
export const seenByWeb = (f) => web(f) || /^api\//.test(f) || /^tools\/(web-tests|web-reporter|run)\.mjs$/.test(f) || (!known(f) && !unread(f) && !runsSteps(f))

/**
 * The tests of the tools that read nothing of what a change has changed. Main passed them with the same files. They
 * take minutes, and few changes are about the tools.
 */
export const untouched = (steps, changed) => steps.filter((s) => s.ofTools && !changed.some((f) => s.reads(f) || everyStepReads(f)))

// Settings outside the repo that change what a step does. GOGCCFLAGS holds a folder with a new name each time.
function machine(root) {
  const { GOGCCFLAGS, ...goSettings } = JSON.parse(execFileSync('go', ['env', '-json'], { cwd: root, encoding: 'utf8' }))
  const settings = Object.entries(process.env).filter(([k]) => /^(PF_|VITE_)|^(NODE_OPTIONS|NODE_ENV|TZ)$/.test(k)).sort()
  return [process.version, goSettings, settings, testZone]
}

export const today = () => new Date().toLocaleDateString('sv')

/**
 * What passed today on this machine. A new day starts over: lists of vulnerabilities and programs
 * outside the repo change without a file changing here.
 */
export function memory(root, tree, day = today()) {
  const dir = join(root, '.verify', 'steps')
  if (existsSync(dir)) for (const f of readdirSync(dir)) if (!f.startsWith(day)) rmSync(join(dir, f), { force: true })
  const files = git(root, ['ls-tree', '-r', '-z', tree]).split('\0').filter(Boolean).map((l) => { const [info, file] = l.split('\t'); return [file, info] })
  const outside = [day, machine(root)]
  const path = (key, ending) => join(dir, `${day}-${key}.${ending}`)
  return {
    day,
    tree,
    files: files.map(([file]) => file),
    /** The name of a result: the same only when everything the step reads is the same. */
    key: (name, reads, ...more) => createHash('sha256').update(JSON.stringify([name, more, outside, files.filter(([f]) => !/^spikes\//.test(f) && (reads(f) || everyStepReads(f)))])).digest('hex').slice(0, 40),
    passed: (key) => existsSync(path(key, 'passed')),
    failed: (key) => existsSync(path(key, 'failed')),
    note: (key) => readFileSync(path(key, 'passed'), 'utf8'),
    keep(key, ok, note = '') {
      mkdirSync(dir, { recursive: true })
      writeFileSync(path(key, ok ? 'passed' : 'failed'), note)
    },
  }
}
