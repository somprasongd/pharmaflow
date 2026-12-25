// make test: Go tests against a real PostgreSQL, and web tests. Each Go test makes its own database.
import { join } from 'node:path'
import { goResults } from './go-results.mjs'
import { database, root, together } from './run.mjs'
import { vitestRun } from './web-tests.mjs'

const env = { ...process.env, PF_TEST_DATABASE_URL: database() }
// make verify gives a name, and runs only the Go tests. Go keeps results apart for each -skip, so a
// new name starts from nothing and the same name goes on with what has not passed yet. No test has this name.
const [name] = process.argv.slice(2)
await together([
  ['go', ['test', '-json', ...(name ? [`-skip=^${name}$`] : []), './...'], { env, read: goResults }],
  ...(name ? [] : [[process.execPath, vitestRun(), { cwd: join(root, 'web') }]]),
])
