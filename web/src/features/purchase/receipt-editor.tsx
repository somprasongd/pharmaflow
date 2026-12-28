import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { BarcodeFound, ProductToSell, SupplierInList, TaxMode } from '@/api/api.gen.schemas'
import { findBarcode, listProducts } from '@/api/catalog'
import { discardGoodsReceipt, getListSuppliersQueryKey, listSuppliers } from '@/api/purchase'
import { inTime, isLikeBarcode, loaded, resultOf } from '@/ui/answers'
import { Button } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { formatDate, formatDateTime, isDay, wrongYear } from '@/ui/dates'
import { Empty } from '@/ui/empty'
import { DateField, SelectField, TextField } from '@/ui/form-fields'
import { bahtOf } from '@/ui/money'
import { Notice } from '@/ui/notice'
import { Saving } from '@/ui/saving'
import { productName, UNKNOWN } from '@/ui/unknown'
import { useFocusKept } from '@/ui/use-focus-kept'
import type { BoxSaid, OpenDraft, View } from './open-draft'
import { Checks, isOpen, Warnings } from './receipt-checks'
import { ConfirmReceipt } from './receipt-confirm'
import { codeHint, detailsOf, differences, hasVAT, headNames, lineOf, neededIn, sumOf, taxModes, typedIn, wantsTax, type LineDraft, type ReceiptDraft } from './receipt-draft'
import { Line } from './receipt-lines'
import { NewPrices } from './receipt-prices'
import { useProducts, useSupplier } from './receipt-view'
import { most, SearchPick, type Found } from './search-pick'
import { AddSupplier } from './supplier-forms'
import { creditOf } from './supplier-words'
import { gotLine, hadLine, notSold, picked, useAdding, whoAdds, type Adder, type Made } from './use-adding'
import { useStrayScan } from './use-stray-scan'
import { InPlaceOf } from './void-receipt'

/** How many places have something unusual that nobody accepted. */
const openIn = ({ draft, checks, seen }: View) => [...draft.lines.map(({ key }) => checks.get(key)), seen.checks.bill].filter(isOpen).length

/** Also what only waits to be sold here, so that nobody adds it again. It has room in the list next to many that are sold here. */
async function findProducts(q: string, signal: AbortSignal): Promise<Found<ProductToSell>> {
  const [here, waiting] = await Promise.allSettled([loaded(listProducts({ q }, { signal })), loaded(listProducts({ q, status: 'not_in_shop' }, { signal }))])
  if (here.status === 'rejected' && waiting.status === 'rejected') throw here.reason
  const [sold, others] = [here, waiting].map((each) => (each.status === 'fulfilled' ? each.value.products : [])) as [ProductToSell[], ProductToSell[]]
  const room = most - Math.min(others.length, most / 2)
  const lacks = here.status === 'rejected' ? 'ค้นตัวที่สาขานี้ขายอยู่ไม่ได้' : waiting.status === 'rejected' ? 'ค้นตัวที่สาขานี้ยังไม่ได้เปิดขายไม่ได้' : undefined
  return { items: [...sold.slice(0, room), ...others, ...sold.slice(room)], lacks }
}

export type EditorProps = {
  /** May add products, and says that this shop sells one. */
  mayAdd: boolean
  adder: Adder
  /** To send a picture of a product, for who may not change it. It belongs to another part, so the program hands it in. */
  photo?: (product: { id: number; version: number; name: string }) => ReactNode
  /** The new prices hold when this person takes the goods in. The server decides: this only says so before. */
  maySetPrices: boolean
  onBack: () => void
  onConfirmed: () => void
  /** Shows another receipt, that this one came in place of. */
  onReceipt: (id: number) => void
}

export function ReceiptEditor({ work, mayAdd, adder, photo, maySetPrices, onBack, onConfirmed, onReceipt }: EditorProps & { work: OpenDraft }) {
  const client = useQueryClient()
  const view = useSyncExternalStore(work.subscribe, work.get)
  const { draft, message, seen } = view
  const products = useProducts(draft.lines.map(({ productId }) => productId))
  const [asking, setAsking] = useState<'confirm' | 'discard'>()
  /** The key of the line that was added last, when the next thing to type is in it. */
  const [added, setAdded] = useState<string>()
  const search = useRef<HTMLDivElement>(null)
  const [searches, setSearches] = useState(0)
  const status = useRef<HTMLParagraphElement>(null)
  const keepFocus = useFocusKept(status)
  const scanField = () => search.current?.querySelector('input')
  // Just above what is said of the boxes, so the page does not go away from there.
  const keepAtScan = useFocusKept({ get current() { return scanField() ?? null } })
  const { isDirty, isSaved, isIncomplete } = work
  const { details, wrong } = detailsOf(draft)
  const isOver = message?.stops === 'over'

  useEffect(() => { work.resume(); return () => work.leave() }, [work])
  // The page itself is closed or loaded again.
  const isAtRisk = (!isSaved || isIncomplete) && !isOver
  useEffect(() => {
    if (!isAtRisk) return
    const ask = (event: BeforeUnloadEvent) => event.preventDefault()
    addEventListener('beforeunload', ask)
    return () => removeEventListener('beforeunload', ask)
  }, [isAtRisk])

  const put = (part: Partial<ReceiptDraft>) => work.change({ ...work.view.draft, ...part })
  const putLines = (change: (lines: LineDraft[]) => LineDraft[]) => put({ lines: change(work.view.draft.lines) })
  const errorOf = (field: string) => [...wrong, ...view.wrong].find((each) => each.field === `details.${field}`)?.message
  const own = (name: 'billNo' | 'receivedOn' | 'dueOn' | 'vatRate' | 'billDiscount' | 'billTotal') => ({ label: headNames[name], value: draft[name], onChange: (typed: string) => put({ [name]: typed }), error: errorOf(name), autoComplete: 'off' })

  // Only what the digits went into: a line of the box before may have come meanwhile.
  function begin() {
    const was = work.view.draft
    return () => put({ ...was, lines: work.view.draft.lines.map((line) => was.lines.find(({ key }) => key === line.key) ?? line) })
  }
  const watch = useStrayScan(begin, (code) => { if (!isOver) scan(code) })

  const onAccept = (key: string | null) => { keepFocus(); void work.accept(key) }
  /** isFree: the person is not doing something else by now, so the next thing to type is how many. */
  function add(line: LineDraft, isFree: boolean) {
    setAdded(isFree ? line.key : undefined)
    putLines((lines) => [...lines, line])
  }
  /** made: after something was added, the key of the new line of each product. The number may be of one of them by now, or isElse: the box may be of one that has none. */
  function scan(code: string, made?: Made, isElse = false) {
    const isFree = watch(made && scanField)
    void work.find(code, async (before): Promise<Omit<BoxSaid, 'code'> | undefined> => {
      const answer = await findBarcode({ code }, { signal: inTime() }).catch(() => undefined)
      const { isDone, isUnsure, problem } = resultOf(answer)
      const kept = 'บรรทัดที่คีย์ไว้ยังอยู่ครบ'
      if (isUnsure && made?.size) return { kind: isElse ? 'unknown' : 'warn', title: `ไม่ทราบว่าเลข ${code} ผูกกับสินค้าแล้วหรือยัง`, text: `ติดต่อเซิร์ฟเวอร์ไม่ได้ ${isElse ? 'ถ้ากล่องนี้มีบรรทัดแล้ว กด “ดูแล้ว” ถ้ายังไม่มี ยิงอีกครั้ง' : 'ดูที่หน้ารายการสินค้า'} ${kept}`, isLacking: isElse }
      if (isUnsure) return { kind: 'unknown', title: `ไม่ทราบว่าเลข ${code} คือสินค้าใด`, text: `ติดต่อเซิร์ฟเวอร์ไม่ได้ ยิงอีกครั้ง ${kept}`, isLacking: !!made }
      const isMissing = problem.code === 'barcode_not_found'
      if (isMissing && made?.size && isElse) return { kind: 'unknown', title: `เลข ${code} ยังไม่ได้ผูกกับสินค้า กล่องนี้อาจยังไม่มีบรรทัด`, text: `มีตัวที่เปิดดูหรือเลือกไว้แต่ไม่ได้บรรทัดใหม่ ถ้ากล่องนี้มีบรรทัดแล้ว กด “ดูแล้ว” ถ้ายังไม่มี ยิงอีกครั้งหรือค้นด้วยชื่อ ${kept}`, isLacking: true }
      if (isMissing && made?.size) return { kind: 'warn', title: `เลข ${code} ยังไม่ได้ผูกกับสินค้า`, text: `ครั้งหน้ายิงก็ยังไม่เจอ ผูกได้ที่หน้ารายการสินค้า เปิดสินค้าแล้วกด “ยิงบาร์โค้ด” ที่หน่วยที่ตรงกับกล่อง ${kept}` }
      if (!answer || !isDone) return { kind: 'block', title: isMissing ? `เลข ${code} ไม่มีในร้าน` : `${code}: ${problem.fields?.[0]?.message ?? problem.message}`, text: `ยังไม่ได้เพิ่มบรรทัด ค้นด้วยชื่อได้ ${kept}`, isMissing, isLacking: !!made }
      const { product, unitId, unit, factor, isConfirmed } = answer.data as BarcodeFound
      const found = { unitId, unitName: unit, unitFactor: factor, baseUnit: product.baseUnit }
      const key = made?.get(product.id)
      if (key && work.view.draft.lines.some((line) => line.key === key)) putLines((lines) => lines.map((line) => (line.key === key && !line.unit ? { ...line, unit: found } : line)))
      else if (product.cannotSellBecause.includes('not_in_shop')) return { ...notSold(product, `เลข ${code} `), isLacking: !!made }
      else {
        add(lineOf(product.id, found), isFree())
        gotLine(work, product.id, before?.code, code)
        if (made) work.boxSeen(hadLine(product.id))
      }
      return isConfirmed ? undefined : { kind: 'warn', title: `ยังไม่มีใครยืนยันเลข ${code} กับกล่องจริง`, text: `เพิ่ม ${product.tradeName} หน่วย ${unit} ให้แล้ว ดูว่าสินค้าและหน่วยตรงกับกล่องที่ถืออยู่` }
    })
  }

  const adding = useAdding(work, (code, made, isElse) => {
    // The word that was searched finds them now.
    setSearches((n) => n + 1)
    if (code) scan(code, made, isElse)
  }, scanField)
  // The units that can be chosen may have changed. The server only says so of those that a line has, so they are loaded again with
  // every answer of the draft, and after a page where somebody may have changed them.
  const { refetch } = products
  const isAdding = !!adding.page
  const last = useRef({ seen, isAdding })
  useEffect(() => {
    const isOld = last.current.seen !== seen || (last.current.isAdding && !isAdding)
    // What was found before may be sold here by now. The word that was searched stays, unless it was for what was added.
    if (last.current.isAdding && !isAdding) void client.invalidateQueries({ queryKey: ['search', 'products'] })
    last.current = { seen, isAdding }
    if (isOld && work.view.draft.lines.length > 0) void refetch()
  }, [seen, isAdding, work, refetch, client])

  // It may have been scanned far from where this is said.
  const newest = view.boxes[0]?.code
  useEffect(() => { if (newest) search.current?.scrollIntoView({ block: 'nearest' }) }, [newest])

  const sum = sumOf(details)
  const open = openIn(view)
  /** Presses that a changed price stopped. The button is off then, far below the price. */
  const [stopped, setStopped] = useState(0)
  useEffect(() => { if (stopped) document.querySelector<HTMLElement>('[data-changed]')?.focus() }, [stopped])
  // What it shows must be as the server has it now, and as it stood on the screen: somebody may have changed the draft or a
  // unit, or taken in the same bill.
  async function finish() {
    await work.look()
    if (work.isSaved && !work.isIncomplete && work.view.seen.status === 'draft' && work.view.unitChanges.size === 0 && !work.view.seen.stalePrices?.length && openIn(work.view) === 0) setAsking('confirm')
    else if (work.view.seen.stalePrices?.length) setStopped((n) => n + 1)
    // What it says stands far above the button.
    else if (work.view.message) status.current?.focus()
  }
  const empties = draft.lines.reduce((n, l) => n + [l.freeQty, l.lineDiscount].filter((each) => !each.trim()).length, draft.billDiscount.trim() ? 0 : 1)
  const needed = neededIn(details)
  const unknown = view.boxes.filter(({ kind }) => kind === 'unknown')
  // Those with a name were not scanned.
  const lacking = unknown.some(({ name }) => !name) ? 'มีกล่องที่ยิงแล้วไม่ทราบว่าคือสินค้าใด' : unknown.length > 0 ? 'มีสินค้าที่ไม่ทราบว่าเพิ่มหรือเปิดขายแล้วหรือยัง' : 'มีกล่องที่ยังไม่มีบรรทัด'
  const why = isOver ? 'ทำใบนี้ต่อไม่ได้แล้ว' : view.finding > 0 ? `รอคำตอบของกล่องที่ยิง ${view.finding} กล่อง` : isIncomplete ? `${lacking} ทำตามคำเตือนด้านบนก่อน` : draft.lines.length === 0 ? 'ยังไม่มีสินค้า' : wrong.length > 0 ? 'แก้ช่องที่ผิดก่อน' : view.theirs ? 'มีคนแก้ร่างนี้ไปก่อน ดูข้อที่ต่างด้านบน' : message?.stops ? 'ยังไม่ได้บันทึกร่าง' : needed ? `ใส่ก่อน: ${needed}` : isSaved && view.unitChanges.size > 0 ? 'มีบรรทัดที่หน่วยเปลี่ยน ตรวจแล้วเลือกหน่วยก่อน' : isSaved && seen.stalePrices?.length ? 'ราคาขายหรือหน่วยเปลี่ยนไปหลังคีย์ราคาใหม่ เลือกก่อนว่าจะใช้ราคาใหม่ต่อหรือเอาออก' : isSaved && open > 0 ? `แก้หรือยืนยันที่ผิดปกติก่อน เหลือ ${open} จุด` : undefined
  const saved = isOver ? 'ไม่บันทึกต่อแล้ว' : message?.stops === 'unsure' ? 'ไม่ทราบว่าบันทึกล่าสุดแล้วหรือยัง' : wrong.length > 0 ? 'ยังไม่ได้บันทึก เพราะมีช่องที่ต้องแก้' : view.theirs && !isDirty ? 'หยุดไว้ก่อน เพราะมีคนแก้ร่างนี้' : message?.stops ? 'ยังไม่ได้บันทึก' : view.isBusy ? 'กำลังทำงาน…'
    : isDirty ? 'ยังไม่ได้บันทึก จะบันทึกเมื่อหยุดพิมพ์' : view.savedAt ? `บันทึกร่างแล้ว ${formatDateTime(view.savedAt)}` : 'เปิดร่างที่บันทึกไว้แล้ว ยังไม่มีอะไรเปลี่ยน'
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" onClick={onBack}>ดูร่างทั้งหมด</Button>
        {!isOver && <Button variant="outline" busy={view.isBusy} onClick={() => setAsking('discard')}>ทิ้งร่างนี้</Button>}
        <p ref={status} role="status" tabIndex={-1} className="rounded-sm text-sm">{saved}</p>
      </div>
      {message && (
        <Notice kind={message.kind} title={message.title} actions={message.stops === 'unsure' ? <Button variant="outline" busy={view.isBusy} onClick={() => { keepFocus(); void work.look() }}>ลองใหม่ตอนนี้</Button> : view.theirs ? (
          <>
            {isDirty && <Button variant="outline" busy={view.isBusy || wrong.length > 0} onClick={() => { keepFocus(); void work.keepMine() }}>เก็บตามจอนี้ แทนของคนอื่น</Button>}
            <Button variant="outline" busy={view.isBusy} onClick={() => { keepFocus(); work.takeTheirs() }}>{isDirty ? 'ใช้ของคนอื่น ทิ้งที่พิมพ์บนจอนี้' : 'ดูแล้ว ใช้ค่าล่าสุดนี้'}</Button>
          </>
        ) : seen.status !== 'draft' && <Button variant="outline" onClick={onConfirmed}>เปิดใบรับ</Button>}>
          {[...message.lines, ...(view.theirs ? [...differences(view.theirs.details, draft, products.nameOf), ...(isDirty ? ['เลือกก่อนว่าจะใช้ของใคร'] : [])] : [])].map((line) => <p key={line} className="wrap-anywhere">{line}</p>)}
        </Notice>
      )}
      {!isOver && <InPlaceOf draft={seen} onOpen={onReceipt} />}
      <Saving value={isOver}>
        <section aria-label="หัวใบ" className="flex flex-col gap-4 rounded-lg border border-border bg-card p-4">
          <SupplierPick id={draft.supplierId} error={errorOf('supplierId')} dueOn={draft.dueOn} receivedOn={draft.receivedOn} onPick={(supplierId) => put({ supplierId })} onDue={(dueOn) => put({ dueOn })} />
          <div className="grid items-start gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <TextField {...own('billNo')} maxLength={100} hint={codeHint(draft.billNo) ?? 'ไม่มีเลขให้เว้นว่าง อย่าพิมพ์ 0'} />
            <DateField {...own('receivedOn')} hint={wrongYear(draft.receivedOn) ?? formatDate(draft.receivedOn || null)} />
            <DateField {...own('dueOn')} hint={wrongYear(draft.dueOn) ?? formatDate(draft.dueOn || null)} />
            <SelectField label={headNames.taxMode} options={taxModes} value={draft.taxMode} onChange={(taxMode) => put({ taxMode: taxMode as TaxMode })} error={errorOf('taxMode')} hint={details.lines.some((line) => wantsTax(details, line)) ? 'ใส่ยอดแล้ว แต่ทุนยังไม่ทราบ เพราะไม่รู้ว่ายอดในบิลรวม VAT หรือไม่ ดูที่บิลแล้วเลือก ไม่มี VAT, ราคารวม VAT แล้ว หรือ VAT แยกท้ายบิล' : undefined} />
            {hasVAT(draft.taxMode) && <TextField {...own('vatRate')} inputMode="decimal" hint="เว้นว่าง: ใช้อัตราที่ร้านตั้งไว้" />}
          </div>
          {isSaved && <Warnings of={seen.warnings} />}
        </section>
        <SearchPick key={searches} label="ยิง Barcode หรือค้นสินค้าที่มีในร้าน" name="products" place={search} keyOf={({ id }: ProductToSell) => id}
          ask={findProducts}
          textOf={(one) => [productName(one), one.nameTh, one.genericName, one.cannotSellBecause.includes('not_in_shop') && 'สาขานี้ยังไม่ได้เปิดขาย'].filter(Boolean).join(' · ')}
          onPick={(one) => (one.cannotSellBecause.includes('not_in_shop') ? work.say({ code: picked(one.id), name: productName(one), ...notSold(one) }) : (add(lineOf(one.id, null), false), gotLine(work, one.id), work.boxSeen(picked(one.id))))}
          onEnter={(typed) => { if (!isLikeBarcode(typed) || isOver) return false; scan(typed.replace(/\s/g, '')); return true }}
          renderAfter={(q, { isNone, isCut, isCode }) => (isLikeBarcode(q) ? isNone && <p className="text-sm">กด Enter ในช่องนี้เพื่อหาเลขนี้อีกครั้ง</p>
            : (
              <>
                {isNone && isCode && <p className="text-sm wrap-anywhere">{q} ไม่ใช่รูปแบบบาร์โค้ดสินค้า ค้นด้วยชื่อบนกล่อง</p>}
                {mayAdd && isCut ? <p className="text-sm">พิมพ์เพิ่มก่อน จึงจะเพิ่มสินค้าใหม่ได้ ตัวที่ต้องการอาจอยู่ในรายการที่ยังไม่แสดง</p>
                  : mayAdd ? <div><Button variant="outline" size="sm" onClick={() => adding.begin(isCode ? {} : { q })}>{isNone ? 'ไม่มีในร้าน' : 'ไม่มีตัวที่ต้องการ'} เพิ่มสินค้าใหม่</Button></div>
                  : isNone && <p className="text-sm">ไม่มีในร้าน {whoAdds}เพิ่มก่อน ร่างนี้เก็บไว้ทำต่อได้</p>}
              </>
            ))} />
        {view.boxes.map((box) => { const { code, kind, title, text, isMissing, product, name = code } = box; return (
          <Notice key={code} kind={kind} title={title} actions={(
            <>
              {mayAdd && isMissing && <Button variant="outline" size="sm" onClick={() => adding.begin({ code }, box)}>เพิ่มสินค้านี้</Button>}
              {mayAdd && product && <Button variant="outline" size="sm" onClick={() => adding.begin({ product, ...(code !== picked(product.id) && { code }) }, box)}>เปิดดูสินค้านี้</Button>}
              <Button variant="outline" size="sm" aria-label={`ดูแล้ว: ${name || 'กล่องก่อนล็อกจอ'}`} onClick={() => { keepAtScan(); work.boxSeen(code) }}>ดูแล้ว</Button>
            </>
          )}>{text}{(isMissing || product) && !mayAdd && ` · ${whoAdds}${product ? 'เปิดขาย' : 'เพิ่ม'}ก่อน ร่างนี้เก็บไว้ทำต่อได้`}{product && mayAdd && kind === 'block' && ' · เปิดดูแล้วกด “เปิดขายในสาขานี้” จึงจะได้บรรทัด'}</Notice>
        ) })}
        {products.error && <Notice kind="unknown" title="โหลดชื่อและหน่วยของสินค้าไม่ได้" actions={<Button variant="outline" size="sm" onClick={() => void products.refetch()}>ลองใหม่</Button>} />}
        {draft.lines.length === 0 && <Empty>ยิงหรือค้นสินค้าตัวแรกเพื่อเริ่ม</Empty>}
        {draft.lines.map((line, index) => { const first = draft.lines.findIndex(({ productId }) => productId === line.productId); const product = products.productOf(line.productId); return (
          <Line key={line.key} line={line} wantsTax={wantsTax(details, details.lines[index])} index={index} name={products.nameOf(line.productId)} product={product} view={view} work={work} isFirst={line.key === added} errorOf={errorOf}
            put={(next) => putLines((lines) => lines.map((each) => (each.key === line.key ? next : each)))}
            onLot={() => { const lot = lineOf(line.productId, line.unit); setAdded(lot.key); putLines((lines) => lines.toSpliced(index + 1, 0, line.worked === 'unitPrice' ? lot : typedIn(lot, { unitPrice: line.unitPrice }))) }}
            onAccept={onAccept}
            prices={first === index ? <NewPrices productId={line.productId} name={products.nameOf(line.productId)} view={view} maySet={maySetPrices} errorOf={errorOf} put={(change) => put({ prices: change(work.view.draft.prices) })} /> : <p className="text-sm text-muted-foreground">ราคาขายของสินค้านี้อยู่ที่บรรทัด {first + 1}</p>}
            photo={first === index && product && photo?.({ id: product.id, version: product.version, name: productName(product) })}
            onRemove={() => { keepFocus(); putLines((lines) => lines.filter((each) => each.key !== line.key)) }} />
        ) })}
        <section aria-label="ท้ายบิล" className="flex flex-col gap-4 rounded-lg border border-border bg-card p-4">
          {empties > 0 && draft.lines.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span>ช่องแถมและส่วนลดที่ว่าง {empties} ช่อง คือ “ไม่ทราบ”</span>
              <Button variant="outline" size="sm" onClick={() => { keepFocus(); put({ billDiscount: draft.billDiscount.trim() || '0', lines: draft.lines.map((l) => ({ ...l, freeQty: l.freeQty.trim() || '0', lineDiscount: l.lineDiscount.trim() || '0' })) }) }}>ดูบิลแล้ว ไม่มีแถมและส่วนลดอื่น ใส่ 0</Button>
            </div>
          )}
          <div className="grid items-start gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <TextField {...own('billDiscount')} inputMode="decimal" />
            <TextField {...own('billTotal')} inputMode="decimal" hint="ยอดสุดท้ายในบิล รวม VAT ใส่เพื่อเทียบกับที่คีย์" />
            <p className="flex flex-col"><span className="font-display text-sm font-semibold">รวมทุกบรรทัด</span>{sum.lines === null || sum.lines < 0 ? UNKNOWN : bahtOf(sum.lines)}</p>
            <p className="flex flex-col"><span className="font-display text-sm font-semibold">หลังส่วนลดท้ายบิล{draft.taxMode === 'added' && ' ก่อน VAT'}</span><b className="text-xl">{sum.all === null || sum.all < 0 ? UNKNOWN : bahtOf(sum.all)}</b></p>
          </div>
          <Checks checked={seen.checks.bill} what="ยอดท้ายบิล " isWaiting={!isSaved} isOld={isDirty} onAccept={isOver ? undefined : () => onAccept(null)} />
          <div className="flex flex-wrap items-center gap-2"><Button busy={!isSaved} disabledReason={why} onClick={() => void finish()}>ตรวจครั้งสุดท้ายและรับเข้า</Button></div>
        </section>
      </Saving>
      {adding.page && adder(adding.page)}
      {asking === 'confirm' && <ConfirmReceipt work={work} view={view} supplier={<SupplierName id={seen.details.supplierId} />} maySetPrices={maySetPrices} nameOf={products.nameOf} onDone={onConfirmed} onClose={() => { setAsking(undefined); if (work.view.seen.stalePrices?.length) setStopped((n) => n + 1) }} />}
      {asking === 'discard' && <Discard work={work} onDone={onBack} onClose={() => setAsking(undefined)} />}
    </>
  )
}

function Discard({ work, onDone, onClose }: { work: OpenDraft; onDone: () => void; onClose: () => void }) {
  const [problem, setProblem] = useState<string>()
  async function discard() {
    const { seen } = work.view
    const { isDone, isUnsure, problem: refusal } = resultOf(await discardGoodsReceipt(seen.id, { version: seen.version }, { signal: inTime() }).catch(() => undefined))
    if (isDone || refusal.code === 'receipt_not_found') { work.drop(); return onDone() }
    setProblem(isUnsure ? 'ไม่ทราบว่าทิ้งแล้วหรือยัง กดอีกครั้งได้' : `ยังไม่ได้ทิ้ง ${refusal.message}`)
    if (!isUnsure) void work.look()
  }
  return (
    <ConfirmDialog title="ทิ้งร่างนี้" description={`ที่คีย์ไว้ ${work.view.draft.lines.length} บรรทัดจะหายและเอากลับมาไม่ได้ ไม่มีอะไรเข้าสต็อก`} confirm="ทิ้งร่าง" cancel="เก็บร่างไว้" onConfirm={discard} onCancel={onClose}>
      {problem && <Notice kind="block" title={problem} />}
    </ConfirmDialog>
  )
}

function SupplierName({ id }: { id: number | null }) {
  const { data, error } = useSupplier(id)
  return id === null ? UNKNOWN : data?.details.name ?? (error ? 'โหลดชื่อไม่ได้' : 'กำลังโหลด…')
}

type SupplierPickProps = { id: number | null; error?: string; receivedOn: string; dueOn: string; onPick: (id: number) => void; onDue: (day: string) => void }

function SupplierPick({ id, error, receivedOn, dueOn, onPick, onDue }: SupplierPickProps) {
  const client = useQueryClient()
  const { data } = useSupplier(id)
  const [isChanging, setIsChanging] = useState(false)
  /** The name that the form to add one begins with. */
  const [adding, setAdding] = useState<string>()
  const whole = useRef<HTMLDivElement>(null)
  const keepFocus = useFocusKept(whole)
  const pick = (next: number) => { keepFocus(); setIsChanging(false); setAdding(undefined); onPick(next) }
  const credit = data?.creditDays ?? null
  const day = credit === null || !isDay(receivedOn) ? undefined : new Date(Date.parse(`${receivedOn}T00:00:00Z`) + credit * 86_400_000).toISOString().slice(0, 10)
  return (
    <div ref={whole} role="group" aria-label="ผู้ขาย" tabIndex={-1} className="flex flex-col gap-2 rounded-sm">
      {id !== null && (
        <div className="flex flex-wrap items-center gap-2">
          <p className="min-w-0 wrap-anywhere"><span className="font-display text-sm font-semibold">ผู้ขาย: </span><b><SupplierName id={id} /></b>{data && <span className="text-sm text-muted-foreground"> · วันเครดิต {creditOf(credit)}</span>}</p>
          {!isChanging && <Button variant="outline" size="sm" onClick={() => setIsChanging(true)}>เปลี่ยนผู้ขาย</Button>}
          {day && day !== dueOn && <Button variant="outline" size="sm" onClick={() => { keepFocus(); onDue(day) }}>ใช้วันครบกำหนด {formatDate(day)}</Button>}
        </div>
      )}
      {(id === null || isChanging) && (
        <SearchPick label="ค้นผู้ขายด้วยชื่อ" name="suppliers" isFirst={isChanging} keyOf={({ id: each }: SupplierInList) => each} textOf={({ name }) => name} onPick={(one) => pick(one.id)}
          ask={async (q, signal) => ({ items: (await loaded(listSuppliers({ q }, { signal }))).suppliers })}
          renderAfter={(q) => <div><Button variant="outline" size="sm" onClick={() => setAdding(q)}>เพิ่มผู้ขายใหม่ชื่อ “{q}”</Button></div>} />
      )}
      {error && <p role="alert" className="text-sm">{error}</p>}
      {adding !== undefined && <AddSupplier start={adding} onCancel={() => setAdding(undefined)} onDone={(one) => { pick(one.id); void client.invalidateQueries({ queryKey: getListSuppliersQueryKey() }) }} />}
    </div>
  )
}
