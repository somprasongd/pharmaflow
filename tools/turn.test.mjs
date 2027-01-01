// Tests of the queue of the gate. See test/scenarios/gate.md. Every test has a port of its own: never that of this machine.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { appendFileSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { connect, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { copyTools } from './gate-repo.mjs'
import { ready, work } from './merge-repo.mjs'
import { root } from './run.mjs'
import { everyStepReads } from './steps.mjs'

const listen = (server, port) => new Promise((done) => server.once('error', () => done(false)).listen(port, '127.0.0.1', () => done(true)))
const close = (server) => new Promise((done) => server.close(done))

// One that waits for ever fails its test instead of holding it. Nothing here measures time, so a busy machine gets long.
const patience = 120_000
const atMost = { timeout: 3 * patience, killSignal: 'SIGKILL' } // one that holds the turn lives through all that a test waits for

/** A port that nobody uses, below those that the system hands out: a connection could meet itself there. */
async function free() {
  for (;;) {
    const port = 20_000 + Math.floor(Math.random() * 8_000)
    const server = createServer()
    if (await listen(server, port)) { await close(server); return port }
  }
}

/** What whoever has the turn on this port says first, or nothing. */
const ask = (port, say = '{"since":0}\n') => new Promise((done) => {
  let said = ''
  const socket = connect(port, '127.0.0.1', () => socket.write(say))
  socket.on('error', () => {}).on('data', (more) => { said += more; socket.destroy() }).on('close', () => done(said ? JSON.parse(said) : undefined))
})

function folder(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pf-turn-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** A copy of the tools in a folder of its own, as another worktree has them. */
function worktree(t) {
  const dir = folder(t)
  copyTools(dir)
  return dir
}

/** Starts a program that is in the queue of this port. text() is all it has said. */
function start(t, port, args, cwd = root) {
  // Without a database: a command that does not wait must not start the shared one.
  const env = { ...process.env, GATE_TURN: String(port), PF_DEV_DATABASE_URL: 'postgres://nowhere' }
  delete env.NODE_TEST_CONTEXT
  const child = spawn(process.execPath, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], ...atMost })
  t.after(() => child.kill('SIGKILL'))
  let said = ''
  for (const from of [child.stdout, child.stderr]) from.setEncoding('utf8').on('data', (more) => { said += more })
  const ended = once(child, 'close').then(([code]) => code)
  const until = async (what) => {
    for (const end = Date.now() + patience; !what.test(said); await wait(10)) assert.ok(Date.now() < end && child.exitCode === null && !child.signalCode, `${what} is not in:\n${said}`)
  }
  return { child, ended, until, text: () => said, kill: (how = 'SIGKILL') => { child.kill(how); return ended } }
}

/** What make runs for this target, without node. */
const recipe = (name) => new RegExp(`^${name}:\\n\\t@?node (.+)$`, 'm').exec(readFileSync(join(root, 'Makefile'), 'utf8'))[1].split(' ')

const turn = (dir) => JSON.stringify(pathToFileURL(join(dir, 'tools/turn.mjs')).href)
/** A command that waits for its turn, says so, and does its work. */
const gate = (t, port, { dir = root, name = 'make verify', work = 'setInterval(() => {}, 1000)' } = {}) =>
  start(t, port, ['--input-type=module', '-e', `import { takeTurn } from ${turn(dir)}\nconst waited = await takeTurn('${name}')\nconsole.log('started', waited)\n${work}`], dir)

test('gate/S36 three worktrees that start at the same moment run one after another, also when one is killed', async (t) => {
  const port = await free()
  const file = join(folder(t), 'log')
  const note = (what) => `appendFileSync(${JSON.stringify(file)}, '${what} ' + process.pid + '\\n')`
  // The first of them stays until it is killed.
  const work = `const { appendFileSync, readFileSync } = await import('node:fs')\n${note('in')}\nconsole.log('at work')\nif (readFileSync(${JSON.stringify(file)}, 'utf8').split('in').length === 2) await new Promise(() => setInterval(() => {}, 1000))\nawait new Promise((done) => setTimeout(done, 300))\n${note('out')}`
  const all = [1, 2, 3].map(() => gate(t, port, { dir: worktree(t), work }))
  // Not when it has started: killed before it wrote that it is in, it would leave the next one to be the first, which stays for ever.
  await Promise.any(all.map((g) => g.until(/at work/)))
  const first = all.find((g) => /at work/.test(g.text()))
  const others = all.filter((g) => g !== first)
  await Promise.all(others.map((g) => g.until(/รอคิว: /)))
  // It does nothing any more. After the kill the next one could write first.
  appendFileSync(file, `out ${first.child.pid}\n`)
  await first.kill()
  assert.deepEqual(await Promise.all(others.map((g) => g.ended)), [0, 0])
  const lines = readFileSync(file, 'utf8').trim().split('\n').map((l) => l.split(' '))
  assert.deepEqual(lines.map(([what]) => what), ['in', 'out', 'in', 'out', 'in', 'out'])
  for (const i of [0, 2, 4]) assert.equal(lines[i][1], lines[i + 1][1])
})

test('gate/S36 who waits says for whom, for how long and what is safe, and starts in the order of arrival', async (t) => {
  const port = await free()
  const [one, two, three] = [worktree(t), worktree(t), worktree(t)]
  const first = gate(t, port, { dir: one, name: 'make ready' })
  await first.until(/started false/)
  await wait(1100)
  const second = gate(t, port, { dir: two, name: 'make test' })
  await second.until(/รอคิว/)
  const [line] = second.text().split('\n')
  assert.ok(line.includes(`make ready ใน ${one} รันมาแล้ว `), line)
  assert.doesNotMatch(line, /รันมาแล้ว 0 วินาที/)
  assert.match(line, /รันมาแล้ว \d+ (วินาที|นาที) · รอมาแล้ว \d+ (วินาที|นาที) .*Ctrl-C/)
  const third = gate(t, port, { dir: three })
  await third.until(/make ready ใน .* และมีอีก 1 งานรอก่อนหน้า/)
  await first.kill()
  await second.until(/ถึงคิวแล้ว หลังรอ \d+ (วินาที|นาที)\nstarted true/)
  await third.until(/make test ใน /)
  assert.deepEqual(third.text().trim().split('\n').map((l) => /make \w+/.exec(l)?.[0]), ['make ready', 'make test'])
  await second.kill()
  await third.until(/started true/)
})

test('gate/S36 make verify, make test and make ready wait before they do anything', async (t) => {
  const port = await free()
  const holder = gate(t, port, { name: 'make other' })
  await holder.until(/started/)
  const w = work(t)
  copyTools(w.root)
  w.commit('tools')
  const all = ['verify', 'test', 'ready'].map((name) => start(t, port, recipe(name), w.root))
  await Promise.all(all.map((c) => c.until(/รอคิว: make other/)))
  await wait(500)
  for (const c of all) {
    assert.equal(c.child.exitCode, null)
    assert.equal(c.text().trim().split('\n').length, 1, c.text())
    await c.kill('SIGINT')
  }
  assert.equal(w.git('status', '--porcelain'), '')
  // Each of them has the turn under its own name.
  await holder.kill()
  w.write('tools/turn.mjs', readFileSync(join(w.root, 'tools/turn.mjs'), 'utf8').replace('return waited\n}', 'await new Promise((done) => setTimeout(done, 3600_000))\n}'))
  w.commit('stay')
  for (const name of ['verify', 'test', 'ready']) {
    const c = start(t, port, recipe(name), w.root)
    const end = Date.now() + patience
    let gate
    while (!(gate = (await ask(port))?.gate)) { assert.ok(Date.now() < end, c.text()); await wait(20) }
    assert.deepEqual([gate.command, gate.folder], [`make ${name}`, realpathSync(w.root)])
    await c.kill()
  }
})

test('gate/S37 nothing is left of one that ended, failed or was killed, and who waits goes on', async (t) => {
  const port = await free()
  for (const work of ['', 'process.exitCode = 3', 'throw new Error()', 'process.exit(4)']) {
    const g = gate(t, port, { work })
    const code = await g.ended
    assert.match(g.text(), /^started false/, 'the one before left something')
    assert.equal(code, { '': 0, 'process.exitCode = 3': 3, 'throw new Error()': 1, 'process.exit(4)': 4 }[work])
  }
  const first = gate(t, port)
  await first.until(/started/)
  const second = gate(t, port)
  await second.until(/รอคิว/)
  const third = gate(t, port)
  await third.until(/1 งานรอก่อนหน้า/)
  // Together, so nobody tells the third that it is the next one now.
  await Promise.all([first.kill(), second.kill()])
  await third.until(/started true/)
})

/** Something on a port that answers as it is told. seen: how many came. */
async function answering(t, say) {
  const port = await free()
  const server = createServer((socket) => { server.seen++; socket.on('error', () => {}).once('data', () => say(socket)) })
  server.seen = 0
  await listen(server, port)
  t.after(() => server.close())
  return { port, server }
}
const word = (more) => `${JSON.stringify({ gate: { command: 'make verify', folder: '/other', since: Date.now() }, before: 0, ...more })}\n`
const patient = (t, port, options) => start(t, port, ['--input-type=module', '-e', `import { takeTurn } from ${turn(root)}\nconsole.log('started', await takeTurn('make verify', ${JSON.stringify(options)}))`])

test('gate/S37 one that is suspended does not hold the others for ever', async (t) => {
  let came = 0
  const { port } = await answering(t, (socket) => { if (!came++) socket.write(word()) })
  const g = patient(t, port, { patience: 500 })
  assert.equal(await g.ended, 0)
  assert.match(g.text(), /^รอคิว: make verify ใน \/other [^\n]*\nใช้คิวของด่านในเครื่องนี้ไม่ได้ [^\n]*\nstarted true\n$/)
})

test('gate/S36 the same one is named again only after a while', async (t) => {
  const same = word()
  const { port } = await answering(t, (socket) => { const talk = setInterval(() => (socket.destroyed ? clearInterval(talk) : socket.write(same)), 20) })
  const often = patient(t, port, { again: 200 })
  const once = patient(t, port, {})
  await often.until(/(รอคิว: [^\n]*\n){3}/)
  await once.until(/รอคิว/)
  await wait(1000)
  assert.equal(once.text().trim().split('\n').length, 1)
})

test('gate/S38 what a command with the turn starts does not wait, directly, with make or in a trial', async (t) => {
  const port = await free()
  const w = work(t)
  copyTools(w.root)
  w.write('tools/inner.mjs', "import { takeTurn } from './turn.mjs'\nconsole.log('inner', await takeTurn('make inner'))\n")
  w.write('Makefile', 'inner:\n\t@node tools/inner.mjs\n')
  w.commit('tools')
  const g = gate(t, port, { dir: w.root, work: `const { spawnSync } = await import('node:child_process')
for (const [file, ...args] of [[process.execPath, 'tools/inner.mjs'], ['make', 'inner'], [process.execPath, 'tools/trial.mjs']]) spawnSync(file, args, { stdio: 'inherit', env: { ...process.env, CMD: 'node tools/inner.mjs' } })` })
  assert.equal(await g.ended, 0)
  assert.equal(g.text().match(/^inner false$/gm)?.length, 3, g.text())
  assert.doesNotMatch(g.text(), /รอคิว/)
})

test('gate/S38 make merge is in the queue by itself', async (t) => {
  const port = await free()
  const w = await ready(t)
  w.onMain({ 'docs/one.md': 'x\n' })
  process.env.GATE_TURN = String(port)
  let gate
  await w.merge({ again: async () => { gate = (await ask(port))?.gate } })
  assert.equal(gate?.command, 'make merge')
  assert.equal(process.env.GATE_TURN, 'none')
})

test('gate/S41 the gate is loaded after the wait, also when the wait is given up', async (t) => {
  for (const [name, file] of [['verify', 'steps'], ['verify', 'run'], ['test', 'run']]) for (const gone of [true, false]) {
    const dir = worktree(t)
    const { port, server } = await answering(t, (socket) => {
      const path = join(dir, `tools/${file}.mjs`)
      writeFileSync(path, `${readFileSync(path, 'utf8')}\nconsole.log('the new one')\nprocess.exit(7)\n`)
      // It ends, or it turns out to be another program.
      if (gone) server.close()
      socket.end(gone ? word() : 'no\n')
    })
    const c = start(t, port, recipe(name), dir)
    assert.equal(await c.ended, 7, c.text())
    assert.match(c.text(), gone ? /ถึงคิวแล้ว[^\n]*\nthe new one/ : /ใช้คิวของด่านในเครื่องนี้ไม่ได้[^\n]*\nthe new one/)
  }
  // Results that an older one gave count for nothing.
  assert.ok(everyStepReads('tools/turn.mjs'))
})

test('gate/S39 make check does not wait', async (t) => {
  const port = await free()
  await gate(t, port).until(/started/)
  const dir = worktree(t)
  writeFileSync(join(dir, 'tools/steps.mjs'), "export const checks = () => [{ name: 'a step', run() {} }]\n")
  const check = start(t, port, ['tools/check.mjs'], dir)
  assert.equal(await check.ended, 0)
  assert.match(check.text(), /^ผ่าน +a step\n$/)
})

test('gate/S39 no test uses the queue of this machine, nor does what it starts', async (t) => {
  const { port, server } = await answering(t, (socket) => socket.end('no\n'))
  const dir = worktree(t)
  const file = join(dir, 'tools/turn.mjs')
  const text = readFileSync(file, 'utf8')
  writeFileSync(file, text.replace(/^const port = \d+$/m, `const port = ${port}`))
  assert.notEqual(readFileSync(file, 'utf8'), text)
  writeFileSync(join(dir, 'inner.mjs'), "import { takeTurn } from './tools/turn.mjs'\nconsole.log('inner', await takeTurn('make inner'))\n")
  const inner = "import { spawnSync } from 'node:child_process'\nconst env = { ...process.env }\ndelete env.NODE_TEST_CONTEXT\nspawnSync(process.execPath, ['inner.mjs'], { stdio: 'inherit', env })\n"
  writeFileSync(join(dir, 'a.test.mjs'), `import './tools/turn.mjs'\n${inner}`)
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  delete env.GATE_TURN
  const run = async (...args) => {
    server.seen = 0
    const child = spawn(process.execPath, args, { cwd: dir, env, stdio: ['ignore', 'pipe', 'inherit'], ...atMost })
    let said = ''
    child.stdout.on('data', (more) => { said += more })
    await once(child, 'close')
    assert.match(said, /inner false/)
    return server.seen
  }
  assert.equal(await run('--test', 'a.test.mjs'), 0)
  assert.equal(await run('a.test.mjs'), 0)
  assert.equal(await run('inner.mjs'), 1, 'a command does')
  assert.ok(process.env.GATE_TURN === 'none', 'this test itself')
})

test('gate/S40 without a queue it runs at once and says so in one line', async (t) => {
  const cannot = /^ใช้คิวของด่านในเครื่องนี้ไม่ได้ \([^\n]+\) [^\n]*\nstarted false\n$/
  const page = await answering(t, (socket) => socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'))
  const other = patient(t, page.port)
  assert.equal(await other.ended, 0)
  assert.match(other.text(), cannot)
  assert.equal(page.server.seen, 1)
  for (const say of [() => {}, (socket) => socket.destroy()]) {
    const g = patient(t, (await answering(t, say)).port, { patience: 500 })
    assert.equal(await g.ended, 0)
    assert.match(g.text(), cannot)
  }
  // No system has this port.
  const none = patient(t, 70_000)
  assert.equal(await none.ended, 0)
  assert.match(none.text(), cannot)
})

test('gate/S40 alone it says nothing and waits for nothing', async (t) => {
  const g = gate(t, await free(), { work: '' })
  assert.equal(await g.ended, 0)
  assert.equal(g.text(), 'started false\n')
})

test('gate/S36 a busy gate still says who it is, but only to a command in the queue', async (t) => {
  const port = await free()
  // As when it waits for another program and does nothing else.
  await gate(t, port, { work: 'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)' }).until(/started/)
  assert.equal(await ask(port, 'GET / HTTP/1.1\r\nHost: x\r\n\r\n'), undefined)
  assert.equal((await ask(port)).gate.folder, root)
})

test('gate/S48 through a link to its folder it does the same', async (t) => {
  const dir = worktree(t)
  writeFileSync(join(dir, 'tools/verify.mjs'), "console.log('the gate itself')\nprocess.exit(7)\n")
  const link = join(folder(t), 'link')
  symlinkSync(dir, link, 'junction') // on Windows no right is needed for this kind
  const c = start(t, await free(), [join(link, 'tools/turn.mjs'), 'tools/verify.mjs'], dir)
  assert.equal(await c.ended, 7, c.text())
  assert.equal(c.text(), 'the gate itself\n')
})
