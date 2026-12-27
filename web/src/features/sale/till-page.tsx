import { useEffect, useReducer, useState } from 'react'
import { saleClock } from '@/local/clock'
import { keepSaleData, type Held } from '@/local/sale-pull'
import { saleStore } from '@/local/sale-store'
import { openStore } from '@/local/store'
import { Button } from '@/ui/button'
import { formatDate, formatDateTime } from '@/ui/dates'
import { useScanGuard } from '@/ui/dialog'
import { Notice } from '@/ui/notice'
import { SalePage } from './sale-page'
import { notesOf, whyNothing, type Told } from './till-words'
import type { SaleInput } from './use-sale'

/** Nothing on this device knows them yet (issue 56), so it says so, and the gates stop the bill. */
const shop: SaleInput['shop'] = { isShiftOpen: null, staff: [], onDuty: null, posts: null }
const nothing: Held = { set: null, store: null, pull: null, isLasting: null }

/** Long enough for the server of the shop to send all of it. Whoever is asked for the day every time says yes without looking. */
const wait = 5_000

/** The data to sell with, as long as this is shown. isHeard: the server said the time since. isLate: it had the time to. */
function useSaleData(shopId: number) {
  const [clock] = useState(() => saleClock())
  const [held, setHeld] = useState(nothing)
  const [isHeard, setHeard] = useState(false)
  const [isLate, setLate] = useState(false)
  // How long it has been, and the clock, change while nothing else does.
  const [, look] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    const opened = openStore()
    const hear = (time: number) => { clock.hear(time); setHeard(true) }
    const stop = keepSaleData({ store: saleStore(opened), shopId, tell: setHeld, hear })
    const [timer, late] = [setInterval(look, 15_000), setTimeout(() => setLate(true), wait)]
    return () => { stop(); clearInterval(timer); clearTimeout(late); opened.db.close() }
  }, [clock, shopId])
  return { held, clock, isHeard, isLate }
}

type TillPageProps = Pick<SaleInput, 'person' | 'billId' | 'staffName'> & { /** Of whoever is signed in. */ shopId: number }

/** The page to sell on, with the data that this device keeps. As high as what it is in. */
export function TillPage(props: TillPageProps) {
  // To ask at once is to begin anew, which is offered only while there is no set, and so no bill.
  const [round, ask] = useReducer((n: number) => n + 1, 0)
  return <Till key={`${props.shopId} ${round}`} {...props} onAsk={ask} />
}

function Till({ shopId, onAsk, ...sale }: TillPageProps & { onAsk: () => void }) {
  const { held, clock, isHeard, isLate } = useSaleData(shopId)
  const [isSure, setSure] = useState(false)
  const { set } = held
  const notes = set ? notesOf(held, clock) : []
  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* How long it has been changes all the time, so only the titles are read out. */}
      <p role="status" className="sr-only">{notes.map(({ title }) => title).join(' · ')}</p>
      {notes.length > 0 && <div className="flex max-h-[30%] shrink-0 flex-col gap-2 overflow-y-auto border-b border-border p-2">{notes.map((told) => <ToldNotice key={told.title} told={told} quiet onAsk={onAsk} />)}</div>}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {!set ? <div className="mx-auto max-w-[36rem] p-4"><ToldNotice told={whyNothing(held)} onAsk={onAsk} /></div>
          : isHeard || isSure ? <SalePage {...sale} set={set} shop={shop} clock={clock} />
            : (held.pull || isLate) && <SureOfDay at={clock.peek()} onSure={() => setSure(true)} />}
      </div>
    </div>
  )
}

function ToldNotice({ told: { kind, title, text, can }, quiet, onAsk }: { told: Told; quiet?: boolean; onAsk: () => void }) {
  return (
    <Notice kind={kind} title={title} quiet={quiet} actions={can && <Button variant="outline" onClick={can === 'load' ? () => location.reload() : onAsk}>{can === 'load' ? 'โหลดหน้าใหม่' : 'ลองใหม่'}</Button>}>
      <p className="wrap-anywhere">{text}</p>
    </Notice>
  )
}

/** Without the server nobody but the people here can tell whether the day is right. What expired and what it costs depend on it. */
function SureOfDay({ at, onSure }: { at: number; onSure: () => void }) {
  const now = new Date(at).toISOString()
  return (
    <div {...useScanGuard()} className="mx-auto flex max-w-[36rem] flex-col items-start gap-3 p-4">
      <h1 className="text-2xl font-semibold">วันนี้วันที่ {formatDate(now)} ใช่ไหม</h1>
      <p>ยังไม่ได้เวลาจากเซิร์ฟเวอร์ โปรแกรมจะใช้เวลา {formatDateTime(now)} ดูว่าของใดหมดอายุและใช้ราคาใด</p>
      <p>ถ้าไม่ใช่ อย่าเพิ่งขาย ให้ตั้งวันและเวลาของเครื่องนี้ให้ถูก แล้วรอให้วันที่ในหน้านี้เปลี่ยน ถ้าไม่เปลี่ยน ต้องต่อกับเซิร์ฟเวอร์ก่อน</p>
      <Button variant="action" onClick={onSure}>ใช่ เปิดหน้าขาย</Button>
    </div>
  )
}
