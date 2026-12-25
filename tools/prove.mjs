// make prove: breaks the code on purpose, one place at a time in a trial copy, and shows which tests notice
// (docs/design/11-ai-sdlc.md section 2). What must hold is in test/scenarios/chores.md.
import { existsSync, lstatSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { join, posix, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { git, refuse, Refused, root as here } from './run.mjs'
import { stoppable, tellLeft, trial } from './trial.mjs'
import { treeOf } from './verify.mjs'
import { vitestRun } from './web-tests.mjs'

const isWeb = (f) => /^(web|design-system|packages)\/.*\.(test|spec)\.[cm]?[jt]sx?$/.test(f)
const isNode = (f) => !isWeb(f) && f.endsWith('.test.mjs')
const isGo = (f) => f.endsWith('_test.go')
const kindOf = (target) => (isWeb(target) ? 'web' : isNode(target) ? 'node' : 'go')
const names = (id) => new RegExp(`(?<![\\w-])${id}(?!\\d)`)
const lines = (text) => [text].flat().join('\n')
const short = (text, size) => (text.length > size ? `${text.slice(0, size - 1)}…` : text)
const limit = 6 * 60_000

function places(text, old) {
  const found = []
  for (let at = text.indexOf(old); at >= 0; at = text.indexOf(old, at + 1)) found.push(at)
  return found
}

/**
 * The list: [{ scenario: "gate/S5", file, old, new, note?, test? }]. old and new are the exact text, or an array of
 * its lines. test is a test file, a Go package such as ./internal/server, or an array of them. Without it: the
 * tests that name the scenario and those next to the file.
 */
export function readBreaks(root, text) {
  let list
  try { list = JSON.parse(text) } catch (e) { refuse(`อ่านรายการไม่ได้ ต้องเป็น JSON: ${e.message}`) }
  if (!Array.isArray(list) || !list.length) refuse('รายการว่าง ต้องเป็น [{ "scenario", "file", "old", "new" }]')
  const files = git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ':!spikes']).split('\0').filter((f) => f && existsSync(join(root, f)))
  const tests = files.filter((f) => isWeb(f) || isNode(f) || isGo(f)).map((f) => [f, readFileSync(join(root, f), 'utf8')])
  const target = (f) => (isGo(f) ? `./${posix.dirname(f)}` : f)
  const problems = []
  const breaks = list.map((b, i) => {
    const wrong = (why) => problems.push(`ข้อ ${i + 1} (${b?.scenario}): ${why}`)
    if (!/^([A-Z]{3}-\d{2}|[a-z]+)\/S\d+$/.test(b?.scenario)) return wrong('scenario ต้องเป็นเลข เช่น gate/S5')
    if (typeof b.file !== 'string' || !files.includes(b.file) || !lstatSync(join(root, b.file)).isFile()) return wrong(`ไม่มีไฟล์ ${b.file} ใน repo`)
    if (![b.old, b.new].every((t) => [t].flat().every((l) => typeof l === 'string'))) return wrong('old และ new ต้องเป็นข้อความ')
    const old = lines(b.old)
    const code = readFileSync(join(root, b.file), 'utf8')
    const at = old ? places(code, old) : []
    if (at.length !== 1) return wrong(`ข้อความเดิมต้องพบครั้งเดียวใน ${b.file} แต่พบ ${at.length} ครั้ง`)
    if (old === lines(b.new)) return wrong('ข้อความใหม่เหมือนเดิม')
    const naming = tests.filter(([, t]) => names(b.scenario).test(t)).map(([f]) => f)
    if (!naming.length) return wrong('ไม่มีการทดสอบที่อ้างเลขนี้')
    const beside = tests.map(([f]) => f).filter((f) => posix.dirname(f) === posix.dirname(b.file) && (isGo(f) ? b.file.endsWith('.go') : f.startsWith(b.file.replace(/\.\w+$/, '.'))))
    const targets = [...new Set(b.test ? [b.test].flat() : [...naming, ...beside].map(target))]
    const missing = targets.filter((x) => typeof x !== 'string' || (kindOf(x) === 'go' ? !/^\.(\/[\w.-]+)*$/.test(x) : !files.includes(x)))
    if (missing.length) return wrong(`test ต้องเป็นไฟล์ทดสอบหรือแพ็กเกจ เช่น ./internal/server: ${missing.join(', ')}`)
    return { ...b, old, new: lines(b.new), line: code.slice(0, at[0]).split('\n').length, targets }
  })
  if (problems.length) refuse(`รายการที่จะทำให้ผิดใช้ไม่ได้:\n${problems.join('\n')}`)
  return breaks
}

// Each runs test files or packages in the copy, and returns { tests: [{ name, ok, skipped, error }], broken, code }.
// broken: why the tests could not say anything.
const runners = {
  async go(t, packages) {
    const ran = await t.run('go', ['test', '-json', '-count=1', '-timeout=5m', ...packages], { limit })
    const events = ran.stdout.split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l))
    const said = new Map()
    // A test may give the number in its message instead of its name.
    for (const e of events) if (e.Test && e.Action === 'output' && /^\s+\S+\.go:\d+: /.test(e.Output)) said.set(e.Package + e.Test, `${said.get(e.Package + e.Test) ?? ''}${e.Output}`)
    const built = !events.some((e) => e.Action === 'build-fail' || e.FailedBuild)
    const stopped = events.find((e) => e.Action === 'fail' && !e.Test && !events.some((x) => x.Action === 'fail' && x.Test && x.Package === e.Package))
    return {
      ...ran,
      broken: built ? stopped && `${stopped.Package} รันไม่จบ` : events.filter((e) => e.Action === 'build-output').map((e) => e.Output).join('').split('\n').find((l) => l && !l.startsWith('#')) ?? 'compile ไม่ผ่าน',
      tests: events.filter((e) => e.Test && /^(pass|fail|skip)$/.test(e.Action)).map((e) => ({ name: e.Test, ok: e.Action !== 'fail', skipped: e.Action === 'skip', error: said.get(e.Package + e.Test) })),
    }
  },
  async node(t, files) {
    const ran = await t.run(process.execPath, ['--test', '--test-force-exit', `--test-reporter=${pathToFileURL(join(here, 'tools/prove-reporter.mjs')).href}`, ...files], { limit })
    const all = ran.stdout.split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l))
    // A file that could not be read or that stopped halfway is reported as a test with the name of the file.
    const isFile = (r) => resolve(t.code, r.name) === r.file
    return { ...ran, broken: all.filter((r) => isFile(r) && !r.ok).map((r) => `${r.name} รันไม่จบ`)[0], tests: all.filter((r) => !isFile(r)) }
  },
  async web(t, files) {
    const report = join(t.home, 'web.json')
    rmSync(report, { force: true })
    const [vitest, ...args] = vitestRun()
    const ran = await t.run(process.execPath, [join(t.code, relative(here, vitest)), ...args, ...files.map((f) => join(t.code, f).replaceAll('\\', '/')), '--reporter=json', `--outputFile=${report}`], { limit, cwd: join(t.code, 'web') })
    if (!existsSync(report)) return { ...ran, broken: 'Vitest ไม่ได้เขียนผล', tests: [] }
    const results = JSON.parse(readFileSync(report, 'utf8')).testResults
    return {
      ...ran,
      broken: results.filter((r) => r.status === 'failed' && !r.assertionResults.some((a) => a.status === 'failed')).map((r) => r.message.split('\n')[0] || 'รันไฟล์ทดสอบไม่จบ')[0],
      tests: results.flatMap((r) => r.assertionResults).map((a) => ({ name: a.fullName, ok: a.status !== 'failed', skipped: !/^(passed|failed)$/.test(a.status), error: a.failureMessages?.join('\n') })),
    }
  },
}

async function look(t, targets, db) {
  if (db) await t.database()
  const tests = []
  let broken
  for (const [kind, run] of Object.entries(runners)) {
    const mine = targets.filter((x) => kindOf(x) === kind)
    if (!mine.length) continue
    const r = await run(t, mine)
    tests.push(...r.tests)
    const failed = r.tests.filter((x) => !x.ok && !x.skipped)
    // JavaScript has no compiler to say that a name does not exist.
    const unknown = failed.map((x) => /\b(ReferenceError|SyntaxError)\b.*/.exec(x.error)?.[0]).find(Boolean)
    broken ??= r.broken ?? (r.late ? 'นานเกินกำหนด' : unknown) ?? (r.code && !failed.length ? `จบด้วยรหัส ${r.code} โดยไม่มีการทดสอบใดไม่ผ่าน\n${`${r.stdout}\n${r.stderr}`.trim().split('\n').slice(-5).join('\n')}` : undefined)
  }
  return { tests, broken, failed: tests.filter((x) => !x.ok && !x.skipped) }
}

const results = { caught: 'จับได้', other: 'จับได้แต่ผิดข้อ', missed: 'หลุด', broken: 'ไม่นับ: compile ไม่ผ่านหรือรันไม่ได้' }

async function tryOne(t, b, db) {
  const file = join(t.code, b.file)
  const text = readFileSync(file, 'utf8')
  const at = places(text, b.old)
  if (at.length !== 1) refuse(`${b.file} เปลี่ยนระหว่างรัน ให้รันใหม่`)
  writeFileSync(file, text.slice(0, at[0]) + b.new + text.slice(at[0] + b.old.length))
  try {
    if (/\.[cm]?js$/.test(b.file)) {
      const { code, stderr } = await t.run(process.execPath, ['--check', file])
      if (code) return { result: 'broken', by: [/^\w*Error.*/m.exec(stderr)?.[0] ?? ''] }
    }
    const { broken, failed } = await look(t, b.targets, db)
    if (broken) return { result: 'broken', by: [broken.split('\n')[0]] }
    const own = failed.filter((x) => names(b.scenario).test(x.name) || (/^\s+\S+\.go:\d+: /.test(x.error) && names(b.scenario).test(x.error)))
    return { result: own.length ? 'caught' : failed.length ? 'other' : 'missed', by: (own.length ? own : failed).map((x) => x.name) }
  } finally {
    // Tests may write files too. The settings keep Git in the copy, whatever the broken code did to it.
    const at = { GIT_DIR: join(t.code, '.git'), GIT_WORK_TREE: t.code }
    git(t.code, ['reset', '--quiet', '--hard'], at)
    git(t.code, ['clean', '--quiet', '-ffd'], at)
  }
}

/** Returns the breaks with result: caught, other, missed or broken, and by: the names of the tests that failed. */
export async function prove(root, text, { db, signal, docker, workers = Math.max(1, Math.min(4, availableParallelism() >> 1)), log = console.error } = {}) {
  const tree = treeOf(root)
  const breaks = readBreaks(root, text)
  const targets = [...new Set(breaks.flatMap((b) => b.targets))]
  const before = new Map()
  const first = [...targets]
  const rest = [...breaks]
  let start
  let give
  const asItIs = new Promise((yes, no) => { start = yes; give = no })
  asItIs.catch(() => {})

  // Nothing is broken yet: every test has to pass, and those with the number have to run.
  const check = () => {
    const problems = targets.filter((x) => before.get(x).broken || before.get(x).failed.length).map((x) => {
      const { broken, failed } = before.get(x)
      return `${x}: ${broken ?? failed.map((f) => `${f.name}${f.error ? `\n    ${short(f.error.trim().split('\n')[0], 200)}` : ''}`).slice(0, 5).join('\n  ')}`
    })
    if (problems.length) refuse(`ยังไม่ได้ทำอะไรให้ผิด แต่การทดสอบไม่ผ่านอยู่แล้ว ถ้าต้องใช้ฐานข้อมูลให้เพิ่ม DB=1:\n${problems.join('\n')}`)
    for (const b of breaks) {
      const own = b.targets.flatMap((x) => before.get(x).tests).filter((x) => names(b.scenario).test(x.name))
      if (own.length && own.every((x) => x.skipped)) problems.push(b.scenario)
    }
    if (problems.length) refuse(`การทดสอบของเลขนี้ถูกข้ามทั้งหมด: ${[...new Set(problems)].join(', ')}`)
  }
  const work = async (t) => {
    for (let x; (x = first.shift());) {
      before.set(x, await look(t, [x], db))
      log(`ก่อนทำให้ผิด ${x}: ${before.get(x).broken || before.get(x).failed.length ? 'ไม่ผ่าน' : 'ผ่าน'}`)
      if (before.size === targets.length) { check(); start() }
    }
    await asItIs
    for (let b; (b = rest.shift());) {
      Object.assign(b, await tryOne(t, b, db))
      log(`${results[b.result]} ${b.scenario} ${b.file}:${b.line}`)
    }
  }
  const all = await Promise.allSettled(Array.from({ length: Math.min(workers, Math.max(targets.length, breaks.length)) }, () => trial(root, { tree, signal, docker, log }, work).catch((e) => {
    // One that cannot go on ends the others too.
    first.length = rest.length = 0
    give(e)
    throw e
  })))
  const failed = all.find((r) => r.status === 'rejected')
  if (failed) throw failed.reason
  return breaks
}

const cell = (text) => short(text.replace(/\s+/g, ' ').trim(), 120).replaceAll('|', '\\|')
const code = (text) => `\`${cell(text).replaceAll('`', "'")}\``

export function table(breaks) {
  const what = (b) => {
    if (b.note) return cell(b.note)
    // The first line that differs says enough.
    const [old, now] = [b.old, b.new].map((x) => x.split('\n'))
    const i = old.findIndex((l, n) => l !== now[n])
    return `${code(old[i] ?? '')} → ${now[i]?.trim() ? code(now[i]) : 'ลบ'}`
  }
  const by = (b) => (b.by.length ? `${b.by.slice(0, 2).map(code).join(', ')}${b.by.length > 2 ? ` และอีก ${b.by.length - 2}` : ''}` : '-')
  return `| scenario | ทำให้ผิดที่ | ทำอะไร | ผล | การทดสอบที่ไม่ผ่าน |
|---|---|---|---|---|
${breaks.map((b) => `| ${b.scenario} | ${cell(`${b.file}:${b.line}`)} | ${what(b)} | ${results[b.result]} | ${by(b)} |`).join('\n')}`
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { FILE = '.verify/breaks.json', DB, WORKERS } = process.env
  await stoppable(async (signal) => {
    const file = resolve(here, FILE)
    if (!existsSync(file)) refuse(`ไม่มีไฟล์ ${FILE} ให้เขียนรายการ [{ "scenario": "gate/S5", "file": "tools/publish.mjs", "old": "ข้อความเดิม", "new": "ข้อความที่ผิด" }] ใส่ "test" และ "note" เพิ่มได้`)
    tellLeft(here)
    const breaks = await prove(here, readFileSync(file, 'utf8'), { db: DB && DB !== '0', signal, ...(WORKERS && { workers: Math.max(1, Number(WORKERS) || 1) }) })
    const caught = breaks.filter((b) => b.result === 'caught').length
    console.log(`${table(breaks)}\n\nจับได้ ${caught} จาก ${breaks.length} ข้อ`)
    return caught === breaks.length ? 0 : 1
  })
}
