// The web tests for make verify. Remembers each test file on its own.
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { bin, Refused, root as here, run } from './run.mjs'
import { reads } from './steps.mjs'

// What an import names, and what reads a file or loads code in another way. An import that is written so that the
// first does not find it is found by the second.
const imported = /\b(?:from|import)\s*(['"])([^'"\n]+)\1/g
const other = /\bfrom\b(?!\()|\bimport\b(?!\s+[\w${*])|\b(require|process|happyDOM|mock|doMock|unmock|doUnmock|importActual|importMock|toMatchFileSnapshot)\b|@(vitest|jest)-environment(-options|\s+[./])|@jsx/
// Settings of Vite can lead an import to any file, or read one, and can be written in too many ways to look for that.
// So these lines are the only ones that are known not to. With any other line, no earlier result is used.
const settings = new Set([
  '', '})',
  "import tailwindcss from '@tailwindcss/vite'",
  "import react from '@vitejs/plugin-react'",
  "import { defineConfig } from 'vite'",
  "import { defineConfig } from 'vitest/config'",
  'export default defineConfig({',
  'plugins: [react(), tailwindcss()],',
  "resolve: { alias: { '@': `${import.meta.dirname}/src` } },",
  'build: { assetsInlineLimit: 0 },',
  'test: { css: true },',
  "server: { host: '127.0.0.1', port: 5173, strictPort: true, proxy: { '/api': 'http://127.0.0.1:8080' } },",
])
const known = (text) => text.split('\n').map((line) => line.trim()).every((line) => settings.has(line) || /^\/\/.*$/.test(line))
/** A test that may read any file. It runs in every make verify, and an earlier result is never used. */
export const anything = () => true

/**
 * Test file → which files it reads, only to tell whether an earlier result still holds: the code in web/src that
 * it reaches through plain imports, and everything under web/ and the like that is not code. That is only known when
 * nothing it reaches reads in another way, and the packages it uses are Vitest and those that the app has in the
 * browser, where no file can be read. In doubt it may read anything.
 */
export function readsOfTests(root, files) {
  const text = (f) => readFileSync(join(root, f), 'utf8')
  const json = (f) => (files.includes(f) ? JSON.parse(text(f)) : {})
  const place = realpathSync.native(root)
  // Behind a link is a file that has another name here.
  const code = new Set(files.filter((f) => /^web\/src\/.*\.[cm]?[jt]sx?$/.test(f) && realpathSync.native(join(root, f)) === join(place, f)))
  const { dependencies = {} } = json('web/package.json')
  const { packages = {} } = json('package-lock.json')
  // A package of our own is a link in the lockfile, whatever version web/package.json asks for.
  const outside = (name) => name in dependencies && /^https:/.test((packages[`web/node_modules/${name}`] ?? packages[`node_modules/${name}`])?.resolved)
  // A package.json or tsconfig.json can put another file behind an import, or add an import to every file.
  const setup = files.some((f) => (/^web\/vite(st)?\.config\.\w+$/.test(f) && !known(text(f))) ||
    /^web\/src\/(.*\/)?(package|tsconfig[^/]*)\.json$/i.test(f) || (/^(web\/)?tsconfig[^/]*\.json$/i.test(f) && /jsxImportSource|extends|references|\\/.test(text(f))))
  const seen = new Map()
  // The files that a file imports, or undefined when it may read others.
  const imports = (file) => {
    const names = []
    if (other.test(text(file).replace(imported, (_, quote, name) => { names.push(name); return '' }))) return undefined
    const found = names.filter((n) => n !== 'vitest' && !outside(/^(@[^/]+\/)?[^/]+/.exec(n)?.[0])).map((n) => {
      const path = n.startsWith('@/') ? `web/src/${n.slice(2)}` : /^\.{1,2}(\/|$)/.test(n) ? posix.join(posix.dirname(file), n) : undefined
      // Behind a name in .js is often a file in .ts.
      const at = path && !/\.[cm]?jsx?$/i.test(path) ? files.filter((f) => f.startsWith(path) && /^((\/index)?\.([cm]?[jt]sx?|json))?$/.test(f.slice(path.length))) : []
      return at.length === 1 ? at[0] : undefined
    })
    return found.every(Boolean) ? found : undefined
  }
  return new Map(files.filter((f) => /^(web|design-system|packages)\/.*\.(test|spec)\.[cm]?[jt]sx?$/.test(f)).map((test) => {
    const found = new Set([test])
    if (setup) return [test, anything]
    for (const f of found) {
      if (!seen.has(f)) seen.set(f, code.has(f) ? imports(f) : undefined)
      if (!seen.get(f)) return [test, anything]
      for (const to of seen.get(f)) found.add(to)
    }
    return [test, (f) => found.has(f) || (reads.web(f) && !code.has(f))]
  }))
}

export const unstable = 'เคยไม่ผ่านทั้งที่ไม่มีไฟล์ใดเปลี่ยน การทดสอบอาจไม่นิ่ง หรือตอนนั้นเครื่องไม่พร้อม'

/**
 * Runs every web test that has no earlier result to use, but after a change outside the web only those that may read
 * anything. changed: the files of the change, or undefined to look at all tests. parts collects { key, ok, note } to keep.
 */
export async function webTests(root, memory, changed, parts, vitest = realVitest) {
  const tests = readsOfTests(root, memory.files)
  const keys = new Map([...tests].map(([test, reads]) => [test, memory.key(test, reads)]))
  const kept = [...tests].filter(([test, reads]) => reads !== anything && memory.passed(keys.get(test))).map(([test]) => test)
  const all = !changed || changed.some(reads.web)
  const left = [...tests].filter(([test, reads]) => !kept.includes(test) && (all || reads === anything)).map(([test]) => test)
  const { failure, errors, results, empty = [] } = left.length ? await vitest(root, left, changed) : { errors: 0, results: new Map() }
  // Nobody knows which file an error outside the tests came from, so then no file counts as passed.
  const shaky = left.filter((test) => results.get(test) && memory.failed(keys.get(test)))
  if (!errors) for (const [test, ok] of results) if (keys.has(test)) parts.push({ key: keys.get(test), ok, note: shaky.includes(test) ? unstable : '' })
  const without = failure ? empty : [...results].filter(([, ok]) => !ok).map(([test]) => test)
  const missing = left.filter((test) => !results.has(test))
  const wrong = [
    failure?.message ?? (errors && `มี error นอกการทดสอบ ${errors} รายการ`),
    without.length && `ไม่มีการทดสอบในไฟล์ ข้ามทั้งไฟล์ หรือรันไม่จบ: ${without.join(', ')}`,
    missing.length && `Vitest ไม่ได้รัน ${missing.join(', ')}`,
  ].filter(Boolean).join('\n')
  if (wrong) throw failure || without.length ? new Refused(wrong) : new Error(wrong)
  const notes = kept.filter((test) => memory.note(keys.get(test))).map((test) => `${test}: ${memory.note(keys.get(test))}`)
  return [`รัน ${results.size} ไฟล์ · ใช้ผลเดิม ${kept.length} ไฟล์`, ...notes, ...shaky.map((test) => `${test}: ${unstable}`)].join('\n')
}

/** Vitest without its cache on disk, which does not notice a change in a style sheet that another one imports. */
export const vitestRun = () => [bin('vitest'), 'run', '--fsModuleCache=false']

export async function realVitest(at, tests) {
  // Vitest finds and names files by where they really are, so a link in the path would match none of them.
  const root = realpathSync.native(at)
  const dir = mkdtempSync(join(tmpdir(), 'pf-vitest-'))
  try {
    const report = join(dir, 'report.json')
    const path = (f) => join(root, f).replaceAll('\\', '/')
    const args = [...vitestRun(), ...tests.map(path), '--reporter=default', `--reporter=${join(here, 'tools/web-reporter.mjs').replaceAll('\\', '/')}`]
    const failure = await run(join(root, 'web'), process.execPath, args, { env: { ...process.env, PF_WEB_REPORT: report } }).then(() => undefined, (e) => e)
    if (!existsSync(report)) throw failure ?? new Error('Vitest ไม่ได้เขียนผล')
    const { files, errors } = JSON.parse(readFileSync(report, 'utf8'))
    const ran = files.map(([f, state, count]) => [f.replaceAll('\\', '/').slice(path('.').length + 1), state, count])
    return { failure, errors, results: new Map(ran.map(([f, state, count]) => [f, count > 0 && state === 'passed'])), empty: ran.filter(([, , count]) => !count).map(([f]) => f) }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
