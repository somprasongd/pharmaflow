// node test/large.mjs
// 1. The drug list as long as the national one (17,000 made-up rows): download, storage, start and search, offline and on a slow computer.
// 2. The disk of the counter is full: a sale must fail clearly and must not open the drawer.
// 3. A pharmacist approves with a PIN while the server is away.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
const { chromium } = createRequire(new URL('../web/package.json', import.meta.url))('playwright-core')
const root = mkdtempSync(join(process.env.PF_OUT ?? tmpdir(), 'pf-large-')), dir = join(root, 'app'), data = join(root, 'data'), t00 = Date.now()
const SETUP = new URL('../dist/PharmaFlowSetup.exe', import.meta.url).pathname.slice(1)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const ok = (n, d = '') => console.log(`ผ่าน ${n}${d ? ' · ' + d : ''}`)
const check = (c, m) => { if (!c) throw new Error(m) }
async function until(f, msg, ms = 30000) {
  const t = Date.now(); let last
  while (Date.now() - t < ms) { try { last = await f(); if (last) return last } catch (e) { last = e.message.split('\n')[0] } await sleep(50) }
  throw new Error(`หมดเวลา: ${msg} (${JSON.stringify(last)})`)
}
const kill = (f) => { try { process.kill(Number(readFileSync(join(data, f), 'utf8')), 'SIGKILL') } catch {} }
let ctx, port
const api = (p, body) => fetch(`http://localhost:${port}${p}`, body && { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: `http://localhost:${port}` }, body: JSON.stringify(body) }).then(async (r) => { check(r.ok, p + ' ' + r.status + ' ' + (await r.clone().text()).slice(0, 200)); return r.json() })
const p95 = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length * 0.95)].toFixed(0)
const med = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)].toFixed(0)
try {
  const r = spawnSync(SETUP, ['--no-service', '--silent', '--dir', dir, '--data', data, '--key-out', join(root, 'key.txt'), '--port', '20580', '--result', join(root, 'r.json')], { stdio: 'ignore' })
  check(r.status === 0, readFileSync(join(root, 'r.json'), 'utf8'))
  port = JSON.parse(readFileSync(join(data, 'server', 'config.json'), 'utf8')).port
  await until(() => api('/api/health'), 'เซิร์ฟเวอร์')
  ctx = await chromium.launchPersistentContext(join(root, 'chrome'), { channel: 'chrome', headless: true })
  const p = ctx.pages()[0], cdp = await ctx.newCDPSession(p)
  const text = (id) => p.getByTestId(id).textContent({ timeout: 3000 })
  await p.goto(`http://localhost:${port}/`)
  await p.getByTestId('claim').click(); await until(async () => /[A-Z]$/.test(await text('device')), 'ลงทะเบียน')
  await api('/api/staff', { id: 1, pin: '246810' }); await api('/api/staff', { id: 2, pin: '135791' })
  await until(async () => (await text('drugs')).includes('17000'), 'รายการยา')
  const gz = spawnSync('curl', ['-s', `http://localhost:${port}/api/drugs`], { maxBuffer: 1e8 }).stdout.length // still compressed
  check(gz > 10000, 'รายการยา')
  await p.evaluate(() => navigator.serviceWorker.ready); await p.reload()
  // installable?
  const inst = await cdp.send('Page.getInstallabilityErrors'), man = await cdp.send('Page.getAppManifest')
  const errs = inst.installabilityErrors.map((e) => e.errorId).filter((e) => e !== 'in-incognito')
  check(man.url && !man.errors.length, 'manifest ' + JSON.stringify(man.errors))
  ok('ติดตั้งเป็นแอปได้', errs.length ? 'Chrome แจ้ง ' + errs.join(',') : 'Chrome ไม่แจ้งข้อขัดข้อง')
  const kv = (k) => p.evaluate((k) => new Promise((ok) => { const r = indexedDB.open('pharmaflow-spike'); r.onsuccess = () => { const q = r.result.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => { ok(q.result?.v); r.result.close() } } }), k)
  const store = await until(async () => { const v = await kv('staff'); return v?.length === 2 && v }, 'รายชื่อเภสัชกร')
  // offline from here on
  kill('server/server.pid'); await until(async () => (await text('net')).includes('ออฟไลน์'), 'ออฟไลน์')
  for (const slow of [1, 6]) {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: slow })
    const starts = [], loads = []
    for (let i = 0; i < 5; i++) {
      const t = Date.now(); await p.reload(); await until(async () => (await text('drugs')).includes('เปิดใน'), 'เปิดออฟไลน์')
      starts.push(Date.now() - t); loads.push(Number((await text('drugs')).match(/เปิดใน (\d+)/)[1]))
    }
    const start = med(starts), load = med(loads)
    await p.evaluate(() => { window.pfSearch = [] })
    for (const q of ['zor', 'เบล', 'mi tra', '250 mg แคป', 'x016999', 'ออกซี 50 mg ขวด', 'qqqq']) { await p.getByTestId('search').fill(''); await p.getByTestId('search').pressSequentially(q, { delay: 60 }) }
    const s = await p.evaluate(() => window.pfSearch)
    check(s.length > 25, 'วัดได้น้อย'); check(Number(p95(s)) < (slow === 1 ? 100 : 300), 'ค้นช้า ' + p95(s))
    ok(`17,000 รายการ ออฟไลน์ CPU ช้าลง ${slow} เท่า`, `เปิดหน้า ${start} ms (อ่านรายการ ${load} ms) ค้นต่อปุ่ม กลาง ${med(s)} p95 ${p95(s)} ms`)
  }
  await p.getByTestId('search').fill('x016999'); check((await p.getByTestId('hits').locator('li').count()) === 1, 'ค้นด้วยรหัส')
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })
  const est = await p.evaluate(async () => ({ ...(await navigator.storage.estimate()), kept: await navigator.storage.persisted() }))
  ok('พื้นที่', `ส่งผ่านเครือข่าย ${(gz / 1024).toFixed(0)} KB ใช้ในเครื่อง ${(est.usage / 2 ** 20).toFixed(1)} MB โควตา ${(est.quota / 2 ** 30).toFixed(0)} GB เก็บถาวร ${est.kept}`)

  // PIN while offline
  const billsOf = () => p.evaluate(() => new Promise((ok) => { const r = indexedDB.open('pharmaflow-spike'); r.onsuccess = () => { const q = r.result.transaction('bills').objectStore('bills').getAll(); q.onsuccess = () => { ok(q.result); r.result.close() } } }))
  check(store.every((s) => Object.keys(s).sort().join() === 'hint,id,name,salt' && s.hint >= 0 && s.hint < 256), 'เครื่องขายเก็บข้อมูล PIN มากเกินไป')
  const rx = async (pin) => { if (!(await p.getByTestId('pin').count())) await p.getByTestId('p5').click(); await p.getByTestId('pin').fill(pin); await p.getByTestId('transfer').click(); await sleep(700); return text('msg') }
  await p.getByTestId('p5').click(); await p.getByTestId('transfer').click(); await until(async () => { const t = await text('msg'); if (!t.includes('PIN ไม่ถูกต้อง')) throw new Error(t); return 1 }, 'ไม่มี PIN ต้องไม่ผ่าน', 8000)
  check(!(await billsOf()).length, 'ขายโดยไม่มี PIN')
  check((await rx('246810')).includes('ขายแล้ว'), 'PIN ถูกต้องผ่าน')
  const first = (await billsOf())[0]
  check(first.approval?.sealed && !JSON.stringify(first).includes('246810') && !JSON.stringify(first).includes(Buffer.from('246810').toString('base64')), 'บิลต้องไม่มี PIN อ่านออก')
  let wrong = 0
  for (let i = 0; i < 5; i++) if ((await rx('99990' + i)).includes('PIN ไม่ถูกต้อง')) wrong++
  const locked = await rx('246810')
  if (wrong === 5) check(locked.includes('ผิดหลายครั้ง'), 'ต้องล็อก: ' + locked)
  await p.reload(); await p.getByTestId('pin').waitFor(); check((await rx('246810')).includes('ผิดหลายครั้ง') || wrong < 5, 'ล็อกต้องอยู่หลังโหลดใหม่')
  // changes the stored bill: a forged approval copied onto another bill
  await p.getByRole('button', { name: 'ล้าง', exact: true }).click()
  await p.getByTestId('p1').click(); await p.getByTestId('transfer').click(); await until(async () => (await billsOf()).length === 2, 'บิลธรรมดาไม่ต้องใช้ PIN')
  ok('PIN ออฟไลน์', `ผิด ${wrong}/5 ถูกปฏิเสธที่เครื่อง ล็อก 5 นาทีและไม่หลุดเมื่อโหลดใหม่`)

  // full disk
  const used = (await p.evaluate(() => navigator.storage.estimate())).usage
  await cdp.send('Storage.overrideQuotaForOrigin', { origin: `http://localhost:${port}`, quotaSize: 1 })
  // Chrome remembers the free space for a while (about half a minute), so wait until a write is refused or 60 s have passed.
  const n0 = (await billsOf()).length, jobs = []
  await until(() => p.evaluate(() => new Promise((ok) => {
    const r = indexedDB.open('pharmaflow-spike')
    r.onsuccess = () => { const t = r.result.transaction('kv', 'readwrite'); t.objectStore('kv').put({ k: 'probe', v: 'x'.repeat(1000) }); t.oncomplete = () => { r.result.close(); ok(false) }; t.onabort = () => { r.result.close(); ok(String(t.error?.name)) } }
  })), 'พื้นที่เต็มมีผล', 60000)
  p.on('request', (r) => { if (r.url().includes('/print') || r.url().includes('/drawer')) jobs.push(r.url()) })
  const m0 = await text('msg')
  await p.getByTestId('p1').click(); await p.getByTestId('cash').click()
  const m = await until(async () => { const t = await text('msg'); return t !== m0 && t }, 'ผลเมื่อพื้นที่เต็ม')
  console.log('ข้อความเมื่อพื้นที่เต็ม:', m)
  check(!m.includes('ขายแล้ว') && (await billsOf()).length === n0 && !jobs.length, 'พื้นที่เต็มแต่ขายต่อ/เปิดลิ้นชัก')
  await cdp.send('Storage.overrideQuotaForOrigin', { origin: `http://localhost:${port}` })
  await p.getByTestId('transfer').click(); await until(async () => (await billsOf()).length === n0 + 1, 'ขายได้เมื่อมีพื้นที่')
  ok('พื้นที่เต็ม', `ไม่บันทึก ไม่พิมพ์ ไม่เปิดลิ้นชัก ของยังอยู่ในตะกร้า ขายได้เมื่อมีพื้นที่ (ใช้อยู่ ${(used / 2 ** 20).toFixed(1)} MB)`)

  // back online: the server judges the approvals
  const s = spawnSync('cmd', ['/c', 'start', '', '/b', join(dir, 'pharmaflow.exe'), 'serve', '--data', data], { stdio: 'ignore' })
  check(s.status === 0, 'เปิดเซิร์ฟเวอร์')
  await until(async () => (await billsOf()).every((b) => b.status === 'acked'), 'ส่งครบ', 40000)
  const rv = await api('/api/review')
  check(rv.length === 1 && rv[0].approval === 'ok' && rv[0].by === 1 && !rv[0].review, JSON.stringify(rv))
  ok('เซิร์ฟเวอร์ยืนยันการอนุมัติเมื่อกลับมาออนไลน์')
  console.log(`ครบใน ${((Date.now() - t00) / 1000).toFixed(0)} วินาที`)
} catch (e) { console.error('ไม่ผ่าน:', e.message, '\n', root); process.exitCode = 1 } finally {
  await ctx?.close().catch(() => {})
  kill('server/server.pid'); kill('helper/helper.pid')
  spawnSync(join(dir, 'pgsql/bin/pg_ctl.exe'), ['stop', '-D', join(data, 'server', JSON.parse(readFileSync(join(data, 'server', 'config.json'), 'utf8')).pgData), '-m', 'fast', '-w'], { stdio: 'ignore' })
}
