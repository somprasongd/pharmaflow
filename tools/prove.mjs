// make prove: breaks the code on purpose, one place at a time in a trial copy, and shows which tests notice
// (docs/design/11-ai-sdlc.md section 2). What must hold is in test/scenarios/chores.md.
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { join, posix, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { bin, git, given, refuse, root as here } from './run.mjs'
import { parseScenarios } from './scenarios.mjs'
import { stoppable, tellLeft, trial } from './trial.mjs'
import { treeOf } from './verify.mjs'
import { vitestRun } from './web-tests.mjs'

const isWeb = (f) => /^(web|design-system|packages)\/.*\.(test|spec)\.[cm]?[jt]sx?$/.test(f)
const isNode = (f) => !isWeb(f) && f.endsWith('.test.mjs')
const isGo = (f) => f.endsWith('_test.go')
const isTest = (f) => isWeb(f) || isNode(f) || isGo(f)
const isTyped = (f) => /\.[cm]?tsx?$/.test(f)
const kindOf = (target) => (isWeb(target) ? 'web' : isNode(target) ? 'node' : 'go')
const names = (id) => new RegExp(`(?<![\\w-])${id}(?!\\d)`)
const lines = (text) => [text].flat().join('\n')
const short = (text, size) => (text.length > size ? `${text.slice(0, size - 1)}…` : text)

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
  const tests = files.filter(isTest).map((f) => [f, readFileSync(join(root, f), 'utf8')])
  const target = (f) => (isGo(f) ? `./${posix.dirname(f)}` : f)
  const problems = []
  const breaks = list.map((b, i) => {
    const wrong = (why) => problems.push(`ข้อ ${i + 1} (${b?.scenario}): ${why}`)
    if (!/^([A-Z]{3}-\d{2}|[a-z]+)\/S\d+$/.test(b?.scenario)) return wrong('scenario ต้องเป็นเลข เช่น gate/S5')
    if (typeof b.file !== 'string' || !files.includes(b.file) || !lstatSync(join(root, b.file)).isFile()) return wrong(`ไม่มีไฟล์ ${b.file} ใน repo`)
    if (isTest(b.file)) return wrong(`${b.file} เป็นไฟล์ทดสอบ ให้ทำให้โค้ดจริงผิด ไม่ใช่การทดสอบ`)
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
    // Go tests that may have the number in a message and not in their name.
    const inside = tests.filter(([f]) => isGo(f)).flatMap(([, t]) => t.split(/^(?=func )/m)).filter((f) => names(b.scenario).test(f)).map((f) => /^func (Test\w*)/.exec(f)?.[1]).filter(Boolean)
    return { ...b, old, new: lines(b.new), line: code.slice(0, at[0]).split('\n').length, targets, inside }
  })
  if (problems.length) refuse(`รายการที่จะทำให้ผิดใช้ไม่ได้:\n${problems.join('\n')}`)
  return breaks
}

// Each runs test files or packages in the copy, and returns
// { tests: [{ id, name, ok, skipped, error, said }], broken, code }. said: a message that may have the number.
// broken: why the tests could not say anything.
const runners = {
  async go(t, packages) {
    const ran = await t.run('go', ['test', '-json', '-count=1', '-timeout=5m', ...packages])
    const events = ran.stdout.split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l))
    const said = new Map()
    // Only what t.Error and t.Fatal say, not t.Log.
    for (const e of events) if (e.OutputType === 'error' || e.OutputType === 'error-continue') said.set(e.Package + e.Test, `${said.get(e.Package + e.Test) ?? ''}${e.Output}`)
    const built = !events.some((e) => e.Action === 'build-fail' || e.FailedBuild)
    const stopped = events.find((e) => e.Action === 'fail' && !e.Test && !events.some((x) => x.Action === 'fail' && x.Test && x.Package === e.Package))
    return {
      ...ran,
      broken: built ? stopped && `${stopped.Package} รันไม่จบ` : events.filter((e) => e.Action === 'build-output').map((e) => e.Output).join('').split('\n').find((l) => l && !l.startsWith('#')) ?? 'compile ไม่ผ่าน',
      tests: events.filter((e) => e.Test && /^(pass|fail|skip)$/.test(e.Action)).map((e) => ({ id: `${e.Package} ${e.Test}`, name: e.Test, ok: e.Action !== 'fail', skipped: e.Action === 'skip', error: said.get(e.Package + e.Test), said: said.get(e.Package + e.Test) })),
    }
  },
  async node(t, files) {
    const ran = await t.run(process.execPath, ['--test', '--test-force-exit', `--test-reporter=${pathToFileURL(join(here, 'tools/prove-reporter.mjs')).href}`, ...files])
    const all = ran.stdout.split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l))
    // A file that could not be read or that stopped halfway is reported as a test with the name of the file.
    const isFile = (r) => resolve(t.code, r.name) === r.file
    return { ...ran, broken: all.filter((r) => isFile(r) && !r.ok).map((r) => `${r.name} รันไม่จบ`)[0], tests: all.filter((r) => !isFile(r)).map((r) => ({ ...r, id: `${relative(t.code, r.file)} ${r.name}` })) }
  },
  async web(t, files) {
    const report = join(t.home, 'web.json')
    const [vitest, ...args] = vitestRun()
    const ran = await t.run(process.execPath, [join(t.code, relative(here, vitest)), ...args, ...files.map((f) => join(t.code, f).replaceAll('\\', '/')), '--reporter=json', `--outputFile=${report}`], { cwd: join(t.code, 'web') })
    if (!existsSync(report)) return { ...ran, broken: 'Vitest ไม่ได้เขียนผล', tests: [] }
    const results = JSON.parse(readFileSync(report, 'utf8')).testResults
    return {
      ...ran,
      broken: results.filter((r) => r.status === 'failed' && !r.assertionResults.some((a) => a.status === 'failed')).map((r) => r.message.split('\n')[0] || 'รันไฟล์ทดสอบไม่จบ')[0],
      tests: results.flatMap((r) => r.assertionResults.map((a) => ({ id: `${relative(t.code, r.name)} ${a.fullName}`, name: a.fullName, ok: a.status !== 'failed', skipped: !/^(passed|failed)$/.test(a.status), error: a.failureMessages?.join('\n') }))),
    }
  },
}

/** What TypeScript says about the web app. Unused names are no reason: taking something away leaves them behind. */
async function typeError(t) {
  const { code, stdout } = await t.run(process.execPath, [join(t.code, relative(here, bin('typescript', 'tsc'))), '--noEmit', '--pretty', 'false', '--noUnusedLocals', 'false', '--noUnusedParameters', 'false'], { cwd: join(t.code, 'web') })
  return code ? stdout.split('\n')[0] || 'ตรวจชนิดไม่ได้' : undefined
}

async function look(t, targets) {
  const tests = []
  let broken
  for (const [kind, run] of Object.entries(runners)) {
    const mine = targets.filter((x) => kindOf(x) === kind)
    if (!mine.length) continue
    const r = await run(t, mine)
    tests.push(...r.tests)
    const failed = r.tests.filter((x) => !x.ok && !x.skipped)
    // JavaScript has no compiler to say that a name does not exist.
    const unknown = failed.map((x) => /^(ReferenceError|SyntaxError: The requested module)\b.*/.exec(x.error)?.[0]).find(Boolean)
    broken ??= r.broken ?? (r.late ? 'นานเกินกำหนด' : unknown) ?? (r.code && !failed.length ? `จบด้วยรหัส ${r.code} โดยไม่มีการทดสอบใดไม่ผ่าน\n${`${r.stdout}\n${r.stderr}`.trim().split('\n').slice(-5).join('\n')}` : undefined)
  }
  return { tests, broken, failed: tests.filter((x) => !x.ok && !x.skipped) }
}

const results = { caught: 'จับได้', other: 'จับได้แต่ผิดข้อ', missed: 'หลุด', broken: 'ไม่นับ: compile ไม่ผ่านหรือรันไม่ได้' }

/** before: the tests that ran while nothing was broken. */
async function tryOne(t, b, before) {
  const file = join(t.code, b.file)
  const text = readFileSync(file, 'utf8')
  const [at] = places(text, b.old)
  writeFileSync(file, text.slice(0, at) + b.new + text.slice(at + b.old.length))
  const { code, stderr } = /\.[cm]?js$/.test(b.file) ? await t.run(process.execPath, ['--check', file]) : {}
  const wrong = code ? /^\w*Error.*/m.exec(stderr)?.[0] ?? '' : isTyped(b.file) && await typeError(t)
  if (typeof wrong === 'string') return { result: 'broken', by: [wrong] }
  const { broken, failed, tests } = await look(t, b.targets)
  if (broken) return { result: 'broken', by: [broken.split('\n')[0]] }
  const own = failed.filter((x) => names(b.scenario).test(x.name) || names(b.scenario).test(x.said))
  if (own.length) return { result: 'caught', by: own.map((x) => x.name) }
  const ran = new Set(tests.map((x) => x.id))
  const gone = before.filter((x) => !x.skipped && !ran.has(x.id))
  if (gone.length) return { result: 'broken', by: [`ไม่ได้รัน ${gone[0].name}`] }
  return { result: failed.length ? 'other' : 'missed', by: failed.map((x) => x.name) }
}

const types = 'ชนิดของโค้ดเว็บ'

/** Returns the breaks with result: caught, other, missed or broken, and by: the names of the tests that failed. */
export async function prove(root, text, { db, signal, docker, limit = 6 * 60_000, workers = Math.max(1, Math.min(4, availableParallelism() >> 1)), log = console.error } = {}) {
  const tree = treeOf(root)
  const breaks = readBreaks(root, text)
  // A copy and a database of its own each time, so nothing that one leaves behind can reach the next.
  const each = async (list, use) => {
    const rest = [...list]
    const work = async () => { for (let x; (x = rest.shift());) await trial(root, { tree, db, signal, docker, log }, (t) => use({ ...t, run: (file, args, options) => t.run(file, args, { limit, ...options }) }, x)) }
    const all = await Promise.allSettled(Array.from({ length: Math.min(workers, list.length) }, () => work().catch((e) => { rest.length = 0; throw e })))
    const failed = all.find((r) => r.status === 'rejected')
    if (failed) throw failed.reason
  }

  // Nothing is broken yet: every test has to pass, and those with the number have to run.
  const targets = [...new Set(breaks.flatMap((b) => b.targets))]
  const before = new Map()
  await each([...targets, ...(breaks.some((b) => isTyped(b.file)) ? [types] : [])], async (t, x) => {
    const r = x === types ? { broken: await typeError(t), tests: [], failed: [] } : await look(t, [x])
    before.set(x, r)
    log(`ก่อนทำให้ผิด ${x}: ${r.broken || r.failed.length ? 'ไม่ผ่าน' : 'ผ่าน'}`)
  })
  const failing = [...before].filter(([, r]) => r.broken || r.failed.length).map(([x, { broken, failed }]) => `${x}: ${broken ?? failed.map((f) => `${f.name}${f.error ? `\n    ${short(f.error.trim().split('\n')[0], 200)}` : ''}`).slice(0, 5).join('\n  ')}`)
  if (failing.length) refuse(`ยังไม่ได้ทำอะไรให้ผิด แต่การทดสอบไม่ผ่านอยู่แล้ว ถ้าต้องใช้ฐานข้อมูลให้เพิ่ม DB=1:\n${failing.join('\n')}`)
  const ran = (b) => b.targets.flatMap((x) => before.get(x).tests)
  const skipped = breaks.filter((b) => {
    const named = ran(b).filter((x) => names(b.scenario).test(x.name))
    const own = named.length ? named : ran(b).filter((x) => b.inside.includes(x.name.split('/')[0]))
    // A test whose parts are all skipped passes itself.
    return own.length && own.every((x) => x.skipped || own.some((part) => part.name.startsWith(`${x.name}/`)))
  })
  if (skipped.length) refuse(`การทดสอบของเลขนี้ถูกข้ามทั้งหมด: ${[...new Set(skipped.map((b) => b.scenario))].join(', ')}`)

  await each(breaks, async (t, b) => {
    Object.assign(b, await tryOne(t, b, ran(b)))
    log(`${results[b.result]} ${b.scenario} ${b.file}:${b.line}`)
  })
  return breaks
}

/** The scenarios that this change adds or edits and that no break is written for. A person looks at those with (manual: ...). Returns undefined when there is no main to compare with. */
export function without(root, breaks) {
  const main = spawnSync('git', ['merge-base', 'origin/main', 'HEAD'], { cwd: root, encoding: 'utf8' }).stdout.trim()
  if (!main) return undefined
  const files = git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', 'test/scenarios']).split('\0').filter((f) => f.endsWith('.md') && existsSync(join(root, f)))
  return [...new Set(files)].sort().flatMap((f) => {
    const was = new Set(parseScenarios(spawnSync('git', ['show', `${main}:${f}`], { cwd: root, encoding: 'utf8' }).stdout).map((s) => s.id + s.line))
    return parseScenarios(readFileSync(join(root, f), 'utf8')).filter((s) => !s.manual && !was.has(s.id + s.line)).map((s) => `${posix.basename(f, '.md')}/${s.id}`)
  }).filter((id) => !breaks.some((b) => b.scenario === id))
}

const cell = (text) => short(text.replace(/\s+/g, ' ').trim(), 120).replaceAll('|', '\\|')
const code = (text) => `\`${cell(text).replaceAll('`', "'")}\``

export function table(breaks) {
  const what = (b) => {
    if (b.note) return cell(b.note)
    // The first line that differs says enough.
    const [old, now] = [b.old, b.new].map((x) => x.split('\n'))
    while (old.length && old[0] === now[0]) { old.shift(); now.shift() }
    while (old.length && old.at(-1) === now.at(-1)) { old.pop(); now.pop() }
    const [was, is] = [old, now].map((x) => x.find((l) => l.trim()))
    return was && is ? `${code(was)} → ${code(is)}` : was ? `ลบ ${code(was)}` : `เพิ่ม ${code(is ?? '')}`
  }
  const by = (b) => (b.by.length ? `${b.by.slice(0, 2).map(code).join(', ')}${b.by.length > 2 ? ` และอีก ${b.by.length - 2}` : ''}` : '-')
  return `| scenario | ทำให้ผิดที่ | ทำอะไร | ผล | การทดสอบที่ไม่ผ่าน |
|---|---|---|---|---|
${breaks.map((b) => `| ${b.scenario} | ${cell(`${b.file}:${b.line}`)} | ${what(b)} | ${results[b.result]} | ${by(b)} |`).join('\n')}`
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { DB, WORKERS } = given
  const FILE = given.FILE || '.verify/breaks.json'
  await stoppable(async (signal) => {
    const file = resolve(here, FILE)
    if (!existsSync(file)) refuse(`ไม่มีไฟล์ ${FILE} ให้เขียนรายการ [{ "scenario": "gate/S5", "file": "tools/publish.mjs", "old": "ข้อความเดิม", "new": "ข้อความที่ผิด" }] ใส่ "test" และ "note" เพิ่มได้`)
    tellLeft(here)
    const breaks = await prove(here, readFileSync(file, 'utf8'), { db: DB && DB !== '0', signal, ...(WORKERS && { workers: Math.max(1, Number(WORKERS) || 1) }) })
    const caught = breaks.filter((b) => b.result === 'caught').length
    console.log(`${table(breaks)}\n\nจับได้ ${caught} จาก ${breaks.length} ข้อ`)
    const rest = without(here, breaks)
    if (!rest) console.log('ตรวจไม่ได้ว่า scenario ใดขาดในรายการ เพราะไม่มี origin/main หรือไม่มีจุดร่วมกับมัน ให้รัน git fetch origin main')
    else if (rest.length) console.log(`scenario ที่งานนี้เพิ่มหรือแก้ แต่ไม่มีในรายการ: ${rest.join(', ')}`)
    return caught === breaks.length ? 0 : 1
  })
}
