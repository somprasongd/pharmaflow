// One gate at a time on this machine, whichever worktree it runs in (docs/design/11-ai-sdlc.md section 4).
// Who has the turn listens on a local port. The system lets one program do that, and takes it back when the program
// ends, however it ends, so nothing can be left behind. Those who wait stay connected and notice at once.
// What must hold is in test/scenarios/gate.md.
// This file imports nothing of ours: the gate can change during the wait, and is loaded after it.
import { existsSync, realpathSync } from 'node:fs'
import { connect, createServer } from 'node:net'
import { basename, dirname, join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'

const root = dirname(import.meta.dirname)
// Below the ports that systems hand out by themselves.
const port = 28184
// How often whoever has the turn says that it still runs.
const beat = 5_000

// GATE_TURN is "none" in everything that a command with a turn starts, or another port in the tests of the queue.
// Not PF_...: make verify keeps results apart by those. A test must not wait, and what it starts must not either.
if (process.env.NODE_TEST_CONTEXT || process.argv[1]?.endsWith('.test.mjs')) process.env.GATE_TURN ||= 'none'

/**
 * Waits until no other gate runs, and has the turn until this program ends. Returns whether it had to wait.
 * patience: after this long without a word it is not our queue, or whoever has the turn is suspended.
 * again: how long until it says once more for whom it waits.
 */
export async function takeTurn(command, { patience = 20_000, again = 5 * 60_000 } = {}) {
  const at = process.env.GATE_TURN || port
  process.env.GATE_TURN = 'none'
  if (at === 'none') return false
  // In a thread of its own, because a gate that waits for a program answers nobody.
  const thread = new Worker(new URL(import.meta.url), { workerData: { queue: { at: Number(at), me: { command, folder: root }, patience, again } }, execArgv: [] })
  const waited = await new Promise((done) => {
    thread.on('message', ({ say, waited }) => (say ? console.log(say) : done(waited)))
    // Also later on: without a queue the gate still runs.
    thread.on('error', (e) => { console.log(without(e.message)); done(false) })
  })
  thread.unref()
  return waited
}

const without = (why) => `ใช้คิวของด่านในเครื่องนี้ไม่ได้ (${why}) รันเลยโดยไม่รอด่านอื่น`
const time = (since) => { const s = Math.max(0, Math.round((Date.now() - since) / 1000)); return s < 60 ? `${s} วินาที` : `${Math.floor(s / 60)} นาที` }
const messages = (socket, take) => {
  let text = ''
  socket.setEncoding('utf8').on('data', (more) => {
    const lines = (text + more).split('\n')
    text = lines.pop()
    for (const line of lines) { let m; try { m = JSON.parse(line) } catch { /* not ours */ } take(m) }
    if (text.length > 10_000) take()
  })
}

/** Has the turn from now on, or returns why not. */
function hold(at, me) {
  const since = Date.now()
  const waiting = new Map()
  const tell = () => {
    const inOrder = [...waiting].sort(([, a], [, b]) => a - b)
    for (const [i, [socket]] of inOrder.entries()) socket.write(`${JSON.stringify({ gate: { ...me, since }, before: i })}\n`)
  }
  const server = createServer((socket) => {
    socket.on('error', () => {}).on('close', () => { if (waiting.delete(socket)) tell() })
    // Says nothing before the other one did: a web page can open this port too.
    messages(socket, (m) => {
      if (!Number.isFinite(m?.since)) return socket.destroy()
      waiting.set(socket, m.since)
      tell()
    })
  })
  return new Promise((done) => {
    server.on('error', (e) => done(e.code))
    server.listen(at, '127.0.0.1', () => { setInterval(tell, beat); done() })
  })
}

/** Waits with whoever has the turn. Returns how many were before us, nothing when nobody answered, or null for another program. */
function waitWith({ at, patience }, since, hear) {
  return new Promise((done) => {
    let before
    const socket = connect(at, '127.0.0.1', () => socket.write(`${JSON.stringify({ since })}\n`))
    socket.setTimeout(patience, () => socket.destroy()).on('error', () => {}).on('close', () => done(before))
    messages(socket, (m) => {
      if (typeof m?.gate?.command !== 'string' || typeof m.gate.folder !== 'string' || !Number.isFinite(m.gate.since) || !Number.isInteger(m.before)) { before = null; return socket.destroy() }
      before = Math.min(m.before, 20)
      hear(m.gate, before)
    })
  })
}

async function queue(settings) {
  const { at, me, patience, again } = settings
  const since = Date.now()
  const say = (text) => parentPort.postMessage({ say: text.replace(/\p{C}/gu, '') })
  let [said, saidAt, waited, heard] = ['', 0, false, since]
  const hear = (gate, before) => {
    waited = true
    const who = JSON.stringify(gate)
    if (who === said && Date.now() - saidAt < again) return
    ;[said, saidAt] = [who, Date.now()]
    say(`รอคิว: ${gate.command} ใน ${gate.folder} รันมาแล้ว ${time(gate.since)}${before ? ` และมีอีก ${before} งานรอก่อนหน้า` : ''} · รอมาแล้ว ${time(since)} จะเริ่มเองเมื่อถึงคิว · กด Ctrl-C ได้ ยังไม่ได้เริ่มทำอะไร`)
  }
  for (;;) {
    const why = await hold(at, me)
    if (!why) break
    const before = why === 'EADDRINUSE' ? await waitWith(settings, since, hear) : undefined
    if (before >= 0) heard = Date.now()
    if (why !== 'EADDRINUSE' || before === null || Date.now() - heard >= patience) { say(without(why)); return waited }
    // The first in line goes at once. The next one gets its turn if that one is gone too.
    await wait(before === undefined ? 50 : before * 300)
  }
  if (waited) say(`ถึงคิวแล้ว หลังรอ ${time(since)}`)
  return waited
}

// node tools/turn.mjs tools/verify.mjs: waits, and then runs that file as if it had been started now.
// Node names this file by where it really is, and the command may have come through a link.
if (isMainThread && existsSync(process.argv[1] ?? '') && realpathSync(process.argv[1]) === import.meta.filename) {
  const file = join(root, process.argv[2])
  await takeTurn(`make ${basename(file, '.mjs')}`)
  process.argv.splice(1, 2, file)
  await import(pathToFileURL(file).href)
}
if (!isMainThread && workerData?.queue) parentPort.postMessage({ waited: await queue(workerData.queue) })
