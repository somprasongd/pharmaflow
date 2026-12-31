// make test: Go tests against a real PostgreSQL, and web tests. Each Go test makes its own database.
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { enoughRoom } from './disk.mjs'
import { goResults } from './go-results.mjs'
import { root, testDatabase, testZone, together } from './run.mjs'
import { vitestRun } from './web-tests.mjs'

// make verify gives a name and the packages to test, and runs only the Go tests. Go keeps results apart for each -skip, so a
// new name starts from nothing and the same name goes on with what has not passed yet. No test has this name.
// make test gives none, and then it is the time zone: Go does not notice that it changed, and would take results of another one.
const [name, ...some] = process.argv.slice(2)
// make verify has looked before it began.
if (!name && !enoughRoom(root)) process.exit(1)
// go test fails on a package that it gets by name when every file in it is for another system. Of ./... it leaves those out.
const nothingHere = '{{if not (or .GoFiles .CgoFiles .TestGoFiles .XTestGoFiles .InvalidGoFiles)}}{{join .IgnoredGoFiles ", "}}{{end}}'
const list = (format, wanted, env = {}) => spawnSync('go', ['list', '-e', '-f', format, ...wanted], { cwd: root, encoding: 'utf8', env: { ...process.env, ...env } }).stdout.trim().split(/\r?\n/).filter(Boolean)
// So they are asked for on each system where the server runs, and are then looked at by name.
const every = some.length ? some : [...new Set(['windows', 'linux'].flatMap((GOOS) => list('{{.ImportPath}}', ['./...'], { GOOS })))]
const found = every.length ? list(`{{.ImportPath}}: ${nothingHere}`, every).map((l) => l.split(/: ?/)) : []
const elsewhere = found.filter(([, files]) => files)
for (const [path, files] of elsewhere) console.log(`ข้าม แพ็กเกจ ${path} ที่เครื่องนี้ไม่มีไฟล์ให้รัน: ${files}`)
const packages = !some.length ? ['./...'] : elsewhere.length ? found.filter(([, files]) => !files).map(([path]) => path) : some
const { from, address } = testDatabase()
if (packages.length || !name) console.log(`เขตเวลาของการทดสอบ: ${testZone.TZ}`)
if (packages.length) console.log(`ฐานข้อมูลของการทดสอบ Go: ${from}`)
await together([
  ...(packages.length ? [['go', ['test', '-json', ...(process.env.GOFLAGS?.includes('-timeout') ? [] : ['-timeout=20m']), `-skip=^${name ?? testZone.TZ}$`, ...packages], { env: { ...process.env, ...testZone, PF_TEST_DATABASE_URL: address() }, read: goResults }]] : []),
  ...(name ? [] : [[process.execPath, vitestRun(), { cwd: join(root, 'web'), env: { ...process.env, ...testZone } }]]),
])
// go test says nothing about these, or that the package has no tests.
const { stdout } = spawnSync('go', ['list', '-f', '{{if .IgnoredGoFiles}}{{.ImportPath}}: {{join .IgnoredGoFiles ", "}}{{end}}', ...packages], { cwd: root, encoding: 'utf8' })
for (const line of stdout.split('\n')) {
  const [path, files] = line.split(': ')
  const left = files?.split(', ').filter((f) => f.endsWith('_test.go')) ?? []
  if (left.length) console.log(`ข้าม ${left.length} ไฟล์ทดสอบที่เครื่องนี้ไม่รันใน ${path}: ${left.join(', ')}`)
}
