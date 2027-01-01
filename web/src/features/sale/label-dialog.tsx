import { Printer, X } from 'lucide-react'
import { Fragment, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react'
import { createPortal, flushSync } from 'react-dom'
import type { KeptBill } from '@/local/bill'
import { printKept, spotsOf, type Print, type Spot } from '@/local/label-print'
import { shopOnLabel } from '@/local/label-shop'
import { labelStore, type LabelsHere, type TickList } from '@/local/label-store'
import { doseFrom, fieldWords, isOfShop, noLabelWords, whoFor, type DrugLabel, type LabelLineField } from '@/local/label-words'
import type { LabelDraft, Taker } from '@/local/open-bill'
import { receiptStore } from '@/local/receipt'
import type { SaleSet } from '@/local/sale-data'
import { openStore, type Store } from '@/local/store'
import { unlockStore } from '@/local/unlock-store'
import { countOf, plainText, tooLong } from '@/ui/answers'
import { Button, IconButton } from '@/ui/button'
import { formatDate, formatDateTime } from '@/ui/dates'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/ui/dialog'
import { SelectField, TextField } from '@/ui/form-fields'
import { Notice, StatusBadge } from '@/ui/notice'
import { UNKNOWN } from '@/ui/unknown'
import { ageOf, mostWithMonths } from './history-dialog'
import { codeWords, hasCode } from './history-words'
import { asksAge, choicesOf, drugsIn, textsOf, type Texts, type ToLabel } from './label-choice'
import { LabelPaper, LabelPreview, smallest, type OnLabel } from './label-paper'
import { openPrint } from './receipt-dialog'
import { useStray } from './use-scans'
import { WarningPicker } from './warning-picker'

// The labels of a bill that was sold, on the screen and on paper, through the page to print on of the browser (test/scenarios/LBL-01.md). Also of a cart before the payment (cart-labels.tsx). What is typed
// here is for this once: it changes no bill and no label. Before the payment it stays with the cart, in memory, and otherwise it goes with the dialog. Only what is printed is kept (label-print.ts).

const unknownWords: Record<Extract<LabelsHere, { is: 'unknown' }>['because'], string> = {
  not_kept: 'เครื่องนี้ยังไม่ได้รับฉลากจากเซิร์ฟเวอร์',
  unread: 'อ่านฉลากที่เก็บในเครื่องนี้ไม่ได้',
  other_product: 'ข้อมูลสินค้าในเครื่องนี้ไม่ตรงกับในบิลหรือกับฉลากที่เก็บไว้',
}
const own = 'เขียนวิธีใช้เอง'
const untouched: LabelDraft = { picks: {}, edits: {}, wroteFor: {} }
const fields: readonly LabelLineField[] = ['used_for', 'dose', 'frequency', 'meal', 'warning']
const dayLong = 24 * 3_600_000
const mustHave: readonly LabelLineField[] = ['used_for', 'dose', 'frequency']
/** What is kept on a device may be anything. A number in it is meant to be there, such as that of a phone. */
const kept = (x: unknown) => (typeof x === 'string' ? x.trim() : '')
/** What is typed here: a code of a scanner is no words for a label. */
const said = (typed: string) => (hasCode(typed) ? '' : typed.trim())
const orNull = (text: string) => text || null
const lacks = (all: readonly [name: string, value: string][]) => all.filter(([, value]) => !value).map(([name]) => name)

/** Whoever is on duty on this device and counts on the day of the bill. mayBeAuto: they were there at that time, and nobody left since who may have been the one. Nobody when that cannot be known. */
async function signersOf(opened: Store, set: SaleSet, soldAt: number) {
  const duty = unlockStore(opened)
  const [{ pharmacists }, now] = await Promise.all([shopOnLabel(duty, set, soldAt), duty.duty()])
  return (pharmacists ?? []).map((each) => ({ ...each, mayBeAuto: 'on' in now && !((now.leftAt ?? -Infinity) >= soldAt) && !!now.on?.some(({ staffId, since }) => staffId === each.id && since <= soldAt) }))
}

/** Why there is no text yet, and what to do. */
function whyNone(here: LabelsHere, { exact, unsure, isLeftOut }: ReturnType<typeof choicesOf>, isNoAge: boolean): [title: string, text: string] {
  if (here.is === 'unknown') return [unknownWords[here.because], own]
  if (isNoAge && (isLeftOut || exact.length || unsure.length)) return ['อ่านอายุไม่ได้ จึงยังไม่ใช้ฉบับใด', 'แก้หรือล้างช่องอายุก่อน']
  if (here.isToChooseAgain) return ['ต้องเลือกฉลากของยานี้ใหม่', `ข้อมูลยาหรือฉลากที่ร้านใช้เปลี่ยนไป ระหว่างนี้${exact.length || unsure.length ? 'เลือกฉบับที่ตรงกับคนใช้ยาและอาการเอง' : own}`]
  if (here.chosen === null && (exact.length || unsure.length)) return ['เครื่องนี้ยังไม่รู้ว่าร้านเลือกฉลากใดให้ยานี้', 'ร้านเพิ่งเปลี่ยนฉลากที่เลือก ระหว่างนี้เลือกฉบับที่ตรงกับคนใช้ยาและอาการเอง']
  if (exact.length) return [`มี ${exact.length} ฉบับ โปรแกรมไม่เลือกให้`, 'เลือกฉบับที่ตรงกับคนใช้ยาและอาการ']
  if (unsure.length) return ['ตรงตัวยา แต่ยังยืนยันความแรงไม่ได้', 'อ่านชื่อฉลากเทียบกับกล่องแล้วเลือกเอง']
  if (isLeftOut) return ['ไม่มีฉลากสำหรับอายุนี้', `ใช้ฉลากของอายุอื่นแทนไม่ได้ ${own}`]
  return here.noneBecause ? noLabelWords[here.noneBecause] : ['ไม่มีฉลากของยานี้', own]
}

/** now: by the clock that bills are sold by. by: who is here, and so prints. labels: of the cart that this is or was. keys, spots: of its lines, before the payment. round: another one each time that somebody else takes the drug. onDraft: only of a cart, which has what is typed: once it goes there, it is gone here. whyNotYet: by the key of a line, why it cannot be sold as it is now. */
export interface LabelDialogProps { bill: ToLabel; set: SaleSet; now: () => number; by?: number | undefined; taker?: Taker | undefined; labels?: { keys?: readonly number[]; spots?: readonly Spot[]; round?: string; draft?: LabelDraft | undefined }; onDraft?: (draft: LabelDraft) => void; whyNotYet?: (key: number) => string; focusAfter: () => HTMLElement | null; onClose: () => void; /** What was scanned over this. */ children?: ReactNode }
export function LabelDialog({ bill, set, now, by, taker, labels: ofCart, onDraft, whyNotYet, focusAfter, onClose, children }: LabelDialogProps) {
  const drugs = useMemo(() => drugsIn(bill, set), [bill, set])
  const { shop, soldAt, no } = bill.content
  const [read, setRead] = useState<{ labels: ReadonlyMap<number, LabelsHere>; signers: Awaited<ReturnType<typeof signersOf>>; oldSince: number | undefined; toTick: TickList | null }>()
  const clock = useRef(now)
  useEffect(() => {
    let turn = 0
    const opened = openStore()
    const store = labelStore(opened)
    // Now, and again as soon as others are kept.
    const stop = opened.watch(['labels'], () => {
      const mine = ++turn
      const texts = Promise.all(drugs.map(async ({ at, product }): Promise<[number, LabelsHere]> => [at, product ? await store.read(set, product.id) : { is: 'unknown', because: 'other_product' }]))
      void Promise.all([texts, signersOf(opened, set, Date.parse(soldAt ?? '')).catch(() => []), store.toTick(set)])
        .then(([all, signers, toTick]) => { if (mine === turn) setRead({ labels: new Map(all), signers, oldSince: all.flatMap(([, its]) => (its.is === 'known' && clock.current() - its.asOf > dayLong ? [its.asOf] : []))[0], toTick }) })
    })
    return () => { turn = -1; stop(); opened.db.close() }
  }, [drugs, set, soldAt])
  const { labels, signers = [], oldSince, toTick = null } = read ?? {}
  /** The drug and label that somebody chooses warnings for, and for whom. With another one, or after the answers went (LBL-01/S38), what was ticked goes too. */
  const [picking, setPicking] = useState<{ key: string; person: string }>()
  // Measured again with the letters that it is printed in: until they are here, others stand there.
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    const { fonts } = document as Partial<Document>
    fonts?.addEventListener('loadingdone', redraw)
    return () => fonts?.removeEventListener('loadingdone', redraw)
  }, [])

  const [alone, setAlone] = useState(ofCart?.draft ?? untouched)
  const draft = onDraft ? (ofCart?.draft ?? untouched) : alone
  const write = (its: Partial<LabelDraft>) => (onDraft ?? setAlone)({ ...draft, ...its })
  /** picks: of each drug: the code of the label that somebody chose, or '' for none. edits: by drug and label: what was written over one for adults never comes back for a child. wroteFor: the age and the name that were typed when somebody wrote a field, or read it again. */
  const { picks, edits, wroteFor, ticked = {} } = draft
  const name = draft.name ?? taker?.name ?? ''
  const typed = { years: draft.years ?? `${taker?.age?.years ?? ''}`, months: draft.months ?? `${taker?.age?.months ?? ''}` }
  const age = ageOf(typed.years, typed.months)
  const [only, ...others] = signers
  const auto = only && !others.length && only.mayBeAuto ? `${only.id}` : ''
  const signer = signers.find(({ id }) => `${id}` === (draft.signer ?? auto))

  const ageNow = `${typed.years.trim()} ${typed.months.trim()}`
  const forNow = [ageNow, name.trim()] as const
  const person = JSON.stringify([...forNow, !!ofCart?.draft, ofCart?.round])
  const isOld = (its: LabelDraft['wroteFor'][string] | undefined) => !its || its[0] !== ageNow || (!!its[1] && its[1] !== forNow[1])
  /** What stood in the field as somebody came into it. A scanner types into it, and then that is there again. */
  const from = useRef<{ at: string; text: string; wroteFor?: LabelDraft['wroteFor'][string] | undefined }>(undefined)
  /** With another name what was written before there was one is of the name that stood there. */
  const rename = (text: string) => { const before = from.current?.at === 'name' ? from.current.text : ''; write({ name: text, wroteFor: Object.fromEntries(Object.entries(wroteFor).map(([at, [years, who]]) => [at, [years, who || before]])) }) }
  const [sizes, setSizes] = useState<Readonly<Record<number, number | null>>>({})
  const fit = (at: number, size: number | null) => setSizes((was) => (was[at] === size ? was : { ...was, [at]: size }))
  /** Those that are on the paper, only for as long as they are as they were kept. */
  const [out, setOut] = useState<{ at: readonly number[]; as: string }>()
  const [told, setTold] = useState<'opened' | 'refused' | 'changed'>()
  const [isUnkept, setUnkept] = useState(false)
  /** Between the press and the page to print on. */
  const [isKeeping, setKeeping] = useState(false)
  const isHere = useRef(true)
  useEffect(() => { isHere.current = true; return () => { isHere.current = false } }, [])

  // A name that came with the bill, and a text of a label that nobody changed, are as they are.
  const isNameLong = draft.name !== undefined && !!tooLong(name, 100)
  const day = formatDate(soldAt ?? null)
  const ofBill = { shop: kept(shop?.name), address: kept(shop?.addressShort), phone: kept(shop?.phone), day: day === UNKNOWN ? '' : day, taker: said(name), pharmacist: signer?.name ?? '' }
  const all = drugs.map((drug) => {
    const { line, product, at: index } = drug
    const here = labels?.get(drug.at)
    const at = ofCart?.keys?.[drug.at] ?? drug.at
    const choices = choicesOf(here, age)
    const offered = [...choices.exact, ...choices.unsure]
    // What somebody wrote for this age stays when the shop chooses another one meanwhile, also what stands on no label.
    const isWritten = (code: string) => fields.some((field) => (code ? edits[`${at} ${code}`]?.[field] !== undefined : edits[`${at} `]?.[field]?.trim()) && [wroteFor[`${at} ${code} ${field}`]?.[0], field === 'warning' && ticked[`${at} ${code}`]?.age].includes(ageNow))
    const pick = picks[at] ?? ['', ...offered.map(({ code }) => code)].find(isWritten)
    const label = offered.find(({ code }) => code === pick) ?? (pick === '' ? undefined : choices.auto)
    const key = `${at} ${label?.code ?? ''}`
    const written = { ...textsOf(label), ...edits[key] }
    const texts = Object.fromEntries(fields.map((field) => [field, said(written[field])])) as Texts
    const generic = kept(product?.genericName)
    const on: OnLabel = { ...ofBill, drug: kept(line.name) || `ชื่อยา${UNKNOWN}`, generic, strength: kept(product?.strengthText), quantity: line.qty > 0 && kept(line.unitName) ? `${line.qty.toLocaleString('en-US')} ${kept(line.unitName)}` : '', texts }
    const missing = lacks([['ความแรง', on.strength], ['จำนวน', on.quantity], ...mustHave.map((field): [string, string] => [fieldWords[field], texts[field]])])
    const unused = fields.filter((field) => hasCode(written[field])).map((field) => fieldWords[field])
    const size = sizes[at]
    // What somebody wrote for whoever takes it never stays off the paper without a word.
    const long = fields.filter((field) => edits[key]?.[field] !== undefined && tooLong(written[field]))
    const why = size === null || long.length ? 'ตัดข้อความให้สั้นลงก่อน' : unused.length ? `แก้ช่อง ${unused.join(' · ')} ก่อน` : isNameLong ? 'ตัดชื่อผู้รับยาให้สั้นลงก่อน' : undefined
    const old = fields.filter((field) => edits[key]?.[field]?.trim() && isOld(wroteFor[`${key} ${field}`]))
    const isUnchecked = !!ticked[key]?.unchecked.some((words) => plainText(written.warning).includes(plainText(words)))
    return { ...drug, at, index, here, choices, label, key, written, isUnchecked, on, missing, size, long, hasCodes: unused.length > 0, why, unused: [...(hasCode(name) ? ['ชื่อผู้รับยา'] : []), ...unused], old }
  })
  const missing = all.some(({ isOfLaw }) => isOfLaw) ? lacks([['ชื่อร้าน', ofBill.shop], ['ที่อยู่ร้าน', ofBill.address], ['เบอร์โทรร้าน', ofBill.phone], ['วันที่', ofBill.day], ['ชื่อผู้รับยา', ofBill.taker], ['ชื่อเภสัชกร', ofBill.pharmacist]]) : []
  const stopped = all.find(({ why }) => why)
  /** Another word, name, age, person, label or bill is another paper. */
  const asKept = (these: typeof all) => JSON.stringify([bill.id, person, these.map(({ key, on }) => [key, on])])
  const papers = out ? all.filter(({ at }) => out.at.includes(at)) : []
  const isAsKept = !!out && asKept(papers) === out.as
  if (out && !isAsKept) setOut(undefined)
  const isOnPaper = useRef(false)
  useLayoutEffect(() => { isOnPaper.current = isAsKept }, [isAsKept])
  if (picking && labels && !(picking.person === person && all.some(({ key }) => key === picking.key))) setPicking(undefined)

  /** What goes with the bill: all that is on these labels, and nothing else. */
  function printOf(these: typeof all): Print {
    const spots = ofCart?.spots ?? spotsOf(bill.content.lines)
    const whom = { name: orNull(ofBill.taker), years: age?.years ?? null, months: age?.months ?? null }
    return {
      bill: bill.id, round: ofCart?.round, at: now(), isBeforeSale: no === null,
      sheet: { staffId: by ?? null, epoch: set.epoch, setAt: new Date(set.serverTime).toISOString(), shopName: orNull(ofBill.shop), shopAddress: orNull(ofBill.address), shopPhone: orNull(ofBill.phone), day: orNull(ofBill.day), pharmacist: orNull(ofBill.pharmacist), person: whom.name || whom.years !== null ? whom : null },
      labels: these.map(({ on, label, index }) => {
        const [{ used_for: usedFor, dose, frequency, meal, warning }, before] = [on.texts, textsOf(label)]
        return {
          line: no === null ? null : index + 1, spot: spots[index]!, drug: on.drug, generic: orNull(on.generic), strength: orNull(on.strength), quantity: orNull(on.quantity),
          usedFor: orNull(usedFor), dose: orNull(dose), frequency: orNull(frequency), meal: orNull(meal), warning: orNull(warning), edited: fields.filter((field) => on.texts[field] !== before[field]),
          code: label?.code ?? null, release: label?.release ?? null, isChecked: label?.isChecked ?? null,
        }
      }),
    }
  }
  async function print(which: readonly number[]) {
    const these = all.filter(({ at, why }) => which.includes(at) && !why)
    if (isKeeping || !these.length) return
    setKeeping(true)
    const [its, next] = [printOf(these), { at: these.map(({ at }) => at), as: asKept(these) }]
    const isWithBill = await printKept((prints) => prints.keep(set, its), (isKept) => {
      if (!isHere.current) return false
      // On the paper before the browser reads it. What changed meanwhile was not kept, and is not on it.
      flushSync(() => { setTold(undefined); setUnkept(!isKept); setKeeping(false); setOut(next) })
      const isOpened = isOnPaper.current && openPrint()
      setTold(isOpened ? 'opened' : isOnPaper.current ? 'refused' : 'changed')
      return isOpened
    })
    if (!isWithBill) setUnkept(true)
  }
  const isStray = useStray()
  const number = (of: 'years' | 'months', label: string, most: number) =>
    <TextField label={label} error={hasCode(typed[of]) ? codeWords : (countOf(typed[of]) ?? (typed[of].trim() ? Infinity : 0)) > most ? `0 ถึง ${most}` : undefined} inputMode="numeric" autoComplete="off" maxLength={100} value={typed[of]} onChange={(text) => write(of === 'years' && !text.trim() ? { years: text, months: '' } : { [of]: text })} />
  return (
    <Dialog open onOpenChange={(_, { reason }) => { if (reason !== 'outside-press') onClose() }}>
      <DialogContent startAtTop className="sm:max-w-[60rem]!" finalFocus={focusAfter} onKeyDown={(event) => { if (isStray(event) && event.target instanceof HTMLButtonElement && (event.key === 'Enter' || event.key === ' ')) event.preventDefault() }}>
        <DialogHeader>
          <DialogTitle className="min-w-0 flex-1 text-lg font-semibold">ฉลากยา</DialogTitle>
          <IconButton label="ปิด" onClick={onClose}><X className="size-5" /></IconButton>
        </DialogHeader>
        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 py-4 wrap-anywhere">
          {children}
          {told === 'refused' && <Notice kind="warn" title="เบราว์เซอร์ไม่เปิดหน้าต่างพิมพ์">บิลยังอยู่และขายต่อได้ กดพิมพ์อีกครั้ง{no !== null && ' หรือโหลดหน้าใหม่แล้วเปิดฉลากยาล่าสุด'}</Notice>}
          {told === 'changed' && <Notice kind="warn" title="ยังไม่ได้พิมพ์ เพราะข้อมูลบนฉลากเปลี่ยนระหว่างเตรียมพิมพ์">อ่านทวน แล้วกดพิมพ์อีกครั้ง</Notice>}
          {told === 'opened' && isUnkept && <Notice kind="warn" title="ฉลากที่พิมพ์ครั้งนี้จะไม่อยู่กับบิล">พิมพ์ได้ตามปกติ แต่เก็บลงเครื่องนี้ไม่ได้ ถ้าต้องมีไว้ดูภายหลัง ให้เก็บสำเนากระดาษไว้</Notice>}
          <DialogDescription className="text-sm text-muted-foreground">{no === null ? `ยังไม่รับเงิน จึงยังไม่มีเลขบิล · วันที่บนฉลาก ${day} · ที่แก้ในหน้านี้ยังอยู่เมื่อเปิดฉลากหลังรับเงินบิลนี้` : `บิล ${no} · ${formatDateTime(soldAt ?? null)} · ที่แก้ในหน้านี้ใช้กับการพิมพ์ครั้งนี้เท่านั้น`}</DialogDescription>
          <div className="grid items-start gap-3 sm:grid-cols-[2fr_2fr_1fr_1fr]">
            <TextField label="ชื่อผู้รับยา" hint="เว้นไว้เขียนมือได้" error={hasCode(name) ? codeWords : isNameLong ? tooLong(name, 100) : undefined} autoComplete="off" spellCheck={false} value={name} onFocus={() => { from.current = { at: 'name', text: name.trim() } }} onChange={rename} />
            {signers.length > 0 && <SelectField label="เภสัชกรที่เซ็น" options={[['', 'เว้นไว้เขียนมือ'], ...signers.map((s): [string, string] => [`${s.id}`, s.name])]} value={signer ? `${signer.id}` : ''} onChange={(id) => write({ signer: id })} />}
            {number('years', 'อายุ (ปี)', 150)}
            {typed.years.trim() !== '' && (countOf(typed.years) ?? Infinity) <= mostWithMonths && number('months', 'เดือน', 11)}
          </div>
          {missing.length > 0 && <Notice kind="warn" title={`ทุกดวงยังขาด ${missing.join(' · ')}`}>เว้นบรรทัดไว้ให้เขียนมือแล้ว ยาอันตรายและยาควบคุมพิเศษต้องมีครบก่อนส่งมอบ</Notice>}
          {oldSince !== undefined && <p className="text-sm">ข้อความฉลากในเครื่องนี้มาจากเซิร์ฟเวอร์ครั้งล่าสุดเมื่อ {formatDateTime(new Date(oldSince).toISOString())} น. อาจมีฉบับใหม่กว่า</p>}
          {!labels && <p role="status">กำลังอ่านฉลากในเครื่องนี้…</p>}
          {labels && all.map(({ at, line, here, choices, label, key, written, isUnchecked, on, size, long, hasCodes, missing: lacking, why, unused, old, isOfLaw }) => here && (
            <section key={at} aria-label={on.drug} className="flex flex-col gap-3 border-t border-border pt-4">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-semibold">{on.drug}</h3>
                {size === null || long.length ? <StatusBadge kind="block">ข้อความยาวเกินดวง</StatusBadge> : isNameLong ? <StatusBadge kind="block">ชื่อผู้รับยายาวเกิน</StatusBadge> : unused.length ? <StatusBadge kind={why ? 'block' : 'warn'}>{`แก้ช่อง ${unused.join(' · ')}`}</StatusBadge> : lacking.length ? <StatusBadge kind="warn">{`ขาด ${lacking.join(' · ')}`}</StatusBadge> : <StatusBadge kind={label?.note ? 'warn' : 'done'}>{label?.note ? 'พร้อมพิมพ์ · อ่านหมายเหตุก่อน' : 'พร้อมพิมพ์'}</StatusBadge>}
              </div>
              <div className="flex flex-wrap items-start gap-4">
                <div className="flex flex-col items-start gap-2">
                  <LabelPreview on={on} size={size ?? null} onFit={(its) => fit(at, its)} />
                  {all.length > 1 && <Button variant="outline" aria-label={`พิมพ์ดวงนี้ ${on.drug}`} disabledReason={why} busy={isKeeping} onClick={() => void print([at])}><Printer className="size-5" />พิมพ์ดวงนี้</Button>}
                </div>
                <div className="flex min-w-60 flex-1 basis-80 flex-col gap-3">
                  {whyNotYet?.(at) && <Notice kind="warn" title="ยังขายยานี้ไม่ได้">{whyNotYet(at)} · พิมพ์ได้ แต่อย่าเพิ่งส่งมอบ</Notice>}
                  {choices.exact.length + choices.unsure.length > 0 && (
                    <SelectField label="ข้อความจาก" value={label?.code ?? ''} onChange={(code) => write({ picks: { ...picks, [at]: code } })}
                      options={[['', own], ...[...choices.exact, ...choices.unsure].map((each): [string, string] => [each.code, `${isOfShop(each) ? 'ฉลากของร้าน · ' : ''}${each.name} · ${whoFor(each)}`])]} />
                  )}
                  {label ? <About label={label} isUnsure={choices.unsure.includes(label)} isAgeMissing={!age && asksAge(label, here)} /> : picks[at] !== '' && <Notice kind="unknown" title={whyNone(here, choices, age === undefined)[0]}>{whyNone(here, choices, age === undefined)[1]}</Notice>}
                  {isUnchecked && <p className="flex flex-wrap items-center gap-2 text-sm"><StatusBadge kind="unknown">คำเตือนที่ใส่ยังไม่ตรวจ</StatusBadge>อ่านเทียบกับยานี้ก่อนพิมพ์</p>}
                  {!edits[key] && draft.unsure?.includes(line.product) && <Notice kind="warn" quiet title="ไม่ได้ใช้ข้อความที่แก้ไว้ของยานี้">ยานี้มีหลายบรรทัด ไม่รู้ว่าเป็นของบรรทัดใด หรือเพิ่งถูกรวมกับสินค้าอื่น ให้เขียนใหม่</Notice>}
                  {old.length > 0 && <Notice kind="warn" quiet title="ชื่อหรืออายุเปลี่ยนหลังเขียนข้อความนี้" actions={<Button size="sm" variant="outline" onClick={() => write({ wroteFor: { ...wroteFor, ...Object.fromEntries(old.map((field) => [`${key} ${field}`, forNow])) } })}>ทวนแล้ว</Button>}>อ่านทวนว่ายังใช้กับคนนี้ได้: {old.map((field) => fieldWords[field]).join(' · ')}</Notice>}
                  {isOfLaw && !on.generic && <p className="text-sm">ไม่มีชื่อสามัญของยานี้ บนดวงจึงมีแต่ชื่อการค้า</p>}
                  {size === null && <Notice kind="block" title="ย่อตัวอักษรเล็กสุดแล้วยังไม่พอ">ตัดข้อความให้สั้นลง แล้วจึงพิมพ์ดวงนี้ได้</Notice>}
                  {hasCodes && size !== null && <Notice kind="block" title="ข้อความที่มีเลขเหมือน Barcode ไม่ขึ้นบนดวง">ลบเลขนั้น ถ้าเป็นเบอร์โทรให้ใส่ขีดคั่น แล้วจึงพิมพ์ดวงนี้ได้</Notice>}
                  <div className="grid items-start gap-3 sm:grid-cols-2">
                    {fields.map((field) => (
                      <Fragment key={field}><TextField label={fieldWords[field]} hint={field === 'warning' ? 'ใส่เมื่อจำเป็น' : field === 'dose' && label && !label.hasDose ? `คนจ่ายใส่เอง · ${doseFrom[label.doseSource]}` : undefined} error={hasCode(written[field]) ? codeWords : long.includes(field) ? tooLong(written[field]) : undefined}
                        autoComplete="off" value={written[field]} onFocus={() => { from.current = { at: `${key} ${field}`, text: written[field], wroteFor: wroteFor[`${key} ${field}`] } }}
                        onChange={(text) => write({ edits: { ...edits, [key]: { ...edits[key], [field]: text } }, wroteFor: { ...wroteFor, [`${key} ${field}`]: (from.current?.at === `${key} ${field}` && from.current.text === text && from.current.wroteFor) || forNow } })} />
                        {field === 'warning' && <Button size="sm" variant="outline" className="self-start justify-self-start sm:mt-8" aria-label={`เลือกคำเตือน ${on.drug}`} onClick={() => setPicking({ key, person })}>เลือกคำเตือน</Button>}
                      </Fragment>
                    ))}
                  </div>
                </div>
              </div>
              {/* What is there to be read again still is, as nobody read it here. */}
              {picking?.key === key && <WarningPicker drug={on.drug} list={toTick} here={written.warning} onCancel={() => setPicking(undefined)}
                onAdd={(warning, unchecked) => { setPicking(undefined); write({ ticked: { ...ticked, [key]: { age: ageNow, unchecked: [...(ticked[key]?.unchecked ?? []), ...unchecked] } }, edits: { ...edits, [key]: { ...edits[key], warning } }, ...(!old.includes('warning') && { wroteFor: { ...wroteFor, [`${key} warning`]: forNow } }) }) }} />}
            </section>
          ))}
        </div>
        <DialogFooter>
          <p role="status" className="mr-auto min-w-0 flex-1 basis-60 text-sm text-muted-foreground">{told === 'opened' && 'เปิดหน้าต่างพิมพ์ให้แล้ว โปรแกรมไม่รู้ว่ากระดาษออกหรือไม่ ถ้าไม่ออก ตรวจเครื่องพิมพ์ก่อน จากนั้นกดพิมพ์อีกครั้ง'}</p>
          <Button size="lg" busy={!labels || isKeeping} disabledReason={stopped && `${stopped.on.drug}: ${stopped.why}`} onClick={() => void print(all.map(({ at }) => at))}><Printer className="size-5" />{all.length > 1 ? `พิมพ์ทั้งหมด ${all.length} ดวง` : 'พิมพ์'}</Button>
        </DialogFooter>
      </DialogContent>
      {createPortal(
        <div className={`paper ${isAsKept ? 'on-label' : ''}`}>
          {isAsKept ? papers.map(({ at, on, size }) => <LabelPaper key={at} on={on} size={size ?? smallest} />) : <p>ยังไม่ใช่ฉลาก กดปุ่ม “พิมพ์” ในหน้าฉลากยาของโปรแกรม</p>}
        </div>, document.body)}
    </Dialog>
  )
}

/** For whoever hands it over, and never on the label. */
const About = ({ label, isUnsure, isAgeMissing }: { label: DrugLabel; isUnsure: boolean; isAgeMissing: boolean }) => <>
  <p className="flex flex-wrap items-center gap-2 text-sm">{isOfShop(label) && <StatusBadge kind="done">ฉลากของร้าน</StatusBadge>}{!label.isChecked && <StatusBadge kind="unknown">ยังไม่ตรวจ</StatusBadge>}{isUnsure && <StatusBadge kind="warn">ยังยืนยันความแรงไม่ได้</StatusBadge>}{whoFor(label)}{!label.isChecked && ' · อ่านทวนก่อนพิมพ์'}</p>
  {isAgeMissing && <Notice kind="warn" quiet={label.audience !== 'adult'} title={`${label.audience === 'adult' ? 'ฉบับนี้สำหรับผู้ใหญ่ · ' : ''}ยังไม่รู้อายุคนใช้ยา`}>ดูว่าฉบับนี้ใช้กับคนนี้ได้หรือไม่ หรือใส่อายุ</Notice>}
  {label.note && <p className="text-sm"><span className="font-semibold">หมายเหตุของผู้ร่าง</span> {label.note}</p>}
  {label.hasUnsourced && <Notice kind="warn" quiet title="มีข้อความที่ไม่มีเอกสารอ้างอิง">{label.note ? 'ดูหมายเหตุของผู้ร่าง' : 'ผู้ร่างไม่ได้บอกว่าเป็นส่วนใด'}</Notice>}
</>

/** The labels of the last bill of this device, when there is a drug in it. Read when it comes, which is after each sale. */
export function LastLabels({ set, now, by, onOpen, children }: Pick<LabelDialogProps, 'set' | 'now' | 'by'> & { onOpen: () => void; children?: ReactNode }) {
  const [bill, setBill] = useState<KeptBill>()
  const [asked] = useState(set)
  useEffect(() => {
    let isHere = true
    const opened = openStore()
    void receiptStore(opened).last(asked).then((found) => { if (isHere && found.is === 'found') setBill(found.bill) }).finally(() => opened.db.close())
    return () => { isHere = false }
  }, [asked])
  const [isOpen, setOpen] = useState(false)
  if (!bill || !drugsIn(bill, set).length) return null
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => { onOpen(); setOpen(true) }}>ฉลากยาล่าสุด</Button>
      {isOpen && <LabelDialog bill={bill} set={set} now={now} by={by} focusAfter={() => document.querySelector<HTMLElement>('[role=combobox]')} onClose={() => setOpen(false)}>{children}</LabelDialog>}
    </>
  )
}
