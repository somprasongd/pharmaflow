// Tests of make trial and make trial-clean. See test/scenarios/chores.md.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { copyTools, repo } from './gate-repo.mjs'
import { root, testZone } from './run.mjs'
import { clean, inGroup, left, recordsOf, Stopped, tellLeft, trial } from './trial.mjs'

// These tests may run in a trial themselves.
for (const name of ['PF_TRIALS', 'COMPOSE_FILE', 'COMPOSE_PROJECT_NAME', 'DOCKER_CONTEXT']) delete process.env[name]
// make prove breaks the code that removes containers. The real ones must be out of its reach.
process.env.DOCKER_HOST = 'unix:///nowhere/docker.sock'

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
  copyTools(r.root)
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
    // Docker shows a label that is not there as nothing.
    if (args[0] === 'container') return `${c.label?.split('=')[1] ?? ''}\n`
    if (args[0] === 'rm') containers.delete(id)
    return ''
  }
  return Object.assign(d, { containers, calls })
}

test('chores/S1 the command sees the files as they are now, and cannot reach the worktree', async (t) => {
  const r = repo(t)
  r.write('.gitignore', '/.verify/\n.env\n')
  r.write('.env', 'X=1\n')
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

test('gate/S60 a trial runs in the time zone of the tests', async (t) => {
  const zone = process.env.TZ
  t.after(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone })
  process.env.TZ = 'Asia/Tokyo'
  await trial(repo(t).root, quiet, async ({ run }) => assert.equal((await run(process.execPath, ['-p', 'process.env.TZ'])).stdout, `${testZone.TZ}\n`))
})

test('chores/S1 links among the libraries lead to the copy, however they are written', async (t) => {
  const r = repo(t)
  r.write('.gitignore', '/.verify/\nnode_modules\n')
  r.write('web/a.js', 'a\n')
  r.write('node_modules/x/bin.js', 'x\n')
  // As npm writes them on Windows, and elsewhere.
  symlinkSync(join(r.root, 'web'), join(r.root, 'node_modules/whole'), 'junction')
  symlinkSync('../web', join(r.root, 'node_modules/short'), 'dir')
  symlinkSync(join(r.root, 'none'), join(r.root, 'node_modules/none'), 'junction')
  await trial(r.root, quiet, ({ code }) => {
    for (const link of ['whole', 'short']) {
      assert.equal(realpathSync(join(code, 'node_modules', link)), join(code, 'web'))
      writeFileSync(join(code, 'node_modules', link, 'a.js'), 'broken\n')
    }
  })
  assert.equal(readFileSync(join(r.root, 'web/a.js'), 'utf8'), 'a\n')
  symlinkSync(repo(t).root, join(r.root, 'node_modules/out'), 'junction')
  await assert.rejects(trial(r.root, quiet, () => assert.fail('ran')), /node_modules.out.*make setup/)
  assert.deepEqual(records(r), [])
})

test('chores/S1 the tools that all worktrees share are copied', async (t) => {
  const r = repo(t)
  r.write('.gitignore', '/.verify/\n/.tools/\n')
  r.write('.tools/lint-v1.2.3/lint', 'as installed\n')
  r.write('.tools/half-done', '')
  await trial(r.root, quiet, ({ code }) => {
    assert.deepEqual(readdirSync(join(code, '.tools')), ['lint-v1.2.3'])
    writeFileSync(join(code, '.tools/lint-v1.2.3/lint'), 'broken\n')
  })
  assert.equal(readFileSync(join(r.root, '.tools/lint-v1.2.3/lint'), 'utf8'), 'as installed\n')
})

test('chores/S1 nothing of .env reaches the command', (t) => {
  const r = withTools(t)
  r.write('.gitignore', '/.verify/\n.env\n')
  r.write('.env', 'PF_DEV_DATABASE_URL=postgres://shared\nOTHER_KEY=secret\n')
  const { status, stdout, stderr } = spawnSync(...command(r, { CMD: node('console.log(JSON.stringify(process.env))'), PF_TEST_DATABASE_URL: 'postgres://shared' }))
  assert.equal(status, 0, stderr)
  assert.doesNotMatch(stdout, /postgres:\/\/shared|OTHER_KEY/)
})

test('chores/S1 make hands every value over as it was typed', (t) => {
  const r = withTools(t)
  cpSync(join(root, 'Makefile'), join(r.root, 'Makefile'))
  const make = (...args) => spawnSync('make', args, { cwd: r.root, encoding: 'utf8', env: { ...process.env, MAKEFLAGS: '', MAKELEVEL: '', MFLAGS: '' } })
  const seven = make('trial', `CMD=${node('process.exit(7)')}`)
  assert.notEqual(seven.status, 0, 'make has a code of its own')
  assert.match(seven.stderr, /pf-trial-/)
  const typed = `go test -run '^TestX$' "a$" $HOME \${HOME} $(pwd) $(shell echo no) $$ $'x' \`y\` # z % \\`
  const names = { trial: ['CMD', 'TREE', 'DB'], prove: ['FILE', 'DB', 'WORKERS'], ready: ['ISSUE', 'COMMENT'], finish: ['DIR'] }
  for (const [target, values] of Object.entries(names)) {
    r.write(`tools/${target}.mjs`, `console.log(JSON.stringify(${JSON.stringify(values)}.map((v) => process.env[v])))\n`)
    const { stdout, stderr } = make(target, ...values.map((v) => `${v}=${typed}`))
    assert.deepEqual(JSON.parse(stdout), values.map(() => typed), stderr)
  }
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
  for (const [how, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) {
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

test('chores/S2 a folder that nobody may write in goes too', async (t) => {
  const r = repo(t)
  let at
  await trial(r.root, quiet, ({ code }) => {
    at = join(code, 'modules')
    mkdirSync(join(at, 'deeper'), { recursive: true })
    writeFileSync(join(at, 'deeper/x'), '')
    for (const dir of [join(at, 'deeper'), at]) chmodSync(dir, 0o500)
  })
  assert.equal(existsSync(at), false)
  assert.deepEqual(records(r), [])
})

test('chores/S2 every program gets time to end by itself, and no more than that', { timeout: 60_000 }, async (t) => {
  const r = repo(t)
  const stopped = async (code, options) => {
    rmSync(join(r.root, 'up'), { force: true })
    const stop = new AbortController()
    let pid
    // The shell in front of it ends at once.
    const ran = inGroup(r.root, `true && ${node(`${code}; require('fs').writeFileSync('up', String(process.pid)); setInterval(() => {}, 1000)`)}; true`, [], { shell: true, stdio: 'ignore', signal: stop.signal, ...options })
    ran.catch(() => {})
    pid = Number(await until(() => existsSync(join(r.root, 'up')) && readFileSync(join(r.root, 'up'), 'utf8')))
    stopLater(t, pid)
    stop.abort(new Stopped('SIGTERM'))
    await assert.rejects(ran, Stopped)
    await until(() => !alive(pid))
  }
  await stopped("process.on('SIGTERM', () => setTimeout(() => { require('fs').writeFileSync('tidy', ''); process.exit() }, 300))")
  assert.ok(existsSync(join(r.root, 'tidy')))
  await stopped("process.on('SIGTERM', () => {})", { patience: 200 })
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

test('chores/S28 its database starts as the one in compose.yaml does', async (t) => {
  const r = withTools(t) // has the real one
  const d = docker()
  await trial(r.root, { ...quiet, db: true, docker: d }, async () => {})
  assert.match(d.calls.find(([what]) => what === 'create').join(' '), / postgres:\d+ postgres -c max_connections=\d+ -c \S+/)
})

test('chores/S3 without a database of its own the command cannot use the shared one', async (t) => {
  const r = withTools(t)
  // Not a file that Docker takes, should anything get that far.
  r.write('compose.yaml', 'image: postgres:19\n')
  process.env.PF_DEV_DATABASE_URL = 'postgres://shared'
  t.after(() => { delete process.env.PF_DEV_DATABASE_URL })
  await trial(r.root, quiet, async ({ home, run }) => {
    const env = await settings(run)
    assert.deepEqual(Object.keys(env).filter((name) => name.startsWith('PF_')), ['PF_TRIALS'])
    // For the code of another version, and for docker compose by hand.
    assert.match(env.COMPOSE_FILE, /DB=1/)
    assert.equal(existsSync(env.COMPOSE_FILE), false)
    assert.equal(home.endsWith(env.COMPOSE_PROJECT_NAME), true)
    const { code, stderr } = await run(process.execPath, ['-e', "import('./tools/run.mjs').then((m) => m.database())"])
    assert.equal(code, 1)
    assert.match(stderr, /^[^\n]*DB=1[^\n]*\n$/)
  })
  r.write('compose.yaml', 'services:\n')
  await assert.rejects(trial(r.root, { ...quiet, db: true, docker: docker() }, () => assert.fail('ran')), /compose\.yaml/)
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

test('chores/S5 a record is believed only when it carries the number of its file', async (t) => {
  const r = withTools(t)
  const d = docker()
  const theirs = 'e'.repeat(64)
  d.containers.set(theirs, {})
  r.write('theirs/id', '')
  const [a, b] = ['a', 'b'].map((x) => x.repeat(32))
  const all = { pid: dead(), folder: join(r.root, 'theirs'), containers: [theirs] }
  const bad = {
    [a]: [null, {}, [], 7, all, ...['', b, a.toUpperCase()].map((id) => ({ ...all, id })), { ...all, id: a, folder: 7 }, { ...all, id: a, containers: 'x' }],
    '': [{ ...all, id: '' }],
    short: [{ ...all, id: 'short' }, 'not JSON'],
    [`${a}0`]: [{ ...all, id: `${a}0` }],
  }
  mkdirSync(recordsOf(r.root), { recursive: true })
  const put = (name, text) => { const file = join(recordsOf(r.root), `${name}.json`); writeFileSync(file, text); return file }
  for (const [name, contents] of Object.entries(bad)) for (const content of contents) {
    const text = content === 'not JSON' ? content : JSON.stringify(content)
    const file = put(name, text)
    // One of ours next to it still goes.
    put(b, JSON.stringify({ id: b, folder: join(r.root, 'gone'), containers: [] }))
    const said = []
    assert.equal(await clean(r.root, { docker: d, log: (l) => said.push(l) }), false, text)
    assert.ok(said.join('\n').includes(file), text)
    tellLeft(r.root, () => assert.fail('there is nothing that make trial-clean would remove'))
    assert.deepEqual([d.calls, records(r), readFileSync(file, 'utf8')], [[], [`${name}.json`], text])
    rmSync(file)
  }
  // Believed, and still nothing without our label goes.
  put(a, JSON.stringify({ ...all, id: a, folder: join(r.root, 'gone') }))
  assert.equal(await clean(r.root, { ...quiet, docker: d }), false)
  assert.ok(d.containers.has(theirs))
  // As a command, which knows only the real Docker, and that is out of reach here.
  assert.notEqual(spawnSync('docker', ['version']).status, 0)
  put(a, 'null')
  const ran = spawnSync(...command(r, {}, ['clean']))
  assert.equal(ran.status, 1)
  assert.match(ran.stdout, new RegExp(`${a}\\.json`))
})

test('chores/S5 a link in the place of the folder is not followed', async (t) => {
  const r = repo(t)
  const id = 'c'.repeat(32)
  r.write('theirs/id', id)
  r.write('theirs/work', '')
  const folder = join(r.root, `pf-trial-${id}`)
  symlinkSync(join(r.root, 'theirs'), folder, 'junction')
  mkdirSync(recordsOf(r.root), { recursive: true })
  writeFileSync(join(recordsOf(r.root), `${id}.json`), JSON.stringify({ id, folder, containers: [] }))
  assert.equal(await clean(r.root, { ...quiet, docker: docker() }), false)
  assert.ok(existsSync(join(r.root, 'theirs/work')))
})

test('chores/S5 a trial that still runs is left alone', async (t) => {
  const r = repo(t)
  await trial(r.root, quiet, async ({ code, run }) => {
    const said = []
    assert.equal(await clean(r.root, { docker: docker(), log: (l) => said.push(l) }), true)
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
    // Its shell ended, and what the shell started goes on. Or it belongs to somebody else.
    const shell = spawn(`${node('setInterval(() => {}, 1000)')} &`, [], { shell: true, detached: true, stdio: 'ignore' })
    stopLater(t, -shell.pid)
    await new Promise((done) => shell.on('exit', done))
    const [file] = records(r)
    const { pid, child } = record(r, file)
    for (const more of [{ pid: dead(), child: shell.pid }, { pid: 1, child: undefined }]) {
      change(r, file, more)
      assert.equal(left(r.root)[0].busy, true)
    }
    change(r, file, { pid, child })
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
