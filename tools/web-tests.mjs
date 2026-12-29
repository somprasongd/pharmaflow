// The web tests for make verify: all of them or none. Which of them a change reaches cannot be told from their imports.
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bin, Refused, root as here, run, testZone } from './run.mjs'

export const isWebTest = (f) => /^(web|design-system|packages)\/.*\.(test|spec)\.[cm]?[jt]sx?$/.test(f)
export const unstable = 'เคยไม่ผ่านทั้งที่ไม่มีไฟล์ใดเปลี่ยน การทดสอบอาจไม่นิ่ง หรือตอนนั้นเครื่องไม่พร้อม'

/** since changes nothing here, only the tests of the gate look at it. parts collects { key, ok } of the files that did not pass, to warn when they do later. */
export async function webTests(root, memory, since, parts, vitest = realVitest) {
  const tests = memory.files.filter(isWebTest)
  const key = (test) => memory.key(test, () => false, memory.tree)
  const { failure, errors, results, empty = [], skipped = [] } = tests.length ? await vitest(root, tests) : { errors: 0, results: new Map() }
  for (const [test, ok] of results) if (!ok) parts.push({ key: key(test), ok })
  const without = failure ? empty : [...results].filter(([, ok]) => !ok).map(([test]) => test)
  const missing = tests.filter((test) => !results.has(test))
  const wrong = [
    failure?.message ?? (errors && `มี error นอกการทดสอบ ${errors} รายการ`),
    without.length && `ไม่มีการทดสอบในไฟล์ ข้ามทั้งไฟล์ หรือรันไม่จบ: ${without.join(', ')}`,
    missing.length && `Vitest ไม่ได้รัน ${missing.join(', ')}`,
  ].filter(Boolean).join('\n')
  if (wrong) throw failure || without.length ? new Refused(wrong) : new Error(wrong)
  return [`รัน ${tests.length} ไฟล์`, ...skipped.map(([test, names]) => `ข้าม ${names.length} ข้อใน ${test}: ${names.join(', ')}`), ...tests.filter((test) => memory.failed(key(test))).map((test) => `${test}: ${unstable}`)].join('\n')
}

/** Vitest without its cache on disk, which does not notice a change in a style sheet that another one imports. */
export const vitestRun = () => [bin('vitest'), 'run', '--fsModuleCache=false']

// Vitest looks at who runs it. Outside CI it lets test.only hide the other tests and writes a snapshot that
// is missing, and for an AI it writes no colour. The gate runs it as on GitHub, always without colour. Its
// setting for snapshots counts for more than CI does.
export const sameForAll = { CI: 'true', NO_COLOR: '1', FORCE_COLOR: undefined, UPDATE_SNAPSHOT: undefined, ...testZone }

export async function realVitest(at, tests, zone = testZone) {
  // Vitest finds and names files by where they really are, so a link in the path would match none of them.
  const root = realpathSync.native(at)
  const dir = mkdtempSync(join(tmpdir(), 'pf-vitest-'))
  try {
    const report = join(dir, 'report.json')
    const path = (f) => join(root, f).replaceAll('\\', '/')
    const args = [...vitestRun(), ...tests.map(path), '--reporter=default', `--reporter=${join(here, 'tools/web-reporter.mjs').replaceAll('\\', '/')}`]
    const failure = await run(join(root, 'web'), process.execPath, args, { env: { ...process.env, ...sameForAll, ...zone, PF_WEB_REPORT: report } }).then(() => undefined, (e) => e)
    if (!existsSync(report)) throw failure ?? new Error('Vitest ไม่ได้เขียนผล')
    const { files, errors } = JSON.parse(readFileSync(report, 'utf8'))
    const ran = files.map(([f, ...more]) => [f.replaceAll('\\', '/').slice(path('.').length + 1), ...more])
    // Vitest runs a file once for each of its projects. It passed only when it did every time.
    const results = new Map()
    for (const [f, state, count] of ran) results.set(f, results.get(f) !== false && count > 0 && state === 'passed')
    return { failure, errors, results, empty: ran.filter(([, , count]) => !count).map(([f]) => f), skipped: ran.filter(([, , count, names]) => count && names.length).map(([f, , , names]) => [f, names]) }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
