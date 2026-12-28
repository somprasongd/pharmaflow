import { X } from 'lucide-react'
import { useEffect, useEffectEvent, useReducer, useRef, useState } from 'react'
import { watchQueue } from '@/local/bill-send'
import { billStore, type Queue } from '@/local/bill-store'
import { saleClock, thaiDay } from '@/local/clock'
import { keepSaleData, type Held } from '@/local/sale-pull'
import { saleStore } from '@/local/sale-store'
import { keepSeries, type Numbers } from '@/local/series-pull'
import { seriesStore } from '@/local/series-store'
import { openStore } from '@/local/store'
import { Button, IconButton } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { formatDate } from '@/ui/dates'
import { useScanGuard } from '@/ui/dialog'
import { Notice } from '@/ui/notice'
import { SalePage, type SalePageProps } from './sale-page'
import { notesOf, queueNotes, timeOf, whyNothing, type Told } from './till-words'
import type { SaleInput } from './use-sale'

/** Nothing on this device knows them yet (issue 56), so it says so, and the gates stop the bill. */
const shop: SaleInput['shop'] = { isShiftOpen: null, staff: [], onDuty: null, posts: null }
const nothing: Held = { set: null, store: null, pull: null, isLasting: null }

/** Long enough for the server of the shop to send all of it. Whoever is asked for the day every time says yes without looking. */
const wait = 5_000

/** The data to sell with, and the numbers for bills, as long as this is shown. isHeard: the server said the time since. isLate: it had the time to. */
function useSaleData(shopId: number, deviceCode: string, onNumbers?: (numbers: Numbers) => void) {
  const [clock] = useState(() => saleClock())
  const [held, setHeld] = useState(nothing)
  const [queue, setQueue] = useState<Queue>()
  const [isHeard, setHeard] = useState(false)
  const [isLate, setLate] = useState(false)
  // How long it has been, and the clock, change while nothing else does.
  const [, look] = useReducer((n: number) => n + 1, 0)
  const tellNumbers = useEffectEvent((numbers: Numbers) => onNumbers?.(numbers))
  useEffect(() => {
    const opened = openStore()
    const hear = (time: number) => { if (clock.hear(time)) setHeard(true) }
    const stop = keepSaleData({ store: saleStore(opened), shopId, tell: setHeld, hear })
    const stopSeries = keepSeries({ store: seriesStore(opened), who: { shopId, code: deviceCode }, tell: (numbers) => tellNumbers(numbers) })
    const stopQueue = watchQueue(opened, setQueue)
    const [timer, late] = [setInterval(look, 15_000), setTimeout(() => setLate(true), wait)]
    return () => { stop(); stopSeries(); stopQueue(); clearInterval(timer); clearTimeout(late); opened.db.close() }
  }, [clock, shopId, deviceCode])
  return { held, queue, clock, isHeard, isLate, look }
}

/** With something in the cart, whoever presses is asked first, and the browser asks before it loads or closes the page for another reason. */
function useReload(lines: number) {
  const [isAsking, setAsking] = useState(false)
  // Or it would open by itself with the next bill.
  if (isAsking && !lines) setAsking(false)
  const isSure = useRef(false)
  useEffect(() => {
    if (!lines) return
    const stop = (event: Event) => { if (!isSure.current) event.preventDefault() }
    addEventListener('beforeunload', stop)
    return () => removeEventListener('beforeunload', stop)
  }, [lines])
  const dialog = isAsking && <ConfirmDialog title="โหลดหน้าใหม่แล้วของในตะกร้าจะหาย" description={`มีของ ${lines.toLocaleString('en-US')} รายการที่ยังไม่ได้ขาย จดไว้ก่อน แล้วใส่ใหม่หลังโหลดเสร็จ`} confirm="ทิ้งของในตะกร้าแล้วโหลดใหม่" cancel="กลับไปที่ตะกร้า" onConfirm={() => { isSure.current = true; location.reload() }} onCancel={() => setAsking(false)} />
  return { reload: lines ? () => setAsking(true) : () => location.reload(), dialog }
}

const lostBill = 'บิลที่ขายค้างอยู่เริ่มใหม่'
type TillPageProps = Pick<SalePageProps, 'person' | 'billId' | 'staffName' | 'bills' | 'onPay'> & {
  /** Of whoever is signed in, as GET /api/me says both. */
  shopId: number; deviceCode: string
  /** Whether bills can get a number yet, and why not (series-pull.ts), each time that it is not the same. Without one the cart still works. */
  onNumbers?: (numbers: Numbers) => void
}

/** The page to sell on, with the data that this device keeps. As high as what it is in. */
export function TillPage(props: TillPageProps) {
  // To ask at once is to begin anew, which is offered only while there is no set, and so no bill.
  const [round, ask] = useReducer((n: number) => n + 1, 0)
  const [gone, setGone] = useState<{ lines: number }>()
  // Told as gone, so it may not come back. When the screen is locked this page goes too, and the bill stays.
  const { bills } = props
  useEffect(() => { if (gone) bills?.clear() }, [gone, bills])
  return (
    <div className="flex h-full min-h-0 flex-col">
      {gone && (
        <div className="flex shrink-0 items-start gap-1 p-2">
          <div className="min-w-0 flex-1"><Notice kind="warn" title={lostBill}>ของ {gone.lines} รายการในบิลเดิมยังไม่ได้ขาย เพราะเครื่องนี้เปลี่ยนเป็นอีกเครื่องหรืออีกสาขา หรือถูกเพิกถอน ข้อมูลเดิมจึงใช้ขายต่อไม่ได้</Notice></div>
          <IconButton label={`ปิดข้อความ ${lostBill}`} onClick={() => setGone(undefined)}><X className="size-5" /></IconButton>
        </div>
      )}
      <div className="min-h-0 flex-1"><Till key={`${props.shopId} ${props.deviceCode} ${round}`} {...props} onAsk={ask} onGone={(lines) => setGone({ lines })} /></div>
    </div>
  )
}

function Till({ shopId, deviceCode, onNumbers, onAsk, onGone, ...sale }: TillPageProps & { onAsk: () => void; onGone: (lines: number) => void }) {
  const { held, queue, clock, isHeard, isLate, look } = useSaleData(shopId, deviceCode, onNumbers)
  const [isSure, setSure] = useState(false)
  const { set } = held
  const [lines, setLines] = useState(0)
  const { reload, dialog } = useReload(lines)
  const mayOpen = isHeard || isSure
  const notes = [...(set ? notesOf(held, clock, !mayOpen) : []), ...queueNotes(queue)]
  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* How long it has been changes all the time, so only the titles are read out. */}
      <p role="status" className="sr-only">{notes.map(({ title }) => title).join(' · ')}</p>
      {notes.length > 0 && <div className="flex max-h-[30%] shrink-0 flex-col gap-2 overflow-y-auto border-b border-border p-2">{notes.map((told) => <ToldNotice key={told.title} told={told} quiet onAsk={onAsk} onLoad={reload} />)}</div>}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {!set ? <div className="mx-auto max-w-[36rem] p-4"><ToldNotice told={whyNothing(held)} onAsk={onAsk} onLoad={reload} /></div>
          : mayOpen ? <SalePage key={set.deviceId} {...sale} onGone={onGone} onLines={setLines} set={set} shop={shop} clock={clock} />
            : (held.pull || isLate) && <SureOfDay at={clock.peek()} least={set.serverTime} onSure={(day) => { if (isDay(clock.peek(), day, set.serverTime)) setSure(true); else look() }} />}
      </div>
      {dialog}
    </div>
  )
}

/** The page hears it from what is kept, as do the other tabs. */
function seen(what: 'see' | 'seeLeft' | 'seeSent') {
  const opened = openStore()
  void billStore(opened)[what]().finally(() => opened.db.close())
}

function ToldNotice({ told: { kind, title, text, can }, quiet, onAsk, onLoad }: { told: Told; quiet?: boolean; onAsk: () => void; onLoad: () => void }) {
  return (
    <Notice kind={kind} title={title} quiet={quiet} actions={can && <Button variant="outline" onClick={{ load: onLoad, ask: onAsk, seen: () => seen('see'), left: () => seen('seeLeft'), sent: () => seen('seeSent') }[can]}>{{ load: 'โหลดหน้าใหม่', ask: 'ลองใหม่', seen: 'รับทราบ', left: 'รับทราบ', sent: 'รับทราบ' }[can]}</Button>}>
      <p className="wrap-anywhere">{text}</p>
    </Notice>
  )
}

/** The clock may have been set since the page showed the day. And the server has been past the time of the data already. */
const isDay = (at: number, day: string, least: number) => at >= least && thaiDay(at) === day

/** Without the server nobody but the people here can tell whether the day is right. What expired and what it costs depend on it. */
function SureOfDay({ at, least, onSure }: { at: number; least: number; onSure: (day: string) => void }) {
  const guard = useScanGuard()
  if (at < least) return (
    <div className="mx-auto max-w-[36rem] p-4">
      <Notice kind="block" title="นาฬิกาของเครื่องนี้อยู่ก่อนเวลาของข้อมูลขาย">เครื่องนี้บอก {timeOf(at)} แต่ข้อมูลขายได้จากเซิร์ฟเวอร์เมื่อ {timeOf(least)} เทียบกับนาฬิกาจริงก่อน ถ้าเครื่องนี้ผิด ให้ตั้งเครื่องนี้ให้ตรงแล้วรอสักครู่ ถ้าเครื่องนี้ถูก ต้องต่อกับเซิร์ฟเวอร์ก่อนจึงขายได้</Notice>
    </div>
  )
  return (
    <div {...guard} className="mx-auto flex max-w-[36rem] flex-col items-start gap-3 p-4">
      <h1 className="text-2xl font-semibold">วันนี้วันที่ {formatDate(thaiDay(at))} ใช่ไหม</h1>
      <p>ยังไม่ได้เวลาจากเซิร์ฟเวอร์ โปรแกรมจะใช้เวลา {timeOf(at)} ดูว่าของใดหมดอายุและใช้ราคาใด</p>
      <p>ถ้าไม่ใช่ อย่าเพิ่งขาย ให้ตั้งวันและเวลาของเครื่องนี้ให้ถูก แล้วรอให้วันที่ในหน้านี้เปลี่ยน ถ้าไม่เปลี่ยน ต้องต่อกับเซิร์ฟเวอร์ก่อน</p>
      <Button variant="action" onClick={() => onSure(thaiDay(at))}>ใช่ เปิดหน้าขาย</Button>
    </div>
  )
}
