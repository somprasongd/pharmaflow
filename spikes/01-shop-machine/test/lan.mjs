// node test/lan.mjs   (after: sandbox\wait.ps1 -Lan, which leaves Windows Sandbox open as the shop server)
// Add "move" to replace the server by a new computer at the end.
// This computer is the second counter. It really joins over the network, but the certificate is trusted only in the
// test browser: nothing is added to this computer's Windows.
import { execFile, execFileSync } from 'node:child_process'
import { createHash, X509Certificate } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import dns from 'node:dns/promises'
import https from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
const { chromium } = createRequire(new URL('../web/package.json', import.meta.url))('playwright-core')
const out = new URL('../sandbox/out/', import.meta.url).pathname.slice(1)
const root = mkdtempSync(join(process.env.PF_OUT ?? tmpdir(), 'pf-lan-'))
const setup = new URL('../dist/PharmaFlowSetup.exe', import.meta.url).pathname.slice(1)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const json = (p) => JSON.parse(readFileSync(p, 'utf8').replace(/^\uFEFF/, ''))
const ok = (n, d = '') => console.log(`ผ่าน ${n}${d ? ' · ' + d : ''}`)
const check = (c, m) => { if (!c) throw new Error(m) }
async function until(f, msg, ms = 30000) {
  const t = Date.now(); let last
  while (Date.now() - t < ms) { try { last = await f(); if (last) return last } catch (e) { last = e.message } await sleep(150) }
  throw new Error(`หมดเวลา: ${msg} (${JSON.stringify(last)})`)
}
/** Ask the script inside the Sandbox, which stands in for a person at the server. */
async function shop(cmd) {
  rmSync(join(out, 'ans.json'), { force: true })
  writeFileSync(join(out, 'cmd.txt'), cmd)
  const a = await until(() => existsSync(join(out, 'ans.json')) && json(join(out, 'ans.json')), 'เซิร์ฟเวอร์ตอบ ' + cmd, 90000)
  check(!a.error, cmd + ': ' + a.error)
  return a.ok
}
const text = (p, id) => p.getByTestId(id).textContent()
let ctx, helperPid
try {
  const { server, ip } = json(join(out, 'lan.json'))
  const [name, port] = server.split(':')
  // 1 how does a neighbour find the server by name?
  for (const n of [name]) {
    const t = Date.now()
    console.log('ชื่อ', n, await dns.lookup(n, { all: true }).then((a) => a.map((x) => x.address).join(', '), (e) => e.code), Date.now() - t, 'ms')
  }
  // The authority of the shop, not the certificate of this one computer: that is what setup makes Windows trust.
  const ca = await new Promise((r, no) => https.get({ host: ip[0], servername: name, port, path: '/ca.crt', rejectUnauthorized: false, timeout: 8000 }, (m) => { const b = []; m.on('data', (d) => b.push(d)).on('end', () => r(Buffer.concat(b))) }).on('error', no))
  ok('ต่อผ่านไฟร์วอลล์ของ Windows ได้')

  // 2 the real installer on this computer, without administrator rights: helper only
  const j = await shop('code')
  const t = Date.now()
  execFileSync(setup, ['--no-service', '--silent', '--join', j.server, '--code', j.code, '--dir', join(root, 'app'), '--data', join(root, 'data'), '--result', join(root, 'r.json')], { stdio: 'ignore' })
  ok('ตัวติดตั้งเครื่องที่สอง', `${Date.now() - t} ms ใช้ชื่อเครื่อง ไม่ใช้เลข IP`)
  check(!existsSync(join(root, 'app', 'pgsql')), 'เครื่องที่สองไม่ควรมี PostgreSQL')
  const hp = join(root, 'data', 'helper', 'helper.json')
  const pidFile = join(root, 'data', 'helper', 'helper.pid')
  helperPid = await until(() => existsSync(pidFile) && Number(readFileSync(pidFile)), 'โปรแกรมช่วยพิมพ์เริ่ม')
  const url = readFileSync(join(root, 'r.json.url'), 'utf8')

  const spki = createHash('sha256').update(new X509Certificate(ca).publicKey.export({ type: 'spki', format: 'der' })).digest('base64')
  const labels = join(root, 'labels'); mkdirSync(labels)
  const open = async (u) => {
    ctx = await chromium.launchPersistentContext(join(root, 'chrome'), { channel: 'chrome', headless: true, args: ['--ignore-certificate-errors-spki-list=' + spki] })
    const p = ctx.pages()[0]
    await p.goto(u)
    return p
  }
  let p = await open(url)
  console.log('Chrome', ctx.browser()?.version() ?? await p.evaluate(() => navigator.userAgent.match(/Chrome\/[\d.]+/)[0]))
  await until(async () => (await text(p, 'net')) === 'ออนไลน์' && /[A-Z]$/.test(await text(p, 'device')), 'ลงทะเบียน')
  check(!p.url().includes('#'), 'รหัสยังอยู่ในที่อยู่')
  check(await p.evaluate(() => isSecureContext), 'ไม่ใช่ secure context')
  await p.evaluate(() => navigator.serviceWorker.ready)
  ok('เปิดผ่าน HTTPS และลงทะเบียนได้', await text(p, 'device'))

  // 3 the page comes from the network, the helper is on this computer
  await sleep(1500)
  const state = await p.evaluate(async () => Object.fromEntries(await Promise.all(['local-network-access', 'local-network', 'loopback-network'].map(async (name) => [name, await navigator.permissions.query({ name }).then((s) => s.state, () => 'ไม่รู้จัก')]))))
  console.log('ก่อนอนุญาต:', await text(p, 'helper'), JSON.stringify(state))
  for (const perm of ['local-network-access', 'loopback-network']) await ctx.grantPermissions([perm], { origin: new URL(url).origin }).catch((e) => console.log('ให้สิทธิ์', perm, e.message.split('\n')[0]))
  await p.reload()
  await until(async () => (await text(p, 'helper')) === 'พร้อมพิมพ์', 'โปรแกรมช่วยพิมพ์ของเครื่องนี้')
  writeFileSync(hp, JSON.stringify({ ...json(hp), labelPrinter: 'Microsoft Print to PDF', printToDir: labels }))
  process.kill(helperPid); await sleep(500)
  const { spawn } = await import('node:child_process')
  spawn(join(root, 'app', 'pharmaflow.exe'), ['helper', '--data', join(root, 'data')], { detached: true, stdio: 'ignore', windowsHide: true }).unref()
  await sleep(1000); helperPid = Number(readFileSync(join(root, 'data', 'helper', 'helper.pid')))
  ok('หน้าเว็บจากเซิร์ฟเวอร์คุยกับโปรแกรมช่วยพิมพ์ของเครื่องนี้')

  let last = ''
  const sell = async (id = 1) => {
    await p.getByTestId('p' + id).click(); await p.getByTestId('transfer').click()
    const m = await until(async () => { const x = await text(p, 'msg'); return x.includes('ไม่สำเร็จ') || (x.includes('ขายแล้ว') && x !== last) ? x : false }, 'ขาย')
    check(m.includes('ขายแล้ว'), m); last = m
  }
  const before = (await shop('health')).totals.bills
  await sell()
  await until(async () => (await text(p, 'waiting')).includes(' 0 '), 'ส่งบิล')

  // 4 the server is switched off; this counter keeps selling, also after its browser was closed
  await shop('stop')
  await until(async () => (await text(p, 'net')).includes('ออฟไลน์'), 'รู้ว่าออฟไลน์')
  for (let i = 0; i < 10; i++) await sell(1 + (i % 3))
  await ctx.close()
  p = await open(new URL(url).origin + '/')
  for (const perm of ['local-network-access', 'loopback-network']) await ctx.grantPermissions([perm], { origin: new URL(url).origin }).catch(() => {})
  await until(async () => (await text(p, 'waiting')).includes(' 10 '), 'เปิดใหม่ตอนเซิร์ฟเวอร์ดับ คิวยังอยู่')
  for (let i = 0; i < 10; i++) await sell(3)
  await p.reload()
  await until(async () => (await text(p, 'helper')) === 'พร้อมพิมพ์', 'พิมพ์ตอนออฟไลน์')
  await sell(3)
  await p.getByTestId('print3').click()
  await until(() => readdirSync(labels).some((f) => statSync(join(labels, f)).size > 1000), 'ฉลากตอนออฟไลน์')
  const h = await shop('start')
  await until(async () => (await text(p, 'waiting')).includes(' 0 '), 'ส่งบิลหลังเซิร์ฟเวอร์กลับมา', 60000)
  const after = (await shop('health')).totals
  check(after.bills === before + 22, `เซิร์ฟเวอร์มี ${after.bills} ต้องมี ${before + 22}`)
  ok('เซิร์ฟเวอร์ดับ ขายต่อ 21 บิล ปิดเปิดเบราว์เซอร์ พิมพ์ฉลาก แล้วส่งครบ', `${after.bills} บิล สต็อกตรง ${after.moves === after.stock}`)

  // 5 owner work from the second counter is refused, and so is a machine without a code
  const st = await p.evaluate(() => fetch('/api/backup', { method: 'POST' }).then((r) => r.status))
  check(st === 403, 'เครื่องที่สองสั่งสำรองได้ ' + st)
  check(await p.getByTestId('backup').count() === 0, 'ยังมีปุ่มสำรอง')
  const anon = await p.evaluate(() => fetch('/api/enroll', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then((r) => r.status))
  check(anon === 403, 'เครื่องที่ไม่มีรหัสลงทะเบียนได้')
  ok('เครื่องที่สองทำงานของเจ้าของร้านไม่ได้ และเครื่องไม่มีรหัสเข้าไม่ได้')

  // 6 the server breaks and a new computer takes its place. This counter stays on and nobody touches it.
  if (process.argv[2] === 'move') {
    const dev = await text(p, 'device'), ip1 = json(join(out, 'lan.json')).ip[0], inBackup = (await shop('health')).totals.bills
    await shop('backup'); cpSync(join(out, 'move'), join(root, 'move'), { recursive: true })
    for (let i = 0; i < 3; i++) await sell()
    await until(async () => (await text(p, 'waiting')).includes(' 0 '), 'ส่งบิลหลังสำรอง') // the old server confirmed these, the backup does not have them
    await shop('quit')
    await until(async () => (await text(p, 'net')).includes('ออฟไลน์'), 'เซิร์ฟเวอร์เก่าหายไป')
    for (let i = 0; i < 4; i++) await sell()
    await p.evaluate(() => { window.pfSamePage = true })
    // Only one Sandbox can be open. Its window stays after Windows inside has shut down, so close it.
    await sleep(9000)
    try { execFileSync('taskkill', ['/F', '/IM', 'WindowsSandboxClient.exe'], { stdio: 'ignore' }) } catch {}
    await sleep(5000)
    const t1 = Date.now()
    const log = await new Promise((r) => execFile('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(out, '../wait.ps1'), '-Move', join(root, 'move')], (e, o, x) => r(o + x)))
    console.log(log.trim().replace(/^/gm, '  '))
    check(log.includes('finished True') && !log.includes('FAIL'), 'เครื่องใหม่ไม่พร้อม')
    await until(async () => (await text(p, 'waiting')).includes(' 0 ') && (await text(p, 'net')) === 'ออนไลน์', 'เครื่องขายหาเซิร์ฟเวอร์ใหม่เจอเอง', 90000)
    const now = (await shop('health')).totals, l2 = json(join(out, 'lan.json'))
    check(l2.server === server, 'ชื่อเปลี่ยน ' + l2.server)
    check(now.bills === inBackup + 7 && now.stock === now.moves, `เซิร์ฟเวอร์ใหม่มี ${now.bills} ต้องมี ${inBackup + 7}`)
    check((await text(p, 'device')) === dev && await p.evaluate(() => window.pfSamePage === true), 'เครื่องขายต้องไม่ถูกตั้งใหม่')
    await sell(); await until(async () => (await shop('health')).totals.bills === inBackup + 8, 'ขายต่อ')
    ok('ย้ายไปเครื่องใหม่ เครื่องขายไม่ต้องทำอะไร', `IP ${ip1} → ${l2.ip[0]} ชื่อเดิม บิลหลังสำรอง 3 และบิลออฟไลน์ 4 ส่งครบ · ${((Date.now() - t1) / 1000).toFixed(0)} วินาทีรวมเปิด Windows`)
  }
} catch (e) {
  console.error('ไม่ผ่าน:', e.message, '\n', root)
  process.exitCode = 1
} finally {
  await ctx?.close().catch(() => {})
  if (helperPid) try { process.kill(helperPid) } catch {}
  if (process.argv[2] !== 'keep') writeFileSync(join(out, 'cmd.txt'), 'quit')
}
