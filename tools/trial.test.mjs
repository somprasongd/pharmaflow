// Tests of make trial and make trial-clean. See test/scenarios/chores.md.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { repo } from './gate-repo.mjs'
import { root } from './run.mjs'
import { clean, left, recordsOf, tellLeft, trial } from './trial.mjs'

// These tests may run in a trial themselves.
delete process.env.PF_TRIALS

const quiet = { log: () => {} }
const node = (code) => `"${process.execPath}" -e "${code}"`
const dead = () => spawnSync(process.execPath, ['-e', '']).pid
const records = (r) => (existsSync(recordsOf(r.root)) ? readdirSync(recordsOf(r.root)) : [])
const record = (r, file) => JSON.parse(readFileSync(join(recordsOf(r.root), file), 'utf8'))
// When the tool does not do its work, its programs would go on after the test. A number below 0 is a whole group.
const stopLater = (t, pid) => t.after(() => { try { process.kill(pid, 'SIGKILL') } catch { /* ended already */ } })
const change = (r, file, more) => writeFileSync(join(recordsOf(r.root), file), JSON.stringify({ ...record(r, file), ...more }))

/** A repository with the tools in it, to run them as a command. */
function withTools(t) {
  const r = repo(t)
  cpSync(join(root, 'tools'), join(r.root, 'tools'), { recursive: true, filter: (f) => !/\.\w+$/.test(f) || f.endsWith('.mjs') })
  cpSync(join(root, 'compose.yaml'), join(r.root, 'compose.yaml'))
  r.commit('tools')
  return r
}
const command = (r, more, args = []) => [process.execPath, ['tools/trial.mjs', ...args], { cwd: r.root, encoding: 'utf8', env: { ...process.env, ...more } }]
const start = (r, more) => { const [file, args, options] = command(r, more); return spawn(file, args, { ...options, stdio: 'ignore' }) }

/** Docker as far as a trial uses it. */
function docker() {
  const containers = new Map()
  const calls = []
  const d = async (args, env) => {
    calls.push(args)
    if (d.down) throw new Error('Cannot connect to the Docker daemon')
    const id = args.at(-1)
    if (args[0] === 'create') {
      const made = randomBytes(32).toString('hex')
      containers.set(made, { label: args[args.indexOf('--label') + 1], password: env.POSTGRES_PASSWORD, port: 50000 + containers.size, args })
      d.created?.(made)
      return `WARNING: something\n${made}\n`
    }
    if (args[0] === 'ps') return [...containers].filter(([, c]) => `label=${c.label}` === id).map(([made]) => made).join('\n')
    const c = containers.get(args[0] === 'port' || args[0] === 'exec' ? args[1] : id)
    if (!c) throw new Error(`Error response from daemon: No such container: ${id}`)
    if (args[0] === 'start') d.started?.(id)
    if (args[0] === 'port') return `127.0.0.1:${c.port}\n`
    if (args[0] === 'container') return `${c.label.split('=')[1]}\n`
    if (args[0] === 'rm') containers.delete(id)
    return ''
  }
  return Object.assign(d, { containers, calls })
}

test('chores/S1 the command sees the files as they are now, and cannot reach the worktree', async (t) => {
  const r = repo(t)
  r.write('.gitignore', '/.verify/\n.env\n')
  r.write('.env', 'SECRET=1\n')
  r.write('a.txt', 'not committed\n')
  r.write('new/b.txt', 'new\n')
  const refs = () => r.git('for-each-ref') + r.git('status', '--porcelain') + r.git('worktree', 'list')
  const before = refs()
  let at
  await trial(r.root, quiet, async ({ code, run }) => {
    at = code
    assert.ok(!code.startsWith(r.root))
    assert.deepEqual(['a.txt', 'new/b.txt'].map((f) => readFileSync(join(code, f), 'utf8')), ['not committed\n', 'new\n'])
    assert.equal(existsSync(join(code, '.env')), false)
    // Git works there, with a history of its own and nowhere to push to.
    const git = async (...args) => (await run('git', args)).stdout.trim()
    assert.equal(await git('status', '--porcelain'), '')
    assert.equal(await git('remote'), '')
    writeFileSync(join(code, 'a.txt'), 'broken\n')
    rmSync(join(code, 'new'), { recursive: true })
    await run('git', ['-c', 'user.name=a', '-c', 'user.email=a@localhost', 'commit', '--quiet', '--all', '--message', 'broken'])
    assert.equal(await git('log', '-1', '--format=%s'), 'broken')
  })
  assert.equal(existsSync(at), false)
  assert.equal(readFileSync(join(r.root, 'a.txt'), 'utf8'), 'not committed\n')
  assert.equal(refs(), before)
})

test('chores/S1 another version, the libraries, and Git settings of the caller', async (t) => {
  const r = repo(t)
  r.write('.gitignore', '/.verify/\nnode_modules\n')
  r.write('web/a.js', 'a\n')
  r.write('node_modules/x/index.js', 'as installed\n')
  mkdirSync(join(r.root, 'web/node_modules'))
  r.write('web/node_modules/y.js', 'y\n')
  r.commit('two')
  const refs = r.git('for-each-ref')
  process.env.GIT_DIR = join(r.root, '.git')
  t.after(() => { delete process.env.GIT_DIR })
  await trial(r.root, { ...quiet, tree: 'HEAD~1' }, async ({ code, run }) => {
    assert.equal(existsSync(join(code, 'web')), false)
    assert.equal(readFileSync(join(code, 'node_modules/x/index.js'), 'utf8'), 'as installed\n')
    writeFileSync(join(code, 'node_modules/x/index.js'), 'broken\n')
    assert.equal((await run('git', ['rev-parse', '--absolute-git-dir'])).stdout.trim(), `${code.replaceAll('\\', '/')}/.git`)
  })
  assert.equal(r.git('for-each-ref'), refs)
  assert.equal(readFileSync(join(r.root, 'node_modules/x/index.js'), 'utf8'), 'as installed\n')
  await trial(r.root, quiet, ({ code }) => assert.equal(readFileSync(join(code, 'web/node_modules/y.js'), 'utf8'), 'y\n'))
  await assert.rejects(trial(r.root, { ...quiet, tree: '--all' }, () => assert.fail('ran')), /--all/)
})

test('chores/S1 the command ends the tool with its own code', (t) => {
  const r = withTools(t)
  const ran = (CMD) => spawnSync(...command(r, { CMD }))
  const good = ran(`${node('console.log(process.cwd())')} && ${node('console.log(1+1)')}`)
  assert.equal(good.status, 0, good.stderr)
  assert.match(good.stdout, /pf-trial-[\s\S]*^2$/m)
  assert.equal(ran(node('process.exit(7)')).status, 7)
  assert.match(ran('').stderr, /CMD=/)
  assert.deepEqual(records(r), [])
})

test('chores/S2 nothing stays when the command fails or is stopped', async (t) => {
  const r = withTools(t)
  const waits = "require('fs').writeFileSync('up', String(process.pid)); setInterval(() => {}, 1000)"
  for (const [how, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
    // The first program ends at once and leaves the second one behind it.
    const child = start(r, { CMD: `${node(waits)} & ${node('setInterval(() => {}, 1000)')}` })
    const ended = new Promise((done) => child.on('exit', done))
    const [file] = await until(() => records(r).length && records(r))
    const { folder } = record(r, file)
    const pid = Number(await until(() => existsSync(join(folder, 'code/up')) && readFileSync(join(folder, 'code/up'), 'utf8')))
    stopLater(t, -record(r, file).child)
    child.kill(how)
    assert.equal(await ended, code, how)
    assert.equal(existsSync(folder), false)
    assert.deepEqual(records(r), [])
    await until(() => !alive(pid))
  }
  let folder
  await assert.rejects(trial(r.root, quiet, ({ code }) => { folder = code; throw new Error('broke') }), /broke/)
  assert.equal(existsSync(folder), false)
  assert.deepEqual(records(r), [])
})

test('chores/S2 what the command left in the background or among the temporary files goes when it ends', async (t) => {
  const r = repo(t)
  let left
  await trial(r.root, quiet, async ({ run }) => {
    left = (await run(process.execPath, ['-p', "fs.mkdtempSync(path.join(os.tmpdir(), 'left-'))"])).stdout.trim()
    assert.ok(existsSync(left))
  })
  assert.equal(existsSync(left), false)
  await trial(r.root, quiet, async ({ code, run }) => {
    await run(`${node("require('fs').writeFileSync('up', String(process.pid)); setInterval(() => {}, 1000)")} & ${node("while (!require('fs').existsSync('up'));")}`, [], { shell: true, stdio: 'ignore' })
    const pid = Number(readFileSync(join(code, 'up'), 'utf8'))
    stopLater(t, pid)
    await until(() => !alive(pid))
  })
})

/** The settings that a command in the trial gets. */
const settings = async (run) => JSON.parse((await run(process.execPath, ['-p', 'JSON.stringify(process.env)'])).stdout)
const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
async function until(look) {
  for (let i = 0; i < 400; i++) {
    const found = look()
    if (found) return found
    await new Promise((done) => setTimeout(done, 50))
  }
  assert.fail(`never happened: ${look}`)
}

test('chores/S3 a database of its own, that only this machine reaches and only its id removes', async (t) => {
  const r = repo(t)
  r.write('compose.yaml', 'services:\n  db:\n    image: postgres:19\n')
  const d = docker()
  const said = []
  let made
  d.created = (id) => { made = id }
  d.started = (id) => assert.deepEqual(record(r, records(r)[0]).containers, [id], 'the id is written down before the container runs')
  await trial(r.root, { db: true, docker: d, log: (l) => said.push(l) }, async ({ run }) => {
    const c = d.containers.get(made)
    const env = await settings(run)
    assert.equal(env.PF_TEST_DATABASE_URL, `postgres://postgres:${c.password}@127.0.0.1:${c.port}/postgres?sslmode=disable`)
    assert.equal(env.PF_DEV_DATABASE_URL, env.PF_TEST_DATABASE_URL)
    assert.ok(c.password.length >= 20)
    assert.equal(c.args.at(-1), 'postgres:19')
    assert.equal(c.args[c.args.indexOf('--publish') + 1], '127.0.0.1::5432')
    // Other programs can read the arguments of a command.
    assert.doesNotMatch(JSON.stringify(d.calls) + said.join('\n'), new RegExp(c.password))
  })
  assert.deepEqual(d.calls.at(-1), ['rm', '--force', '--volumes', made])
  assert.equal(d.containers.size, 0)
  assert.deepEqual(records(r), [])
})

test('chores/S4 what a killed trial leaves is found through its record', async (t) => {
  const r = withTools(t)
  const child = start(r, { CMD: node("require('fs').writeFileSync('up', ''); setTimeout(() => {}, 1500)") })
  const [file] = await until(() => records(r).length && records(r))
  const { folder } = record(r, file)
  await until(() => existsSync(join(folder, 'code/up')))
  child.kill('SIGKILL')
  await new Promise((done) => child.on('exit', done))
  assert.ok(existsSync(folder))
  await until(() => !left(r.root)[0]?.busy)
  const next = spawnSync(...command(r, { CMD: node('0') }))
  assert.equal(next.status, 0)
  assert.match(next.stderr, /make trial-clean/)
  assert.ok(existsSync(folder), 'only told, not removed')
  const cleaned = spawnSync(...command(r, {}, ['clean']))
  assert.equal(cleaned.status, 0, cleaned.stderr)
  assert.equal(existsSync(folder), false)
  assert.deepEqual(records(r), [])
})

test('chores/S4 Docker does not answer, or the id never came back', async (t) => {
  const r = repo(t)
  r.write('compose.yaml', 'image: postgres:19\n')
  const d = docker()
  await assert.rejects(trial(r.root, { ...quiet, db: true, docker: d }, () => { d.down = true }), /make trial-clean/)
  const [file] = records(r)
  assert.equal(d.containers.size, 1)
  change(r, file, { pid: dead() })
  assert.equal(await clean(r.root, { ...quiet, docker: d }), false)
  assert.deepEqual(records(r), [file])
  d.down = false
  assert.equal(await clean(r.root, { ...quiet, docker: d }), true)
  assert.deepEqual([d.containers.size, records(r)], [0, []])

  // Killed while Docker was making the container: only the number of the trial is known.
  await assert.rejects(trial(r.root, { ...quiet, db: true, docker: d }, () => { d.down = true }))
  d.down = false
  change(r, records(r)[0], { pid: dead(), containers: [null] })
  assert.equal(await clean(r.root, { ...quiet, docker: d }), true)
  assert.deepEqual([d.containers.size, records(r)], [0, []])

  // The machine lost its power while the record was written.
  await assert.rejects(trial(r.root, { ...quiet, db: true, docker: d }, () => { d.down = true }))
  d.down = false
  writeFileSync(join(recordsOf(r.root), records(r)[0]), '')
  assert.equal(await clean(r.root, { ...quiet, docker: d }), true)
  assert.deepEqual([d.containers.size, records(r)], [0, []])

  // Docker may still be busy with it, so the record stays for one more look.
  await assert.rejects(trial(r.root, { ...quiet, db: true, docker: d }, () => { d.down = true }))
  d.down = false
  d.containers.clear()
  change(r, records(r)[0], { pid: dead(), containers: [null] })
  assert.equal(await clean(r.root, { ...quiet, docker: d }), false)
  assert.equal(await clean(r.root, { ...quiet, docker: d }), true)
  assert.deepEqual(records(r), [])
})

test('chores/S5 only what still carries the written id is removed', async (t) => {
  const r = repo(t)
  r.write('compose.yaml', 'image: postgres:19\n')
  const d = docker()
  const leave = async () => {
    await assert.rejects(trial(r.root, { ...quiet, db: true, docker: d }, () => { d.down = true }))
    d.down = false
    const file = records(r).at(-1)
    return { file, ...record(r, file) }
  }
  const one = await leave()
  // The folder went already with the first try. Another program has a folder of that name now.
  mkdirSync(one.folder)
  t.after(() => rmSync(one.folder, { recursive: true, force: true }))
  writeFileSync(join(one.folder, 'theirs'), '')
  change(r, one.file, { pid: dead() })
  const said = []
  assert.equal(await clean(r.root, { docker: d, log: (l) => said.push(l) }), false)
  assert.match(said.join('\n'), /ไม่ใช่ของที่จดไว้/)
  assert.ok(existsSync(join(one.folder, 'theirs')))
  writeFileSync(join(one.folder, 'id'), 'another')
  assert.equal(await clean(r.root, { ...quiet, docker: d }), false)
  assert.ok(existsSync(join(one.folder, 'theirs')))
  writeFileSync(join(one.folder, 'id'), one.id)
  change(r, one.file, { folder: r.root })
  assert.equal(await clean(r.root, { ...quiet, docker: d }), false)
  assert.ok(existsSync(join(r.root, 'a.txt')))
  mkdirSync(join(r.root, 'empty'))
  change(r, one.file, { folder: join(r.root, 'empty') })
  assert.equal(await clean(r.root, { ...quiet, docker: d }), false)
  assert.ok(existsSync(join(r.root, 'empty')))
  change(r, one.file, { folder: one.folder })
  assert.equal(await clean(r.root, { ...quiet, docker: d }), true)

  const two = await leave()
  const [id] = two.containers
  d.containers.get(id).label = 'pharmaflow.trial=another'
  change(r, two.file, { pid: dead() })
  assert.equal(await clean(r.root, { ...quiet, docker: d }), false)
  assert.ok(d.containers.has(id))
  d.containers.set('f'.repeat(64), { label: 'other=1' })
  d.containers.delete(id)
  assert.equal(await clean(r.root, { ...quiet, docker: d }), true, 'gone already')
  assert.deepEqual([...d.containers.keys()], ['f'.repeat(64)])
})

test('chores/S5 a trial that still runs is left alone', async (t) => {
  const r = repo(t)
  await trial(r.root, quiet, async ({ code, run }) => {
    const said = []
    assert.equal(await clean(r.root, { log: (l) => said.push(l) }), true)
    assert.match(said.join('\n'), /ยังทำงานอยู่/)
    assert.ok(existsSync(code))
    // The tool was killed, and its command goes on.
    const told = []
    tellLeft(r.root, (l) => told.push(l))
    assert.deepEqual(told, [])
    await run(process.execPath, ['-e', 'setTimeout(() => {}, 300)'], { started: () => {
      const [file] = records(r)
      const { pid } = record(r, file)
      change(r, file, { pid: dead() })
      assert.equal(left(r.root)[0].busy, true)
      tellLeft(r.root, (l) => told.push(l))
      change(r, file, { pid })
    } })
    assert.match(told.join(), /make trial-clean/)
  })
})

test('chores/S6 trials side by side do not share anything', async (t) => {
  const r = repo(t)
  r.write('compose.yaml', 'image: postgres:19\n')
  const d = docker()
  const options = { ...quiet, db: true, docker: d }
  await trial(r.root, options, async (one) => {
    await trial(r.root, options, async (two) => {
      assert.notEqual(one.code, two.code)
      assert.notEqual((await settings(one.run)).PF_TEST_DATABASE_URL, (await settings(two.run)).PF_TEST_DATABASE_URL)
      assert.equal(records(r).length, 2)
    })
    assert.ok(existsSync(join(one.code, 'a.txt')))
    assert.deepEqual([d.containers.size, records(r).length], [1, 1])
  })
  assert.deepEqual([d.containers.size, records(r)], [0, []])
})
