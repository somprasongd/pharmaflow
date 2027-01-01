import { isPharmacistHere } from '@pharmaflow/rules'
import { Printer, X } from 'lucide-react'
import { useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import type { CheckPin } from '@/local/approve'
import { thaiDay } from '@/local/clock'
import { saleKeys, watchSaleKeys } from '@/local/sale-keys'
import type { DutyHere, GoesOnDuty, OnDuty } from '@/local/unlock-store'
import { useAttempt, type Attempt } from '@/ui/attempt'
import { Button, IconButton } from '@/ui/button'
import { formatTime } from '@/ui/dates'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/ui/dialog'
import { Notice } from '@/ui/notice'
import { NothingBehind, PinPad } from '@/ui/pin-pad'
import { openPrint } from '@/ui/print'
import { UNKNOWN } from '@/ui/unknown'
import { useFocusKept } from '@/ui/use-focus-kept'
import { usePaused } from '@/ui/use-paused'
import { usePinCheck } from './gate-pin'
import { NotInBill } from './pay-dialog'
import { timeOf } from './till-words'
import type { SaleInput } from './use-sale'

// Which pharmacist is on duty on this device: the line over the page to sell on, and where they come and go (test/scenarios/SYS-04.md, from S30 on).

export interface Duty extends DutyHere {
  /** Whoever may hand over drugs by their rights. why: this device cannot look at their PIN now, and what to do about it. */
  pharmacists: readonly { id: number; name: string; why?: string | undefined }[]
  /** Why nothing is known of anybody. */
  whyNobody?: string | undefined
  /** After the PIN of this person, at that time by the clock that bills are sold by. Gives why they are not on duty, or null: they are. isNew: as in goOnDuty, where kept never comes. */
  goOn: (staffId: number, at: number, isNew: GoesOnDuty) => Promise<string | null>
  /** Gives why they still are, or null. */
  goOff: (staffId: number) => Promise<string | null>
}
interface Seen { duty: Duty; staff: SaleInput['shop']['staff']; at: number; staffName: (id: number) => string | null }

const only = 'ขายได้เฉพาะสินค้าที่ไม่ต้องมีเภสัชกร'
const [dutyUnknown, postsUnknown] = [`${UNKNOWN}ว่าใครลงเวรอยู่`, `${UNKNOWN}ว่าใครมีหน้าที่ปฏิบัติการของสาขานี้ · ต่อกับเซิร์ฟเวอร์ให้ได้ก่อน`]
export const notInCharge = 'วันนี้ไม่มีชื่อในรายการผู้มีหน้าที่ปฏิบัติการหรือผู้แทนของสาขานี้ · ให้เจ้าของดูรายการเมื่อต่อเซิร์ฟเวอร์ได้'
const noRight = 'วันนี้ไม่มีสิทธิ์จ่ายยาที่ต้องมีเภสัชกร · ให้เจ้าของดูบทบาท สิทธิ์ และเลขใบอนุญาตเมื่อต่อเซิร์ฟเวอร์ได้'

/** What the gates make of each person who is on duty or may go. why: they do not count now, on duty or not. */
function lookAt({ duty: { posts, on, pharmacists, whyNobody }, staff, at, staffName }: Seen) {
  const today = thaiDay(at)
  const of = (id: number) => {
    const its = pharmacists.find((p) => p.id === id)
    const counts = isPharmacistHere(id, { staff, onDuty: [id], posts, today })
    return { id, name: its?.name ?? staffName(id) ?? `คนเลข ${id} ชื่อ${UNKNOWN}`, noPin: its?.why, why: counts ? undefined : its ? (its.why ?? (posts ? notInCharge : postsUnknown)) : (whyNobody ?? noRight) }
  }
  const here = (on ?? []).map(({ staffId, since, seen }) => ({ ...of(staffId), since: thaiDay(since) === today ? `${formatTime(new Date(since).toISOString())} น.` : timeOf(since), isAsked: thaiDay(seen) !== today }))
  return { here, others: pharmacists.filter(({ id }) => !here.some((h) => h.id === id)).map(({ id }) => of(id)), isNobody: here.every(({ why }) => why) }
}

/** Always as high. What it cuts off on a narrow page is in the dialog too. */
export function DutyBar({ onOpen, ...seen }: Seen & { onOpen?: (() => void) | undefined }) {
  const keys = useSyncExternalStore(watchSaleKeys, saleKeys)
  const { here, isNobody } = lookAt(seen)
  const { on, posts } = seen.duty
  const words = [
    isNobody && only, !on ? dutyUnknown : !here.length && !posts && postsUnknown,
    ...here.map(({ name, since, why, isAsked }) => `${isAsked && !why ? `${name} ยังอยู่หรือไม่ ` : `${name} `}ลงเวรตั้งแต่ ${since}${why ? ` แต่ยังไม่นับ: ${why}` : ''}`),
  ].filter(Boolean).join(' · ')
  return (
    <div data-slot="duty-bar" className="box-content flex h-11 shrink-0 items-center gap-2 border-b border-border pl-3 text-sm sm:h-9">
      <p role="status" className="line-clamp-2 min-w-0 flex-1 leading-tight sm:line-clamp-1">{words}</p>
      {onOpen && <Button size="sm" variant="ghost" className="h-full! rounded-none! border-y-0 border-r-0 border-l-border! text-foreground" shortcut={keys.duty} onClick={onOpen}>{here.length ? 'เวรเภสัชกร' : 'ลงเวร'}</Button>}
    </div>
  )
}

/** In milliseconds, as in the panel before the payment: longer than two presses that somebody meant as one. */
const rest = 700
type Step = { id: number; does: 'pin' | 'off' }

/** With the number of the person as its key: whoever goes back or chooses somebody else takes it away, and then an answer to this PIN does nothing. */
function DutyPin({ id, name, checkPin, attempt, isResting, onRight }: { id: number; name: string; checkPin: CheckPin; attempt: Attempt; isResting: boolean; onRight: () => void }) {
  const send = usePinCheck(attempt, (pin, signal) => checkPin(id, pin, null, signal), onRight)
  return <>
    <DialogDescription>{name} ใส่ PIN เพื่อลงเวรที่เครื่องนี้ อยู่จนกดออกเวร</DialogDescription>
    <PinPad label={`PIN 6 หลักของ ${name}`} attempt={attempt} isResting={isResting} onFull={send} />
  </>
}

/** On paper alone, as long as the dialog offers it. So the menu of the browser prints this one or none, never one of before (test/scenarios/SYS-04.md, S45). The words wait for a pharmacist to confirm them. */
const DutySign = ({ shop }: { shop: string | null }) => createPortal(
  <div className="paper">
    <div className="flex flex-col gap-[8mm] pt-[4mm] text-center font-display leading-[1.4] font-semibold">
      <p className="text-[34mm]">ขณะนี้<br />ไม่มีเภสัชกร<br />ปฏิบัติหน้าที่</p>
      <p className="text-[19mm]">จึงไม่ขาย<br />ยาอันตราย<br />และยาควบคุมพิเศษ</p>
      {shop?.trim() && <p className="line-clamp-2 text-[8mm] wrap-anywhere">{shop}</p>}
    </div>
  </div>, document.body)

/** shop: null: this device does not know its name. isCovered: something else is over it, which may print its own paper. */
export function DutyDialog({ shop, isCovered = false, now, checkPin, isRefused, focusAfter, onClose, ...props }: Seen & { shop: string | null; isCovered?: boolean; now: () => number; checkPin: CheckPin | undefined; isRefused: boolean; focusAfter: () => HTMLElement | null; onClose: () => void }) {
  /** The last one who counted here, who just left. What is kept may still say that they are here. */
  const [left, setLeft] = useState<OnDuty>()
  const duty = { ...props.duty, on: props.duty.on && props.duty.on.filter(({ staffId, since }) => staffId !== left?.staffId || since !== left.since) }
  const seen = { ...props, duty }
  const { here, others, isNobody } = lookAt(seen)
  const can = checkPin ? others.filter(({ why, noPin }) => !why && !noPin) : []
  // With one who can there is nothing to choose.
  const [step, setStep] = useState<Step | undefined>(() => (!here.length && can.length === 1 ? { id: can[0]!.id, does: 'pin' } : undefined))
  const [told, setTold] = useState<{ kind?: 'warn'; title: string; text: string }>()
  const [isSaving, setSaving] = useState(false)
  const attempt = useAttempt()
  const tried = useRef(step?.id)
  const box = useRef<HTMLDivElement>(null)
  const keepFocus = useFocusKept(box)
  const view = JSON.stringify([step, here.map(({ id }) => id), can.map(({ id }) => id)])
  const isReady = usePaused(view, rest) === view && !isSaving
  const name = [...here, ...others].find(({ id }) => id === step?.id)?.name ?? ''

  function go(to?: Step) {
    keepFocus()
    setTold(undefined)
    if (to?.does === 'pin' && to.id !== tried.current) { attempt.endPause(); tried.current = to.id }
    setStep(to)
  }
  async function save(title: string, act: () => Promise<string | null>, last?: OnDuty) {
    keepFocus()
    setSaving(true)
    const why = await act()
    setSaving(false)
    if (why === null && !last) return onClose()
    setStep(undefined)
    if (why === null) return setLeft(last)
    setTold({ title, text: why })
  }
  const goOn = (id: number) => void save(here.some((h) => h.id === id) ? `ยังบันทึกไม่ได้ว่า ${name} ยังอยู่` : `${name} ยังไม่ได้ลงเวร`, () => duty.goOn(id, now(), true))
  const goOff = (id: number) => void save(`${name} ยังอยู่เวร`, () => duty.goOff(id), here.every((h) => h.id === id || h.why) ? duty.on?.find(({ staffId }) => staffId === id) : undefined)
  // Not when nobody knows who is on duty, or who is in charge: then nobody counts, but one may be here.
  const mayPrint = isNobody && !!duty.on && !!duty.posts && step?.does !== 'off'
  const isLeft = !!left && isNobody && !step
  const print = () => setTold(openPrint() ? undefined : { kind: 'warn', title: 'เบราว์เซอร์ไม่เปิดหน้าต่างพิมพ์', text: 'กดพิมพ์อีกครั้ง ถ้ายังไม่ได้ เขียนป้ายเองก่อน' })
  // What comes of it is told here, so it stays until then.
  const close = () => { if (!isSaving) onClose() }
  return (
    // The second of two presses that opened it may be beside it.
    <Dialog open onOpenChange={(_, { reason }) => { if (isReady || reason !== 'outside-press') close() }}>
      <DialogContent startAtTop finalFocus={focusAfter}>
        <DialogHeader>
          <DialogTitle className="min-w-0 flex-1 text-lg font-semibold">เวรเภสัชกรของเครื่องนี้</DialogTitle>
          <IconButton label="ปิด" onClick={close}><X className="size-5" /></IconButton>
        </DialogHeader>
        <div ref={box} data-slot="duty" tabIndex={-1} className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 py-4 wrap-anywhere">
          <NothingBehind />
          {isRefused && <NotInBill during="เปิดหน้าต่างนี้" />}
          {isLeft && !duty.posts && <Notice kind="unknown" title={`${UNKNOWN}ว่ายังมีเภสัชกรที่มีหน้าที่อยู่เวรหรือไม่`}>เครื่องนี้{postsUnknown}</Notice>}
          {isLeft && duty.posts && <Notice kind="warn" title="ถ้าไม่มีเภสัชกรอยู่ที่ร้าน ให้ปิดชั้นยาและติดป้าย">ปิดชั้นยาอันตรายและยาควบคุมพิเศษด้วยวัสดุทึบ แล้วติดป้ายแจ้ง · เครื่องนี้ไม่รู้เวรของเครื่องอื่น</Notice>}
          {told && <Notice kind={told.kind ?? 'block'} title={told.title}>{told.text}</Notice>}
          {step?.does === 'pin' && checkPin && <DutyPin key={step.id} id={step.id} name={name} checkPin={checkPin} attempt={attempt} isResting={!isReady} onRight={() => goOn(step.id)} />}
          {step?.does === 'off' && <DialogDescription>{name} จะออกเวรที่เครื่องนี้{here.every(({ id, why }) => id === step.id || why) && ` หลังจากนั้น${only}`} · ของในตะกร้ายังอยู่ ถ้าคนนี้ยืนยันเรื่องยาของบิลที่เปิดอยู่ไว้ ต้องให้เภสัชกรที่ลงเวรยืนยันใหม่</DialogDescription>}
          {!step && <>
            {!here.length && <DialogDescription>{left ? 'ไม่มีเภสัชกรลงเวรที่เครื่องนี้แล้ว' : duty.on ? 'ยังไม่มีเภสัชกรลงเวร' : dutyUnknown} · {only}</DialogDescription>}
            {here.map(({ id, name: its, since, why, noPin, isAsked }) => (
              <section key={id} aria-label={its} className="flex flex-col items-start gap-2">
                <p><span className="font-semibold">{its}</span> ลงเวรตั้งแต่ {since}</p>
                {why ? <p>ยังไม่นับ: {why}</p> : isAsked && <p>ข้ามวันแล้ว ยังอยู่หรือไม่ ถ้าอยู่ให้ใส่ PIN ถ้าไม่อยู่ให้ออกเวร{noPin && ` · ใส่ PIN ไม่ได้: ${noPin}`}</p>}
                <div className="flex flex-wrap gap-2">
                  {isAsked && !why && !noPin && checkPin && <Button busy={!isReady} onClick={() => go({ id, does: 'pin' })}>ยังอยู่ ใส่ PIN</Button>}
                  <Button variant="outline" aria-label={`ออกเวร ${its}`} busy={!isReady} onClick={() => go({ id, does: 'off' })}>ออกเวร</Button>
                </div>
              </section>
            ))}
            {can.length > 0 && <div className="flex flex-wrap gap-2">{can.map(({ id, name: its }) => <Button key={id} className="h-auto! min-h-control py-1.5 whitespace-normal!" busy={!isReady} onClick={() => go({ id, does: 'pin' })}>{`ลงเวร ใส่ PIN ของ ${its}`}</Button>)}</div>}
            {others.filter((o) => !can.includes(o)).map(({ id, name: its, why, noPin }) => <p key={id}><span className="font-semibold">{its}</span> ลงเวรไม่ได้: {why ?? noPin}</p>)}
            {!others.length && !here.length && <p>{duty.whyNobody ?? `ไม่พบเภสัชกรในข้อมูลของเครื่องนี้ · ${noRight}`}</p>}
          </>}
        </div>
        <DialogFooter>
          <Button variant="outline" busy={isSaving || (isLeft && !isReady)} onClick={() => (step ? go() : close())}>{step ? 'ย้อนกลับ' : 'กลับไปขายต่อ'}</Button>
          {step?.does === 'off' && <Button busy={!isReady} onClick={() => goOff(step.id)}>{`ให้ ${name} ออกเวร`}</Button>}
          {/* Last, where the button to leave was: the second of two presses comes before it is ready. */}
          {mayPrint && <Button variant={isLeft ? undefined : 'outline'} busy={!isReady} onClick={print}><Printer className="size-5" />พิมพ์ป้าย</Button>}
        </DialogFooter>
      </DialogContent>
      {mayPrint && !isCovered && <DutySign shop={shop} />}
    </Dialog>
  )
}
