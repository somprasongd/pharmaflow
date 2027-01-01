// Shared by the scripts behind the Makefile. They run the same in cmd, PowerShell and sh.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export const root = dirname(import.meta.dirname)
if (existsSync(join(root, '.env'))) process.loadEnvFile(join(root, '.env'))

// What this command was given (see the Makefile), kept here and out of what it starts: a tool, a test or another
// make inside would take it for its own. make also hands on what was typed in MAKEFLAGS.
const take = (name) => { const value = process.env[name]; delete process.env[name]; return value }
export const given = Object.fromEntries(['CMD', 'TREE', 'FILE', 'ISSUE', 'COMMENT', 'DIR', 'DB', 'WORKERS'].map((name) => [name, take(name)]))
for (const name of ['MAKEFLAGS', 'MFLAGS', 'MAKELEVEL', 'MAKEOVERRIDES']) take(name)

// The tests run in UTC here and in Thai time on GitHub (gate/S60). Shops have Thai time and many machines have UTC, so each
// finds the code or the test that is right in only one of them. GitHub sets GITHUB_ACTIONS itself.
// Only for what a tool starts: the tools themselves tell the day of this machine, and make dev keeps its zone.
export const testZone = { TZ: process.env.GITHUB_ACTIONS === 'true' ? 'Asia/Bangkok' : 'UTC' }

// The seconds that go test gives to a package, here and on GitHub. It is there for a test that hangs: a busy machine takes twice
// as long as GitHub for the same tests, and 10 minutes, which is what go test has by itself, cut off some that were good.
export const goLimit = 1200
export const goTimeout = `-timeout=${goLimit}s`

// Path of a command that an npm package installs, to run with node and no shell.
export function bin(pkg, name = pkg) {
  for (const base of ['web', '.']) {
    const dir = join(root, base, 'node_modules', pkg)
    if (!existsSync(dir)) continue
    const { bin } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    return join(dir, typeof bin === 'string' ? bin : bin[name])
  }
  throw new Error(`ไม่พบ ${pkg} ให้รัน make setup ก่อน`)
}

// PostgreSQL for development, as its administrator: PF_DEV_DATABASE_URL if set, else the one in compose.yaml.
export function database() {
  if (process.env.PF_DEV_DATABASE_URL) return process.env.PF_DEV_DATABASE_URL
  // In a make trial. The one in compose.yaml belongs to all worktrees.
  if (process.env.PF_TRIALS) {
    console.error('คำสั่งนี้ต้องใช้ฐานข้อมูล ให้ใส่ DB=1 ที่ทดลองใช้ฐานข้อมูลที่ทุกงานใช้ร่วมกันไม่ได้')
    process.exit(1)
  }
  try {
    execFileSync('docker', ['compose', 'up', '--detach', '--wait', 'db'], { cwd: root, stdio: 'inherit' })
  } catch {
    console.error('\nเปิด PostgreSQL ไม่ได้ ให้เปิด Docker หรือตั้ง PF_DEV_DATABASE_URL ใน .env (ดู .env.example)')
    process.exit(1)
  }
  return 'postgres://postgres:dev@127.0.0.1:55432/postgres?sslmode=disable'
}

/**
 * PostgreSQL for the tests, which make databases of their own there. One of the two settings is enough, and then Docker
 * is left alone. from: what to tell. It never holds the address, which has a password. address() may start Docker.
 */
export function testDatabase() {
  const { PF_TEST_DATABASE_URL: test, PF_DEV_DATABASE_URL: dev } = process.env
  if (test) return { from: 'PF_TEST_DATABASE_URL', address: () => test }
  // The database of make dev may not be there yet, and the one of PostgreSQL itself is.
  if (dev) return { from: 'PF_DEV_DATABASE_URL', address: () => dev.replace(/^([^@?]*@[^/?]*)\/[^?]+/, '$1/postgres') }
  return { from: 'compose.yaml', address: database }
}

// Run commands side by side. Stops all of them when one fails; exits with its code.
// read: gets what the command writes, prints it, and returns whether that is good.
export async function together(commands) {
  const reads = commands.map(([, , options]) => options?.read ?? (() => true))
  const children = commands.map(([file, args, { read, ...options } = {}]) => spawn(file, args, { cwd: root, stdio: ['inherit', read ? 'pipe' : 'inherit', 'inherit'], ...options }))
  let code = 0
  await Promise.all(children.map((child, i) => new Promise((done) => {
    const good = reads[i](child.stdout)
    child.on('error', (e) => { console.error(e.message); code ||= 1; done() })
    child.on('exit', async (c) => {
      if (c !== 0 || !(await good)) {
        await good
        code ||= c || 1
        for (const other of children) other.kill()
      }
      done()
    })
  })))
  process.exitCode = code
}

// Refused: the work has to change. Any other error means that a check could not run.
export class Refused extends Error {}
export const refuse = (message) => { throw new Refused(message) }

export const git = (cwd, args, env) =>
  execFileSync('git', ['-c', 'core.quotepath=off', '-c', 'http.sslVerify=true', ...args], { cwd, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } }).replace(/\n$/, '')

// Runs a command and returns its output. Shows only the end of it when the command fails.
export function run(cwd, file, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], ...options })
    const out = []
    child.stdout.on('data', (d) => out.push(d))
    child.stderr.on('data', (d) => out.push(d))
    child.on('error', reject)
    child.on('close', (code) => {
      const text = Buffer.concat(out).toString('utf8')
      if (code === 0) resolve(text)
      else reject(Object.assign(new Refused(text.trim().split(/\r?\n/).slice(-60).join('\n') || `${file} จบด้วยรหัส ${code}`), { full: text }))
    })
  })
}
