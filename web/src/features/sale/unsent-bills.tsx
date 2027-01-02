import { useEffect, useState } from 'react'
import { sendBillsOnce, watchQueue } from '@/local/bill-send'
import { lostCustomers, newCustomerStore } from '@/local/new-customer'
import { lostLabels } from '@/local/sale-store'
import { shiftStore } from '@/local/shift-store'
import { openStore } from '@/local/store'
import { Button } from '@/ui/button'
import { Notice } from '@/ui/notice'
import { ifSame, inBrowser, lostCustomersNote, lostNote } from './till-words'

/** Those of the shifts stay here, and are not told any more. */
function seeLeft() {
  const opened = openStore()
  void shiftStore(opened).seeLeft().finally(() => opened.db.close())
}

const readLost = (what: string) => { try { return Number(localStorage.getItem(what)) || 0 } catch { return 0 } }
const seeLost = (what: string) => { try { localStorage.removeItem(what) } catch { /* It was never kept then. */ } }
/** Of how many bills labels went before the server had them, and what says that somebody knows. */
export const useLostLabels = () => useLost(lostLabels)
/** The same of the customers that were added here. */
export const useLostCustomers = () => useLost(lostCustomers)
function useLost(what: string): [number, () => void] {
  const [lost, setLost] = useState(() => readLost(what))
  useEffect(() => {
    const opened = openStore()
    const look = () => setLost(readLost(what))
    const stop = opened.watch(['printed', 'newCustomers'], look)
    for (const its of ['storage', what]) addEventListener(its, look)
    return () => { stop(); for (const its of ['storage', what]) removeEventListener(its, look); opened.db.close() }
  }, [what])
  return [lost, () => { seeLost(what); setLost(0) }]
}

/** For the sign-in screen, which is also what a device shows once it was revoked. */
export function UnsentBills() {
  const [[count, left], setCounts] = useState([0, 0])
  const [events, setEvents] = useState<{ all: number; left: number; returns?: number }>({ all: 0, left: 0 })
  const [lost, see] = useLostLabels()
  const [gone, seeGone] = useLostCustomers()
  const [{ title, text }, people] = [lostNote(lost), lostCustomersNote(gone)]
  useEffect(() => {
    const opened = openStore()
    const stop = watchQueue(opened, (its) => setCounts([its.unsent, its.left.unsent]))
    const shifts = shiftStore(opened)
    let isGone = false
    const stopShifts = shifts.watchEvents(() => void shifts.unsent().then((n) => { if (!isGone && !('is' in n)) setEvents(n) }))
    return () => { isGone = true; stop(); stopShifts(); opened.db.close() }
  }, [])
  return <>{count > 0 && <Notice kind="warn" title={`มีบิล ${count.toLocaleString('en-US')} ใบที่ยังไม่ถึงเซิร์ฟเวอร์`}>บิลยังอยู่ในเบราว์เซอร์นี้ {inBrowser}{left > 0 && ` · ${left.toLocaleString('en-US')} ใบเป็นของระบบที่ติดตั้งไว้เดิม เซิร์ฟเวอร์นี้ไม่รับบิลเหล่านี้`}{count > left && ` · ${ifSame}`}</Notice>}
    {lost > 0 && <Notice kind="warn" title={title} actions={<Button variant="outline" onClick={see}>รับทราบ</Button>}>{text}</Notice>}
    {gone > 0 && <Notice kind="warn" title={people.title} actions={<Button variant="outline" onClick={seeGone}>รับทราบ</Button>}>{people.text}</Notice>}
    {events.all > 0 && <Notice kind="warn" actions={events.left > 0 && <Button variant="outline" onClick={seeLeft}>รับทราบ</Button>} title={`มีรายการของรอบขาย ${events.all.toLocaleString('en-US')} รายการที่ยังไม่ถึงเซิร์ฟเวอร์`}>{!!events.returns && <p className="font-semibold">ในนี้เป็นใบคืนสินค้า {events.returns.toLocaleString('en-US')} ใบที่ยังไม่รู้ผล ห้ามจ่ายเงินคืนจนกว่าจะรู้ผล</p>}เช่น เปิดรอบ นับเงิน หรือเงินเข้า–ออก ยังอยู่ในเบราว์เซอร์นี้ {inBrowser}{events.left > 0 && ` · ${events.left.toLocaleString('en-US')} รายการเป็นของระบบที่ติดตั้งไว้เดิม เซิร์ฟเวอร์นี้ไม่รับ กดรับทราบแล้วไม่เตือนอีก และยังเก็บไว้`}</Notice>}</>
}

/** For the box to leave the shop account with: tries to send the bills once, and says what is left of them. */
export function LeavingBills() {
  const [its, setIts] = useState<{ unsent: number; withReasons: number; withPrescriptions: number } | null>()
  const [isTrying, setTrying] = useState(true)
  useEffect(() => {
    const [opened, gone] = [openStore(), new AbortController()]
    const stop = watchQueue(opened, setIts, () => setIts(null))
    void sendBillsOnce(gone.signal).catch(() => { /* They wait as before. */ }).then(() => { if (!gone.signal.aborted) setTrying(false) })
    return () => { gone.abort(); stop(); opened.db.close() }
  }, [])
  if (its === null) return <Notice kind="unknown" title="ไม่ทราบว่ามีบิลที่ยังไม่ถึงเซิร์ฟเวอร์หรือไม่">อ่านข้อมูลในเบราว์เซอร์นี้ไม่ได้</Notice>
  if (!its?.unsent) return null
  return (
    <Notice kind="warn" title={`มีบิล ${its.unsent.toLocaleString('en-US')} ใบที่ยังไม่ถึงเซิร์ฟเวอร์`}>
      {isTrying && <p>กำลังลองส่งอีกครั้ง…</p>}
      <p>ออกจากบัญชีแล้วบิลยังอยู่ในเบราว์เซอร์นี้ {inBrowser}</p>
      {its.withReasons > 0 && <p className="font-semibold">เหตุผลของเภสัชกรในบิล {its.withReasons.toLocaleString('en-US')} ใบจะหายไป ถ้าไม่ต้องการให้หาย กด “ไม่ทำ” แล้วรอจนบิลส่งถึง</p>}
      {its.withPrescriptions > 0 && <p className="font-semibold">ใบสั่งยาในบิล {its.withPrescriptions.toLocaleString('en-US')} ใบจะหายไป ถ้าไม่ต้องการให้หาย กด “ไม่ทำ” แล้วรอจนบิลส่งถึง</p>}
    </Notice>
  )
}
/** In the same box: unlike the bills, these go with the shop account. Never who. */
export function LeavingCustomers() {
  const [n, setN] = useState<number | null>(0)
  useEffect(() => {
    const opened = openStore()
    const store = newCustomerStore(opened)
    const stop = store.watchEvents(() => void store.unsent().then(setN))
    return () => { stop(); opened.db.close() }
  }, [])
  if (n === null) return <Notice kind="unknown" title="ไม่ทราบว่ามีลูกค้าที่เพิ่มที่เครื่องนี้และยังไม่ถึงเซิร์ฟเวอร์กี่ราย">อ่านข้อมูลในเบราว์เซอร์นี้ไม่ได้ ถ้ามี ชื่อจะหายไปเมื่อออกจากบัญชี</Notice>
  return n > 0 && <Notice kind="warn" title={`ลูกค้าที่เพิ่มที่เครื่องนี้ ${n.toLocaleString('en-US')} รายยังไม่ถึงเซิร์ฟเวอร์`}><p className="font-semibold">ถ้าออกจากบัญชีก่อนส่งถึง ชื่อจะหายไป ถ้าไม่ต้องการให้หาย กด “ไม่ทำ” แล้วรอให้ส่งถึง หรือดูในหน้างานค้าง</p></Notice>
}
