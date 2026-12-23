// node test/vps.mjs   (Docker must be running; node build.mjs first)
// The VPS set: start, sell over HTTPS, survive killed containers, back up, take over a shop's backup file from Windows,
// and try a file from a newer PostgreSQL. Uses its own projects and removes them afterwards.
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0' // Caddy's own test certificate; only localhost is contacted
process.removeAllListeners('warning')
import { execFile, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { randomBytes, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const root = mkdtempSync(join(process.env.PF_OUT ?? tmpdir(), 'pf-vps-')), t00 = Date.now()
const here = (p) => new URL('../' + p, import.meta.url).pathname.slice(1)
const ok = (n, d = '') => console.log(`ผ่าน ${n}${d ? ' · ' + d : ''}`)
const check = (c, m) => { if (!c) throw new Error(m) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const run = (cmd, args, o = {}) => new Promise((yes, no) => execFile(cmd, args, { maxBuffer: 1e8, ...o }, (e, out, err) => (e ? no(new Error(`${cmd} ${args.join(' ')}: ${err || e.message}`)) : yes(o.encoding === 'buffer' ? out : out + err))))
async function until(f, msg, ms = 60000) {
  const t = Date.now(); let last
  while (Date.now() - t < ms) { try { last = await f(); if (last) return last } catch (e) { last = e.message } await sleep(200) }
  throw new Error(`หมดเวลา: ${msg} (${JSON.stringify(last)})`)
}
const keygen = async () => { const [r, key] = (await run(here('build/pharmaflow.exe'), ['keygen'])).trim().split(/\r?\n/); return { recipient: r.split('=')[1], key } }

class Shop {
  constructor(base, origin) { this.base = base; this.origin = origin; this.n = 0; this.sum = 0 }
  async api(p, body) {
    const form = body instanceof FormData
    const r = await fetch(this.base + p, body && { method: 'POST', headers: { Origin: this.origin, ...(form ? {} : { 'Content-Type': 'application/json' }) }, body: form ? body : JSON.stringify(body) })
    const j = await r.json(); if (!r.ok) throw new Error(`${p} ${r.status} ${j.error}`); return j
  }
  async open() { await this.api('/api/claim', {}); await this.enroll() }
  async enroll() { const d = await this.api('/api/enroll', {}); this.dev = d.deviceId; this.code = d.code }
  async sell(count) {
    const bills = Array.from({ length: count }, () => { this.n++; return { id: randomUUID(), billNo: `${this.code}-${String(this.n).padStart(6, '0')}`, pay: 'cash', total: 200, soldAt: new Date().toISOString(), lines: [{ productId: 1, lotId: 1, qty: 1, price: 200 }] } })
    const r = await this.api('/api/sync', { deviceId: this.dev, deviceCode: this.code, bills }); check(r.acked.length === count, JSON.stringify(r.rejected))
  }
  async bills() { const t = (await this.api('/api/health')).totals; check(t.stock === t.moves, 'สต๊อกไม่ตรง'); return t.bills }
}
class Vps extends Shop {
  constructor(name, version, port) {
    super(`https://localhost:${port}`, `https://localhost:${port}`)
    Object.assign(this, { name, version, port })
  }
  compose(...a) { return run('docker', ['compose', '-p', this.name, '-f', here('vps/docker-compose.yml'), '--env-file', this.env, ...a]) }
  async up() {
    this.k = await keygen(); this.env = join(root, this.name + '.env')
    writeFileSync(this.env, `PF_DB_PASSWORD=${randomBytes(16).toString('hex')}\nPF_BACKUP_RECIPIENT=${this.k.recipient}\nPF_PUBLIC_ORIGIN=${this.origin}\nPF_PORT=${this.port}\nPG_VERSION=${this.version}\n`)
    // Caddyfile names port 8443; the outside port differs only in this test, and Caddy matches on the name.
    await this.compose('up', '-d', '--build', '--wait')
    await until(() => this.api('/api/health'), 'HTTPS ' + this.name)
  }
  down() { return this.compose('down', '-v', '--rmi', 'local').catch((e) => console.error(e.message)) }
  async file() {
    const r = await this.api('/api/backup', {})
    const id = (await this.compose('ps', '-q', 'app')).trim()
    const to = join(root, this.name + '.pfb'); await run('docker', ['cp', `${id}:${r.file.startsWith('/') ? r.file : '/data/backup/' + r.file}`, to]); return { ...r, path: to }
  }
}
const restore = (s, path, key) => { const f = new FormData(); f.set('file', new Blob([readFileSync(path)]), 'x.pfb'); f.set('key', key); return s.api('/api/restore', f) }

// A shop computer on Windows.
async function windowsShop() {
  const dir = join(root, 'app'), data = join(root, 'data'), p = spawn(here('dist/PharmaFlowSetup.exe'), ['--no-service', '--silent', '--dir', dir, '--data', data, '--key-out', join(root, 'key.txt'), '--port', '20680', '--result', join(root, 'r.json')], { stdio: 'ignore' })
  check((await new Promise((r) => p.on('exit', r))) === 0, 'ติดตั้งร้าน')
  const c = JSON.parse(readFileSync(join(data, 'server', 'config.json'), 'utf8')), s = new Shop(`http://localhost:${c.port}`, `http://localhost:${c.port}`)
  s.stop = async () => { for (const f of ['server/server.pid', 'helper/helper.pid']) try { process.kill(Number(readFileSync(join(data, f), 'utf8'))) } catch {}; await run(join(dir, 'pgsql/bin/pg_ctl.exe'), ['stop', '-D', join(data, 'server', c.pgData), '-m', 'fast', '-w']).catch(() => {}) }
  await until(() => s.api('/api/health'), 'ร้าน'); await s.open(); await s.sell(12)
  await s.api('/api/staff', { id: 1, pin: '246810' })
  const r = await s.api('/api/backup', {}), folder = c.backupDir
  s.path = r.file.includes(':') ? r.file : join(folder, r.file); s.key = readFileSync(join(root, 'key.txt'), 'utf8').match(/AGE-SECRET-KEY-\w+/)[0]
  return s
}
const a = new Vps('pharmaflow-spike-a', 19, 18443), b = new Vps('pharmaflow-spike-b', 18, 18444), c = new Vps('pharmaflow-spike-c', 19, 18445)
let win
try {
  const t = Date.now()
  ;[win] = await Promise.all([windowsShop(), a.up(), b.up(), c.up()])
  ok('เปิดสามชุดและร้านบน Windows', `${((Date.now() - t) / 1000).toFixed(0)} วินาที`)
  await a.open(); await a.sell(10) // b and c stay empty: only an empty server takes a backup
  // killed without warning, database included
  const ids = (await a.compose('ps', '-q')).trim().split(/\s+/)
  for (const s of ['db', 'app']) await a.compose('kill', '-s', 'KILL', s)
  await a.compose('up', '-d', '--wait'); await until(async () => (await a.bills()) === 10, 'บิลหลังถูกฆ่า')
  await a.sell(3); ok('ฆ่าฐานข้อมูลและโปรแกรมทันที แล้วเปิดใหม่ บิลครบ', `${await a.bills()} บิล`)
  const fa = await a.file(); check(fa.bills === 13, JSON.stringify(fa)); ok('สำรอง', `${fa.ms} ms`)
  const mem = await run('docker', ['stats', '--no-stream', '--format', '{{.Name}} {{.MemUsage}}', ...ids]); console.log(mem.trim().replace(/^/gm, '  '))
  // A file from a newer PostgreSQL. PostgreSQL does not promise that this works, so both answers are fine,
  // as long as nothing is lost: either every table is equal (the program compares them) or the server is still empty and usable.
  const e = await restore(b, fa.path, a.k.key).then((x) => x.bills, (x) => x.message)
  await until(async () => (await b.bills()) === (e === 13 ? 13 : 0), 'ชุด B ต้องครบหรือยังว่าง'); if (e !== 13) await b.open(); else await b.enroll()
  await b.sell(7); check((await b.bills()) === (e === 13 ? 20 : 7), 'ชุด B ขายต่อ')
  ok('ไฟล์จาก PostgreSQL 19 ลง 18', e === 13 ? 'กู้ได้ครบ 13 บิล และขายต่อได้' : 'ถูกปฏิเสธ ชุดเดิมยังใช้ได้: ' + e.slice(0, 200))
  const r = await restore(c, win.path, win.key); check(r.bills === 12, JSON.stringify(r)); await c.enroll(); await c.sell(2)
  check((await c.bills()) === 14, 'หลังย้ายร้านขึ้น VPS'); ok('ย้ายร้านจาก Windows (PostgreSQL 18) ขึ้น VPS (19)', '12 บิล ขายต่อเป็น 14')
  const again = await restore(c, win.path, win.key).then(() => 'กู้ได้', (x) => x.message); check(again.includes('มีบิลอยู่แล้ว'), again); ok('กู้ทับร้านที่มีบิลแล้วถูกปฏิเสธ')
  console.log(`ครบใน ${((Date.now() - t00) / 1000).toFixed(0)} วินาที`)
} catch (e) { console.error('ไม่ผ่าน:', e.message, '\n', root); if (a.env) console.error((await a.compose('logs', '--tail', '15').catch((x) => x.message)).slice(-2500)); process.exitCode = 1 } finally {
  await Promise.all([a.env && a.down(), b.env && b.down(), c.env && c.down(), win?.stop()])
}
