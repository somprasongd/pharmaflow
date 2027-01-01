import { useQuery } from '@tanstack/react-query'
import { Printer } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { createPortal, flushSync } from 'react-dom'
import type { BillLabels as Labels, LabelNow, LabelPrint, PrintedLabel } from '@/api/api.gen.schemas'
import { getBillLabels, getGetBillLabelsQueryKey, getGetKeptLabelsQueryKey, getKeptLabels } from '@/api/sale'
import { printKept } from '@/local/label-print'
import { fieldWords } from '@/local/label-words'
import { inTime, loaded, problemOf, tooLong } from '@/ui/answers'
import { Button } from '@/ui/button'
import { formatDateTime } from '@/ui/dates'
import { TextField } from '@/ui/form-fields'
import { LabelPaper, LabelPreview, smallest, type OnLabel } from '@/ui/label-paper'
import { Notice, StatusBadge } from '@/ui/notice'
import { Part } from '@/ui/part'
import { openPrint } from '@/ui/print'
import type { Giver } from '@/ui/return-told'
import { called } from '@/ui/said'
import { hasCode, useStray } from '@/ui/scan'
import { UNKNOWN } from '@/ui/unknown'

// The labels that were printed for a bill, as they were, and one of them on paper again (test/scenarios/LBL-04.md, from S32 on). Whoever sees a name is in the trace, so nothing is asked for before somebody presses.

type Props = { /** no: of the bill. entry: ref of what is in the queue and is no bill. */ of: { bill: number; no: string | null } | { entry: string }; rights: string; /** Only for who may print labels. */ printer?: Giver | undefined }

const checkWords: Record<string, string> = {
  time_wrong: 'เวลาที่พิมพ์อาจไม่ถูก เพราะเครื่องบอกเวลาที่ใช้ไม่ได้',
  clock_other: 'ตอนส่งฉลาก นาฬิกาของเครื่องไม่ตรงกับเซิร์ฟเวอร์ เวลาที่พิมพ์จึงอาจไม่ถูก',
  staff_unknown: 'ไม่รู้ว่าใครพิมพ์',
  staff_not_here: 'คนที่พิมพ์ไม่ใช่คนของสาขานี้ตอนนั้น หรือไม่รู้ว่าเป็นใคร',
  staff_closed: 'คนที่พิมพ์ถูกปิดใช้งานไปแล้วตอนนั้น',
  staff_changed: 'มีคนแก้ข้อมูลหรือสิทธิ์ของคนที่พิมพ์หลังจากนั้น จึงตรวจสิทธิ์ไม่ได้',
  staff_no_right: 'คนที่พิมพ์ไม่มีสิทธิ์ขายตอนนั้น',
  bill_other: 'มีเนื้อหามากกว่าหนึ่งแบบมาด้วยเลขภายในเดียวกับบิลนี้ ฉลากอาจเป็นของรายการในอีกแบบ',
}
const nowWords: Partial<Record<LabelNow, string>> = { changed: 'ฉลากที่ร้านใช้ตอนนี้ข้อความไม่เหมือนดวงนี้', to_choose: 'ข้อมูลยาหรือฉลากที่ร้านใช้เปลี่ยนไป ร้านต้องเลือกฉลากของยานี้ใหม่', not_chosen: 'ตอนนี้ร้านเลือกฉลากอื่นให้ยานี้', gone: 'ฉลากต้นทางของดวงนี้ไม่ใช้กับยานี้แล้ว' }
const typedName = (typed: string) => (hasCode(typed) ? 'มีเลขเหมือน Barcode จึงไม่ใช้เป็นชื่อ' : tooLong(typed, 100))
const ageOf = ({ years, months }: { years: number | null; months: number | null }) => [years !== null && `${years} ปี`, months !== null && `${months} เดือน`].filter(Boolean).join(' ')
const whom = ({ person, isPersonHidden, isPersonRemoved }: LabelPrint) =>
  isPersonHidden ? 'ชื่อหรืออายุผู้รับยาซ่อนอยู่ เพราะคุณไม่มีสิทธิ์ดู' : isPersonRemoved ? 'ชื่อและอายุผู้รับยาถูกลบแล้ว' : `${called(person?.name ?? null) ? `ผู้รับยา ${called(person!.name)}` : 'ไม่ได้ใส่ชื่อผู้รับยาตอนพิมพ์'}${person && ageOf(person) ? ` · อายุ ${ageOf(person)}` : ''}`
const onLabel = (p: LabelPrint, l: PrintedLabel, taker: string): OnLabel => ({
  shop: p.shopName ?? '', address: p.shopAddress ?? '', phone: p.shopPhone ?? '', day: p.day ?? '', taker, drug: l.drug, generic: l.generic ?? '', strength: l.strength ?? '', quantity: l.quantity ?? '', pharmacist: p.pharmacist ?? '',
  texts: { used_for: l.usedFor ?? '', dose: l.dose ?? '', frequency: l.frequency ?? '', meal: l.meal ?? '', warning: l.warning ?? '' },
})
type OnPaper = { on: OnLabel; size: number }
/** What came of the last press, told next to the label that was pressed. */
type Told = { of: PrintedLabel; is: 'opened' | 'refused' | 'changed'; isUnkept: boolean }
type Again = (p: LabelPrint, l: PrintedLabel, its: OnPaper) => void

export function BillLabels({ of, rights, printer }: Props) {
  const [isOpen, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: [...('bill' in of ? getGetBillLabelsQueryKey(of.bill) : getGetKeptLabelsQueryKey({ ref: of.entry })), rights], enabled: isOpen, gcTime: 0, retry: false, networkMode: 'always', refetchOnWindowFocus: false, refetchOnReconnect: false,
    queryFn: ({ signal }): Promise<Labels> => { const how = { signal: AbortSignal.any([signal, inTime()]) }; return 'bill' in of ? loaded(getBillLabels(of.bill, how)) : loaded(getKeptLabels({ ref: of.entry }, how)) },
  })
  /** Only for as long as it is what the screen says. of: all that was there then. null: there was one. */
  const [paper, setPaper] = useState<(OnPaper & { of: Labels | undefined }) | null>()
  const names = useRef(0)
  const onTyped = () => { names.current++; setPaper((was) => was && null) }
  const [told, setTold] = useState<Told>()
  const [isBusy, setBusy] = useState(false)
  const isHere = useRef(true)
  useEffect(() => { isHere.current = true; return () => { isHere.current = false } }, [])

  /** The same way as a label of the page to sell on: kept first, and undone when the page to print on never opened. */
  const again: Again = async (p, l, its) => {
    if (isBusy || !printer || !('bill' in of)) return
    setBusy(true)
    const [name, age] = [its.on.taker || null, { years: p.person?.years ?? null, months: p.person?.months ?? null }]
    const { line, drug, generic, strength, quantity, usedFor, dose, frequency, meal, warning, edited, code, release, isChecked } = l
    const typed = names.current
    const isWithBill = await printKept(async (prints) => {
      const here = await prints.here()
      if (!here || 'is' in here || here.shopId !== printer.shopId) return null
      return prints.keep(here, {
        bill: p.billEventId, ...(of.no && { no: of.no }), at: printer.now(), isBeforeSale: false,
        sheet: { staffId: printer.staffId, epoch: here.epoch, setAt: new Date(here.setAt).toISOString(), shopName: p.shopName, shopAddress: p.shopAddress, shopPhone: p.shopPhone, day: p.day, pharmacist: p.pharmacist, person: name || age.years !== null || age.months !== null ? { name, ...age } : null },
        labels: [{ line, isReprint: true, drug, generic, strength, quantity, usedFor, dose, frequency, meal, warning, edited, code, release, isChecked }],
      })
    }, (isKept) => {
      if (!isHere.current) return false
      const isSame = typed === names.current
      flushSync(() => { setTold(undefined); setBusy(false); if (isSame) setPaper({ ...its, of: data }) }) // on the paper before the browser reads it
      const isOpened = isSame && openPrint()
      setTold({ of: l, is: isOpened ? 'opened' : isSame ? 'refused' : 'changed', isUnkept: !isKept })
      return isOpened
    })
    if (!isWithBill) setTold((was) => was && { ...was, isUnkept: true })
  }
  const isStray = useStray()
  return (
    <Part title="ฉลากที่พิมพ์ไว้">
      <div ref={box} tabIndex={-1} onKeyDown={(event) => { if (isStray(event) && event.target instanceof HTMLButtonElement && (event.key === 'Enter' || event.key === ' ')) event.preventDefault() }} className="flex flex-col gap-4 wrap-anywhere">
        {!isOpen && <><p className="text-sm">การเปิดดูชื่อหรืออายุผู้รับยาลงร่องรอยไว้ว่าใครเปิด</p><div><Button variant="outline" onClick={() => { box.current?.focus(); setOpen(true) }}>เปิดดูฉลากที่พิมพ์ไว้</Button></div></>}
        {isOpen && !data && !error && <p role="status">กำลังโหลด…</p>}
        {error && <Notice kind="unknown" title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => void refetch()}>ลองใหม่</Button>}>เปิดฉลากที่พิมพ์ไว้ไม่ได้{!problemOf(error).code && ' ฉลากเก็บอยู่ที่เซิร์ฟเวอร์ จึงต้องต่อเซิร์ฟเวอร์ให้ได้ก่อน'}</Notice>}
        {data?.prints.length === 0 && <p>เซิร์ฟเวอร์ไม่มีฉลากของบิลนี้ แต่อาจเคยพิมพ์ เช่น เครื่องที่พิมพ์ยังไม่ได้ส่งมา หรือเก็บไว้ไม่ได้ตอนพิมพ์</p>}
        {data?.isVoid && data.prints.length > 0 && <Notice kind="warn" title="บิลนี้ถูกยกเลิกแล้ว">ดูให้แน่ก่อนพิมพ์ซ้ำ ว่ายังต้องใช้ฉลากนี้</Notice>}
        {data?.prints.map((p, i) => <OnePrint key={i} n={i + 1} its={p} returned={data.returnedLines} isBusy={isBusy} told={told} onTyped={onTyped} onAgain={printer && 'bill' in of ? again : undefined} />)}
      </div>
      {paper !== undefined && createPortal(paper && paper.of === data ? <div className="paper on-label"><LabelPaper on={paper.on} size={paper.size} /></div> : <div className="paper"><p>ยังไม่ใช่ฉลาก กดปุ่ม “พิมพ์ซ้ำดวงนี้” ในรายละเอียดบิล</p></div>, document.body)}
    </Part>
  )
}

function OnePrint({ n, its, returned, isBusy, told, onTyped, onAgain }: { n: number; its: LabelPrint; returned: readonly number[]; isBusy: boolean; told: Told | undefined; onTyped: () => void; onAgain: Again | undefined }) {
  const [typed, setTyped] = useState('')
  const wrong = typedName(typed)
  const name = its.person?.name ?? ''
  return (
    <section aria-label={`พิมพ์ครั้งที่ ${n}`} className="flex flex-col gap-3 rounded-lg border border-border p-4">
      <div>
        <h4 className="font-semibold">ครั้งที่ {n} · {its.printedAt ? formatDateTime(its.printedAt) : `ไม่ทราบเวลาที่พิมพ์ เซิร์ฟเวอร์ได้รับ ${formatDateTime(its.receivedAt)}`}{its.isBeforeSale && ' · พิมพ์ก่อนรับเงิน'}</h4>
        <p className="text-sm">คนพิมพ์ {called(its.staffName) || UNKNOWN} · เครื่อง {called(its.deviceName) || UNKNOWN}</p>
        <p>{whom(its)}</p>
      </div>
      {its.checks.length > 0 && <Notice kind="warn" quiet title="มีเรื่องที่อาจไม่ถูก"><ul className="list-disc pl-5">{its.checks.map((why) => <li key={why}>{checkWords[why] ?? `เหตุที่หน้าจอนี้ยังไม่มีคำอธิบาย (${why})`}</li>)}</ul></Notice>}
      {onAgain && !name && <TextField label="ชื่อผู้รับยา" hint="ไม่มีชื่อบนฉลากนี้ ใส่ก่อนพิมพ์ซ้ำ หรือเว้นไว้เขียนมือ" error={wrong} autoComplete="off" spellCheck={false} value={typed} onChange={(text) => { setTyped(text); onTyped() }} />}
      {its.labels.map((l, i) => <OneLabel key={i} its={l} now={its.now[i]} on={onLabel(its, l, name || (wrong ? '' : typed.trim()))} isBack={l.line !== null && returned.includes(l.line)} isBusy={isBusy} told={told?.of === l ? told : undefined} why={wrong && 'แก้ชื่อผู้รับยาก่อน'} onAgain={onAgain && ((paper) => onAgain(its, l, paper))} />)}
    </section>
  )
}

type OneLabelProps = { its: PrintedLabel; now: LabelNow | undefined; on: OnLabel; isBack: boolean; isBusy: boolean; told: Told | undefined; why: string | undefined; onAgain: ((its: OnPaper) => void) | undefined }
function OneLabel({ its, now, on, isBack, isBusy, told, why, onAgain }: OneLabelProps) {
  const [size, setSize] = useState<number | null>()
  const { drug, line, copies, isReprint, isChecked, code, edited } = its
  return (
    <div role="group" aria-label={`ฉลาก ${drug}`} className="flex flex-wrap items-start gap-4 border-t border-border pt-3">
      <LabelPreview on={on} size={size ?? null} onFit={setSize} />
      <div className="flex min-w-60 flex-1 basis-60 flex-col items-start gap-2">
        <p className="flex flex-wrap items-center gap-2 text-sm">
          {code === null ? <StatusBadge kind="unknown">คนพิมพ์เขียนเองทั้งดวง</StatusBadge> : isChecked ? <StatusBadge kind="done">ตอนพิมพ์ตรวจแล้ว</StatusBadge> : <StatusBadge kind="unknown">ตอนพิมพ์ยังไม่ตรวจ</StatusBadge>}
          {[line === null ? 'ไม่รู้ว่าเป็นรายการใดของบิล' : `รายการที่ ${line}`, isReprint && 'พิมพ์ซ้ำ', copies > 1 && `${copies} ดวง`].filter(Boolean).join(' · ')}
        </p>
        {code !== null && edited.length > 0 && <p className="text-sm">คนพิมพ์แก้ช่อง {edited.map((field) => fieldWords[field] ?? field).join(' · ')}</p>}
        {isBack && <Notice kind="warn" quiet title="รายการนี้มีของคืนแล้ว">อาจคืนบางส่วนหรือทั้งหมด ดูที่การคืนสินค้าก่อนพิมพ์ซ้ำ</Notice>}
        {now && nowWords[now] && <Notice kind="warn" quiet title={nowWords[now]}>พิมพ์ซ้ำได้ข้อความเดิม โปรแกรมไม่เปลี่ยนให้ อ่านทวนก่อนใช้</Notice>}
        {code !== null && !(now && (now === 'same' || nowWords[now])) && <p className="text-sm">เทียบกับฉลากที่ร้านใช้ตอนนี้ไม่ได้</p>}
        {onAgain && (line === null ? <p className="text-sm">พิมพ์ซ้ำจากบิลนี้ไม่ได้ เพราะยาอาจถูกเอาออกก่อนรับเงิน</p>
          : <Button variant="outline" aria-label={`พิมพ์ซ้ำ ${drug}`} busy={isBusy} disabledReason={why ?? (size === null ? 'ข้อความยาวเกินดวง ใส่ชื่อให้สั้นลง' : undefined)} onClick={() => onAgain({ on, size: size ?? smallest })}><Printer className="size-5" />พิมพ์ซ้ำดวงนี้</Button>)}
        {told?.is === 'changed' && <Notice kind="warn" title="ยังไม่ได้พิมพ์ เพราะแก้ชื่อระหว่างเตรียมพิมพ์">อ่านทวน แล้วกดพิมพ์ซ้ำอีกครั้ง</Notice>}
        {told?.is === 'refused' && <Notice kind="warn" title="เบราว์เซอร์ไม่เปิดหน้าต่างพิมพ์">ฉลากเดิมยังอยู่ กดพิมพ์ซ้ำอีกครั้ง</Notice>}
        {told?.is === 'opened' && told.isUnkept && <Notice kind="warn" title="การพิมพ์ซ้ำครั้งนี้จะไม่อยู่กับบิล">พิมพ์ได้ตามปกติ แต่เก็บลงเครื่องนี้ไม่ได้ ถ้าต้องมีไว้ดูภายหลัง ให้เก็บสำเนากระดาษไว้</Notice>}
        <p role="status" className="text-sm empty:absolute">{told?.is === 'opened' && 'เปิดหน้าต่างพิมพ์ให้แล้ว โปรแกรมไม่รู้ว่ากระดาษออกหรือไม่ ถ้าไม่ออก ตรวจเครื่องพิมพ์ก่อน จากนั้นกดพิมพ์ซ้ำอีกครั้ง'}</p>
      </div>
    </div>
  )
}
