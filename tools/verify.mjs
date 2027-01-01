// make verify: run what this change needs, and write a pass for exactly this code
// (docs/design/11-ai-sdlc.md section 4). What must hold is in test/scenarios/gate.md.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { saysGenerated } from './claimed.mjs'
import { enoughRoom } from './disk.mjs'
import { parseDiff, weakened } from './guard.mjs'
import { goPackages, impact, isGenerated, namedInGo, readGoImports, readGoPackages, readWebCases, readWebImports } from './impact.mjs'
import { govulncheck } from './pinned.mjs'
import { publishable } from './publish.mjs'
import { git, refuse, Refused, root as here, run, testDatabase } from './run.mjs'
import { started } from './started.mjs'
import { checks, memory, reads, seenByWeb, today, untouched } from './steps.mjs'
import { inThaiTime } from './thai-time.mjs'
import { isWebTest, unstable, webTests } from './web-tests.mjs'

// The Git tree of the files as they are now, committed or not. The real index is left alone.
export function treeOf(root) {
  const dir = mkdtempSync(join(tmpdir(), 'pf-tree-'))
  try {
    const env = { GIT_INDEX_FILE: join(dir, 'index') }
    git(root, ['read-tree', 'HEAD'], env)
    git(root, ['add', '--all'], env)
    return git(root, ['write-tree'], env)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// When every file was last written. Shows a file that changed and changed back, which the tree does not.
function writtenIn(root) {
  const files = git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']).split('\0').filter(Boolean)
  return new Map(files.map((f) => { const s = statSync(join(root, f), { throwIfNoEntry: false }); return [f, s ? `${s.mtimeMs} ${s.ctimeMs} ${s.size}` : ''] }))
}

export function changeSince(root, main = 'origin/main') {
  const base = git(root, ['merge-base', 'HEAD', main])
  const tree = treeOf(root)
  const who = { GIT_AUTHOR_NAME: 'gate', GIT_AUTHOR_EMAIL: 'gate@localhost', GIT_COMMITTER_NAME: 'gate', GIT_COMMITTER_EMAIL: 'gate@localhost' }
  return {
    main,
    base,
    tree,
    // A commit that no branch points to, so Git can compare files that are not committed yet.
    snapshot: git(root, ['commit-tree', tree, '-p', base, '-m', 'make verify'], who),
    changed: git(root, ['diff', '--name-only', '--no-renames', '-z', base, tree]).split('\0').filter(Boolean),
  }
}

/** The pass of today for this change. The risk in it is only true against the same commit of main. */
export function receiptFor(root, { tree, base }) {
  const file = join(root, '.verify', `${tree}.json`)
  const receipt = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined
  return receipt?.day === today() && receipt.base === base ? receipt : undefined
}

/**
 * The pass for the last commit, made today, or undefined. make merge asks this right before it pushes, so
 * work that was checked but not committed does not count.
 * A pass is about the files. Commits made since then, their messages, and the other texts in more
 * are read again here.
 */
export async function passFor(root, main, more = [], readAgain = publishable) {
  const change = changeSince(root, main)
  const receipt = receiptFor(root, change)
  if (!receipt || git(root, ['rev-parse', 'HEAD^{tree}']) !== change.tree) return undefined
  await readAgain(root, change, more)
  return receipt
}

/**
 * Runs groups of gates in order; gates in one group run side by side, and all of them finish. A gate
 * returns a note, or throws. Anything that stops a gate from finishing counts as not passed.
 * A gate with a key is not run again when that key passed before. It may also add keys of its own
 * parts to the list it is given. writes: files of the repo that the gate writes itself; such a gate
 * is alone in its group. Results are kept as soon as a gate ends, so a run that is stopped
 * halfway loses only the gates that were busy.
 */
export async function pass(root, change, groups, about = {}, log = console.log, remember) {
  const results = []
  rmSync(join(root, '.verify', `${change.tree}.json`), { force: true })
  // While no file is written, the tree cannot change either. That is much quicker to look at.
  let written = writtenIn(root)
  let moved = treeOf(root) !== change.tree
  for (const group of groups) {
    const show = (r) => {
      log(`${r.ok ? 'ผ่าน   ' : 'ไม่ผ่าน'} ${r.name} (${r.reused ? 'ผลเดิม' : `${r.seconds} วินาที`})${r.note ? `\n${r.note.replace(/^/gm, '        ')}` : ''}`)
      return r
    }
    const done = await Promise.all(group.map(async ({ name, key, writes, run }) => {
      if (key && remember.passed(key)) return show({ name, ok: true, note: remember.note(key), seconds: 0, reused: true })
      const parts = []
      const same = () => {
        const now = writtenIn(root)
        if (now.size !== written.size || [...now].some(([f, at]) => at !== written.get(f) && !writes?.(f))) return false
        if (!writes) return true
        written = now
        return treeOf(root) === change.tree
      }
      // Nobody knows which version of a file the gate read when a file was written since it started.
      const end = (result) => {
        if (!same()) moved = true
        else {
          for (const part of parts) remember.keep(part.key, part.ok, part.note)
          if (key) remember.keep(key, result.ok, result.ok ? result.note : '')
        }
        return show(result)
      }
      const start = Date.now()
      const seconds = () => Math.round((Date.now() - start) / 100) / 10
      try {
        const note = (await run(parts)) ?? ''
        return end({ name, ok: true, note: [note, key && remember.failed(key) && unstable].filter(Boolean).join('\n'), seconds: seconds() })
      } catch (e) {
        return end({ name, ok: false, note: e instanceof Refused ? e.message : `ตรวจไม่ได้: ${e.message}`, seconds: seconds() })
      }
    }))
    results.push(...done)
    if (moved) {
      log('ไม่ผ่าน โค้ดเปลี่ยนระหว่างตรวจ ให้รันใหม่')
      return { ok: false, results }
    }
    if (done.some((r) => !r.ok)) return { ok: false, results }
  }
  if (treeOf(root) !== change.tree) {
    log('ไม่ผ่าน โค้ดเปลี่ยนระหว่างตรวจ ให้รันใหม่')
    return { ok: false, results }
  }
  const receipt = { tree: change.tree, base: change.base, day: remember?.day ?? today(), at: new Date().toISOString(), ...about, gates: results }
  mkdirSync(join(root, '.verify'), { recursive: true })
  writeFileSync(join(root, '.verify', `${change.tree}.json`), `${JSON.stringify(receipt, null, 2)}\n`)
  return { ok: true, results, receipt }
}

export async function upToDate(root, generate) {
  const before = treeOf(root)
  await generate()
  const stale = git(root, ['diff', '--name-only', before, treeOf(root)])
  if (stale) refuse(`โค้ดที่สร้างอัตโนมัติไม่ตรงกับต้นทาง สร้างให้ใหม่แล้ว ตรวจดูแล้วรันอีกครั้ง:\n${stale}`)
}

/** The gates see this machine, the pass is about the repo. Refuse when the two differ. */
export function sameAsRepo(root) {
  const others = (...ignore) => git(root, ['ls-files', '--others', '-z', ...ignore, '--', 'api', 'cmd', 'db', 'design-system', 'internal', 'packages', 'test', 'tools', 'web']).split('\0').filter(Boolean)
  const seen = new Set(others('--exclude-standard'))
  const hidden = others('--exclude-per-directory=.gitignore').filter((f) => !seen.has(f))
  if (hidden.length) refuse(`ไฟล์ที่ถูกซ่อนด้วยการตั้งค่าของเครื่องนี้ จะไม่ไปกับ repo:\n${hidden.join('\n')}`)

  const installed = join(root, 'node_modules', '.package-lock.json')
  if (!existsSync(join(root, 'package-lock.json'))) return
  if (!existsSync(installed)) refuse('ยังไม่ได้ลงไลบรารี ให้รัน make setup')
  const packages = (file) => Object.entries(JSON.parse(readFileSync(file, 'utf8')).packages).filter(([path, p]) => path.includes('node_modules/') && !p.link)
  const have = new Map(packages(installed).map(([path, p]) => [path, p.version]))
  const wrong = packages(join(root, 'package-lock.json')).filter(([path, p]) => have.get(path) !== p.version && !(p.optional && !have.has(path))).map(([path]) => path)
  if (wrong.length) refuse(`ไลบรารีที่ลงไว้ไม่ตรงกับ package-lock.json ให้รัน make setup: ${wrong.slice(0, 5).join(', ')}`)
}

// One migration is Go code, and its number is here.
const goMigrations = 'internal/platform/db/db.go'
const isMigration = (f) => /^db\/migrations\/.*\.sql$/.test(f) || f === goMigrations

/** A database that already has the newest migration of main never gets one with a lower number, and the server does not start. */
export function migrationNumbers(root, { tree, main }) {
  const numbers = (rev) => new Map(git(root, ['ls-tree', '-r', '--name-only', rev, 'db/migrations/', goMigrations]).split('\n').filter(isMigration).flatMap((f) => (f === goMigrations
    ? [...git(root, ['show', `${rev}:${f}`]).matchAll(/NewGoMigration\((\d+)/g)].map(([call, n]) => [`${f} ${call}`, Number(n)])
    : [[f, parseInt(basename(f), 10)]])))
  const released = numbers(main)
  const newest = Math.max(0, ...released.values())
  const late = [...numbers(tree)].filter(([f, n]) => !released.has(f) && !(n > newest)).map(([f]) => f)
  if (late.length) refuse(`เลข migration ใหม่ต้องสูงกว่า ${newest} ซึ่งเป็นเลขสูงสุดบน main ไม่อย่างนั้นฐานที่อัปเดตไปแล้วจะอัปเดตต่อไม่ได้และเซิร์ฟเวอร์ไม่เปิด:\n${late.join('\n')}\nให้รวม main แล้วเปลี่ยนเป็นเลข ${newest + 1} ขึ้นไป ทั้งชื่อไฟล์และทุกที่ที่อ้างเลขเดิม แล้วรัน make gen`)
}

/** now, before: Map of id → text. before() is only asked when there is something to compare. */
export async function newProblems(now, before) {
  if (!now.size) return ''
  const old = await before()
  const fresh = [...now].filter(([id]) => !old.has(id))
  if (fresh.length) refuse(`ช่องโหว่ที่งานนี้เพิ่มเข้ามา:\n${fresh.map(([, text]) => text).join('\n')}`)
  return `ช่องโหว่ที่มีอยู่ก่อนแล้ว ไม่ขวางงานนี้ แต่ต้องเปิดงานด่วน (อย่าเขียนรายละเอียดใน issue สาธารณะ):\n${[...now.values()].join('\n')}`
}

// The scanner cannot read source code in the newest Go yet, so it reads the built program.
async function goVulnerabilities(root) {
  const dir = mkdtempSync(join(tmpdir(), 'pf-vuln-'))
  try {
    const program = join(dir, 'pharmaflow.exe')
    await run(root, 'go', ['build', '-o', program, './cmd/pharmaflow'])
    return calledVulnerabilities(await run(root, await govulncheck(), ['-mode=binary', '-format=json', program]))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export function calledVulnerabilities(text) {
  // The output is one JSON object after another, each closed by a brace at the start of a line.
  const items = text.split(/^\}\r?$/m).filter((t) => t.trim()).map((t) => JSON.parse(`${t}}`))
  if (!items.some((i) => i.config)) throw new Error('อ่านผลของ govulncheck ไม่ได้')
  const summary = new Map(items.filter((i) => i.osv).map(({ osv }) => [osv.id, osv.summary]))
  return new Map(items.filter((i) => i.finding?.trace[0].function).map(({ finding: f }) => [f.osv, `${f.osv} ${f.trace[0].module} ${f.trace[0].version ?? ''} ${summary.get(f.osv) ?? ''} แก้ในรุ่น ${f.fixed_version ?? 'ยังไม่มี'}`]))
}

function npmVulnerabilities(root) {
  let text
  // npm is a script on Windows and needs a shell. It also exits with 1 when it finds something.
  try { text = execFileSync('npm audit --json', { cwd: root, encoding: 'utf8', shell: true, maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] }) } catch (e) { text = e.stdout }
  return seriousPackages(JSON.parse(text))
}

export function seriousPackages(report) {
  if (!report.vulnerabilities) throw new Error(report.message ?? report.error?.summary ?? 'npm audit ไม่ตอบ')
  const serious = (v) => ['high', 'critical'].includes(v.severity)
  return new Map(Object.values(report.vulnerabilities).flatMap((v) => v.via.filter((a) => typeof a === 'object' && serious(a)).map((a) => [a.url, `${a.name} ${a.severity} ${a.title} ${a.url}`])))
}

async function vulnerabilities(root, base, changed) {
  const atBase = async (read) => {
    const dir = mkdtempSync(join(tmpdir(), 'pf-base-'))
    try {
      git(root, ['worktree', 'add', '--detach', dir, base])
      return await read(dir)
    } finally {
      try { git(root, ['worktree', 'remove', '--force', dir]) } catch { rmSync(dir, { recursive: true, force: true }) }
    }
  }
  const [inGo, inNpm] = await Promise.all([goVulnerabilities(root), npmVulnerabilities(root)])
  const notes = [
    await newProblems(inGo, () => atBase(goVulnerabilities)),
    await newProblems(inNpm, () => (changed.includes('package-lock.json') ? atBase(npmVulnerabilities) : inNpm)),
  ]
  return notes.filter(Boolean).join('\n')
}

// The code of a test without the lines that are only a comment, but with those that a tool reads.
const withoutNotes = (text) => text.replace(/^[ \t]*\/\/(?!\/|\s*@).*$/gm, '')

/** Which gates run for this change. does: what each gate calls, so a test can look without running them. */
export function gatesFor(root, change, needs, remember, does = real) {
  const step = (name, reads, run, ...more) => ({ name, key: remember.key(name, reads, ...more), run })
  const dist = (f) => /(^|\/)dist\//.test(f)
  const all = does.checks(root)
  const left = untouched(all, change.changed)
  const goTests = needs.go ?? []
  const texts = remember.files.filter((f) => isWebTest(f) && existsSync(join(root, f))).map((f) => withoutNotes(readFileSync(join(root, f), 'utf8')))
  const goReads = (f) => reads.go(f) || needs.goNames?.(f)
  const thai = does.inThaiTime(root, change, step, goReads)
  const webSees = change.changed.some((f) => seenByWeb(f) || texts.some((text) => text.includes(f)))
  const testsGo = goTests.length > 0 && step('การทดสอบ Go', goReads, () => does.goTests(root, remember.key('name of the Go results', () => false), needs.go), needs.go)
  return [
    [{ name: 'ของที่ห้ามเผยแพร่', run: () => does.publishable(root, change) }],
    [{ name: 'เครื่องนี้ตรงกับ repo', run: () => does.sameAsRepo(root) }],
    change.changed.some(isMigration) && [{ name: 'เลข migration', run: () => migrationNumbers(root, change) }],
    needs.generate && [{ ...step('โค้ดที่สร้างอัตโนมัติ', reads.generated, () => upToDate(root, () => does.generate(root))), writes: (f) => isGenerated(f) || /^go\.(mod|sum)$/.test(f) }],
    [
      ...all.filter((c) => !left.includes(c)).map((c) => (c.reads ? step(c.name, c.reads, async () => { await c.run() }) : { name: c.name, run: async () => { await c.run() } })),
      left.length > 0 && { name: 'การทดสอบของเครื่องมือที่ไม่ได้รัน', run: () => `ไม่ได้รัน ${left.length} ไฟล์ เพราะงานนี้ไม่ได้แก้ไฟล์ที่การทดสอบเหล่านี้อ่าน: ${left.map((c) => c.name).join(', ')}` },
    ].filter(Boolean),
    [
      !webSees && testsGo,
      // Again after a change in any file: a web test may read it.
      webSees && step('การทดสอบเว็บ', () => false, (parts) => does.webTests(root, remember, needs.web === 'all' ? undefined : change.base, parts), change.tree),
      (!goTests.length || !webSees) && { name: 'การทดสอบที่ไม่ได้รัน', run: () => `งานนี้ไม่ได้แก้สิ่งที่การทดสอบเหล่านี้เห็น: ${[!goTests.length && 'Go', !webSees && 'เว็บ'].filter(Boolean).join(' และ ')}` },
      !needs.docsOnly && step('ช่องโหว่', reads.libraries, () => does.vulnerabilities(root, change.base, change.changed), change.base),
    ].filter(Boolean),
    // After those of the web, which took three times as long beside them and failed because of it. They take the shorter time, so a mistake shows early.
    webSees && testsGo && [testsGo],
    thai.length > 0 && thai,
    needs.build && [{ ...step('make build', reads.build, () => does.build(root)), writes: dist }],
  ].filter(Boolean)
}
const real = {
  publishable,
  sameAsRepo,
  checks,
  webTests,
  inThaiTime,
  vulnerabilities,
  generate: (root) => run(root, process.execPath, ['tools/gen.mjs']),
  goTests: async (root, name, some) => {
    const lines = (await run(root, process.execPath, ['tools/test.mjs', name, ...(some === 'all' ? [] : some.map((p) => `./${p}`))])).split(/\r?\n/)
    const packages = lines.filter((l) => /^ok\s/.test(l))
    const kept = packages.filter((l) => l.endsWith('(cached)')).length
    return [`${some === 'all' ? 'ทุกแพ็กเกจ' : `เฉพาะที่งานนี้กระทบ: ${some.join(', ')}`}`, `รัน ${packages.length - kept} แพ็กเกจ · ใช้ผลเดิม ${kept} แพ็กเกจ`, ...lines.filter((l) => /^(ข้าม|ช้า) /.test(l))].join('\n')
  },
  build: async (root) => { await run(root, 'make', ['build']) },
}

// The tools of this change could be the ones that look away, so those of main judge it too.
async function judgedByMain(root, { base, changed }, diff, imports) {
  const files = git(root, ['ls-tree', '--name-only', base, 'tools/']).split('\n').filter((f) => f.endsWith('.mjs'))
  if (!changed.some((f) => /^tools\/[^/]+\.mjs$/.test(f)) || !files.includes('tools/guard.mjs')) return { weakened: [], risk: 'low' }
  const dir = join(root, '.verify', 'main', base)
  mkdirSync(join(dir, 'tools'), { recursive: true })
  for (const f of files) writeFileSync(join(dir, f), git(root, ['show', `${base}:${f}`]))
  try {
    const [guard, old] = await Promise.all(['guard', 'impact'].map((f) => import(pathToFileURL(join(dir, 'tools', `${f}.mjs`)).href)))
    return { weakened: guard.weakened(guard.parseDiff(diff)), risk: old.impact(changed, imports).risk }
  } catch {
    return { weakened: ['tools/guard.mjs: ใช้ชุดของ main ตรวจไม่ได้'], risk: 'high' }
  }
}
const higher = (a, b) => ['high', 'normal', 'low'].find((risk) => [a, b].includes(risk))

export async function verify(root, { main, does, log = console.log } = {}) {
  // The tests of the gate give does, and they start nothing that fills a disk.
  if (!does && !enoughRoom(root, log)) return { ok: false }
  const change = changeSince(root, main)
  const remember = memory(root, change.tree)
  if (!change.changed.length) {
    // Commits that cancel each other out still show what they held.
    const { ok } = await pass(root, change, gatesFor(root, change, { docsOnly: true }, remember, does).slice(0, 1), {}, log, remember)
    rmSync(join(root, '.verify', `${change.tree}.json`), { force: true })
    log('ไม่มีไฟล์ใดต่างจาก main')
    return { ok }
  }
  const imports = { goImports: readGoImports(root), webImports: readWebImports(root) }
  const needs = (does?.impact ?? impact)(change.changed, imports)
  const packages = readGoPackages(root)
  needs.go = goPackages(change.changed, packages, readWebCases(root))
  needs.goNames = namedInGo(packages)
  needs.generate ||= change.changed.some((f) => !f.startsWith('spikes/') && saysGenerated(root, f))
  const diff = git(root, ['diff', '-U0', '--text', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-color', '--src-prefix=a/', '--dst-prefix=b/', change.base, change.tree])
  const old = await judgedByMain(root, change, diff, imports)
  const weaker = [...new Set([...weakened(parseDiff(diff)), ...old.weakened])]
  needs.risk = higher(needs.risk, old.risk)
  const { screens } = needs
  log(`แก้ ${change.changed.length} ไฟล์ · ความเสี่ยง${{ low: 'ต่ำ', normal: 'ปกติ', high: 'สูง' }[needs.risk]} · ${needs.docsOnly ? 'เอกสารอย่างเดียว' : needs.full ? 'รันทุกด่าน' : 'รันเฉพาะที่กระทบ'}`)
  if (needs.go.length) log(`ฐานข้อมูลของการทดสอบ Go: ${testDatabase().from}`)
  const result = await pass(root, change, gatesFor(root, change, needs, remember, does), { risk: needs.risk, full: needs.full, screens, screensTested: false, weakened: weaker }, log, remember)
  if (screens.all.length || screens.smoke.length) {
    log(`\nหน้าจอที่กระทบ ยังไม่มีการทดสอบหน้าจออัตโนมัติ ต้องเปิดดูเอง:${screens.all.length ? ` ครบ: ${screens.all.join(', ')}` : ''}${screens.smoke.length ? ` เส้นทางหลัก: ${screens.smoke.join(', ')}` : ''}`)
  }
  if (weaker.length) log(`\nอาจลดด่าน ต้องถามเจ้าของก่อน merge:\n${weaker.map((w) => `  - ${w}`).join('\n')}`)
  return result
}

if (started(import.meta)) {
  try { git(here, ['fetch', '--quiet', 'origin', 'main']) } catch { console.log('ติดต่อ GitHub ไม่ได้ เทียบกับ main ที่มีในเครื่อง') }
  const { ok, receipt } = await verify(here)
  if (receipt) console.log(`\nผ่าน · ใบผ่าน .verify/${receipt.tree}.json`)
  else if (!ok) console.log('\nไม่ผ่าน ไม่มีใบผ่าน')
  process.exitCode = ok ? 0 : 1
}
