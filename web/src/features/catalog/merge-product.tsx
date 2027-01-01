import { useQuery } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { useRef, useState, type ReactNode } from 'react'
import type { BillLineMerge, MergedProduct, MergeRefused, ProductPrices, ProductToSell, ProductUnit } from '@/api/api.gen.schemas'
import { getGetProductQueryKey, mergeProduct } from '@/api/catalog'
import { getListMergedProductsQueryKey, listMergedProducts, type mergeBillLineResponse } from '@/api/sale'
import { Button, IconButton } from '@/ui/button'
import { formatDateTime } from '@/ui/dates'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/ui/dialog'
import { SelectField } from '@/ui/form-fields'
import { Notice, StatusBadge } from '@/ui/notice'
import { called, satang } from '@/ui/said'
import { Saving } from '@/ui/saving'
import { productName, UNKNOWN } from '@/ui/unknown'
import { useFocusKept } from '@/ui/use-focus-kept'
import { rowOf } from './central-copy'
import { same as samePrice } from './price-words'
import { Part } from './product-facts'
import { loadProduct, usePrices, type ProductSeen } from './queries'
import { inTime, kindOf, legalClassOf, loaded, resultOf, unitWords, whyNot } from './words'

// A product that a till added is the same thing as another one, and who says so (test/scenarios/POS-03.md, from S167 on).

/** One that may be the main product, and why somebody should look at it first. */
export type MergeHint = { id: number; name: string; why: string }
/** Finds a product by its name or a scan. The page gives it, as another part has it. */
export type MainFinder = (onPick: (product: ProductToSell) => void) => ReactNode
/** How many there are in this shop, from the part that knows. among: all that are asked for at once. */
export type BalanceOf = (product: ProductToSell, among: number[]) => ReactNode

const pharmacistOnly = 'ให้เภสัชกรที่มีเลขใบประกอบทำ'
/** As ReadToMerge in queries.sql of the server says it, but for one that was a drug once and that a pharmacist confirmed as something else, and for the drug that has the barcode: only the server knows those. */
const mayBeDrug = ({ details: { kind }, needsPharmacist, fromTill }: ProductSeen) => !kind || kind === 'drug' || (needsPharmacist && !fromTill?.isBarcodeOfDrug) || !!fromTill?.classSaid
/** As needsClassifier in merge.go. */
function needsPharmacistTo(its: ProductSeen, main: ProductSeen) {
  const [{ kind, legalClass }, of] = [its.details, main.details]
  const said = its.fromTill?.classSaid
  const isSameDrug = !!main.checkedAt && kind === 'drug' && of.kind === 'drug' && !!legalClass && legalClass === of.legalClass && (!said || said.legalClass === of.legalClass)
  return (mayBeDrug(its) && !isSameDrug) || (kind === 'herbal' && of.kind !== 'herbal')
}
/** The till sells no other classes (class_without_rule in packages/rules/src/gates/kind.ts), and the server merges into none of them (can_be_sold in queries.sql). */
const hasNoRule = ({ details: { legalClass } }: ProductSeen) => !!legalClass && !['general', 'dangerous', 'special'].includes(legalClass)
/** What another shop or this one can change without a word about the product itself. */
const ofShop = ['suspended', 'not_in_shop']
const retail = samePrice({ priceType: 'retail', minQty: 1 })
const priceOf = (prices: ProductPrices | undefined, unitId: number) => prices?.units.find(({ id }) => id === unitId)?.now.find(retail)?.priceSatang ?? null

type Refusal = Partial<Pick<MergeRefused, 'shops' | 'isElsewhere' | 'at'>> & { code?: string; message?: string }
/** seen is no product yet: only a bill says what was sold. satang: the price of one. Null: not known. hasBarcode: the product that has its barcode, or nothing. */
export type OfBill = { satang: number | null; hasBarcode: string; send: (to: BillLineMerge, options: RequestInit) => Promise<mergeBillLineResponse> }
type MergeProductProps = {
  ofBill?: OfBill
  /** The product from the till, as it was when this opened. */
  seen: ProductSeen
  hints: MergeHint[]
  finder: MainFinder
  balanceOf?: BalanceOf
  mayClassify: boolean
  mayPrice: boolean
  /** The product from the till as it is now. */
  onReload: () => Promise<ProductSeen | undefined>
  onTakeOff: (unit: ProductUnit) => void
  /** Shows another product instead. isHere: this shop sells it. Gives what went wrong. */
  onOpen: (productId: number, isHere: boolean) => Promise<string | undefined>
  /** It is merged now. */
  onDone: (text: string) => void
  /** isOld: the page may not show how it is now, as when nobody knows whether the server did it. */
  onCancel: (isOld: boolean) => void
}

/** Chooses nothing by itself: neither the main product nor how much of it one of this is. */
export function MergeProduct({ seen, ofBill, hints, finder, balanceOf, mayClassify, mayPrice, onReload, onTakeOff, onOpen, onDone, onCancel }: MergeProductProps) {
  const [its, setIts] = useState(seen)
  const [mainId, setMainId] = useState<number>()
  const [unitId, setUnitId] = useState<number>()
  const [refused, setRefused] = useState<Refusal>()
  /** No answer came to what was sent. Until one does nothing else is chosen: the server takes the same only once. */
  const [isUnsure, setUnsure] = useState(false)
  /** Somebody changed one of the two. stale: and nobody could load them. */
  const [changed, setChanged] = useState<'loaded' | 'stale'>()
  const [note, setNote] = useState<string>()
  const [busy, setBusy] = useState(false)
  // The state only changes with the next render, which is too late for a second press.
  const running = useRef(false)
  const title = useRef<HTMLParagraphElement>(null)
  const keepFocus = useFocusKept(title)
  const { data: main, error, isFetching, refetch } = useQuery({
    queryKey: [...getGetProductQueryKey(mainId ?? 0), 'merge'],
    queryFn: ({ signal }) => loadProduct(mainId ?? 0, AbortSignal.any([signal, inTime()])),
    enabled: mainId !== undefined,
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
    gcTime: 0,
  })
  const [ownPrices, mainPrices] = [usePrices(its.id, mayPrice && !ofBill), usePrices(mainId ?? 0, mayPrice && mainId !== undefined)]
  const { baseUnit } = its.details
  const name = main ? productName(main.details) : ''
  const unit = main?.units?.find(({ id }) => id === unitId)

  function pick(id?: number) {
    keepFocus()
    setNote(id === its.id ? 'นี่คือสินค้าตัวเดียวกัน เลือกอีกตัว' : undefined)
    setRefused(undefined)
    setChanged(undefined)
    setUnitId(undefined)
    setMainId(id === its.id ? undefined : id)
  }

  async function lookAgain() {
    const [now, next] = await Promise.all([onReload(), refetch(), mayPrice && mainPrices.refetch()])
    if (now?.mergedInto) return onDone(`มีคนรวมเข้ากับ ${productName(now.mergedInto)} ไปก่อนแล้ว`)
    if (now) setIts(now)
    const as = next.data?.units?.find(({ id }) => id === unitId)
    // Both base units are in the question.
    const isAsked = now?.details.baseUnit === baseUnit && next.data?.details.baseUnit === main?.details.baseUnit
    if (!isAsked || as?.name !== unit?.name || as?.factor !== unit?.factor) setUnitId(undefined)
    setChanged(now && next.isSuccess ? 'loaded' : 'stale')
  }

  async function once(what: () => Promise<void>) {
    if (running.current) return
    running.current = true
    setBusy(true)
    await what()
    running.current = false
    setBusy(false)
  }

  async function send() {
    if (!main || !unit) return
    setRefused(undefined)
    setChanged(undefined)
    const [to, options] = [{ intoId: main.id, intoVersion: main.version, unitId: unit.id }, { signal: inTime() }]
    const answer = await (ofBill ? ofBill.send(to, options) : mergeProduct(its.id, { version: its.version, ...to }, options)).catch(() => undefined)
    const { isUnsure: isLost, problem } = resultOf(answer)
    if (answer?.status === 200) return onDone(`รวมเข้ากับ ${name} แล้ว${answer.data.isNowDrug ? ' ตัวนั้นเป็นยาหรืออาจเป็นยา ของนี้จึงนับเป็นยาแล้ว' : ''}`)
    setUnsure(isLost)
    if (isLost) return
    if (['changed', 'merged', 'not_found', 'unit_not_found'].includes(problem.code ?? '')) return lookAgain()
    setRefused(problem)
  }

  const open = (words: string, { id, shop }: ProductSeen) => <Button variant="outline" size="sm" busy={busy} onClick={() => void once(async () => setNote(await onOpen(id, !!shop)))}>{words}</Button>
  const takeOff = its.units?.find(({ isBase, barcodes }) => !isBase && barcodes.length > 0)
  const known = takeOff ? 'barcode_on_unit' : !main ? undefined : main.mergedInto ? 'main_merged' : main.cannotSellBecause.some((code) => !ofShop.includes(code)) ? 'main_cannot_be_sold' : hasNoRule(main) ? 'class_without_rule' : needsPharmacistTo(its, main) && !mayClassify ? 'pharmacist_only' : undefined
  const why = known ? { code: known } : refused
  const isDrugThen = !!main && !mayBeDrug(its) && main.details.kind === 'drug'
  const isNoDrugThen = !!main?.details.kind && main.details.kind !== 'drug' && (mayBeDrug(its) || !!its.fromTill?.isBarcodeOfDrug)
  const close = () => onCancel(isUnsure || refused?.code === 'is_main')
  /** As whysAgain in till_product.go: a bill that says something else of a drug waits for people. */
  const isSameClass = main?.details.kind === its.details.kind && main?.details.legalClass === its.details.legalClass
  const price = unit && priceOf(mainPrices.error ? undefined : mainPrices.data, unit.id)

  /** What stops it and what somebody can do about it. */
  function refusal({ code, message, shops, isElsewhere, at }: Refusal): [title: string, text: ReactNode, action?: ReactNode] {
    switch (code) {
      case 'had_lots': return ['สินค้านี้เคยรับเข้าสต็อกแล้ว จึงยังรวมไม่ได้', `ขายของที่เหลือของตัวนี้ให้หมดก่อน แล้วกด “ระงับขาย” ที่ตัวนี้ และขาย ${name} แทน`]
      case 'is_main': return ['มีสินค้าอื่นรวมอยู่กับสินค้านี้', 'ปิดหน้าต่างนี้ แล้วแยกตัวนั้นออกที่หัวข้อ “สินค้าที่รวมอยู่กับตัวนี้” ก่อน']
      case 'main_merged': return [`${name} รวมอยู่กับสินค้าอีกตัว`, 'รวมเข้ากับตัวนั้นแทน', main?.mergedInto && <Button variant="outline" size="sm" onClick={() => pick(main.mergedInto?.id)}>เลือก {productName(main.mergedInto)}</Button>]
      case 'main_cannot_be_sold': return [`${name} ยังขายไม่ได้`, `${main ? whyNot({ canSell: false, cannotSellBecause: main.cannotSellBecause.filter((each) => !ofShop.includes(each)) }).map(({ text }) => text).join(' · ') : ''} แก้ที่ตัวนั้นให้ขายได้ก่อน แล้วกลับมารวม`, main && open('เปิดดูตัวนั้น', main)]
      case 'class_without_rule': return [`โปรแกรมยังไม่มีกติกาขายของยาประเภท “${legalClassOf(main!.details, [])}”`, `จึงยังรวมเข้ากับ ${name} ไม่ได้ ถ้าประเภทยาผิด ให้เภสัชกรแก้ที่ตัวนั้นก่อน`, open('เปิดดูตัวนั้น', main!)]
      case 'main_not_ready': return [`${[...(shops ?? []).map((each) => called(each) || UNKNOWN), ...(isElsewhere ? ['สาขาอื่นที่คุณเข้าไม่ได้'] : [])].join(' และ ') || 'บางสาขา'} ยังขาย ${name} หน่วย ${unit?.name ?? UNKNOWN} ไม่ได้`, 'เปิดขายตัวนั้นและตั้งราคาปลีกของหน่วยนั้นในสาขานั้นก่อน แล้วกดรวมอีกครั้ง', main && open('เปิดดูตัวนั้น', main)]
      case 'barcode_on_unit': return [`สินค้านี้มีบาร์โค้ดอยู่ที่หน่วย ${takeOff?.name ?? called(at?.unit ?? null)}`, 'ไม่มีใครบอกว่าหน่วยนั้นเท่ากับเท่าไรของตัวหลัก ถอดเลขออกก่อน แล้วกลับมารวม', takeOff && <Button variant="outline" size="sm" onClick={() => onTakeOff(takeOff)}>ถอดบาร์โค้ดของหน่วยนั้น</Button>]
      case 'pharmacist_only': return [pharmacistOnly, message?.replace(`${pharmacistOnly} `, '') ?? 'เพราะสินค้านี้เป็นยา อาจเป็นยา หรือเป็นสมุนไพร และอีกตัวไม่ใช่ชนิดและประเภทเดียวกันที่เภสัชกรยืนยันแล้ว หรือตัวยาไม่ตรงกัน']
      default: return [message ?? 'รวมไม่ได้', 'แก้ตามนี้ก่อน แล้วลองอีกครั้ง']
    }
  }
  const [stop, whatToDo, action] = why ? refusal(why) : []
  const isLoading = !!mainId && !main && !error
  return (
    <Dialog open onOpenChange={() => { if (!running.current) close() }}>
      <DialogContent startAtTop className="sm:max-w-[42rem]">
        <DialogHeader>
          <DialogTitle className="min-w-0 flex-1 text-lg font-semibold wrap-anywhere">{its.details.tradeName} เป็นของเดียวกับ</DialogTitle>
          <IconButton label="ปิด" busy={busy} onClick={close}><X className="size-5" /></IconButton>
        </DialogHeader>
        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 py-4" tabIndex={0} role="region" aria-label="รวมสินค้า">
          <p ref={title} role="status" tabIndex={-1} className="rounded-sm font-semibold wrap-anywhere">{note ?? (main ? name : isLoading ? 'กำลังโหลดสินค้าที่เลือก…' : 'เลือกสินค้าที่มีอยู่ ซึ่งจะใช้ขายต่อ')}</p>
          {!mainId && !takeOff && <>
            {ofBill?.hasBarcode && <p className="wrap-anywhere">บาร์โค้ดที่ใส่มาตอนขายเป็นของ <strong>{ofBill.hasBarcode}</strong></p>}
            {hints.length > 0 && <Part title="อาจเป็นตัวนี้ ดูให้แน่ก่อน"><ul className="flex flex-col gap-2">{hints.map((each) => <li key={each.id}><Button variant="outline" className="h-auto! min-h-control w-full flex-col items-start! gap-0! py-2 text-left whitespace-normal! wrap-anywhere" onClick={() => pick(each.id)}><span>{each.name}</span><span className="text-sm font-normal">{each.why}</span></Button></li>)}</ul></Part>}
            {finder(({ id }) => pick(id))}
          </>}
          {mainId && !isUnsure && <div><Button variant="outline" size="sm" busy={busy} onClick={() => pick()}>เลือกตัวอื่น</Button></div>}
          {error && !main && <Notice kind="unknown" title="โหลดสินค้าที่เลือกไม่ได้" actions={<Button variant="outline" size="sm" busy={isFetching} onClick={() => void refetch()}>ลองใหม่</Button>}>จึงยังรวมไม่ได้</Notice>}
          {main && <>
            <Compared its={its} ofBill={ofBill} main={main} pricesOf={[ownPrices, mainPrices].map(({ data, error: failed }) => (failed ? undefined : data))} balanceOf={balanceOf} />
            {!mayPrice && <p className="text-sm text-muted-foreground">ราคาไม่ทราบ เพราะคุณไม่มีสิทธิ์แก้ราคาขาย</p>}
            {!known && (main.units
              ? <Saving value={busy || isUnsure}><SelectField label={`1 ${baseUnit} ของ ${its.details.tradeName} เท่ากับหน่วยใดของ ${name}`} options={[['', 'ยังไม่ได้เลือก'], ...main.units.map((each): [string, string] => [`${each.id}`, `1 ${unitWords(each, main.details.baseUnit)}`])]} value={`${unit?.id ?? ''}`} onChange={(id) => { setRefused(undefined); setUnitId(Number(id) || undefined) }} /></Saving>
              : <Notice kind="unknown" title="ไม่ทราบหน่วยของตัวที่เลือก" actions={<Button variant="outline" size="sm" busy={isFetching} onClick={() => void refetch()}>ลองใหม่</Button>}>จึงยังรวมไม่ได้</Notice>)}
            {!known && isDrugThen && <Notice kind="warn" title="รวมแล้วของนี้จะนับเป็นยา">{name} เป็นยา หน้าขายจะใช้ด่านของยากับของนี้</Notice>}
            {!known && isNoDrugThen && <Notice kind="warn" title="รวมแล้วของนี้จะไม่นับเป็นยา">{name} เป็นชนิด “{kindOf(main.details)}” {['herbal', 'supplement'].includes(main.details.kind ?? '') ? 'หน้าขายจะไม่ใช้ด่านตามประเภทยากับของนี้' : 'หน้าขายจะขายของนี้เป็นของทั่วไปที่ไม่ตรวจยา'}</Notice>}
            {!known && ofBill && main.details.kind === 'drug' && !isSameClass && <Notice kind="warn" title="บิลถัดไปอาจยังเข้าคิวตรวจ">บิลที่เครื่องนั้นขายไม่ตรงกับประเภทยาของ {name} ยังเข้าคิว จนกว่าเครื่องจะได้ข้อมูลใหม่</Notice>}
            {!known && ofBill && its.fromTill?.classSaid && !main.checkedAt && (!main.details.kind || main.details.kind === 'drug') && <Notice kind="warn" title={`ยังไม่มีเภสัชกรยืนยัน ${name}`}>บิลถัดไปที่ขายเป็นยาอาจยังเข้าคิวตรวจ จนกว่าจะยืนยันที่หน้าสินค้านั้น</Notice>}
            {!known && unit && <p key={unit.id} ref={bringUp} className="wrap-anywhere">รวมแล้วขายเป็น <strong>{name}</strong> หน่วย {unit.name} ราคา <strong>{typeof price === 'number' ? `${satang(price)} บาท` : mainPrices.data && !mainPrices.error ? 'ยังไม่ได้ตั้ง' : UNKNOWN}</strong> · {ofBill ? 'บิลถัดไปของสินค้านี้จากเครื่องนั้นลงที่ตัวนี้ · บิลที่ส่งมาแล้วไม่ตัดสต็อกย้อนหลัง และบิลนี้ยังต้องปิดที่คิวตรวจบิล' : 'บิลเดิมไม่เปลี่ยน'} · แยกกลับได้{its.needsPharmacist && ' แต่ตัวนี้จะขายไม่ได้จนกว่าเภสัชกรยืนยัน'}</p>}
          </>}
          {changed && <div ref={bringUp}><Notice kind="block" title="มีคนแก้ข้อมูลไปก่อน ครั้งนี้จึงยังไม่ได้รวม" actions={changed === 'stale' && <Button variant="outline" size="sm" busy={busy} onClick={() => void once(lookAgain)}>โหลดค่าตอนนี้</Button>}>{changed === 'stale' ? 'โหลดค่าตอนนี้ไม่ได้ ที่เห็นอาจเป็นค่าเก่า' : `ด้านบนคือค่าตอนนี้ ดูอีกครั้ง${unit ? '' : ' เลือกหน่วยใหม่'} แล้วกดรวม`}</Notice></div>}
          {isUnsure && <div ref={bringUp}><Notice kind="unknown" title="ไม่ทราบว่ารวมแล้วหรือยัง">กดอีกครั้งได้ ไม่รวมซ้ำสองครั้ง หรือปิดแล้วดูที่{ofBill ? 'บิลนี้' : 'หน้าสินค้า'}</Notice></div>}
          {stop && <div ref={refused && bringUp}><Notice kind="block" title={stop} actions={action}>{whatToDo}</Notice></div>}
        </div>
        <DialogFooter>
          <p role="status" className="text-sm text-muted-foreground empty:absolute">{busy && 'กำลังทำ…'}</p>
          <Button variant="outline" busy={busy} onClick={close}>{isUnsure ? 'ปิด' : 'ไม่รวม'}</Button>
          {main && !known && why?.code !== 'pharmacist_only' && <Button busy={busy || isFetching} disabledReason={changed === 'stale' ? 'โหลดค่าตอนนี้ก่อน' : unit ? undefined : `เลือกก่อนว่า 1 ${baseUnit} เท่ากับหน่วยใด`} onClick={() => void once(send)}>{isUnsure ? 'กดรวมอีกครั้ง' : 'รวมเป็นตัวเดียวกัน'}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** What came of a press or a choice is below what a small screen shows, and nothing seems to happen. */
const bringUp = (place: HTMLElement | null) => place?.scrollIntoView({ block: 'nearest' })

const pricesIn = (units: ProductUnit[] | undefined, prices: ProductPrices | undefined) => units && prices && units.map(({ id, name }) => { const price = priceOf(prices, id); return `${name} ${price === null ? 'ยังไม่ได้ตั้ง' : satang(price)}` }).join('\n')

/** One thing after another, the two next to each other also on a phone. */
function Compared({ its, ofBill, main, pricesOf: [ownPrices, mainPrices], balanceOf }: { its: ProductSeen; ofBill: OfBill | undefined; main: ProductSeen; pricesOf: (ProductPrices | undefined)[]; balanceOf?: BalanceOf }) {
  const both = [its, main]
  const rows: [topic: string, its?: string | null, main?: string | null][] = [
    ['ชื่อ', ...both.map(({ details: d }) => [d.tradeName, d.nameTh, d.genericName].filter(Boolean).join('\n'))],
    ['ความแรง', ...both.map(({ details }) => details.strengthText)],
    ['ชนิดและประเภทยา', ...both.map(({ details, cannotSellBecause }) => details.kind && `${kindOf(details)} · ${legalClassOf(details, cannotSellBecause)}`)],
    ['หน่วย', ...both.map(({ id, units, details }) => (ofBill && id === its.id ? unitWords({ name: details.baseUnit, factor: 1, isBase: true }, '') : units?.map((each) => unitWords(each, details.baseUnit)).join('\n')))],
    ['บาร์โค้ด', ...both.map(({ units }) => units && (units.flatMap(({ name, barcodes }) => barcodes.map(({ barcode }) => `${barcode} (${name})`)).join('\n') || 'ยังไม่มี'))],
    ['ราคาปลีกที่สาขานี้ (บาท)', ofBill ? ofBill.satang !== null && `${its.details.baseUnit} ${satang(ofBill.satang)}` : pricesIn(its.units, ownPrices), pricesIn(main.units, mainPrices)],
  ] as [string, string?, string?][]
  const cells = 'w-1/2 border-t border-border px-2 pt-1 pb-3 align-top wrap-anywhere whitespace-pre-line first:pl-0 not-first:border-l'
  return (
    <table aria-label="เทียบสองตัว" className="w-full table-fixed text-left">
      <thead><tr className="align-top font-semibold wrap-anywhere"><th scope="col" className="px-2 pb-2 pl-0">ตัวนี้ จากหน้าขาย</th><th scope="col" className="px-2 pb-2">ตัวที่เลือก</th></tr></thead>
      {rows.map(([topic, a, b]) => {
        const isOther = !!a && !!b && !`${a}${b}`.includes(UNKNOWN) && a !== b
        return (
          <tbody key={topic}>
            <tr><th scope="rowgroup" colSpan={2} className="border-t border-border pt-2 text-sm text-muted-foreground">{topic} {isOther && <StatusBadge kind="warn">ต่างกัน</StatusBadge>}</th></tr>
            <tr className={isOther ? 'font-semibold' : ''}><td className={cells}>{a || UNKNOWN}</td><td className={cells}>{b || UNKNOWN}</td></tr>
          </tbody>
        )
      })}
      {balanceOf && <tbody><tr><th scope="rowgroup" colSpan={2} className="border-t border-border pt-2 text-sm text-muted-foreground">คงเหลือที่สาขานี้</th></tr><tr>{both.map((each) => <td key={each.id} className={cells}>{balanceOf(rowOf(each), [its.id, main.id])}</td>)}</tr></tbody>}
    </table>
  )
}

type MergedHereProps = { product: ProductSeen; /** When product was loaded: this is asked again with it. */ loadedAt: number; isBusy: boolean; mayClassify: boolean; onSplit: (one: MergedProduct) => void }

/** What counts as this product now. */
export function MergedHere({ product: { id }, loadedAt, isBusy, mayClassify, onSplit }: MergedHereProps) {
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: [...getListMergedProductsQueryKey(id), loadedAt],
    queryFn: async ({ signal }) => (await loaded(listMergedProducts(id, { signal: AbortSignal.any([signal, inTime()]) }))).products,
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
    gcTime: 0,
  })
  if (error) return <Notice kind="unknown" title="ไม่ทราบว่ามีสินค้าใดรวมอยู่กับตัวนี้" actions={<Button variant="outline" size="sm" busy={isFetching} onClick={() => void refetch()}>ลองใหม่</Button>}>โหลดไม่ได้</Notice>
  if (!data?.length) return null
  return (
    <Part title="สินค้าที่รวมอยู่กับตัวนี้">
      <ul className="flex flex-col gap-3">
        {data.map((each) => (
          <li key={each.mergeId} className="flex flex-col gap-1 rounded-md border border-border px-3 py-2.5 wrap-anywhere">
            <p className="font-semibold">{productName(each)}</p>
            <p>1 หน่วยของตัวนั้นเท่ากับ 1 {each.unit} · รวมเมื่อ {formatDateTime(each.mergedAt)} โดย {each.mergedBy === null ? 'คนของสาขาอื่น' : called(each.mergedBy)}</p>
            {each.needsClassifier && !mayClassify ? <p className="text-sm">แยกได้เฉพาะเภสัชกรที่มีเลขใบประกอบ</p> : <div><Button variant="outline" size="sm" busy={isBusy || isFetching} aria-label={`แยก ${productName(each)}`} onClick={() => onSplit(each)}>แยก</Button></div>}
          </li>
        ))}
      </ul>
    </Part>
  )
}
