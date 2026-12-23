// node test/e2e.mjs sqlite|postgres
// Installs with the real setup program (as normal processes), then breaks things on purpose.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
const { chromium } = createRequire(new URL('../web/package.json', import.meta.url))('playwright-core')

const engine = process.argv[2] ?? 'sqlite'
const root = mkdtempSync(join(process.env.PF_OUT ?? tmpdir(), `pf-${engine}-`))
const setup = new URL('../dist/PharmaFlowSetup.exe', import.meta.url).pathname.slice(1)
const basePort = engine === 'sqlite' ? 18480 : 19480
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const t00 = Date.now()
const results = []
const ok = (name, detail = '') => { results.push({ name, detail }); console.log(`[${engine}] ผ่าน ${name}${detail ? ' · ' + detail : ''}`) }
const check = (cond, msg) => { if (!cond) throw new Error(msg) }
async function until(f, msg, ms = 40000) {
  const t = Date.now()
  let last
  while (Date.now() - t < ms) {
    try { last = await f(); if (last) return last } catch (e) { last = e.message }
    await sleep(100)
  }
  throw new Error(`หมดเวลา: ${msg} (${JSON.stringify(last)})`)
}
const json = (p) => JSON.parse(readFileSync(p, 'utf8'))

class Machine {
  constructor(name, eng, port) {
    this.dir = join(root, name, 'program files')
    this.data = join(root, name, 'data')
    this.key = join(root, name, 'key.txt')
    mkdirSync(join(root, name), { recursive: true })
    const t = Date.now()
    execFileSync(setup, ['--no-service', '--silent', '--engine', eng, '--dir', this.dir, '--data', this.data, '--key-out', this.key, '--port', String(port), '--result', join(root, name, 'r.json')], { stdio: 'ignore' })
    this.ms = Date.now() - t
    this.conf = json(join(this.data, 'server', 'config.json'))
    this.url = `http://localhost:${this.conf.port}`
  }
  exe() { return join(this.dir, 'pharmaflow.exe') }
  pid(p) { return Number(readFileSync(join(this.data, p), 'utf8')) }
  kill(p = 'server/server.pid') { try { process.kill(this.pid(p), 'SIGKILL') } catch {} }
  start(what = 'serve') { spawn(this.exe(), [what, '--data', this.data], { detached: true, stdio: 'ignore', windowsHide: true }).unref() }
  health() { return fetch(this.url + '/api/health').then((r) => r.ok && r.json()) }
  up() { return until(() => this.health(), 'เซิร์ฟเวอร์เริ่มทำงาน', 90000) }
  /** Read again each time: the file names the folder only after the first start. */
  pg() { return join(this.data, 'server', json(join(this.data, 'server', 'config.json')).pgData || 'pg') }
  /** Process id and start time: Windows can give the new process the old id again. */
  pgRun() { const l = readFileSync(join(this.pg(), 'postmaster.pid'), 'utf8').split('\n'); return { pid: Number(l[0]), started: l[2] } }
  stopAll() {
    if (!existsSync(join(this.data, 'server', 'config.json'))) return
    this.kill(); this.kill('helper/helper.pid')
    if (existsSync(join(this.pg(), 'postmaster.pid')))
      try { execFileSync(join(this.dir, 'pgsql', 'bin', 'pg_ctl.exe'), ['stop', '-D', this.pg(), '-m', 'fast', '-w'], { stdio: 'ignore' }) } catch {}
  }
}

const machines = [], browsers = []
const kicks = []
const receipt = net.createServer((s) => { const b = []; s.on('data', (d) => b.push(d)); s.on('error', () => {}); s.on('close', () => kicks.push(Buffer.concat(b))) })
await new Promise((r) => receipt.listen(0, '127.0.0.1', r))

async function browser(name, url) {
  const c = await chromium.launchPersistentContext(join(root, 'chrome-' + name), { channel: 'chrome', headless: true, viewport: { width: 1280, height: 900 } })
  browsers.push(c)
  const p = c.pages()[0] ?? await c.newPage()
  p.on('dialog', (d) => d.accept())
  await p.goto(url)
  return p
}
const text = (p, id) => p.getByTestId(id).textContent()
const waiting = async (p) => Number((await text(p, 'waiting')).match(/\d+/)[0])
const local = (p) => p.evaluate(() => new Promise((ok, no) => {
  const r = indexedDB.open('pharmaflow-spike')
  r.onerror = () => no(r.error)
  r.onsuccess = () => { const q = r.result.transaction('bills').objectStore('bills').getAll(); q.onsuccess = () => { ok(q.result); r.result.close() } }
}))
let lastNo = ''
async function sellOne(p, product = 1, how = 'transfer') {
  await p.getByTestId('p' + product).click()
  await p.getByTestId(how).click()
  const m = await until(async () => { const t = await text(p, 'msg'); return (t.includes('ขายแล้ว') && !t.includes(lastNo || '\0')) || t.includes('ไม่สำเร็จ') ? t : false }, 'ขาย')
  check(m.includes('ขายแล้ว'), m)
  lastNo = m.match(/[A-Z]+-\d{6}/)[0]
  return lastNo
}
/** The server must hold exactly the bills these machines hold: same ids, same money, stock equal to its history. */
async function same(m, pages, what) {
  await until(async () => { return !(await Promise.all(pages.map(local))).flat().some((b) => b.status === 'pending') }, 'ส่งบิลหมด ' + what)
  const bills = (await Promise.all(pages.map(local))).flat()
  const h = await m.health()
  const money = bills.reduce((s, b) => s + b.total, 0)
  check(new Set(bills.map((b) => b.billNo)).size === bills.length, 'เลขบิลซ้ำ')
  check(bills.every((b) => b.status === 'acked'), 'มีบิลส่งไม่ผ่าน')
  check(h.totals.bills === bills.length && h.totals.satang === money && h.totals.moves === h.totals.stock, `ไม่ตรง: เครื่อง ${bills.length}/${money} เซิร์ฟเวอร์ ${JSON.stringify(h.totals)}`)
  return `${bills.length} บิล ฿${money / 100}`
}

try {
  // 1 install
  const m = new Machine('first', engine, basePort); machines.push(m)
  const h0 = await m.up()
  check(h0.engine === engine, 'ฐานไม่ตรง')
  ok('ติดตั้งแล้วเปิดใช้ได้', `${m.ms} ms`)

  let refused = false
  try { execFileSync(setup, ['--no-service', '--silent', '--dir', join(root, 'โปรแกรม'), '--data', join(root, 'x'), '--key-out', join(root, 'x.txt')], { stdio: 'ignore' }) } catch { refused = true }
  check(refused && !existsSync(join(root, 'โปรแกรม')), 'ต้องปฏิเสธโฟลเดอร์ชื่อไทย')

  // helper: labels go to files, drawer goes to a fake receipt printer
  const labels = join(root, 'labels'); mkdirSync(labels)
  const drive = join(root, 'Google Drive ของร้าน'); mkdirSync(drive)
  m.kill('helper/helper.pid'); await sleep(300)
  const hp = join(m.data, 'helper', 'helper.json')
  writeFileSync(hp, JSON.stringify({ ...json(hp), labelPrinter: 'Microsoft Print to PDF', drawerTarget: `tcp:127.0.0.1:${receipt.address().port}`, drawerPin: 0, printToDir: labels, offsiteDir: drive }))
  m.start('helper')

  let a = await browser('A', m.url)
  await a.getByTestId('claim').click()
  await until(async () => (await text(a, 'net')) === 'ออนไลน์' && (await text(a, 'device')) === 'เครื่อง A', 'ลงทะเบียนเครื่อง')
  await a.evaluate(() => navigator.serviceWorker.ready)
  await a.reload()
  await until(() => a.evaluate(() => !!navigator.serviceWorker.controller), 'service worker คุมหน้า')
  await until(async () => (await text(a, 'helper')) === 'พร้อมพิมพ์', 'โปรแกรมช่วยพิมพ์')

  // 2 drawer and label
  await sellOne(a, 3, 'cash')
  await until(() => kicks.length === 1, 'ลิ้นชัก')
  check(kicks[0].equals(Buffer.from([0x1b, 0x70, 0, 25, 250])), 'ไบต์ลิ้นชักผิด ' + kicks[0].toString('hex'))
  ok('เงินสดเปิดลิ้นชัก', kicks[0].toString('hex'))
  await a.getByTestId('print3').click()
  await until(async () => (await text(a, 'msg')) === 'พิมพ์ฉลากแล้ว', 'พิมพ์ฉลาก')
  await until(() => readdirSync(labels).some((f) => statSync(join(labels, f)).size > 1000), 'ไฟล์ฉลาก')
  writeFileSync(join(labels, 'canvas.png'), Buffer.from((await a.getByTestId('preview').locator('canvas').evaluate((c) => c.toDataURL())).split(',')[1], 'base64'))
  ok('พิมพ์ฉลากโดยไม่มีหน้าต่างถาม')
  await sellOne(a, 1, 'transfer'); await sleep(400)
  check(kicks.length === 1, 'โอนแล้วลิ้นชักเปิด')
  ok('โอนไม่เปิดลิ้นชัก')
  const foreign = await a.evaluate((port) => new Promise((r) => { const f = document.createElement('iframe'); f.srcdoc = `<script>const s=new WebSocket('ws://127.0.0.1:${port}');s.onopen=()=>parent.postMessage('open','*');s.onclose=()=>parent.postMessage('refused','*')<\/script>`; f.sandbox = 'allow-scripts'; addEventListener('message', (e) => r(e.data), { once: true }); document.body.append(f) }), m.conf.helperPort)
  check(foreign === 'refused', 'เว็บอื่นต่อโปรแกรมช่วยพิมพ์ได้')
  ok('เว็บอื่นสั่งพิมพ์หรือเปิดลิ้นชักไม่ได้')

  // 3 server gone, sell 50, close the browser in the middle
  m.kill()
  await until(async () => (await text(a, 'net')).includes('ออฟไลน์'), 'รู้ว่าออฟไลน์')
  for (let i = 0; i < 25; i++) await sellOne(a, 1 + (i % 3))
  await a.context().close()
  a = await browser('A', m.url)
  await until(async () => (await waiting(a)) === 25, 'เปิดใหม่ตอนออฟไลน์แล้วคิวยังอยู่')
  for (let i = 0; i < 24; i++) await sellOne(a, 1 + (i % 3))
  await sellOne(a, 3, 'cash')
  await until(() => kicks.length === 2, 'ลิ้นชักตอนออฟไลน์')
  const n = readdirSync(labels).length
  await a.getByTestId('print3').click()
  await until(() => readdirSync(labels).length > n, 'พิมพ์ตอนออฟไลน์')
  check((await waiting(a)) === 50, 'คิวไม่ครบ 50')
  m.start(); await m.up()
  ok('ขายออฟไลน์ 50 บิล ปิดเปิดเบราว์เซอร์กลางทาง', await same(m, [a], 'หลังกลับมาออนไลน์'))

  // 4 the server saved the bill but the answer got lost
  let lost = 0
  await a.context().route('**/api/sync', async (r) => { if (lost < 2) { lost++; await r.fetch(); await r.abort() } else await r.continue() })
  await sellOne(a)
  await until(() => lost === 2, 'จำลองคำตอบหาย')
  ok('คำตอบหายแล้วส่งซ้ำ ไม่ได้บิลซ้ำ', await same(m, [a], 'หลังส่งซ้ำ'))
  await a.context().unroute('**/api/sync')

  // 5 two machines sell the last piece while offline
  let b = await browser('B', m.url)
  await until(async () => (await text(b, 'device')) === 'เครื่อง B' && (await text(b, 'q4')) === '1', 'เครื่อง B')
  await b.evaluate(() => navigator.serviceWorker.ready)
  m.kill(); await sleep(200)
  await sellOne(a, 4); await sellOne(b, 4)
  m.start(); await m.up()
  await same(m, [a, b], 'สองเครื่อง')
  check((await m.health()).totals.backorder === 1, 'ค้างรับเข้าไม่ใช่ 1')
  ok('สองเครื่องขายชิ้นสุดท้ายพร้อมกัน', 'ได้ 2 บิล ค้างรับเข้า 1 สต็อกไม่ติดลบ')

  // 6 kill things while selling
  let selling = true, count = 0
  const seller = (async () => { while (selling) { await sellOne(a); count++ } })()
  for (let i = 0; i < 5; i++) {
    await sleep(500)
    if (engine === 'postgres' && i % 2) {
      const old = m.pgRun(); process.kill(old.pid, 'SIGKILL')
      await until(async () => m.pgRun().started !== old.started && (await m.health()), 'PostgreSQL กลับมาเอง', 90000)
    } else { m.kill(); await sleep(300); m.start(); await m.up() }
  }
  selling = false; await seller
  ok('ฆ่าโปรแกรม/ฐานข้อมูล 5 ครั้งระหว่างขาย', `ขายไป ${count} บิลระหว่างนั้น · ` + await same(m, [a, b], 'หลังฆ่าโปรแกรม'))

  // 7 move to the other engine and back while selling
  const moves = []
  for (const to of [engine === 'sqlite' ? 'postgres' : 'sqlite', engine]) {
    selling = true; count = 0
    const s = (async () => { while (selling) { await sellOne(a); count++ } })()
    await until(async () => (await text(b, 'engine')).endsWith(to === 'sqlite' ? 'postgres' : 'sqlite'), 'จอ B รู้ฐานปัจจุบัน')
    await b.getByTestId('switch').click()
    await until(async () => { const t = await text(b, 'msg'); check(!t.includes('ไม่สำเร็จ'), t); return (await m.health()).engine === to }, 'ย้ายฐาน', 90000)
    await sleep(300); selling = false; await s
    await same(m, [a, b], 'หลังย้ายฐาน')
    await until(async () => (await text(b, 'msg')).includes('ย้ายเป็น ' + to), 'ข้อความย้ายเสร็จ')
    const log = readFileSync(join(m.data, 'server', 'logs', 'server.log'), 'utf8').match(/closedMs=(\d+)/g).at(-1)
    moves.push(`${to} (ปิดรับ ${log.split('=')[1]} ms ขายระหว่างนั้น ${count})`)
  }
  ok('ย้ายฐานไป–กลับระหว่างขาย', moves.join(' → '))

  // 8 backup, sell more, then this computer dies
  await a.getByTestId('backup').click()
  await until(async () => (await text(a, 'msg')).startsWith('สำรอง'), 'สำรอง')
  const atBackup = (await m.health()).totals.bills
  m.kill('helper/helper.pid'); await sleep(200); m.start('helper') // copies at start instead of waiting a minute
  const file = await until(() => readdirSync(drive).find((f) => f.endsWith('.pfbak')), 'ไฟล์ในโฟลเดอร์ Google Drive')
  for (let i = 0; i < 5; i++) await sellOne(a)
  await same(m, [a, b], 'ขายหลังสำรอง')
  const full = (await m.health()).totals
  m.stopAll(); await sleep(500)
  const m2 = new Machine('new', engine, m.conf.port); machines.push(m2)
  await m2.up()
  check(m2.conf.port === m.conf.port, 'พอร์ตไม่ตรง')
  await until(async () => (await text(a, 'net')) === 'ออนไลน์', 'เครื่อง A เจอเซิร์ฟเวอร์ใหม่') // counters A and B stay on and must not disturb the restore
  await sleep(2500)
  check((await m2.health()).totals.bills === 0, 'เครื่องขายส่งบิลเข้าร้านที่ยังไม่ได้ตั้ง')
  const c = await browser('C', m2.url)
  const form = c.getByTestId('restore')
  const t = Date.now()
  await form.locator('input[type=file]').setInputFiles(join(drive, file))
  await form.locator('input[name=key]').fill(readFileSync(m.key, 'utf8').match(/AGE-SECRET-KEY-\w+/)[0])
  await form.getByRole('button', { name: 'กู้คืน', exact: true }).click()
  await until(async () => { const x = await text(c, 'msg'); check(!x.includes('ไม่สำเร็จ'), x); return x.startsWith('กู้คืนแล้ว') }, 'กู้คืน', 90000)
  const back = Number((await text(c, 'msg')).match(/\d+/)[0])
  check(back === atBackup, `กู้ได้ ${back} ต้องได้ ${atBackup}`)
  ok('กู้ลงเครื่องใหม่จากไฟล์ใน Google Drive', `${back} บิล ${Date.now() - t} ms ติดตั้งใหม่ ${m2.ms} ms`)
  await until(async () => (await m2.health()).totals.bills === full.bills, 'บิลหลังสำรองกลับมา')
  ok('บิลที่ขายหลังสำรองกลับมาจากเครื่องขาย', await same(m2, [a, b], 'หลังกู้'))
  const code = await until(async () => (await text(c, 'device')).match(/[A-Z]+$/)?.[0], 'เครื่อง C')
  await sellOne(c); await same(m2, [a, b, c], 'เครื่องใหม่ขายได้')
  ok('เครื่องใหม่ขายต่อได้ เลขบิลไม่ชน', `เครื่อง ${code}`)
  console.log(`[${engine}] ครบ ${results.length} ข้อ ใน ${((Date.now() - t00) / 1000).toFixed(0)} วินาที · ${root}`)
} catch (e) {
  console.error(`[${engine}] ไม่ผ่าน:`, e.message, '\n', e.stack.split('\n').filter((l) => l.includes('e2e.mjs')).slice(0, 3).join('\n'), '\n', root)
  process.exitCode = 1
  process.on('unhandledRejection', () => {})
} finally {
  await Promise.all(browsers.map((c) => c.close().catch(() => {})))
  machines.forEach((m) => m.stopAll())
  receipt.close()
}
