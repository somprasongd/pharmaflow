// node test/modes.mjs   memory of both engines at rest and under load, and the VPS mode (database given by URL)
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
const root = mkdtempSync(join(process.env.PF_OUT ?? tmpdir(), 'pf-modes-'))
const setup = new URL('../dist/PharmaFlowSetup.exe', import.meta.url).pathname.slice(1)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const post = (u, b) => fetch(u, { method: 'POST', headers: { 'content-type': 'application/json', origin: u.includes(':19990') ? 'https://shop.test' : new URL(u).origin }, body: JSON.stringify(b) }).then(async (r) => { if (!r.ok) throw new Error(u + ' ' + r.status + ' ' + (await r.text())); return r.json() })
const ps = (c) => execFileSync('powershell', ['-NoProfile', '-Command', c]).toString().trim()
const mem = (dir) => ps(`$p=Get-CimInstance Win32_Process -Filter "Name='pharmaflow.exe' or Name='postgres.exe'" | ? { $_.ExecutablePath -like '${dir}*' }; $s=Get-Process -Id $p.ProcessId; $h=($p | ? { $_.CommandLine -like '* helper *' }).ProcessId; 'server+db {0:N0} MB in {1} processes, helper {2:N0} MB' -f (($s | ? { $_.Id -ne $h } | measure PrivateMemorySize64 -Sum).Sum/1MB), ($s.Count-1), (($s | ? { $_.Id -eq $h }).PrivateMemorySize64/1MB)`)
async function load(url) { // 8 counters x 50 bills
  await post(url + '/api/claim', {})
  await Promise.all(Array.from({ length: 8 }, async () => {
    const d = await post(url + '/api/enroll', {})
    for (let i = 0; i < 50; i++) await post(url + '/api/sync', { deviceId: d.deviceId, bills: [{ id: randomUUID(), billNo: `${d.code}-${i}`, total: 200, pay: 'cash', soldAt: new Date().toISOString(), lines: [{ productId: 1, lotId: 1, qty: 1, price: 200 }] }] })
  }))
  const h = await fetch(url + '/api/health').then((r) => r.json())
  if (h.totals.bills !== 400) throw new Error('bills ' + JSON.stringify(h.totals))
  return h
}
async function one(engine, port) {
  const dir = join(root, engine), prog = join(dir, 'prog'), data = join(dir, 'data')
  const extra = []
  try {
    execFileSync(setup, ['--no-service', '--silent', '--engine', engine, '--dir', prog, '--data', data, '--key-out', join(root, engine + '.txt'), '--port', String(port)], { stdio: 'ignore' })
    const c = JSON.parse(readFileSync(join(data, 'server', 'config.json')))
    await sleep(3000)
    console.log(engine, 'rest:', mem(prog))
    await load(`http://127.0.0.1:${c.port}`)
    console.log(engine, 'after 400 bills from 8 counters:', mem(prog))
    if (engine === 'postgres') {
      const vps = spawn(join(prog, 'pharmaflow.exe'), ['serve', '--data', join(dir, 'vps')], { stdio: 'ignore', env: { ...process.env, PF_LISTEN: '127.0.0.1:19990', PF_PUBLIC_ORIGIN: 'https://shop.test', PF_BACKUP_DIR: join(dir, 'vps-backup'), PF_BACKUP_RECIPIENT: c.backupRecipient,
        PF_DATABASE_URL: `postgres://postgres:${c.pgSuperPassword}@127.0.0.1:${c.pgPort}/postgres?sslmode=disable` } })
      extra.push(vps)
      for (let i = 0; i < 100; i++) { try { await fetch('http://127.0.0.1:19990/api/health'); break } catch { await sleep(100) } }
      const h = await load('http://127.0.0.1:19990')
      const b = await post('http://127.0.0.1:19990/api/backup', {})
      const origin = async (o) => (await fetch('http://127.0.0.1:19990/api/backup', { method: 'POST', headers: { origin: o } })).status
      const good = await origin('https://shop.test'), evil = await origin('https://evil.test')
      if (!h.external || !b.bytes || good !== 200 || evil !== 403) throw new Error(JSON.stringify({ h, b, good, evil }))
      console.log('VPS mode: 400 bills, backup', b.bytes, 'bytes, other site refused')
    }
  } finally {
    extra.forEach((p) => p.kill())
    try { process.kill(Number(readFileSync(join(data, 'server', 'server.pid')))) } catch {}
    try { process.kill(Number(readFileSync(join(data, 'helper', 'helper.pid')))) } catch {}
    if (engine === 'postgres') try { execFileSync(join(prog, 'pgsql', 'bin', 'pg_ctl.exe'), ['stop', '-D', join(data, 'server', JSON.parse(readFileSync(join(data, 'server', 'config.json'), 'utf8')).pgData), '-m', 'fast', '-w'], { stdio: 'ignore' }) } catch {}
  }
}
const r = await Promise.allSettled([one('sqlite', 18780), one('postgres', 18880)])
for (const x of r) if (x.status === 'rejected') { console.error('FAIL', x.reason.message); process.exitCode = 1 }
await sleep(500)
rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
