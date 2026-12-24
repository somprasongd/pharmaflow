// make dev: database, server and web app for development. Restart it after changing Go code.
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { bin, database, root, together } from './run.mjs'

const env = { ...process.env, PF_DATABASE_URL: database(), PF_LISTEN: '127.0.0.1:8080' }
const server = join(root, '.tools', process.platform === 'win32' ? 'pharmaflow-dev.exe' : 'pharmaflow-dev')
execFileSync('go', ['build', '-o', server, './cmd/pharmaflow'], { cwd: root, stdio: 'inherit' })
execFileSync(server, ['migrate'], { cwd: root, stdio: 'inherit', env })
await together([
  [server, ['serve'], { env }],
  [process.execPath, [bin('vite')], { cwd: join(root, 'web') }],
])
