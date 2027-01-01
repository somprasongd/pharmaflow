import { useEffect, useState } from 'react'
import { watchQueue } from '@/local/bill-send'
import { lostLabels } from '@/local/sale-store'
import { shiftStore } from '@/local/shift-store'
import { openStore } from '@/local/store'
import { Button } from '@/ui/button'
import { Notice } from '@/ui/notice'
import { ifSame, inBrowser } from './till-words'

/** Those of the shifts stay here, and are not told any more. */
function seeLeft() {
  const opened = openStore()
  void shiftStore(opened).seeLeft().finally(() => opened.db.close())
}

const readLost = () => { try { return Number(localStorage.getItem(lostLabels)) || 0 } catch { return 0 } }

/** For the sign-in screen, which is also what a device shows once it was revoked. */
export function UnsentBills() {
  const [[count, left], setCounts] = useState([0, 0])
  const [events, setEvents] = useState<{ all: number; left: number; returns?: number }>({ all: 0, left: 0 })
  const [lost, setLost] = useState(readLost)
  useEffect(() => {
    const opened = openStore()
    const stop = watchQueue(opened, (its) => setCounts([its.unsent, its.left.unsent]))
    const shifts = shiftStore(opened)
    const stopLabels = opened.watch(['printed'], () => setLost(readLost()))
    let isGone = false
    const stopShifts = shifts.watchEvents(() => void shifts.unsent().then((n) => { if (!isGone && !('is' in n)) setEvents(n) }))
    return () => { isGone = true; stop(); stopLabels(); stopShifts(); opened.db.close() }
  }, [])
  return <>{count > 0 && <Notice kind="warn" title={`มีบิล ${count.toLocaleString('en-US')} ใบที่ยังไม่ถึงเซิร์ฟเวอร์`}>บิลยังอยู่ในเบราว์เซอร์นี้ {inBrowser}{left > 0 && ` · ${left.toLocaleString('en-US')} ใบเป็นของระบบที่ติดตั้งไว้เดิม เซิร์ฟเวอร์นี้ไม่รับบิลเหล่านี้`}{count > left && ` · ${ifSame}`}</Notice>}
    {lost > 0 && <Notice kind="warn" title={`ฉลากที่พิมพ์แล้วของบิล ${lost.toLocaleString('en-US')} ใบไม่ได้ไปอยู่กับบิลในระบบ`} actions={<Button variant="outline" onClick={() => { localStorage.removeItem(lostLabels); setLost(0) }}>รับทราบ</Button>}>เบราว์เซอร์นี้ลบข้อมูลของร้านแล้ว ก่อนเซิร์ฟเวอร์ได้รับฉลากเหล่านี้ บิลไม่ถูกลบ แจ้งเจ้าของร้าน</Notice>}
    {events.all > 0 && <Notice kind="warn" actions={events.left > 0 && <Button variant="outline" onClick={seeLeft}>รับทราบ</Button>} title={`มีรายการของรอบขาย ${events.all.toLocaleString('en-US')} รายการที่ยังไม่ถึงเซิร์ฟเวอร์`}>{!!events.returns && <p className="font-semibold">ในนี้เป็นใบคืนสินค้า {events.returns.toLocaleString('en-US')} ใบที่ยังไม่รู้ผล ห้ามจ่ายเงินคืนจนกว่าจะรู้ผล</p>}เช่น เปิดรอบ นับเงิน หรือเงินเข้า–ออก ยังอยู่ในเบราว์เซอร์นี้ {inBrowser}{events.left > 0 && ` · ${events.left.toLocaleString('en-US')} รายการเป็นของระบบที่ติดตั้งไว้เดิม เซิร์ฟเวอร์นี้ไม่รับ กดรับทราบแล้วไม่เตือนอีก และยังเก็บไว้`}</Notice>}</>
}
