// node test/update.mjs [OLD.exe NEW.exe BROKEN.exe]
// Updates a shop while its counters hold unsent bills. First with a version that cannot start (the old one must come back),
// then with a good one that brings new tables, a new browser database and a new major version of PostgreSQL.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
const { chromium } = createRequire(new URL('../web/package.json', import.meta.url))('playwright-core')
const here = (p) => new URL('../' + p, import.meta.url).pathname.slice(1)
const [OLD, NEW, BROKEN] = process.argv.length > 4 ? process.argv.slice(2) : ['dist', 'dist/next', 'dist/broken'].map((d) => here(d + '/PharmaFlowSetup.exe'))
const root = mkdtempSync(join(process.env.PF_OUT ?? tmpdir(), 'pf-update-'))
const dir = join(root, 'app'), data = join(root, 'data'), t00 = Date.now()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const ok = (n, d = '') => console.log(`ผ่าน ${n}${d ? ' · ' + d : ''}`)
const check = (c, m) => { if (!c) throw new Error(m) }
async function until(f, msg, ms = 40000) {
  const t = Date.now(); let last
  while (Date.now() - t < ms) { try { last = await f(); if (last) return last } catch (e) { last = e.message.split('\n')[0] } await sleep(100) }
  throw new Error(`หมดเวลา: ${msg} (${JSON.stringify(last)})`)
}
const setup = (exe, wait = '120s') => {
  const v1 = exe === OLD && process.argv[5] === 'v1' // the first build has no --wait and other defaults
  const t = Date.now()
  const r = spawnSync(exe, ['--no-service', '--silent', '--engine', 'postgres', '--dir', dir, '--data', data, '--key-out', join(root, 'key.txt'), '--port', '20480', '--result', join(root, 'r.json'), ...(v1 ? [] : ['--wait', wait])], { stdio: 'ignore' })
  return { ok: r.status === 0, ms: Date.now() - t, ...JSON.parse(readFileSync(join(root, 'r.json'), 'utf8')) }
}
const setupAsync = async (exe) => { // the browser keeps running meanwhile
  const t = Date.now()
  await new Promise((r) => spawn(exe, ['--no-service', '--silent', '--engine', 'postgres', '--dir', dir, '--data', data, '--key-out', join(root, 'key.txt'), '--port', '20480', '--wait', '120s', '--result', join(root, 'r.json')], { stdio: 'ignore' }).on('exit', r))
  return { ms: Date.now() - t, ...JSON.parse(readFileSync(join(root, 'r.json'), 'utf8')) }
}
const conf = () => JSON.parse(readFileSync(join(data, 'server', 'config.json'), 'utf8'))
const pgMajor = () => readFileSync(join(data, 'server', conf().pgData || 'pg', 'PG_VERSION'), 'utf8').trim()
const kill = (f) => { try { process.kill(Number(readFileSync(join(data, f), 'utf8')), 'SIGKILL') } catch {} }
const health = () => fetch(`http://localhost:${conf().port}/api/health`).then((r) => r.ok && r.json())
const text = (p, id) => p.getByTestId(id).textContent({ timeout: 3000 })
const browsers = []
async function open(name) {
  const c = await chromium.launchPersistentContext(join(root, 'chrome-' + name), { channel: 'chrome', headless: true })
  browsers.push(c)
  await c.pages()[0].goto(`http://localhost:${conf().port}/`)
  return c.pages()[0]
}
const bills = (p) => p.evaluate(() => new Promise((ok, no) => {
  const r = indexedDB.open('pharmaflow-spike'); r.onerror = () => no(r.error)
  r.onsuccess = () => { const v = r.result.version, q = r.result.transaction('bills').objectStore('bills').getAll(); q.onsuccess = () => { ok({ v, all: q.result }); r.result.close() } }
}))
// The first build cannot tell a waiting page to take over: opening it fetches the new one, closing every window lets it in.
async function reopen(name, p) {
  for (let n = 1; n <= 3; n++) {
    await p?.context().close(); p = await open(name)
    const old = await until(() => p.evaluate(async () => {
      if (document.querySelector('[data-testid=version]')) return 'no'
      return (await navigator.serviceWorker.getRegistration())?.waiting ? 'yes' : false
    }), 'หน้าใหม่มาถึงเครื่อง ' + name, 20000)
    if (old === 'no') { console.log(`  เครื่อง ${name}: ได้หน้าใหม่ตอนเปิดครั้งที่ ${n}`); return p }
  }
  throw new Error('ปิดเปิดแล้วยังเป็นหน้าเก่า ' + name)
}
const last = new WeakMap()
async function sell(p, n) {
  for (let i = 0; i < n; i++) {
    await p.getByTestId('p1').click(); await p.getByTestId('transfer').click()
    const m = await until(async () => { const t = await text(p, 'msg'); return t.includes('ไม่สำเร็จ') || (t.includes('ขายแล้ว') && t !== last.get(p)) ? t : false }, 'ขาย')
    check(m.includes('ขายแล้ว'), m); last.set(p, m)
  }
}
async function same(pages, what) {
  await until(async () => (await Promise.all(pages.map(bills))).flatMap((b) => b.all).every((b) => b.status === 'acked'), 'ส่งครบ ' + what, 60000)
  const all = (await Promise.all(pages.map(bills))).flatMap((b) => b.all), t = (await health()).totals
  check(t.bills === all.length && t.satang === all.reduce((s, b) => s + b.total, 0) && t.stock === t.moves, `${what}: ไม่ตรง ${all.length} / ${JSON.stringify(t)}`)
  return `${all.length} บิล`
}
try {
  check(setup(OLD).ok, 'ติดตั้งรุ่นเก่า')
  const h0 = await until(health, 'เซิร์ฟเวอร์'), pg0 = pgMajor(), hasVersion = !!h0.version
  let a = await open('A'), b = await open('B')
  await a.getByTestId('claim').click()
  for (const p of [a, b]) { await until(async () => /[A-Z]$/.test(await text(p, 'device')), 'ลงทะเบียน'); await p.evaluate(() => navigator.serviceWorker.ready); await p.reload() }
  await sell(a, 2); await sell(b, 1); await same([a, b], 'ก่อนอัปเดต')
  ok('รุ่นเก่าขายได้', `รุ่น ${h0.version ?? '(แรก)'} PostgreSQL ${pg0}`)

  // 1 an update that fails
  kill('server/server.pid'); await until(async () => (await text(a, 'net')).includes('ออฟไลน์'), 'ออฟไลน์')
  await sell(a, 5)
  const bad = setup(BROKEN, '45s')
  check(!bad.ok && bad.error.includes('กลับไปใช้รุ่นเดิมแล้ว'), 'รุ่นเสียต้องถูกปฏิเสธ: ' + JSON.stringify(bad))
  const h1 = await until(health, 'รุ่นเดิมกลับมา')
  check((h1.version ?? '') === (h0.version ?? '') && pgMajor() === pg0, 'ไม่ใช่รุ่นเดิม')
  ok('อัปเดตเสีย กลับรุ่นเดิมเอง บิลค้างส่งครบ', `${bad.ms} ms · ` + await same([a, b], 'หลังกลับรุ่น'))

  // 2 a good update, with bills waiting in two counters; B is switched off meanwhile
  kill('server/server.pid'); await until(async () => (await text(b, 'net')).includes('ออฟไลน์'), 'ออฟไลน์')
  await sell(a, 6); await sell(b, 4)
  let a2 = await a.context().newPage(); await a2.goto(a.url()) // a second window on counter A
  await b.context().close()
  await a.getByTestId('p2').click(); await a.getByTestId('p3').click() // a customer is at the counter: things in the cart
  let oldPage = 0, updated = false
  for (const p of [a, a2]) p.on('response', (r) => { if (updated && r.ok() && r.url().includes('/api/sync') && r.request().headers()['x-pf-page'] === '1') oldPage++ })
  const seen = until(async () => (await health()).version === '2' && (updated = true), 'รุ่นใหม่ตอบ', 120000)
  const good = await setupAsync(NEW)
  await seen
  check(good.ok, 'อัปเดต: ' + good.error)
  const h2 = await until(health, 'รุ่นใหม่')
  check(h2.version === '2' && !h2.upgradeError, JSON.stringify(h2))
  await until(async () => (await bills(a)).all.every((x) => x.status === 'acked'), 'หน้าเก่าส่งบิลให้เซิร์ฟเวอร์ใหม่')
  if (hasVersion) check(oldPage > 0, 'ต้องส่งจากหน้าเก่า')
  ok('หน้าเว็บรุ่นเก่าส่งบิลให้เซิร์ฟเวอร์รุ่นใหม่ได้', `อัปเดต ${good.ms} ms · PostgreSQL ${pg0} → ${pgMajor()}`)
  if (!hasVersion) { a = await reopen('A', a); a2 = await a.context().newPage(); await a2.goto(a.url()) }
  for (const p of [a, a2]) await until(async () => (await text(p, 'version')) === 'รุ่น 2', 'หน้าเว็บเปลี่ยนรุ่นเอง', 60000)
  check((await bills(a)).v === 20, 'IndexedDB ไม่ได้เปลี่ยนรุ่น')
  if (hasVersion) check((await a.locator('.row', { hasText: '× 1' }).count()) === 2, 'ของในตะกร้าหาย')
  ok(hasVersion ? 'หน้าเว็บสองหน้าต่างเปลี่ยนรุ่นเอง' : 'หน้าเว็บเปลี่ยนรุ่นหลังปิดแล้วเปิดใหม่', hasVersion ? 'ของในตะกร้ายังอยู่' : 'รุ่นแรกไม่เก็บตะกร้า')
  await a.getByRole('button', { name: 'ล้าง', exact: true }).click().catch(() => {})
  b = hasVersion ? await open('B') : await reopen('B') // switched on in the morning after the update: it starts with the old page from its own storage
  await until(async () => (await text(b, 'version')) === 'รุ่น 2', 'เครื่อง B เปลี่ยนรุ่น', 60000)
  ok('เครื่องที่ปิดไว้พร้อมบิลค้าง เปิดหลังอัปเดตแล้วส่งครบ', await same([a, b], 'หลังอัปเดต'))
  await sell(a, 2); await sell(b, 2)
  ok('ขายต่อด้วยรุ่นใหม่', await same([a, b], 'ขายต่อ'))
  console.log('โฟลเดอร์ที่เหลือ', readdirSync(dir).join(' '), '|', readdirSync(join(data, 'server')).filter((f) => f.startsWith('pg')).join(' '))
  if (process.argv[5] === 'v1') throw 0 // that first build could not go back by itself
  const down = setup(OLD)
  const h3 = await until(health, 'หลังลองลงรุ่นเก่าทับ')
  check(!down.ok && down.error.includes('ใหม่กว่าโปรแกรม') && h3.version === '2', 'ลงรุ่นเก่าทับต้องไม่ทำให้ร้านพัง ' + JSON.stringify(down))
  ok('ลงรุ่นเก่าทับรุ่นใหม่ถูกปฏิเสธ และร้านยังใช้ได้', down.ms + ' ms')
  console.log(`ครบใน ${((Date.now() - t00) / 1000).toFixed(0)} วินาที`)
} catch (e) {
  if (e) console.error('ไม่ผ่าน:', e.message, '\n', root); if (e) process.exitCode = 1
} finally {
  await Promise.all(browsers.map((c) => c.close().catch(() => {})))
  kill('server/server.pid'); kill('helper/helper.pid')
  for (const d of existsSync(join(data, 'server')) ? readdirSync(join(data, 'server')) : []) {
    const pid = join(data, 'server', d, 'postmaster.pid')
    if (existsSync(pid)) for (const p of readdirSync(dir).filter((x) => x.startsWith('pgsql'))) spawnSync(join(dir, p, 'bin', 'pg_ctl.exe'), ['stop', '-D', join(data, 'server', d), '-m', 'fast', '-w'], { stdio: 'ignore' })
  }
}
