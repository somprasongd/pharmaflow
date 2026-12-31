// make trial: runs a command in a copy of this code outside the worktree, with a PostgreSQL of its own when
// asked, and removes both. Every trial has a number that nobody can guess. It is written down before
// anything is made, the folder and the container carry it, and nothing without it is ever removed.
// What must hold is in test/scenarios/chores.md.
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { constants as files, existsSync, globSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { cp } from 'node:fs/promises'
import { constants, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import { parseEnv } from 'node:util'
import { git, given, refuse, Refused, root as here, run as output, testZone } from './run.mjs'
import { started } from './started.mjs'
import { sameAsRepo, treeOf } from './verify.mjs'

const windows = process.platform === 'win32'
const label = 'pharmaflow.trial'
const wait = (ms) => new Promise((done) => setTimeout(done, ms))
// Settings of the caller that would lead the copy back to the repository, or belong to the caller's own run. What the
// command itself was given is gone already (given in run.mjs).
const forget = Object.fromEntries(['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'NODE_TEST_CONTEXT'].map((name) => [name, undefined]))
// What run.mjs took from .env, and the database for development wherever its address came from.
const ofThisMachine = () => Object.fromEntries([...Object.keys(existsSync(join(here, '.env')) ? parseEnv(readFileSync(join(here, '.env'), 'utf8')) : {}), ...Object.keys(process.env).filter((name) => name.startsWith('PF_'))].map((name) => [name, undefined]))

export class Stopped extends Error {
  constructor(signal) { super(`ถูกหยุดด้วย ${signal}`); this.signal = signal }
}

/** Runs a command. It and everything it started end together: when it ends, at the limit, or when the tool is stopped. */
export function inGroup(cwd, file, args, { signal, limit, patience = 10_000, started, ...options } = {}) {
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd, detached: !windows, stdio: ['ignore', 'pipe', 'pipe'], ...options })
    const text = { stdout: [], stderr: [] }
    for (const from of ['stdout', 'stderr']) child[from]?.on('data', (d) => text[from].push(d))
    // Whether any of them was still there. 0 only asks.
    const kill = (how) => {
      if (windows) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
      else try { return process.kill(-child.pid, how) } catch { /* ended already */ }
      return false
    }
    let force
    let late = false
    let gone
    const stop = (how) => { kill(how); force ??= setTimeout(kill, patience, 'SIGKILL') }
    // The first of them may end long before the others have cleaned up.
    const others = async () => { while (force && kill(0)) await wait(50); kill('SIGKILL') }
    const asked = () => stop(signal.reason.signal)
    const timer = limit && setTimeout(() => { late = true; stop('SIGTERM') }, limit)
    const end = () => { clearTimeout(force); clearTimeout(timer); signal?.removeEventListener('abort', asked) }
    signal?.addEventListener('abort', asked)
    child.on('error', (e) => { end(); reject(e) })
    child.on('spawn', () => started?.(child.pid))
    child.on('exit', () => { gone = others() })
    child.on('close', async (code, how) => {
      await gone
      end()
      if (signal?.aborted) reject(signal.reason)
      else resolve({ code: code ?? 128 + constants.signals[how], late, stdout: Buffer.concat(text.stdout).toString('utf8'), stderr: Buffer.concat(text.stderr).toString('utf8') })
    })
  })
}

// In a session of its own, so that Ctrl+C does not stop Docker halfway.
const realDocker = (args, env) => output(here, 'docker', args, { detached: !windows, env: { ...process.env, ...env } })

/** Shared by all worktrees, and by trials inside a trial. */
const gitFolder = (root) => git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir'], forget)
export const recordsOf = (root) => process.env.PF_TRIALS ?? join(gitFolder(root), 'pharmaflow-trials')

function save(records, record) {
  mkdirSync(records, { recursive: true })
  const file = join(records, `${record.id}.json`)
  writeFileSync(`${file}.half`, JSON.stringify(record))
  renameSync(`${file}.half`, file)
}

/**
 * use({ code, home, run }): code is the copy, home the folder around it. run is inGroup in the copy.
 * db: with a new, empty PostgreSQL. Without it nothing in there reaches the one that all worktrees share.
 */
export async function trial(root, { tree, db, signal, docker = realDocker, log = console.error }, use) {
  const id = randomBytes(16).toString('hex')
  const records = recordsOf(root)
  const record = { id, folder: join(realpathSync(tmpdir()), `pf-trial-${id}`), pid: process.pid, containers: [] }
  const note = (more) => save(records, Object.assign(record, more))
  // What the command leaves among the temporary files goes with the trial.
  const temporary = join(record.folder, 'tmp')
  const env = {
    ...process.env, ...forget, ...ofThisMachine(), ...testZone, PF_TRIALS: records, TMPDIR: temporary, TMP: temporary, TEMP: temporary,
    // There is no such file, so docker compose stops and says its name.
    COMPOSE_FILE: join(record.folder, 'ที่ทดลองใช้ฐานข้อมูลร่วมไม่ได้ ให้ใส่ DB=1'), COMPOSE_PROJECT_NAME: `pf-trial-${id}`,
  }
  let failed
  let result
  try {
    note()
    const code = await copy(root, record, tree, log)
    mkdirSync(temporary)
    const run = (file, args, options) => inGroup(code, file, args, { env, signal, ...options, started: (child) => { note({ child }); options?.started?.(child) } })
    signal?.throwIfAborted()
    if (db) env.PF_DEV_DATABASE_URL = env.PF_TEST_DATABASE_URL = await postgres(code, record, docker, note, signal)
    result = await use({ code, home: record.folder, run })
  } catch (e) {
    failed = e
  }
  const left = await remove(records, record, docker, true)
  if (left.length) log(`ลบที่ทดลองไม่หมด ให้รัน make trial-clean:\n${left.join('\n')}`)
  if (failed) throw failed
  if (left.length) refuse(`ลบที่ทดลองไม่หมด ให้รัน make trial-clean:\n${left.join('\n')}`)
  return result
}

async function copy(root, { id, folder }, tree, log) {
  const at = tree ? git(root, ['rev-parse', '--verify', '--end-of-options', `${tree}^{tree}`], forget) : treeOf(root)
  mkdirSync(folder, { mode: 0o700 })
  writeFileSync(join(folder, 'id'), id)
  // A repository of its own that only reads the objects of ours: nothing done there reaches a branch,
  // a worktree or GitHub.
  const code = join(folder, 'code')
  const who = { GIT_AUTHOR_NAME: 'trial', GIT_AUTHOR_EMAIL: 'trial@localhost', GIT_COMMITTER_NAME: 'trial', GIT_COMMITTER_EMAIL: 'trial@localhost' }
  const commit = git(root, ['commit-tree', at, '-p', 'HEAD', '-m', 'trial'], { ...forget, ...who })
  git(folder, ['init', '--quiet', '--initial-branch=trial', code], forget)
  mkdirSync(join(code, '.git/objects/info'), { recursive: true })
  writeFileSync(join(code, '.git/objects/info/alternates'), `${git(root, ['rev-parse', '--path-format=absolute', '--git-path', 'objects'], forget)}\n`)
  git(code, ['reset', '--quiet', '--hard', commit], forget)

  // Copied and not linked. Packages of this repo are links in there, on Windows with the whole path, and have to
  // lead to the copy.
  const real = realpathSync(root)
  for (const f of globSync(['node_modules', '*/node_modules', 'packages/*/node_modules'], { cwd: root })) {
    const [from, to] = [join(root, f), join(code, f)]
    if (!existsSync(dirname(to))) continue
    const whole = new Map()
    for (const link of [from, ...readdirSync(from, { recursive: true, withFileTypes: true }).filter((e) => e.isSymbolicLink()).map((e) => join(e.parentPath, e.name))]) {
      if (!lstatSync(link).isSymbolicLink()) continue
      const at = existsSync(link) ? relative(real, realpathSync(link)) : undefined
      if (at?.startsWith('..') || isAbsolute(at ?? '')) refuse(`${relative(root, link)} ชี้ออกไปนอก worktree นี้ ให้ลบแล้วรัน make setup`)
      if (isAbsolute(readlinkSync(link))) whole.set(link, at)
    }
    // A filter makes this several times slower.
    await cp(from, to, { recursive: true, verbatimSymlinks: true, mode: files.COPYFILE_FICLONE, ...(whole.size && { filter: (x) => !whole.has(x) }) })
    for (const [link, at] of whole) if (at !== undefined) symlinkSync(join(code, at), join(code, relative(root, link)), 'junction')
  }
  try { sameAsRepo(code) } catch (e) { log(e.message) }
  // The tools of tools/pinned.mjs. All worktrees share them, so these are copied too.
  const tools = join(dirname(gitFolder(root)), '.tools')
  mkdirSync(join(code, '.tools'), { recursive: true })
  if (existsSync(tools)) for (const name of readdirSync(tools)) if (/-v\d+\.\d+\.\d+$/.test(name)) await cp(join(tools, name), join(code, '.tools', name), { recursive: true, mode: files.COPYFILE_FICLONE })
  return code
}

async function postgres(code, record, docker, note, signal) {
  const compose = join(code, 'compose.yaml')
  const image = (existsSync(compose) && /^\s*image:\s*(postgres:\S+)/m.exec(readFileSync(compose, 'utf8'))?.[1]) || refuse('โค้ดชุดนี้ไม่มี image ของ PostgreSQL ใน compose.yaml จึงใช้ DB=1 ไม่ได้')
  const command = /^\s*command:\s*(postgres .+)$/m.exec(readFileSync(compose, 'utf8'))?.[1].trim().split(/\s+/) ?? [] // the tests need its number of connections
  const password = randomBytes(16).toString('hex')
  // null: Docker is making one, and it carries the number of this trial.
  note({ containers: [null] })
  const said = await docker(['create', '--quiet', '--name', `pf-trial-${record.id}`, '--label', `${label}=${record.id}`, '--publish', '127.0.0.1::5432', '--env', 'POSTGRES_PASSWORD', image, ...command], { POSTGRES_PASSWORD: password })
  const id = /^[0-9a-f]{64}$/m.exec(said)?.[0] ?? refuse(`docker create ไม่ได้บอกเลข container:\n${said}`)
  note({ containers: [id] })
  await docker(['start', id])
  const port = /^127\.0\.0\.1:(\d+)$/m.exec(await docker(['port', id, '5432/tcp']))?.[1] ?? refuse('ไม่รู้พอร์ตของ PostgreSQL ที่เปิด')
  for (let tries = 0; ; tries++) {
    signal?.throwIfAborted()
    // Over the network: while PostgreSQL prepares itself it only answers inside the container.
    try { await docker(['exec', id, 'pg_isready', '-U', 'postgres', '-h', '127.0.0.1']); break } catch (e) { if (tries > 120) throw e }
    await wait(500)
  }
  return `postgres://postgres:${password}@127.0.0.1:${port}/postgres?sslmode=disable`
}

async function removeContainers(record, docker, note, sure = true) {
  const left = []
  for (const written of [...record.containers]) {
    try {
      const id = written ?? (await docker(['ps', '--all', '--quiet', '--no-trunc', '--filter', `label=${label}=${record.id}`])).trim()
      if (!id && !sure && !record.looked) {
        note({ looked: true })
        left.push('Docker อาจยังสร้าง container ไม่เสร็จ ให้รันอีกครั้ง')
        continue
      }
      const carries = id && (await docker(['container', 'inspect', '--format', `{{index .Config.Labels "${label}"}}`, id]).catch((e) => { if (!/no such container/i.test(e.message)) throw e }))?.trim()
      if (carries === record.id) await docker(['rm', '--force', '--volumes', id])
      else if (carries !== undefined && id) { left.push(`container ${id} ไม่ใช่ของที่จดไว้ ไม่ลบ`); continue }
      note({ containers: record.containers.filter((c) => c !== written) })
    } catch (e) {
      left.push(`ลบ container ${written ?? 'ที่ยังไม่รู้เลข'} ไม่ได้: ${e.message}`)
    }
  }
  return left
}

function removeFolder({ id, folder }) {
  const found = lstatSync(folder, { throwIfNoEntry: false })
  if (!found) return []
  const mark = join(folder, 'id')
  const ours = basename(folder) === `pf-trial-${id}` && found.isDirectory()
  try {
    // Stopped before the number was in it.
    if (ours && !readdirSync(folder).length) rmdirSync(folder)
    else if (!ours || !existsSync(mark) || readFileSync(mark, 'utf8') !== id) return [`${folder} ไม่ใช่ของที่จดไว้ ไม่ลบ`]
    else {
      // The number goes last, so that a removal that stopped halfway can go on.
      const all = () => { for (const f of [...readdirSync(folder).filter((f) => f !== 'id'), '.']) rmSync(join(folder, f), { recursive: true, force: true, maxRetries: 5 }) }
      try { all() } catch {
        // Go lets nobody write in the folders of its modules.
        if (!windows) spawnSync('chmod', ['-R', 'u+rwx', folder], { stdio: 'ignore' })
        all()
      }
    }
    return []
  } catch (e) {
    return [`ลบ ${folder} ไม่ได้: ${e.message}`]
  }
}

async function remove(records, record, docker, sure) {
  const left = [...await removeContainers(record, docker, (more) => save(records, Object.assign(record, more)), sure), ...removeFolder(record)]
  if (!left.length) rmSync(join(records, `${record.id}.json`), { force: true })
  return left
}

const alive = (pid) => {
  if (!pid) return false
  try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' }
}

/** The records there are. busy: the tool or its command still runs. strange: gets the files that this tool did not write. */
export function left(root, strange = () => {}) {
  const records = recordsOf(root)
  if (!existsSync(records)) return []
  return readdirSync(records).filter((f) => f.endsWith('.json')).flatMap((f) => {
    const id = basename(f, '.json')
    const no = () => { strange(join(records, f)); return [] }
    if (!/^[0-9a-f]{32}$/.test(id)) return no()
    let record
    // A record that cannot be read still has its number, and that is enough to find the rest.
    try { record = JSON.parse(readFileSync(join(records, f), 'utf8')) } catch (e) {
      if (e.code === 'ENOENT') return []
      record = { id, folder: join(realpathSync(tmpdir()), `pf-trial-${id}`), containers: [null] }
    }
    if (record?.id !== id || typeof record.folder !== 'string' || !Array.isArray(record.containers)) return no()
    // Its whole group: the shell of the command may have ended before the rest.
    const pid = [record.pid, windows ? record.child : -record.child].find(alive)
    return [{ record, pid, busy: pid !== undefined }]
  })
}

/** Removes what trials that ended without cleaning up left behind. Returns whether nothing is left of them. */
export async function clean(root, { docker = realDocker, log = console.log } = {}) {
  const problems = []
  const all = left(root, (file) => problems.push(`${file} ไม่ใช่บันทึกที่เครื่องมือนี้เขียน ไม่แตะ ให้ดูเอง`))
  if (problems.length) log(problems.join('\n'))
  for (const { record, busy, pid } of all) {
    if (busy) log(`ข้าม ${record.folder} ยังทำงานอยู่ (pid ${Math.abs(pid)}) ถ้าโปรแกรมเลขนี้ไม่ใช่ของที่ทดลอง เช่น หลังเปิดเครื่องใหม่ ให้รันอีกครั้งเมื่อโปรแกรมนั้นจบ`)
    else {
      const more = await remove(recordsOf(root), record, docker, false)
      log(more.length ? more.join('\n') : `ลบแล้ว ${record.folder}`)
      problems.push(...more)
    }
  }
  if (!all.length && !problems.length) log('ไม่มีที่ทดลองค้างอยู่')
  return !problems.length
}

/** Runs the work of a command. Ctrl+C and the like stop what it runs, and it still cleans up. work returns the exit code. */
export async function stoppable(work) {
  const stop = new AbortController()
  for (const how of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(how, () => { if (!stop.signal.aborted) stop.abort(new Stopped(how)) })
  // Whoever read the output may be gone. That must not end the cleaning.
  for (const to of [process.stdout, process.stderr]) to.on('error', () => {})
  try {
    process.exitCode = await work(stop.signal)
  } catch (e) {
    console.error(e instanceof Refused || e instanceof Stopped ? e.message : `ทำไม่สำเร็จ: ${e.stderr || e.message}`)
    process.exitCode = e instanceof Stopped ? 128 + constants.signals[e.signal] : 1
  }
}

export function tellLeft(root, log = console.error) {
  // Its command may still run after the tool itself was killed.
  const old = left(root).filter((r) => r.pid !== r.record.pid || !r.busy)
  if (old.length) log(`มีที่ทดลองค้างอยู่ ${old.length} ชุด ให้รัน make trial-clean`)
}

if (started(import.meta)) {
  // The Makefile hands these over as they were typed, so no shell and not make itself runs a part of them here.
  const { CMD, DB, TREE } = given
  await stoppable(async (signal) => {
    if (process.argv[2] === 'clean') return await clean(here) ? 0 : 1
    if (!CMD?.trim()) refuse('บอกคำสั่งที่จะลอง เช่น make trial CMD=\'go test ./internal/...\' · ขอฐานข้อมูลด้วย DB=1 · ใช้โค้ดชุดอื่นด้วย TREE=<commit>')
    tellLeft(here)
    return trial(here, { tree: TREE, db: DB && DB !== '0', signal }, async ({ code, run }) => {
      console.error(`ที่ทดลอง ${code}`)
      return (await run(CMD, [], { shell: true, stdio: 'inherit' })).code
    })
  })
}
