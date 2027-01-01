// The tests that a change adds or changes, once more in Thai time. All tests run in UTC here and in Thai time on GitHub
// (gate/S60), and make merge does not wait for GitHub, so a test that is right only in UTC would be found on main.
import { existsSync, readFileSync } from 'node:fs'
import { join, posix } from 'node:path'
import { goTimeout, Refused, run, testDatabase, testZone } from './run.mjs'
import { checks } from './steps.mjs'
import { isWebTest, realVitest } from './web-tests.mjs'

const thai = { TZ: 'Asia/Bangkok' }

// Only the tests in these files, by name: the other files of a package can hold hundreds.
async function goTests(root, files) {
  const folder = (f) => `./${posix.dirname(f)}`
  const folders = (some) => [...new Set(some.map(folder))]
  const list = '{{range .TestGoFiles}}{{$.ImportPath}}/{{.}} {{end}}{{range .XTestGoFiles}}{{$.ImportPath}}/{{.}} {{end}}'
  // Go leaves out the files that are for another system.
  const here = (await run(root, 'go', ['list', '-e', '-f', list, ...folders(files)])).split(/\s+/)
  const names = new Map(files.filter((f) => here.some((h) => h.endsWith(`/${f}`)))
    .map((f) => [f, [...readFileSync(join(root, f), 'utf8').matchAll(/^func ((?:Test(?!Main\()|Fuzz|Example)\w*)\(/gm)].map(([, name]) => name)])
    .filter(([, found]) => found.length))
  // -count=1: Go does not notice another time zone and would take the result in UTC.
  if (names.size) await run(root, 'go', ['test', goTimeout, '-count=1', `-run=^(${[...new Set([...names.values()].flat())].join('|')})$`, ...folders([...names.keys()])], { env: { ...process.env, ...thai, PF_TEST_DATABASE_URL: testDatabase().address() } })
  const left = files.filter((f) => !names.has(f))
  return [names.size && `รัน ${[...names.values()].flat().length} ข้อใน ${[...names.keys()].join(', ')}`, left.length && `ไม่มีการทดสอบให้เครื่องนี้รันใน ${left.join(', ')}`].filter(Boolean).join('\n')
}

async function webTests(root, files) {
  const { failure } = await realVitest(root, files, thai)
  if (failure) throw failure
  return `รัน ${files.join(', ')}`
}

/** The steps for it, to run after the same tests passed in UTC. step and goReads: as in gatesFor. */
export function inThaiTime(root, { tree, changed }, step, goReads) {
  if (testZone.TZ === thai.TZ) return []
  const files = changed.filter((f) => !/^spikes\/|(^|\/)testdata\//.test(f) && existsSync(join(root, f)))
  const [go, web] = [files.filter((f) => f.endsWith('_test.go')), files.filter(isWebTest)]
  const again = (name, reads, test, ...more) => step(`${name} ในเวลาไทย`, reads, () => test().catch((e) => {
    throw e instanceof Refused ? new Refused(`ผ่านใน UTC แต่ไม่ผ่านในเวลาไทย (TZ=${thai.TZ}) ซึ่ง GitHub ใช้:\n${e.message}`) : e
  }), ...more)
  return [
    // Those of the web come first and alone, as in UTC.
    [web.length && again('การทดสอบเว็บที่เพิ่มหรือแก้', () => false, () => webTests(root, web), tree)],
    [
      // On Windows, Go does not read TZ.
      go.length && process.platform !== 'win32' && again('การทดสอบ Go ที่เพิ่มหรือแก้', goReads, () => goTests(root, go), go),
      ...checks(root, thai).filter((c) => c.ofTools && files.includes(c.name)).map((c) => again(c.name, c.reads, async () => { await c.run() })),
    ],
  ].map((group) => group.filter(Boolean)).filter((group) => group.length)
}
