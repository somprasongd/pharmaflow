import { useEffect, useState } from 'react'
import { watchQueue } from '@/local/bill-send'
import { shiftStore } from '@/local/shift-store'
import { openStore } from '@/local/store'
import { Notice } from '@/ui/notice'
import { ifSame, inBrowser } from './till-words'

/** For the sign-in screen, which is also what a device shows once it was revoked. */
export function UnsentBills() {
  const [[count, left], setCounts] = useState([0, 0])
  const [events, setEvents] = useState(0)
  useEffect(() => {
    const opened = openStore()
    const stop = watchQueue(opened, (its) => setCounts([its.unsent, its.left.unsent]))
    const shifts = shiftStore(opened)
    const stopShifts = shifts.watchEvents(() => void shifts.unsent().then((n) => { if (typeof n === 'number') setEvents(n) }))
    return () => { stop(); stopShifts(); opened.db.close() }
  }, [])
  return <>{count > 0 && <Notice kind="warn" title={`มีบิล ${count.toLocaleString('en-US')} ใบที่ยังไม่ถึงเซิร์ฟเวอร์`}>บิลยังอยู่ในเบราว์เซอร์นี้ {inBrowser}{left > 0 && ` · ${left.toLocaleString('en-US')} ใบเป็นของระบบที่ติดตั้งไว้เดิม เซิร์ฟเวอร์นี้ไม่รับบิลเหล่านี้`}{count > left && ` · ${ifSame}`}</Notice>}
    {events > 0 && <Notice kind="warn" title={`มีรายการของรอบขาย ${events.toLocaleString('en-US')} รายการที่ยังไม่ถึงเซิร์ฟเวอร์`}>เช่น เปิดรอบ นับเงิน หรือเงินเข้า–ออก ยังอยู่ในเบราว์เซอร์นี้ {inBrowser}</Notice>}</>
}
