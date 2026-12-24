// Shared by the scripts behind the Makefile. They run the same in cmd, PowerShell and sh.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export const root = dirname(import.meta.dirname)
if (existsSync(join(root, '.env'))) process.loadEnvFile(join(root, '.env'))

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

// PostgreSQL for development: PF_DATABASE_URL if set, else the one in compose.yaml.
export function database() {
  if (process.env.PF_DATABASE_URL) return process.env.PF_DATABASE_URL
  try {
    execFileSync('docker', ['compose', 'up', '--detach', '--wait', 'db'], { cwd: root, stdio: 'inherit' })
  } catch {
    console.error('\nเปิด PostgreSQL ไม่ได้ ให้เปิด Docker หรือตั้ง PF_DATABASE_URL ใน .env (ดู .env.example)')
    process.exit(1)
  }
  return 'postgres://postgres:dev@127.0.0.1:55432/postgres?sslmode=disable'
}

// Run commands side by side. Stops all of them when one fails; exits with its code.
export async function together(commands) {
  const children = commands.map(([file, args, options]) => spawn(file, args, { cwd: root, stdio: 'inherit', ...options }))
  let code = 0
  await Promise.all(children.map((child) => new Promise((done) => {
    child.on('error', (e) => { console.error(e.message); code ||= 1; done() })
    child.on('exit', (c) => {
      if (c !== 0) {
        code ||= c ?? 1
        for (const other of children) other.kill()
      }
      done()
    })
  })))
  process.exitCode = code
}
