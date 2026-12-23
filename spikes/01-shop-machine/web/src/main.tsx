import '@fontsource/sarabun/thai-400.css'
import '@fontsource/sarabun/thai-700.css'
import '@fontsource/sarabun/latin-400.css'
import '@fontsource/sarabun/latin-700.css'
import './styles.css'
import { liveQuery } from 'dexie'
import { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { checkPin, seal } from './approve'
import { db, getKV, sell, type Bill, type Device, type Lot, type Product, type Staff } from './db'
import { loadDrugs, search, updateDrugs, type Drug } from './drugs'
import { serverVersion, setBusy as holdUpdate } from './update'
import { VERSION } from './version'
import { helper, printLabel, type HelperStatus } from './helper'
import { drawLabel } from './label'
import { backup, claim, joinCode, takePairing, restore, switchEngine, syncOnce, type Health } from './sync'

const baht = (s: number) => (s / 100).toLocaleString('th-TH', { minimumFractionDigits: 2 })
const thaiDate = (d: Date) => d.toLocaleDateString('th-TH', { day: '2-digit', month: '2-digit', year: 'numeric' })

function useLive<T>(q: () => Promise<T>, init: T): T {
  const [v, set] = useState(init)
  useEffect(() => { const s = liveQuery(q).subscribe({ next: set }); return () => s.unsubscribe() }, [])
  return v
}

function App() {
  const products = useLive(() => db.products.toArray(), [] as Product[])
  const lots = useLive(() => db.lots.toArray(), [] as Lot[])
  const waiting = useLive(() => db.bills.where('status').equals('pending').count(), 0)
  const failed = useLive(() => db.bills.where('status').equals('failed').toArray(), [] as Bill[])
  const device = useLive(() => getKV<Device>('device'), undefined)
  const [health, setHealth] = useState<Health>()
  const [offline, setOffline] = useState<string>()
  // The cart is kept over a reload, because a new version of the page can arrive at any time.
  const [cart, setCart] = useState(() => new Map<number, number>(JSON.parse(sessionStorage.getItem('cart') ?? '[]')))
  useEffect(() => sessionStorage.setItem('cart', JSON.stringify([...cart])), [cart])
  const staff = useLive(async () => (await getKV<Staff[]>('staff')) ?? [], [] as Staff[])
  const [storage, setStorage] = useState('')
  const [last, setLast] = useState<Bill>()
  const [msg, setMsg] = useState('')
  const [hs, setHs] = useState<HelperStatus | string>('กำลังต่อ')
  const [busy, setBusy] = useState(false)
  const preview = useRef<HTMLDivElement>(null)
  const kick = useRef(() => {})

  useEffect(() => {
    let stop = false, t = 0, running = false
    const loop = async () => {
      if (running) return
      running = true
      clearTimeout(t)
      try { const h = await syncOnce(); setHealth(h); setOffline(undefined); serverVersion(h.version) } catch (e) { setOffline((e as Error).message) }
      running = false
      if (!stop) t = window.setTimeout(loop, 2000)
    }
    kick.current = loop
    loop()
    const look = async () => {
      const kept = await navigator.storage.persist?.(), e = await navigator.storage.estimate()
      const left = Math.round(((e.quota ?? 0) - (e.usage ?? 0)) / 2 ** 20)
      setStorage(left < 200 ? `พื้นที่เก็บบิลเหลือ ${left} MB ล้างพื้นที่ดิสก์ก่อนขายต่อ` : kept ? '' : 'เบราว์เซอร์ยังไม่รับรองว่าจะเก็บข้อมูลไว้')
    }
    look()
    const s = setInterval(look, 60_000)
    return () => { stop = true; clearTimeout(t); clearInterval(s) }
  }, [])
  const checkHelper = useCallback(() => helper<HelperStatus>('status').then(setHs, (e) => setHs(e.message)), [])
  useEffect(() => { if (device) checkHelper() }, [device, checkHelper])

  const run = async (f: () => Promise<string | void>) => {
    setBusy(true); holdUpdate(true)
    try { setMsg((await f()) || '') } catch (e) {
      const x = e as Error & { inner?: Error }
      const full = [x.name, x.inner?.name].some((n) => n?.includes('Quota'))
      setMsg('ไม่สำเร็จ: ' + (full ? 'พื้นที่ดิสก์เต็ม บิลนี้ยังไม่ถูกบันทึก อย่าเพิ่งรับเงิน ล้างพื้นที่ดิสก์แล้วกดอีกครั้ง' : x.message))
    }
    setBusy(false); holdUpdate(false)
  }
  const rx = [...cart.keys()].some((id) => products.find((p) => p.id === id)?.needsRx)
  const pinForm = useRef<HTMLFormElement>(null)
  const pay = (how: Bill['pay']) => run(async () => {
    let approve: Parameters<typeof sell>[2]
    if (rx) {
      const f = new FormData(pinForm.current!), who = staff.find((s) => s.id === Number(f.get('staff'))), pin = String(f.get('pin'))
      pinForm.current!.reset()
      if (!who) throw new Error('เลือกเภสัชกรก่อน')
      await checkPin(who, pin)
      const key = (await getKV<string>('approvalKey'))!
      approve = (b) => seal(b, who, pin, key)
    }
    const b = await sell(cart, how, approve) // the sale is finished here, before any network or printer
    setCart(new Map())
    setLast(b)
    kick.current()
    const problems: string[] = []
    if (how === 'cash') await helper('drawer').catch((e) => problems.push('ลิ้นชัก: ' + e.message))
    return `ขายแล้ว ${b.billNo} ฿${baht(b.total)}` + (problems.length ? ' · ' + problems.join(' · ') : '')
  })
  const label = async (id: number, qty: number) => {
    const c = await drawLabel({
      shop: 'ร้านยาตัวอย่าง', address: '99/9 ถ.ทดสอบ ต.ในเมือง อ.เมือง', phone: '0-0000-0000', date: thaiDate(new Date()),
      patient: 'ผู้ป่วย ทดสอบ', product: products.find((p) => p.id === id)!, qty, pharmacist: 'ภก. ตัวอย่าง ทดสอบ',
    })
    preview.current!.replaceChildren(c)
    return c
  }
  const total = [...cart].reduce((s, [id, n]) => s + (products.find((p) => p.id === id)?.price ?? 0) * n, 0)
  const helperOk = typeof hs !== 'string'

  return (
    <main>
      <header>
        <h1>PharmaFlow ต้นแบบ</h1>
        <span data-testid="net" className={offline ? 'bad' : 'ok'}>{offline ? 'ออฟไลน์ ขายต่อได้' : 'ออนไลน์'}</span>
        <span data-testid="waiting">รอส่ง {waiting} บิล</span>
        <span data-testid="device">เครื่อง {device?.code ?? '-'}</span>
        <span data-testid="version">รุ่น {VERSION}</span>
        <span data-testid="engine">ฐาน {health?.engine ?? '-'}</span>
        <span data-testid="helper" className={helperOk ? 'ok' : 'bad'}>{helperOk ? 'พร้อมพิมพ์' : hs}</span>
      </header>
      {failed.length > 0 && <p className="bad" data-testid="failed">บิลส่งไม่ผ่าน {failed.length} ใบ: {failed[0].billNo} {failed[0].error}</p>}
      {storage && <p className="bad" data-testid="storage">{storage}</p>}
      {health?.upgradeError && <p className="bad">{health.upgradeError}</p>}
      <p data-testid="msg" role="status">{msg}</p>
      <div className="cols">
        <section>
          <h2>สินค้า (ข้อมูลสมมติ)</h2>
          {products.map((p) => (
            <button key={p.id} data-testid={`p${p.id}`} onClick={() => setCart((c) => new Map(c).set(p.id, (c.get(p.id) ?? 0) + 1))}>
              <b>{p.name}</b> {p.strength}<br />
              <small>฿{baht(p.price)} · เหลือ <span data-testid={`q${p.id}`}>{lots.filter((l) => l.productId === p.id).reduce((s, l) => s + l.qty, 0)}</span></small>
            </button>
          ))}
        </section>
        <DrugSearch health={health} />
        <section>
          <h2>ตะกร้า</h2>
          {[...cart].map(([id, n]) => <div key={id} className="row"><span>{products.find((p) => p.id === id)?.name} × {n}</span></div>)}
          <p className="total">฿{baht(total)}</p>
          {rx && (
            <form ref={pinForm} onSubmit={(e) => e.preventDefault()}>
              <label>เภสัชกร <select name="staff" data-testid="staff">{staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
              <label>PIN <input name="pin" data-testid="pin" type="password" inputMode="numeric" autoComplete="off" maxLength={6} /></label>
            </form>
          )}
          <button className="go" data-testid="cash" disabled={!cart.size || busy} onClick={() => pay('cash')}>เงินสด</button>
          <button className="go" data-testid="transfer" disabled={!cart.size || busy} onClick={() => pay('transfer')}>โอน</button>
          <button disabled={!cart.size} onClick={() => setCart(new Map())}>ล้าง</button>
          {last && <>
            <h2>ฉลากของ {last.billNo}</h2>
            {[...new Map(last.lines.map((l) => [l.productId, last.lines.filter((x) => x.productId === l.productId).reduce((s, x) => s + x.qty, 0)]))].map(([id, n]) => (
              <div key={id} className="row">
                <button data-testid={`print${id}`} disabled={busy} onClick={() => run(async () => { await printLabel(await label(id, n)); return 'พิมพ์ฉลากแล้ว' })}>พิมพ์ฉลาก {products.find((p) => p.id === id)?.name}</button>
              </div>
            ))}
          </>}
          <div ref={preview} className="preview" data-testid="preview" />
        </section>
        <section>
          <h2>เครื่องพิมพ์</h2>
          <button onClick={checkHelper}>ตรวจอีกครั้ง</button>
          {helperOk && <Printers s={hs} save={(a) => run(async () => { await helper('setup', a); checkHelper(); return 'บันทึกแล้ว' })} />}
          <button data-testid="drawer" onClick={() => run(async () => { await helper('drawer'); return 'ส่งคำสั่งเปิดลิ้นชักแล้ว' })}>ทดสอบลิ้นชัก</button>
          {health && !health.remote && <>
          {(health.lan || health.lanError) && <>
            <h2>เครื่องขายอื่นในร้าน</h2>
            {health.lanError && <p className="bad">เปิดให้เครื่องอื่นต่อไม่ได้: {health.lanError}</p>}
            <button data-testid="join" onClick={() => run(async () => { const j = await joinCode(); return `ที่เครื่องใหม่ เปิดตัวติดตั้ง ใส่เซิร์ฟเวอร์ ${j.server} รหัส ${j.code} (ใช้ได้ 15 นาที)` })}>เพิ่มเครื่องขาย</button>
          </>}
          <h2>ข้อมูล</h2>
          <p><small>สำรองล่าสุด: {health?.lastBackup || 'ยังไม่มี'}</small></p>
          {health?.backupError && <p className="bad">สำรองไม่สำเร็จ: {health.backupError}</p>}
          <button data-testid="backup" disabled={busy} onClick={() => run(async () => { const r = await backup(); return `สำรอง ${r.bills} บิล ${(r.bytes / 1024).toFixed(0)} KB ใน ${r.ms} ms` })}>สำรองเดี๋ยวนี้</button>
          {health && !health.external && (
            <button data-testid="switch" disabled={busy} onClick={() => {
              const to = health.engine === 'sqlite' ? 'postgres' : 'sqlite'
              if (confirm(`ย้ายฐานข้อมูลเป็น ${to}? ควรสำรองก่อน ระหว่างย้ายยังขายได้`)) run(async () => { const r = await switchEngine(to); return `ย้ายเป็น ${r.engine} แล้ว ใช้เวลา ${r.ms} ms` })
            }}>ย้ายเป็น {health.engine === 'sqlite' ? 'PostgreSQL' : 'SQLite'}</button>
          )}
          {health && !health.claimed && (
            <form data-testid="restore" onSubmit={(e) => {
              e.preventDefault()
              const f = new FormData(e.currentTarget)
              run(async () => { const r = await restore(f.get('file') as File, f.get('key') as string); kick.current(); return `กู้คืนแล้ว ${r.bills} บิล` })
            }}>
              <h2>เซิร์ฟเวอร์นี้ยังไม่ได้ตั้งร้าน</h2>
              <button type="button" data-testid="claim" onClick={() => run(async () => { await claim(); kick.current(); return 'เริ่มร้านใหม่แล้ว' })}>เริ่มร้านใหม่</button>
              <h2>หรือกู้คืนจากไฟล์สำรอง</h2>
              <input type="file" name="file" accept=".pfbak" required />
              <input name="key" placeholder="กุญแจกู้คืน" autoComplete="off" required />
              <button disabled={busy}>กู้คืน</button>
            </form>
          )}
          </>}
        </section>
      </div>
    </main>
  )
}

function DrugSearch({ health }: { health?: Health }) {
  const [q, setQ] = useState(''), [hits, setHits] = useState<Drug[]>([]), [info, setInfo] = useState('')
  const t0 = useRef(0), loaded = useRef<Promise<unknown>>(undefined)
  useEffect(() => {
    loaded.current = loadDrugs().then((r) => { if (r.n) setInfo(`${r.n} รายการ เปิดใน ${r.ms} ms`); }).catch(() => {})
  }, [])
  // health is new after every sync, so a failed download is tried again.
  useEffect(() => { if (health) loaded.current?.then(() => updateDrugs(health.drugs)).then((n) => setInfo((i) => (i.startsWith(n + ' ') ? i : `${n} รายการ`))).catch(() => {}) }, [health])
  // Time from the key press until the new list is on the screen.
  useEffect(() => { if (q) requestAnimationFrame(() => ((window as any).pfSearch ??= []).push(performance.now() - t0.current)) }, [hits])
  return (
    <section>
      <h2>ค้นรายการยา (ข้อมูลสมมติ)</h2>
      <input data-testid="search" value={q} placeholder="ชื่อ รหัส หรือชื่อสามัญ" onChange={(e) => { t0.current = performance.now(); setQ(e.target.value); setHits(search(e.target.value)) }} />
      <small data-testid="drugs">{info}</small>
      <ul data-testid="hits">{hits.map((d) => <li key={d[0]}>{d[1]} {d[3]} <small>{d[2]}</small></li>)}</ul>
    </section>
  )
}

function Printers({ s, save }: { s: HelperStatus; save: (a: object) => void }) {
  return (
    <form data-testid="printers" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); save({ printer: f.get('printer'), drawer: f.get('drawer'), pin: Number(f.get('pin')), offsite: f.get('offsite') }) }}>
      <label>ฉลาก <select name="printer" defaultValue={s.labelPrinter}><option value="">เลือก</option>{s.printers.map((p) => <option key={p}>{p}</option>)}</select></label>
      <label>ลิ้นชักต่อกับ <input name="drawer" list="dr" defaultValue={s.drawer} placeholder="win:ชื่อเครื่องพิมพ์ หรือ tcp:192.168.1.50:9100" /></label>
      <datalist id="dr">{s.printers.map((p) => <option key={p} value={'win:' + p} />)}</datalist>
      <label>ขา <select name="pin" defaultValue={s.pin}><option value="0">2</option><option value="1">5</option></select></label>
      <label>โฟลเดอร์ Google Drive <input name="offsite" defaultValue={s.offsite} placeholder="G:\ไดรฟ์ของฉัน\PharmaFlow" /></label>
      <small className={s.offsiteError ? 'bad' : ''} data-testid="offsite">{s.offsiteError || (s.offsiteLast ? 'คัดลอกออกแล้ว: ' + s.offsiteLast : '')}</small>
      <button>บันทึก</button>
    </form>
  )
}

await takePairing()
createRoot(document.getElementById('root')!).render(<App />)
