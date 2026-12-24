// make test: Go tests against a real PostgreSQL, and web tests. Each Go test makes its own database.
import { join } from 'node:path'
import { bin, database, root, together } from './run.mjs'

const env = { ...process.env, PF_TEST_DATABASE_URL: database() }
await together([
  ['go', ['test', './...'], { env }],
  [process.execPath, [bin('vitest'), 'run'], { cwd: join(root, 'web') }],
])
