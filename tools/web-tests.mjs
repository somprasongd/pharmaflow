// The web tests for make verify. Remembers each test file on its own.
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { resolve } from './impact.mjs'
import { bin, refuse, root as here, run } from './run.mjs'
import { reads } from './steps.mjs'

// Reads files in a way that the paths in the code do not show.
const hidden = /import\.meta\.glob|['"](node:|(fs|child_process)(\/\w+)?['"])|\bimport\(\s*[^'"\s]|\bfrom\s*['"]\.\.?['"]/

/**
 * Test file → which files it reads: every path that its code names, directly or through others, and
 * everything that is not code in web/src. A path that leads to no file makes the test read all.
 * direct: it may read files that the import graph of Vitest does not show, such as what a style sheet imports.
 */
export function readsOfTests(root, files) {
  const code = new Set(files.filter((f) => /^web\/src\/.*\.[cm]?[jt]sx?$/.test(f)))
  const text = (f) => readFileSync(join(root, f), 'utf8')
  const setup = files.some((f) => /^web\/vite(st)?\.config\.\w+$/.test(f) && /setupFiles|globalSetup|src\//.test(text(f)))
  const seen = new Map()
  const named = (f) => {
    if (!seen.has(f)) {
      const paths = [...text(f).matchAll(/['"`]((?:\.{1,2}|@)\/[^'"`]*)['"`]/g)].map(([, p]) => resolve(root, p.startsWith('@/') ? `web/src/${p.slice(2)}` : posix.join(posix.dirname(f), p)))
      seen.set(f, { paths: paths.filter(Boolean), clear: paths.every(Boolean) && !hidden.test(text(f)) })
    }
    return seen.get(f)
  }
  return new Map(files.filter((f) => /^(web|design-system|packages)\/.*\.(test|spec)\.[cm]?[jt]sx?$/.test(f)).map((test) => {
    const found = new Set([test])
    for (const f of found) if (code.has(f)) for (const to of named(f).paths) found.add(to)
    const all = setup || !code.has(test) || [...found].some((f) => code.has(f) && !named(f).clear)
    const read = (f) => (all && reads.web(f)) || found.has(f) || (reads.web(f) && !code.has(f))
    return [test, Object.assign(read, { direct: all || [...found].some((f) => !code.has(f)) })]
  }))
}

export const unstable = 'เคยไม่ผ่านทั้งที่ไม่มีไฟล์ใดเปลี่ยน การทดสอบอาจไม่นิ่ง หรือตอนนั้นเครื่องไม่พร้อม'

/** since: a commit to compare with, or undefined for all tests. parts collects { key, ok, note } to keep. */
export async function webTests(root, memory, since, parts, vitest = realVitest) {
  const tests = readsOfTests(root, memory.files)
  const keys = new Map([...tests].map(([test, reads]) => [test, memory.key(test, reads)]))
  const left = [...keys].filter(([, key]) => !memory.passed(key)).map(([test]) => test)
  const kept = [...keys].filter(([, key]) => memory.passed(key) && memory.note(key)).map(([test, key]) => `${test}: ${memory.note(key)}`)
  if (!left.length) return [`ใช้ผลเดิม ${keys.size} ไฟล์`, ...kept].join('\n')
  // Vitest picks the tests of a change by what they import. A test that reads files in another way always runs.
  const direct = left.filter((test) => !since || tests.get(test).direct)
  const picked = left.filter((test) => !direct.includes(test))
  const runs = []
  if (direct.length) runs.push(await vitest(root, direct))
  if (picked.length) runs.push(await vitest(root, picked, since))
  const results = new Map()
  for (const [test, ok] of runs.flatMap((r) => [...r.results])) results.set(test, ok && results.get(test) !== false)
  const errors = runs.reduce((sum, r) => sum + r.errors, 0)
  const failures = runs.map((r) => r.failure).filter(Boolean)
  // Nobody knows which file an error outside the tests came from, so then no file counts as passed.
  const shaky = left.filter((test) => results.get(test) && memory.failed(keys.get(test)))
  if (!errors) for (const [test, ok] of results) if (keys.has(test)) parts.push({ key: keys.get(test), ok, note: shaky.includes(test) ? unstable : '' })
  if (failures.length > 1) refuse(failures.map((e) => e.message).join('\n'))
  if (failures.length || errors) throw failures[0] ?? new Error(`มี error นอกการทดสอบ ${errors} รายการ`)
  const without = [...results].filter(([, ok]) => !ok).map(([test]) => test)
  if (without.length) refuse(`ไม่มีการทดสอบในไฟล์ ข้ามทั้งไฟล์ หรือรันไม่จบ: ${without.join(', ')}`)
  const missing = direct.filter((test) => !results.has(test))
  if (missing.length) throw new Error(`Vitest ไม่ได้รัน ${missing.join(', ')}`)
  return [`รัน ${results.size} ไฟล์ · ใช้ผลเดิม ${keys.size - left.length} ไฟล์`, ...kept, ...shaky.map((test) => `${test}: ${unstable}`)].join('\n')
}

export async function realVitest(at, tests, since) {
  // Vitest finds and names files by where they really are, so a link in the path would match none of them.
  const root = realpathSync.native(at)
  const dir = mkdtempSync(join(tmpdir(), 'pf-vitest-'))
  try {
    const report = join(dir, 'report.json')
    const path = (f) => join(root, f).replaceAll('\\', '/')
    // Its cache on disk does not notice a change in a style sheet that another one imports.
    const args = [bin('vitest'), 'run', '--fsModuleCache=false', ...tests.map(path), ...(since ? ['--changed', since] : []), '--passWithNoTests', '--reporter=default', `--reporter=${join(here, 'tools/web-reporter.mjs').replaceAll('\\', '/')}`]
    const failure = await run(join(root, 'web'), process.execPath, args, { env: { ...process.env, PF_WEB_REPORT: report } }).then(() => undefined, (e) => e)
    if (!existsSync(report)) throw failure ?? new Error('Vitest ไม่ได้เขียนผล')
    const { files, found, errors } = JSON.parse(readFileSync(report, 'utf8'))
    const name = (f) => f.replaceAll('\\', '/').slice(path('.').length + 1)
    // No files run is fine when Vitest looked at every test and none has to do with the change, not when it did not see them.
    const known = new Set(found.map(name))
    const lost = tests.filter((test) => !known.has(test))
    const notFound = lost.length ? `Vitest หาไฟล์ทดสอบไม่พบ: ${lost.join(', ')}` : ''
    if (failure && notFound) failure.message += `\n${notFound}`
    return {
      failure: failure ?? (notFound ? new Error(notFound) : undefined),
      errors,
      results: new Map(files.map(([f, state, ran]) => [name(f), ran > 0 && state === 'passed'])),
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
