// make test: Go tests against a real PostgreSQL, and web tests. Each Go test makes its own database.
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { goResults } from './go-results.mjs'
import { database, root, together } from './run.mjs'
import { vitestRun } from './web-tests.mjs'

const env = { ...process.env, PF_TEST_DATABASE_URL: database() }
// make verify gives a name and the packages to test, and runs only the Go tests. Go keeps results apart for each -skip, so a
// new name starts from nothing and the same name goes on with what has not passed yet. No test has this name.
const [name, ...some] = process.argv.slice(2)
const packages = some.length ? some : ['./...']
await together([
  ['go', ['test', '-json', ...(name ? [`-skip=^${name}$`] : []), ...packages], { env, read: goResults }],
  ...(name ? [] : [[process.execPath, vitestRun(), { cwd: join(root, 'web') }]]),
])
// go test says nothing about these, or that the package has no tests.
const { stdout } = spawnSync('go', ['list', '-f', '{{if .IgnoredGoFiles}}{{.ImportPath}}: {{join .IgnoredGoFiles ", "}}{{end}}', ...packages], { cwd: root, encoding: 'utf8' })
for (const line of stdout.split('\n')) {
  const [path, files] = line.split(': ')
  const left = files?.split(', ').filter((f) => f.endsWith('_test.go')) ?? []
  if (left.length) console.log(`ข้าม ${left.length} ไฟล์ทดสอบที่เครื่องนี้ไม่รันใน ${path}: ${left.join(', ')}`)
}
