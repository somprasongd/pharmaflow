import { isToSee, type Finding } from '@pharmaflow/rules'
import { X } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { readyReasons, type Proof } from '@/local/approval'
import { changedBy, contentOf, gatesOfDrugs, noLosses, openOf, waiting, type Approved, type Approver, type Losses } from '@/local/approve'
import type { Refusal } from '@/local/cart'
import type { Change, CheckedCart } from '@/local/cart-check'
import { useAttempt } from '@/ui/attempt'
import { Button, IconButton } from '@/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/ui/dialog'
import { bahtOf } from '@/ui/money'
import { Notice } from '@/ui/notice'
import { useFocusKept } from '@/ui/use-focus-kept'
import { usePaused } from '@/ui/use-paused'
import { CoverageFold, foldLook } from './gate-coverage'
import { byGroup, countsOf, coverageIn, heldLotsOf, inHandOf, isLight, isOfTaker, itemsOf, withoutCoverage, type Item, type Names } from './gate-items'
import { changedWords, Choose, EnterPin, lostWords, nobodyWords, type CheckShown } from './gate-pin'
import type { Group } from './gate-words'

type GatePanelProps = Names & {
  /** Who is at this device now. */
  person: number
  /** Of checkCart, with what the device knows now. Give a new one whenever something changes, also while this is open. */
  result: CheckedCart
  /** Somebody accepts these changes, which are the ones on the screen: acceptChanges. Returns its refusal. */
  onAccept: (shown: readonly Change[]) => Refusal | null
  /** Goes to where the person who takes the drug is asked. */
  onAsk?: () => void
  /** Opens the prescription. */
  onPrescription?: (() => void) | undefined
  /** Whoever sells says that these lines are on the prescription of the bill too. */
  onCover?: ((keys: readonly number[]) => void) | undefined
  /** Whoever is at the device now sells the bill of somebody else on. */
  onTakeOver?: () => void
  /** Where the focus goes when it closes. Without it that is where it was before. */
  focusAfter?: () => HTMLElement | null
  /** Somebody says that what is in hand has not expired, of what is on the screen. pays: and goes on to the payment. False: it was not as it
   *  was shown, and nothing was said. */
  onInDate?: ((shown: CheckedCart, pays: boolean) => boolean) | undefined
  /** Of the same result: approversOf. */
  approvers?: readonly Approver[]
  /** What a pharmacist may choose with one press for going past an allergy or two drugs that must not be taken together. */
  reasons?: readonly string[]
  /** Why an approval that there was does not hold any more. */
  lost?: Losses
  /** Of the same result: the warnings that whoever sells took no note of yet (noted.ts). They are marked, when there are others. */
  fresh?: readonly Finding[]
  /** Somebody pressed to pay, and it was not as the page had shown it any more. rounding: only the cash to pay, which is not in the result. */
  moved?: 'moved' | 'rounding' | undefined
  /** It was opened to see how much could be checked, so that comes first and is open. */
  isForCoverage?: boolean
  /** Of money that somebody typed before, which may have come in. */
  taken?: { title: string; text: string } | null
  /** Whose PIN confirmed the bill and did not put them on duty, and why. */
  noDuty?: { title: string; text: string } | null | undefined
  /** A payment of this bill was begun, and nobody knows how that ended. */
  isUnsure?: boolean
  /** Missing: nobody can confirm anything here. */
  checkPin?: CheckShown | undefined
  /** Why there is nobody whose PIN this device can look at for a discount, and what to do about it. */
  whyNobody?: string | undefined
  /** The PIN of this person was right, for what is on the screen: approveAs. */
  onApprove?: (staffId: number, shown: CheckedCart, reason: string, proof: Proof | null) => Approved
  /** Only when nothing stops the bill, and what is on the screen is the latest. Missing: there is no page to pay on yet. */
  onPay?: ((shown: CheckedCart) => void) | undefined
  onClose: () => void
}

const kinds: Record<Group, 'block' | 'warn' | 'unknown'> = { blocked: 'block', changed: 'block', waits: 'block', unknown: 'unknown', warning: 'warn' }

/** All that stands between a bill and its payment, in one place (docs/design/02-flows-rules.md section 1). */
export function GatePanel(props: GatePanelProps) {
  // It holds on to what was read. Nothing of that, such as a cost, may stay for the next person, or for one who lost the right.
  return <Panel key={`${props.person} ${props.result.costs === null}`} {...props} />
}

/** Which drug the person takes, or what is said of that person, for whoever asks. It is nowhere on the page before, and the button does not tell it. */
const Behind = ({ lines, isOfPatient, isOpen, busy, onOpen }: { lines: readonly string[]; isOfPatient: boolean; isOpen: boolean; busy: boolean; onOpen: (is: boolean) => void }) => <>
  <Button size="sm" variant="outline" className="my-1.5 min-h-control text-foreground" busy={busy} aria-expanded={isOpen} onClick={() => onOpen(!isOpen)}>{isOfPatient ? (isOpen ? 'ซ่อนเรื่องนี้' : 'ดูว่าเป็นเรื่องใด') : isOpen ? 'ซ่อนยาที่กินอยู่' : 'ดูว่าเป็นยาตัวใด'}</Button>
  {isOpen && lines.map((line, n) => <p key={n} className="wrap-anywhere">{line}</p>)}
</>

/** In milliseconds. Longer than two presses that somebody meant as one: who confirms a bill stands for it. */
const rest = 700
const none: readonly Approver[] = []
const ready = readyReasons.map(({ words }) => words)
const because = (why: NonNullable<Losses['drugs']>) => (why === 'unsure' ? '' : ` เพราะ${lostWords[why]}`)

function Panel({ result, approvers = none, lost = noLosses, fresh, moved: wasMoved, isUnsure = false, isForCoverage = false, taken, noDuty, checkPin, whyNobody, reasons = ready, productName, staffName, onAccept, onAsk, onPrescription, onCover, onTakeOver, onInDate, onApprove, onPay, onClose, focusAfter }: GatePanelProps) {
  const [{ shown, ...then }, setShown] = useState({ shown: result, approvers, lost, fresh, moved: wasMoved })
  /** Who is giving a PIN now, for what is shown. */
  const [asked, setAsked] = useState<Approver>()
  /** Here, so that a pause stays when somebody goes back and comes again. What checks the PIN counts too. */
  const attempt = useAttempt()
  const tried = useRef<number>(undefined)
  /** Why a PIN did not confirm the bill. */
  const [told, setTold] = useState<{ title: string; text: string }>()
  /** The result with which somebody accepted. Only the next one is from that press, so only that does not wait for another. */
  const [accepted, setAccepted] = useState<CheckedCart>()
  /** What a press did not do, as it was not as it was shown. */
  const [refused, setRefused] = useState('')
  /** Whether what asks for no press is open. undefined: nobody pressed it. */
  const [isUnfolded, setUnfolded] = useState<boolean>()
  /** Of which somebody asked what the person takes. Of what was found then alone, so that it closes with whatever is new (test/scenarios/SAF-03.md, S15). */
  const [named, setNamed] = useState<readonly Finding[]>([])
  const status = useId()
  const list = useRef<HTMLDivElement>(null)
  const keepFocus = useFocusKept(list)
  // Whatever was scrolled to is not there any more.
  const step = useRef(asked)
  useEffect(() => {
    if (step.current !== asked && list.current) list.current.scrollTop = 0
    step.current = asked
  }, [asked])

  const content = contentOf(shown) + JSON.stringify(then.approvers)
  const isOld = contentOf(result) + JSON.stringify(approvers) !== content
  if (isOld && named.length) setNamed([])
  if (accepted && accepted !== result) {
    setAccepted(undefined)
    if (isOld) showNew()
  }
  // At once and for good, also when it is as it was again before the answer comes. What others may do is nothing to whoever is giving a PIN.
  if (asked && isOld) {
    const its = contentOf(result) === contentOf(shown) && (approvers.find(({ staffId }) => staffId === asked.staffId) ?? 'gone')
    if (its && its !== 'gone' && JSON.stringify(its) === JSON.stringify(asked)) setShown((now) => ({ ...now, approvers }))
    else {
      setAsked(undefined)
      if (its === 'gone') tellBarred()
      else tellChanged()
    }
  }
  function tellBarred() {
    setTold({ title: 'ยังไม่ได้ยืนยัน เพราะคนนี้ยืนยันบิลนี้ไม่ได้แล้ว', text: whyNobody ? nobodyWords(whyNobody) : 'ให้คนที่มีสิทธิ์ยืนยัน' })
  }
  function tellChanged() {
    setTold({ title: `ยังไม่ได้ยืนยัน เพราะ ${changedWords[changedBy(shown.checked.taken, result.checked.taken)]}`, text: 'ดูผลล่าสุด แล้วใส่ PIN อีกครั้ง' })
  }
  function showNew() {
    setShown({ shown: result, approvers, lost, fresh, moved: undefined })
    setRefused('')
  }
  // Nothing can be pressed that somebody had no time to see, such as a button that came where another one was.
  const view = asked ? `${contentOf(shown)}${asked.staffId}` : content
  const isReady = usePaused(view) === view && !isOld
  const isSettled = usePaused(view, rest) === view
  const isRested = isSettled && !isOld

  function accept() {
    keepFocus()
    took(!onAccept(shown.changes), 'ยังไม่ได้รับทราบ')
  }
  function takeOver() {
    keepFocus()
    onTakeOver?.()
    took(true, '')
  }
  function took(isTaken: boolean, not: string) {
    setAccepted(isTaken ? result : undefined)
    setRefused(isTaken ? '' : not)
  }
  function cover({ lines }: Finding) {
    keepFocus()
    onCover?.(lines.map((i) => shown.cart.lines[i]!.key))
    took(true, '')
  }
  function sayInDate(pays: boolean) {
    keepFocus()
    took(!!onInDate?.(shown, pays), 'ยังไม่ได้ยืนยันของในมือ')
  }

  function ask(approver?: Approver) {
    keepFocus()
    setTold(undefined)
    setNamed([])
    if (approver && approver.staffId !== tried.current) attempt.endPause()
    else if (!attempt.secondsLeft) attempt.setRefusal(undefined)
    if (approver) tried.current = approver.staffId
    setAsked(approver)
  }
  function approve(staffId: number, reason: string, proof: Proof | null) {
    const did = onApprove?.(staffId, shown, reason, proof)
    setAsked(undefined)
    if (!did || did.refused === 'not_allowed') return tellBarred()
    if (did.refused === 'no_reason') return setTold({ title: 'ยังไม่ได้ยืนยัน เพราะยังไม่มีเหตุผล', text: 'ใส่เหตุผล แล้วใส่ PIN อีกครั้ง' })
    if (did.refused) return tellChanged()
    setAccepted(result)
    if (!did.approval) setTold({ title: 'ลงเวรแล้ว แต่ยังไม่ได้ยืนยันบิล', text: 'ผลตรวจเปลี่ยนไปเมื่อลงเวร ดูผลใหม่ข้างล่าง แล้วใส่ PIN อีกครั้งถ้ายังมีข้อที่รอ' })
  }

  const items = itemsOf(withoutCoverage(shown), { productName, staffName })
  const coverage = useMemo(() => coverageIn(shown), [shown])
  const covered = !asked && coverage && <CoverageFold coverage={coverage} result={shown} isOpen={isForCoverage || !items.length} productName={productName} />
  const [folded, open] = [items.filter((item) => isLight(shown, item)), items.filter((item) => !isLight(shown, item))]
  const isOpen = isUnfolded ?? !open.length
  const placeOf = (is: (item: Item) => boolean) => [open, folded].find((these) => these.some(is))
  const toSee = shown.checked.findings.filter(isToSee)
  const isMarked = ({ finding }: Item) => !!finding && !!then.fresh && then.fresh.length < toSee.length && then.fresh.includes(finding)
  // It matters only while somebody still has to confirm.
  const { drugs: lostDrugs, discount } = then.lost
  const before = [
    ...(coverage && shown.cart.areAnswersCleared ? [{ title: 'คำตอบซักประวัติเดิมถูกล้างแล้ว เพราะเก่าเกินเวลา', text: 'ยาในบิลจึงยังไม่ได้ตรวจกับคำตอบเหล่านั้น ให้ซักประวัติใหม่' }] : []),
    ...(lostDrugs && waiting(shown.stops, 3, ...gatesOfDrugs).length ? [{ title: `การยืนยันเรื่องยาใช้ไม่ได้แล้ว${because(lostDrugs)}`, text: 'ต้องให้เภสัชกรยืนยันใหม่' }] : []),
    ...(discount && waiting(openOf(shown), 15).length ? [{ title: `การยืนยันส่วนลดใช้ไม่ได้แล้ว${because(discount)}`, text: waiting(shown.stops, 15).length ? 'ต้องยืนยันใหม่' : 'จะลงรายการให้เจ้าของดู เว้นแต่มีคนยืนยันใหม่' }] : []),
  ]
  const isWaiting = items.some(({ group }) => group === 'waits')
  /** Nobody has to approve a discount that only warns, and somebody may. */
  const mayApprove = !isWaiting && !!checkPin && then.approvers.length > 0
  const isForNobody = !isWaiting && !!whyNobody && shown.isSeller && !then.approvers.length
  /** One press says it and pays. */
  const paysInDate = shown.mayPayInDate && !!onInDate && !!onPay
  const inHand = onInDate ? inHandOf(shown, productName) : []
  const [held, someHeld] = [false, true].map((isSome) => (onInDate ? heldLotsOf(shown, productName, isSome) : [])) as [string[], string[]]
  const inDateWords = `ของในมือยังไม่หมดอายุ${someHeld.length ? ' และไม่มีชิ้นที่ห้ามขาย' : held.length ? ' ไม่ใช่ Lot ที่ห้ามขาย' : ''}`
  const [ofHand, ofDiscount] = [placeOf(({ group, finding }) => group === 'blocked' && finding?.gate === 12), placeOf(({ group, finding }) => group === 'warning' && finding?.gate === 15)]
  const isRounding = then.moved === 'rounding'
  const moved = then.moved ? [{ title: `${isRounding ? 'ร้านเปลี่ยนการปัดเศษเงินสด' : 'ราคา Lot หรือผลตรวจเปลี่ยน'}ตอนที่กดไปรับเงิน`, text: `${isUnsure ? '' : 'บิลนี้ยังไม่ได้ขาย '}${isRounding ? 'ยอดบิลเท่าเดิม กดไปรับเงินอีกครั้งแล้วดูยอดเงินสดใหม่' : 'ดูยอดและรายการข้างล่างก่อนรับเงิน'}` }] : []
  const unknown = isUnsure ? [{ title: 'ไม่รู้ว่าบิลนี้ขายแล้วหรือยัง', text: 'ดูก่อนว่ารับเงินจากลูกค้าแล้วหรือยัง ถ้ารับแล้วอย่ารับซ้ำ' }] : []
  const said = asked ? [] : [...unknown, ...(taken ? [taken] : []), ...(noDuty ? [noDuty] : []), ...moved, ...(told && (isWaiting || mayApprove || isForNobody) ? [told] : before)]
  const summary = [shown.mayPay ? 'รับเงินได้' : paysInDate ? 'รับเงินได้เมื่อยืนยันของในมือ' : 'ยังรับเงินไม่ได้', ...byGroup(items).map(({ title, count }) => `${title} ${count} ข้อ`)].join(' · ')
  const total = shown.checked.priced?.totalSatang ?? null

  const sections = (these: readonly Item[]) => byGroup(these).map(({ group, title, all, count }) => (
    <section key={group} className="flex flex-col gap-2">
      <h3 className="font-semibold">{title} {count} ข้อ</h3>
      {all.map((item, i) => {
        const notice = (
          <Notice key={i} kind={kinds[group]} title={item.title} quiet>
            {isMarked(item) && <p className="font-semibold">ข้อใหม่ ยังไม่ได้รับทราบ</p>}
            {item.lines.map((line, n) => <p key={n} className="wrap-anywhere">{line}</p>)}
            {item.finding?.because === 'warfarin_not_asked' && shown.isSeller && onAsk && <Button size="sm" variant="outline" className="my-1.5 mr-2 min-h-control text-foreground" busy={!isReady} onClick={onAsk}>ไปถาม</Button>}
            {item.finding && shown.isSeller && shown.takesPrescriptions && [5, 10].includes(item.finding.gate ?? 0) && <div className="my-1.5 flex flex-wrap gap-2">
              {shown.cart.prescription && ['no_prescription', 'not_on_prescription'].includes(item.finding.because) && onCover && <Button size="sm" variant="outline" className="min-h-control text-foreground" busy={!isRested} onClick={() => cover(item.finding!)}>อยู่ในใบสั่งนี้{item.finding.lines.length > 1 && `ทั้ง ${item.finding.lines.length} รายการ`}</Button>}
              {onPrescription && <Button size="sm" variant="outline" className="min-h-control text-foreground" busy={!isReady} onClick={onPrescription}>{shown.cart.prescription ? 'แก้ใบสั่ง' : 'ใส่ใบสั่งยา'}</Button>}
            </div>}
            {item.finding && item.behind && <Behind lines={item.behind} isOfPatient={!!item.finding.patient || isOfTaker(item.finding)} isOpen={named.includes(item.finding)} busy={!isReady} onOpen={(is) => setNamed((now) => (is ? [...now, item.finding!] : now.filter((f) => f !== item.finding)))} />}
            {item.next && <p>ทางไปต่อ: {item.next}</p>}
            {item.who && <p>{item.who}</p>}
          </Notice>
        )
        return item.foldedAs ? <details key={i}><summary className={foldLook}>{item.foldedAs}</summary><div className="pt-2">{notice}</div></details> : notice
      })}
      {group === 'blocked' && these === ofHand && inHand.length > 0 && <>
        <p>ปุ่ม "{inDateWords}" ยืนยันว่าดูทุกกล่องที่หยิบมาขายแล้ว:</p>
        <ul className="list-disc pl-5 wrap-anywhere">{inHand.map((line) => <li key={line}>{line}</li>)}</ul>
        {!paysInDate && <Button className="h-auto! min-h-control self-start py-1.5 whitespace-normal!" busy={!isRested} aria-describedby={status} onClick={() => sayInDate(false)}>{inDateWords}</Button>}
      </>}
      {mayApprove && these === ofDiscount && group === 'warning' && <p>ถ้าให้คนที่มีสิทธิ์ยืนยันส่วนลดตอนนี้ จะไม่ลงรายการให้เจ้าของดู</p>}
      {isForNobody && these === ofDiscount && group === 'warning' && <p>{nobodyWords(whyNobody)}</p>}
      {(group === 'waits' || (mayApprove && these === ofDiscount && group === 'warning')) && <Choose result={shown} approvers={then.approvers} staffName={staffName} canCheck={!!checkPin} whyNobody={whyNobody} busy={!isRested} status={status} onChoose={ask} />}
      {group === 'changed' && shown.isSeller && <Button className="self-start" busy={!isReady} aria-describedby={status} onClick={accept}>รับทราบ {count} ข้อที่เปลี่ยน</Button>}
    </section>
  ))

  const fold = !asked && folded.length > 0 && (
    // The event comes also when nobody pressed it, and then it is as it was drawn.
    <details open={isOpen} onToggle={({ currentTarget }) => { if (currentTarget.open !== isOpen) setUnfolded(currentTarget.open) }}>
      <summary className={foldLook}>ไม่ต้องกด {folded.reduce((n, { count }) => n + count, 0)} ข้อ: {countsOf(folded)}</summary>
      <div className="flex flex-col gap-5 pt-3">{sections(folded)}</div>
    </details>
  )

  return (
    // The second of two presses that opened it may be beside it.
    <Dialog open onOpenChange={(_, { reason }) => { if (isSettled || reason !== 'outside-press') onClose() }}>
      {/* Chrome puts text that comes without key presses in the field behind that had the caret last. */}
      <DialogContent startAtTop finalFocus={focusAfter} className="sm:max-w-[38rem]" onBeforeInput={(event) => { if (!(event.target instanceof HTMLInputElement)) event.preventDefault() }}>
        <DialogHeader>
          <DialogTitle className="min-w-0 flex-1 text-lg font-semibold">ตรวจก่อนรับเงิน</DialogTitle>
          <IconButton label="ปิด" onClick={onClose}><X className="size-5" /></IconButton>
        </DialogHeader>
        {/* As high with the button as without it, so that nothing under it moves away from the mouse. */}
        <div className="flex h-20 shrink-0 items-center justify-between gap-3 border-b border-border px-5 sm:h-16">
          <DialogDescription id={status} role="status" className="min-w-0 text-sm">{isOld ? `${refused && `${refused} เพราะ`}ผลเปลี่ยนไปแล้ว รายการข้างล่างเป็นของเดิม` : refused ? `${refused} ปิดแล้วเปิดแผงนี้ใหม่` : summary}</DialogDescription>
          {isOld && <Button variant="secondary" size="sm" onClick={() => { keepFocus(); showNew() }}>ดูผลใหม่</Button>}
        </div>
        <div ref={list} tabIndex={0} role="region" aria-label="ผลตรวจก่อนรับเงิน" className="flex min-h-0 flex-col gap-5 overflow-y-auto px-5 py-4">
          {asked && checkPin && <EnterPin key={asked.staffId} result={shown} approver={asked} checkPin={checkPin} attempt={attempt} isResting={!isRested} reasons={reasons} onRight={(reason, proof) => approve(asked.staffId, reason, proof)} productName={productName} staffName={staffName} />}
          {said.map(({ title, text }) => <Notice key={title} kind="warn" title={title}>{text}</Notice>)}
          {isForCoverage && covered}
          {items.length === 0 && shown.mayPay && !coverage && <p className="rounded-md border border-border bg-card px-3 py-2.5 text-md text-muted-foreground">ไม่พบคำเตือนจากข้อมูลที่มี</p>}
          {/* Before all else: the button under it is there without scrolling, also on a phone. */}
          {!asked && held.length > 0 && <Notice kind="block" title="กล่องในมือเป็น Lot เหล่านี้ อย่าขาย" quiet><ul className="list-disc pl-5 wrap-anywhere">{held.map((line, n) => <li key={n}>{line}</li>)}</ul></Notice>}
          {!asked && someHeld.length > 0 && <Notice kind="block" title="Lot เหล่านี้ขายได้ไม่เกินจำนวนในระบบ ชิ้นที่เกินต้องไม่ใช่เลขนี้" quiet><ul className="list-disc pl-5 wrap-anywhere">{someHeld.map((line, n) => <li key={n}>{line}</li>)}</ul></Notice>}
          {!asked && sections(open)}
          {fold}
          {!isForCoverage && covered}
        </div>
        <DialogFooter>
          {asked ? <Button key="back" variant="outline" onClick={() => ask()}>ย้อนกลับ</Button> : <Button key="close" variant="outline" onClick={onClose}>กลับไปแก้ตะกร้า</Button>}
          {!asked && !shown.isSeller && onTakeOver && <Button variant="action" busy={!isRested} aria-describedby={status} onClick={takeOver}>รับช่วงบิลนี้มาขายต่อ</Button>}
          {shown.mayPay && !onPay && <p className="text-sm">หน้ารับเงินยังไม่มี จึงยังขายบิลนี้ไม่ได้</p>}
          {shown.mayPay && onPay && total !== null && <Button variant="action" busy={toSee.length || then.moved ? !isRested : !isReady} aria-describedby={status} onClick={() => onPay(shown)}>{toSee.length ? 'รับทราบและรับเงิน' : 'ไปรับเงิน'} {bahtOf(total)}</Button>}
          {!asked && paysInDate && total !== null && <Button variant="action" className="h-auto! min-h-control py-1.5 whitespace-normal!" busy={!isRested} aria-describedby={status} onClick={() => sayInDate(true)}>{inDateWords} {toSee.length ? 'รับทราบ ' : ''}และรับเงิน {bahtOf(total)}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
