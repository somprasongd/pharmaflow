// make dev: database, server and web app for development. Restart it after changing Go code.
// make dev-shop: the first shop in that database. The same command asks the same questions in a real shop.
import { execFileSync, spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { bin, database, root, together } from './run.mjs'

// Two accounts, as in a shop: migrate uses the owner of the tables, serve the one that row security holds for.
const accounts = JSON.parse(execFileSync('go', ['run', './tools/devdb'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, PF_DEV_DATABASE_URL: database() } }))
const env = { ...process.env, PF_DATABASE_URL: accounts.app, PF_LISTEN: '127.0.0.1:8080' }
const server = join(root, '.tools', process.platform === 'win32' ? 'pharmaflow-dev.exe' : 'pharmaflow-dev')
execFileSync('go', ['build', '-o', server, './cmd/pharmaflow'], { cwd: root, stdio: 'inherit' })
execFileSync(server, ['migrate'], { cwd: root, stdio: 'inherit', env: { ...env, PF_OWNER_DATABASE_URL: accounts.owner } })
if (process.argv[2] === 'create-shop') process.exit(spawnSync(server, ['create-shop'], { cwd: root, stdio: 'inherit', env }).status ?? 1)
await together([
  [server, ['serve'], { env }],
  [process.execPath, [bin('vite')], { cwd: join(root, 'web') }],
])
