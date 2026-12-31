import { useQuery, useQueryClient } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { FieldProblem, MergedProduct, ProductToSell, ProductUnit, TillProductConfirm } from '@/api/api.gen.schemas'
import { addProductBarcode, changeProduct, confirmTillProduct, findBarcode, getGetProductQueryKey, getListProductPricesQueryKey, getListProductsQueryKey, keepProductPicture, saveProductInShop, splitProduct, suspendProduct } from '@/api/catalog'
import { Button, IconButton } from '@/ui/button'
import { formatDateTime } from '@/ui/dates'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/ui/dialog'
import { Notice } from '@/ui/notice'
import { dosageForms } from '@/ui/product-words'
import { productName, UNKNOWN } from '@/ui/unknown'
import { useFocusKept } from '@/ui/use-focus-kept'
import { rowOf } from './central-copy'
import { ConfirmProduct, confirmedWords, missingOf, whyNotConfirmed } from './confirm-product'
import { MergedHere, MergeProduct, type BalanceOf, type MainFinder, type MergeHint } from './merge-product'
import { bottleOf, isBottled } from './product-draft'
import { CannotCheck, Condition, Ingredients, List, Part, ProductConflict } from './product-facts'
import { ProductForm } from './product-form'
import { InShopForm, SuspendForm } from './product-forms'
import { NextSteps, type NextStep } from './next-steps'
import { priceInList, priceKnown, priceStart, same as samePrice, type PriceKnown } from './price-words'
import { ProductPicture } from './product-picture'
import { PricesPart } from './product-prices'
import { UnitForms, Units, type Scanned, type UnitAsk } from './product-units'
import { loadProduct, usePrices, type ProductSeen } from './queries'
import { SellStatus } from './sell-status'
import { SendPicture } from './send-picture'
import { TillAdded } from './till-added'
import { useMayConfirm } from './use-may-confirm'
import { inTime, kindOf, legalClassOf, problemOf, resultOf, textIn, unitWords } from './words'

type ProductDialogProps = {
  /** What the list says, for who may not see more and until the rest is there. */
  row: ProductToSell
  /** The list says it now, and not only when this was opened. */
  isCurrent: boolean
  /** When the list that has row was loaded. Not there: row is only from when this was opened. */
  rowAt?: number
  mayEdit: boolean
  /** May say that the kind, the legal class and the ingredients are right. The server also asks for mayEdit. */
  mayClassify: boolean
  /** May see and set the prices of this shop. Not everybody who may edit products does. */
  mayPrice?: boolean
  /** May send a picture that waits. Only for who may not edit products: the others change it at once. */
  maySend?: boolean
  /** Goes to where goods are received. Not there: this person may not. null: they are there already. */
  onReceive?: (() => void) | null
  /** What else there is about what is in it, for who may edit it. version: another one may be another drug. Not there: nobody knows how it is now. */
  renderLabels?: (productId: number, version?: number) => ReactNode
  /** It was just added: what is left to do is listed. */
  isNew?: boolean
  /** Begins at the button that sets a price. */
  atPrice?: boolean
  /** How many there are, from the part that knows. */
  stock?: ReactNode
  balanceOf?: BalanceOf
  /** Not there: nobody can say here that one from a till is the same thing as another product. */
  finder?: MainFinder
  /** What was done just before it opened. */
  begunWith?: Done
  /** Where the focus goes when it closes. true: where it was before. */
  focusAfter: () => HTMLElement | true | null
  /** Shows another product instead. now: this one, when it is known how it is by now. */
  onOpen: (row: ProductToSell, now?: ProductSeen) => void
  onClose: (now?: ProductSeen) => void
  /** Finds the next one of the pending work that this was opened from, as it is by then, or says why there is none. Not there: this is the last. */
  onNext?: () => Promise<ProductToSell | string>
}
type Ask = { form: 'shop' | 'suspend' | 'confirm' } | { form: 'merge'; hints: MergeHint[] } | { form: 'split'; one: MergedProduct } | UnitAsk
/** What was just done. asConfirmed: it was sent as confirmed, and what is loaded after that says whether it is. */
export type Done = { text: string; asConfirmed?: boolean }
type Verb = 'บันทึก' | 'ยืนยัน' | 'แยก'
/** What came of the last thing that was sent, when it was not simply done. */
type Outcome = { isUnsure: boolean; title: string; typed?: string; /** Somebody else has to do it. */ noRight?: boolean; verb: Verb }

const priceButton = '[aria-label="ราคาของแต่ละหน่วย"] button'

export function ProductDialog({ row: listed, isCurrent, rowAt = 0, mayEdit, mayClassify, mayPrice = false, maySend, onReceive, renderLabels, isNew, atPrice, stock, balanceOf, finder, begunWith, focusAfter, onOpen, onClose: leave, onNext }: ProductDialogProps) {
  const client = useQueryClient()
  const { data, dataUpdatedAt, error, isFetching, refetch } = useQuery({
    queryKey: [...getGetProductQueryKey(listed.id), 'dialog'],
    queryFn: ({ signal }) => loadProduct(listed.id, AbortSignal.any([signal, inTime()])),
    enabled: mayEdit, // the server gives the rest only to them
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
    gcTime: 0, // opened again, it shows nothing of before
  })
  const [asking, setAsking] = useState<Ask & { seen: ProductSeen }>()
  const [editing, setEditing] = useState<ProductSeen>()
  const [outcome, setOutcome] = useState<Outcome>()
  /** Nobody knows what the server has now, so nothing else is changed until it was loaded. */
  const [mustLook, setMustLook] = useState(false)
  const [done, setDone] = useState(begunWith)
  /** What came of asking for the next one. busy: nothing yet. */
  const [next, setNext] = useState<{ busy?: boolean; text?: string }>({})
  const forgetNext = () => setNext(({ busy }) => ({ busy }))
  const [isSending, setIsSending] = useState(false)
  /** The server just did something, so what is here is old. */
  const [isLooking, setIsLooking] = useState(false)
  const [mayStillConfirm, refuse] = useMayConfirm(mayClassify)
  const said = useRef<HTMLParagraphElement>(null)
  const keepFocus = useFocusKept(said)
  const isGone = useRef(false)
  useEffect(() => { isGone.current = false; return () => { isGone.current = true } }, [])

  // Without the right there is only the list, and what was loaded before that may be newer. Another picture has the same version.
  const row = data && (data.version > listed.version || (data.version === listed.version && dataUpdatedAt > rowAt)) ? rowOf(data) : listed

  const prices = usePrices(listed.id, mayPrice)
  /** No answer came to a price that was sent. */
  const [isPriceUnsure, setPriceUnsure] = useState(false)
  const canPrice = mayPrice && problemOf(prices.error).code !== 'forbidden'
  // What was loaded before something went wrong may be old, and so may the list.
  const price = canPrice ? priceKnown(prices.error || isPriceUnsure ? undefined : prices.data) : isCurrent ? priceInList(listed.price) : 'unknown'
  const priceFrom = canPrice ? priceStart(prices.data) : listed.price?.startsAt
  const tillPrice = !canPrice ? 'คุณไม่มีสิทธิ์แก้ราคาขาย' : prices.isLoading ? undefined : prices.error || isPriceUnsure || !prices.data ? 'โหลดราคาไม่ได้'
    : prices.data.units?.find(({ isBase }) => isBase)?.now.find(samePrice({ priceType: 'retail', minQty: 1 }))?.priceSatang ?? 'ยังไม่ได้ตั้งราคาปลีก'
  const hasPriced = useRef(false)
  const whole = useRef<HTMLDivElement>(null)
  /** To the first button that does it, which stands further down. */
  const goTo = (button: string) => whole.current?.querySelector<HTMLElement>(button)?.focus()
  const toPrice = () => goTo(priceButton)
  const mustGo = !!atPrice && !!prices.data
  useEffect(() => { if (mustGo) whole.current?.querySelector<HTMLElement>(priceButton)?.focus() }, [mustGo, whole])

  const isReader = !mayEdit || problemOf(error).code === 'forbidden'
  const product = isReader ? undefined : data
  // Without the right a form goes too, but not silently. What is on its way still gets its answer.
  const mayConfirm = !isReader && mayStillConfirm
  const isConfirming = asking?.form === 'confirm'
  if (asking && !isSending && (isReader || (isConfirming && !mayConfirm))) {
    setAsking(undefined)
    setOutcome({ isUnsure: false, noRight: true, verb: isConfirming ? 'ยืนยัน' : 'บันทึก', title: `${asking.form === 'scan' ? 'ยิงต่อไม่ได้' : isConfirming ? 'ยังไม่ได้ยืนยัน' : 'ยังไม่ได้บันทึก'} สิทธิ์${isReader ? 'แก้ทะเบียนสินค้า' : 'จัดประเภทยา'}ของคุณถูกถอนไปก่อน` })
  }
  // The buttons go, also the one that had the focus.
  const isCutOff = isReader || !!outcome?.noRight
  useEffect(() => { if (isCutOff && !asking && !editing && !said.current?.closest('[role=dialog]')?.contains(document.activeElement)) said.current?.focus() }, [isCutOff, asking, editing])
  // Also when only the button to confirm goes, and nothing was open.
  const couldConfirm = useRef(false)
  useEffect(() => {
    if (couldConfirm.current && !mayConfirm && document.activeElement === document.body) said.current?.focus()
    couldConfirm.current = mayConfirm
  }, [mayConfirm])

  const lookAtList = () => client.invalidateQueries({ queryKey: getListProductsQueryKey() })
  /** Both what is here and the list behind it. Asks nothing after the screen was locked. */
  async function look() {
    if (isGone.current) return undefined
    void lookAtList()
    void client.invalidateQueries({ queryKey: getListProductPricesQueryKey(row.id) }) // a unit may have another name, and a drug other rules
    setIsLooking(true)
    const { isSuccess, data: now } = await refetch()
    setIsLooking(false)
    setMustLook(!isSuccess)
    return isSuccess ? now : undefined
  }

  /** Sends once. Whatever comes of it, somebody looks at what there is now before they send anything else. */
  async function send(request: Promise<{ status: number; data: unknown } | undefined>, what: string, typed?: string, verb: Verb = 'บันทึก'): Promise<FieldProblem[] | undefined> {
    setIsSending(true)
    const answer = await request.catch(() => undefined)
    const { isDone, isUnsure, problem } = resultOf(answer)
    if (!isDone && !isUnsure && problem.fields?.length) {
      setIsSending(false)
      return problem.fields
    }
    if (isUnsure) {
      setMustLook(true)
      if (!isGone.current) void lookAtList()
    } else void look()
    const noRight = problem.code === 'forbidden' || problem.code === 'pharmacist_only'
    if (noRight && verb === 'ยืนยัน') refuse()
    forgetNext()
    if (isDone) setDone({ text: what, asConfirmed: verb === 'ยืนยัน' })
    else setOutcome({ isUnsure, typed, verb, noRight, title: isUnsure ? `ไม่ทราบว่า${verb}แล้วหรือยัง` : problem.code === 'changed' ? `มีคนแก้ข้อมูลนี้ไปก่อน ครั้งนี้จึงยังไม่ได้${verb}` : `ยังไม่ได้${verb} ${problem.message}` })
    // Together: a form that is still open with nothing on its way would say that nothing was saved.
    setIsSending(false)
    setAsking(undefined)
  }

  /** The dialog of the scans stays for the next one, with what is there now. */
  async function scan(unit: ProductUnit, code: string): Promise<Scanned | undefined> {
    if (!asking) return undefined
    setIsSending(true)
    const answer = await addProductBarcode(row.id, unit.id, { version: asking.seen.version, barcode: code }, { signal: inTime() }).catch(() => undefined)
    if (answer?.status === 409 && answer.data.at) {
      setIsSending(false)
      return { at: answer.data.at }
    }
    if (answer?.status !== 200) {
      const wrong = await send(Promise.resolve(answer), '', `บาร์โค้ด: ${code}`)
      return wrong && { wrong: wrong.map(({ message }) => message).join(' ') }
    }
    const text = `${code} ผูกกับ ${unitWords(unit, asking.seen.details.baseUnit)} และยืนยันแล้ว`
    const now = await look()
    const same = now?.units?.find(({ id }) => id === unit.id)
    setIsSending(false)
    setAsking(now && same && { form: 'scan', seen: now, unit: same })
    if (same) return { done: text }
    setDone({ text })
    return undefined
  }

  async function openOther(code: string, isWanted: () => boolean) {
    const answer = await findBarcode({ code }, { signal: inTime() }).catch(() => undefined)
    if (!isWanted()) return undefined
    if (answer?.status !== 200) return 'เปิดดูไม่ได้ ลองอีกครั้ง หรือยิงเลขนี้ที่ช่องค้นในหน้ารายการ'
    if (hasPriced.current) void lookAtList()
    onOpen(answer.data.product, known())
    return undefined
  }

  /** Counts what was pressed, but not what is off or busy. Another product does not come over something that was begun since. */
  const pressed = useRef(0)
  async function openLater(asked: Promise<ProductToSell | string>) {
    const mine = pressed.current
    const other = await asked.catch(() => 'เปิดดูไม่ได้ ลองอีกครั้ง')
    if (isGone.current) return undefined
    if (mine !== pressed.current) return 'ไม่ได้เปิดให้ เพราะคุณกดอย่างอื่นก่อน'
    if (typeof other === 'string') return other
    if (hasPriced.current) void lookAtList()
    onOpen(other, known())
    return undefined
  }
  const openProduct = (id: number) => openLater(loadProduct(id, inTime()).then(rowOf))
  async function openNext(find: () => Promise<ProductToSell | string>) {
    keepFocus()
    setNext({ busy: true })
    setNext({ text: await openLater(find()) })
  }

  function confirmTill({ version }: ProductSeen, what: Omit<TillProductConfirm, 'version'>) {
    keepFocus()
    startPicture()
    void send(confirmTillProduct(row.id, { version, ...what }, { signal: inTime() }), what.barcodeOnly ? 'ยืนยันบาร์โค้ดแล้ว' : `ยืนยันแล้วว่าข้อมูลถูก${what.priceSatang ? '' : ' ราคายังไม่ได้ดู'}`)
  }

  function ask(what: Ask) {
    if (!product) return
    keepFocus()
    startPicture()
    setAsking({ ...what, seen: product })
  }

  function edit(seen: ProductSeen) {
    startPicture()
    setEditing(seen)
  }

  /** What was said of something else goes. */
  function startPicture() {
    setOutcome(undefined)
    setDone(undefined)
    forgetNext()
  }

  function keepPicture({ version }: ProductSeen, pictureId: number) {
    keepFocus()
    startPicture()
    void send(keepProductPicture(row.id, { pictureId, version }, { signal: inTime() }), 'บันทึกว่ารูปยังตรงแล้ว')
  }

  async function lookAgain() {
    keepFocus()
    if (!(await look())) return
    setOutcome(undefined)
    setDone({ text: outcome?.isUnsure ? `นี่คือค่าตอนนี้ ดูก่อนว่าครั้งก่อน${outcome.verb}แล้วหรือยัง ถ้ายัง ให้กดใหม่` : 'นี่คือค่าตอนนี้' })
    said.current?.focus()
  }

  const known = () => (isSending || isStale || isFetching ? undefined : product)
  /** The server may have been slower than the list that was loaded then. */
  function onClose() {
    if (mustLook || hasPriced.current) void lookAtList()
    leave(known())
  }

  const isStale = !isReader && (mustLook || !!error)
  const again = <Button variant="outline" busy={isFetching} onClick={() => void lookAgain()}>โหลดค่าตอนนี้</Button>
  const { shop, mergedInto } = product ?? {}
  const own = mergedInto ? undefined : product // nobody changes one that was merged
  const isBusy = isStale || isFetching
  const missing = product && missingOf(product)
  // Only what was loaded after that says so. That the server took it says nothing.
  const isKnown = !!product && !isStale
  const isWaiting = !done?.asConfirmed || isLooking || (isFetching && !product)
  const confirmed = isWaiting ? undefined : !isKnown ? 'ยังไม่ทราบว่ายืนยันแล้วหรือไม่' : product.checkedAt && confirmedWords(product)
  const notConfirmed = !isWaiting && isKnown && !product.checkedAt && whyNotConfirmed(product)
  const unitAsk = asking && isUnitAsk(asking) ? asking : undefined
  const loading = 'กำลังโหลดค่าตอนนี้…'
  const pictureId = (product ?? row).pictureId ?? (isCurrent || data ? 0 : undefined)
  const pictureNote = product || (isFetching && !isReader) ? undefined
    : row.pictureToCheck ? 'รูปนี้อาจไม่ตรง ยังไม่มีคนดูหลังแก้ชื่อหรือความแรง'
    : isCurrent ? undefined : 'ไม่ทราบว่ามีคนดูรูปนี้หลังแก้ชื่อหรือความแรงแล้วหรือยัง เทียบกับชื่อและความแรงก่อน'
  const mustSeePicture = !!own?.pictureToCheck && !isBusy && !isLooking
  const steps = ({ shop: here, units }: ProductSeen): NextStep[] => [
    { name: 'เปิดขายในสาขานี้', isDone: !!here, act: ['เปิดขาย', () => ask({ form: 'shop' })] },
    { name: 'ราคาขาย', isDone: price === 'unknown' ? undefined : price === 'some', act: canPrice ? ['ไปตั้งราคา', toPrice] : 'ให้คนที่มีสิทธิ์แก้ราคาขายตั้ง' },
    { name: 'บาร์โค้ด', isOptional: true, isDone: units && units.some(({ barcodes }) => barcodes.some(({ confirmedAt }) => confirmedAt)), act: ['ไปยิงบาร์โค้ด', () => goTo('[aria-label^="ยิงบาร์โค้ด"]')] },
    ...(onReceive === null ? [] : [{ name: 'รับของเข้าสต็อก', isDone: false, act: onReceive ? ['ไปหน้ารับเข้า', onReceive] : 'ให้คนที่มีสิทธิ์รับเข้าทำ' } satisfies NextStep]),
  ]
  const picture = <>
    <ProductPicture
      productId={row.id}
      name={productName(product?.details ?? row)}
      pictureId={pictureId}
      version={own?.version}
      onStart={startPicture}
      onNoRight={() => setOutcome({ isUnsure: false, noRight: true, verb: 'บันทึก', title: 'รูปสินค้ายังไม่เปลี่ยน สิทธิ์แก้ทะเบียนสินค้าของคุณถูกถอนไปก่อน' })}
      onReload={async () => { const seen = await look(); return seen && (seen.pictureId ?? 0) }}
      onKeep={own?.pictureToCheck ? () => keepPicture(own, own.pictureId ?? 0) : undefined}
      isKeeping={isBusy || isSending}
      note={pictureNote}
    />
    {maySend && isReader && <SendPicture productId={row.id} name={productName(row)} version={row.version} pictureId={pictureId} />}
  </>
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent startAtTop finalFocus={focusAfter} className="sm:max-w-[46rem]" onClickCapture={({ target }) => { if (!(target instanceof Element && target.closest('[data-disabled]'))) pressed.current += 1 }}>
        <DialogHeader>
          <DialogTitle className="min-w-0 flex-1 text-lg font-semibold wrap-anywhere">{(product?.details ?? row).tradeName}</DialogTitle>
          <IconButton label="ปิด" onClick={onClose}><X className="size-5" /></IconButton>
        </DialogHeader>
        <div ref={whole} className="flex min-h-0 flex-col gap-5 overflow-y-auto px-5 py-4" tabIndex={0} role="region" aria-label="รายละเอียดสินค้า">
          {isNew && product && <NextSteps steps={steps(product)} isBusy={isBusy} />}
          {mergedInto && <Notice kind="warn" title={`รวมเข้ากับ ${productName(mergedInto)} แล้ว`} actions={<Button variant="outline" size="sm" busy={next.busy} onClick={() => void openNext(() => loadProduct(mergedInto.id, inTime()).then(rowOf))}>เปิดดูตัวนั้น</Button>}>ขายและนับสต็อกเป็นตัวนั้น สินค้านี้จึงแก้ไม่ได้ ถ้าข้อมูลผิด ให้แก้ที่ตัวนั้น</Notice>}
          {product?.fromTill && !mergedInto && <TillAdded product={product} loadedAt={dataUpdatedAt} isBusy={isBusy || isLooking || isSending || (canPrice && prices.isFetching)} price={tillPrice} onConfirm={(what) => confirmTill(product, what)} onMerge={finder && ((hints) => ask({ form: 'merge', hints }))} onOpen={openProduct} />}
          <Facts price={price} priceFrom={priceFrom} onPrice={isNew || !canPrice || mergedInto ? undefined : toPrice} stock={stock} row={row} isCurrent={isCurrent} isOld={isStale && !!product} loading={isLooking || (isFetching && !product && !isCurrent) ? loading : undefined} product={product} picture={picture} missing={isReader ? 'เห็นได้เฉพาะคนที่แก้ทะเบียนสินค้าได้' : error ? 'โหลดไม่ได้' : 'กำลังโหลด…'}>
            {product?.units && <Units units={product.units} baseUnit={product.details.baseUnit} isBusy={isBusy} onAsk={own && ask} />}
          </Facts>
          {own && <MergedHere product={own} loadedAt={dataUpdatedAt} isBusy={isBusy || isLooking || isSending} mayClassify={mayConfirm} onSplit={(one) => ask({ form: 'split', one })} />}
          {!isReader && !mergedInto && renderLabels?.(row.id, isStale || isLooking ? undefined : (product ?? row).version)}
          {!mergedInto && <PricesPart productId={row.id} mayPrice={mayPrice} mustLook={isPriceUnsure} onMustLook={setPriceUnsure} onSent={() => { hasPriced.current = true }} />}
        </div>
        <div className="flex flex-col gap-2 px-5 not-empty:pb-3">
          {outcome && (
            <Notice kind={outcome.isUnsure ? 'unknown' : 'block'} title={outcome.title} actions={isStale && again}>
              {outcome.typed && <p className="wrap-anywhere">ที่คุณพิมพ์ {outcome.typed}</p>}
              {isStale ? <p>ที่เห็นด้านบนอาจเป็นค่าเก่า โหลดค่าตอนนี้มาดูก่อน จึงจะแก้ต่อได้</p> : isReader || outcome.noRight ? <p>ให้เจ้าของปรับสิทธิ์ที่หน้าพนักงาน หรือสลับคน</p> : isLooking ? <p>{loading}</p> : <p>ด้านบนคือค่าตอนนี้ ดูก่อน ถ้ายังต้องการเปลี่ยน ให้กดใหม่</p>}
            </Notice>
          )}
          {!outcome && isStale && <Notice kind="warn" title={error?.message ?? 'โหลดค่าตอนนี้ไม่ได้'} actions={again}>{product ? 'ที่เห็นด้านบนอาจเป็นค่าเก่า' : 'โหลดรายละเอียดไม่ได้ เห็นเท่าที่รายการบอก'}</Notice>}
          {product && !product.units && !isStale && !isFetching && <Notice kind="unknown" title="ไม่ทราบหน่วยและบาร์โค้ดของสินค้านี้" actions={again}>โหลดไม่ได้ หรือมีคนแก้ระหว่างโหลด จึงยังแก้หน่วยและยืนยันไม่ได้</Notice>}
          <p ref={said} role="status" tabIndex={-1} className="rounded-sm text-sm text-muted-foreground empty:absolute">{[next.text, done?.text, confirmed, mustSeePicture && 'ดูรูปสินค้าด้านบนว่ายังตรง'].filter(Boolean).join(' · ')}</p>
          {notConfirmed && own && <Notice kind="warn" title={notConfirmed}>{mayConfirm ? 'ดูให้แน่ก่อน แล้วกด “ยืนยันชนิดและประเภทยา” ด้านล่าง' : 'ให้เภสัชกรดูและยืนยัน'}</Notice>}
        </div>
        <DialogFooter>
          {/* Busy and not gone, so the button that opened a form gets the focus back. */}
          {own && <Button variant={shop ? 'outline' : 'default'} busy={isBusy} onClick={() => ask({ form: 'shop' })}>{shop ? 'แก้ข้อมูลของสาขานี้' : 'เปิดขายในสาขานี้'}</Button>}
          {own && shop && <Button variant="outline" busy={isBusy} onClick={() => ask({ form: 'suspend' })}>{shop.suspendedBecause === null ? 'ระงับขาย' : 'เลิกระงับขาย'}</Button>}
          {own && mayConfirm && !own.checkedAt && (missing ? <Button variant="outline" busy={isBusy} onClick={() => edit(own)}>{missing}</Button> : <Button variant="outline" busy={isBusy} disabledReason={own.units ? undefined : 'ยังยืนยันไม่ได้ เพราะไม่ทราบหน่วยและตัวคูณ'} onClick={() => ask({ form: 'confirm' })}>ยืนยันชนิดและประเภทยา</Button>)}
          {own && <Button variant="outline" busy={isBusy} onClick={() => edit(own)}>แก้ข้อมูลสินค้า</Button>}
          {onNext && <Button variant="outline" busy={isSending || next.busy} onClick={() => void openNext(onNext)}>ตัวถัดไปในงานค้าง</Button>}
          <Button variant="outline" onClick={onClose}>ปิด</Button>
        </DialogFooter>
        {editing && <ProductForm product={editing} mayEdit={!isReader} mayClassify={mayConfirm} onCancel={() => { setEditing(undefined); void look() }} onSaved={(_id, _details, asConfirmed) => { setEditing(undefined); setDone({ text: 'บันทึกแล้ว', asConfirmed }); void look() }} />}
        {asking?.form === 'shop' && <InShopForm seen={asking.seen} onCancel={() => setAsking(undefined)} onSend={(body, typed) => send(saveProductInShop(row.id, body, { signal: inTime() }), asking.seen.shop ? 'บันทึกแล้ว' : 'เปิดขายในสาขานี้แล้ว', typed)} />}
        {asking?.form === 'suspend' && <SuspendForm seen={asking.seen} onCancel={() => setAsking(undefined)} onSend={(body, typed) => send(suspendProduct(row.id, body, { signal: inTime() }), body.suspend ? 'ระงับขายแล้ว' : 'เลิกระงับขายแล้ว', typed)} />}
        {asking?.form === 'confirm' && asking.seen.units && <ConfirmProduct seen={asking.seen} units={asking.seen.units} onCancel={() => setAsking(undefined)} onSend={() => send(changeProduct(row.id, { version: asking.seen.version, confirm: true, details: asking.seen.details }, { signal: inTime() }), '', undefined, 'ยืนยัน')} />}
        {asking?.form === 'merge' && finder && <MergeProduct seen={asking.seen} hints={asking.hints} finder={finder} balanceOf={balanceOf} mayClassify={mayConfirm} mayPrice={canPrice} onReload={look} onOpen={openProduct}
          onTakeOff={(unit) => { const [barcode] = unit.barcodes; if (barcode) setAsking({ form: 'remove', unit, barcode, seen: product ?? asking.seen }) }}
          onDone={(text) => { setAsking(undefined); setDone({ text }); void look() }} onCancel={(isOld) => { setAsking(undefined); if (isOld) void look() }} />}
        {asking?.form === 'split' && <ConfirmDialog title={`แยก ${productName(asking.one)}`} description={`${asking.one.billsWithMainSinceMerge ? `สาขานี้มีบิลของ ${productName(asking.seen.details)} ${asking.one.billsWithMainSinceMerge.toLocaleString('en-US')} ใบตั้งแต่รวม บิลเหล่านั้นอยู่ที่ตัวนี้ต่อ ไม่ย้ายตามไป` : `สาขานี้ยังไม่มีบิลของ ${productName(asking.seen.details)} ตั้งแต่รวม`} แยกแล้วตัวนั้น${asking.one.needsPharmacist ? 'ขายไม่ได้จนกว่าเภสัชกรยืนยัน' : 'ขายเป็นของตัวเองอีกครั้ง'}${asking.one.isNoDrug && asking.seen.details.kind === 'drug' ? ' และขายเป็นของทั่วไปที่ไม่ตรวจยา แม้ตัวหลักเป็นยา' : ''}`} confirm="แยก" cancel="ไม่แยก"
          onConfirm={async () => { await send(splitProduct(asking.one.productId, { mergeId: asking.one.mergeId }, { signal: inTime() }), `แยก ${productName(asking.one)} แล้ว`, undefined, 'แยก') }} onCancel={() => setAsking(undefined)} />}
        {unitAsk && <UnitForms asking={unitAsk} mayConfirm={mayConfirm} onSend={send} onScan={scan} onOpenOther={openOther} onCancel={() => setAsking(undefined)} />}
      </DialogContent>
    </Dialog>
  )
}

const isUnitAsk = <What extends Ask>(what: What): what is Extract<What, UnitAsk> => !['shop', 'suspend', 'confirm', 'merge', 'split'].includes(what.form)

/** missing: why something is not here that the list does not say. That is not the same as unknown. */
function Facts({ price, priceFrom, onPrice, stock, row, isCurrent, isOld, loading, product, picture, missing, children }: { price: PriceKnown; priceFrom?: string | null; /** To where the price is set. */ onPrice?: () => void; stock?: ReactNode; row: ProductToSell; isCurrent: boolean; /** What is in product may have changed: nobody could load it again. */ isOld: boolean; loading?: string; product?: ProductSeen; picture: ReactNode; missing: string; /** The units, when they are known. */ children?: ReactNode }) {
  const { details, shop, checkedAt, checkedBy, needsPharmacist, conditionText, fromTill } = product ?? {}
  const now = details ?? row
  const only = (value?: string | null) => (product ? value || UNKNOWN : missing)
  const isInShop = product ? !!shop : !row.cannotSellBecause.includes('not_in_shop')
  return (
    <>
      {product?.mergedInto ? null : loading ? <p>{loading}</p> : !isOld && (product || isCurrent) ? <SellStatus product={product ?? row} price={price} priceFrom={priceFrom} isChecked={product ? !!product.checkedAt : row.isChecked} /> : <Notice kind="unknown" title="ไม่ทราบว่าตอนนี้ขายได้หรือไม่">{isOld ? 'รายละเอียดนี้อาจเป็นค่าเก่า โหลดค่าตอนนี้มาดูก่อน' : 'ที่เห็นด้านล่างอาจเป็นค่าเก่า ปิดแล้วค้นใหม่เพื่อดูค่าตอนนี้'}</Notice>}
      {price === 'none' && onPrice && <div><Button variant="outline" size="sm" onClick={onPrice}>ไปตั้งราคา</Button></div>}
      {stock}
      {product ? <Condition text={conditionText} /> : <p>เงื่อนไขของทะเบียน: {missing}</p>}
      {product ? <ProductConflict of={product.classConflict} /> : row.kind === 'drug' && <p>ไม่ทราบว่าทะเบียนยากับฉลากร่างบอกประเภทยาตรงกันหรือไม่: {missing}</p>}
      <List rows={[
        ['ชื่ออังกฤษ', now.tradeName],
        ['ชื่อไทย', now.nameTh || UNKNOWN],
        ['ชื่อสามัญ', now.genericName || UNKNOWN],
        ['ความแรงตามกล่อง', now.strengthText || UNKNOWN],
        ...(now.kind === 'drug' ? [['รูปแบบยา', details ? textIn(dosageForms, details.dosageForm) : missing] as [string, string]] : []),
        ...(details && isBottled(details) ? [['มิลลิลิตรต่อขวด', bottleOf(details)] as [string, string]] : []),
        ['ชนิด', kindOf(now)],
        ['ประเภทตามกฎหมาย', legalClassOf(now, (product ?? row).cannotSellBecause)],
        ['การยืนยันของเภสัชกร', isOld ? UNKNOWN : product ? (loading ?? (checkedAt ? `ยืนยันเมื่อ ${formatDateTime(checkedAt)} โดย ${checkedBy ?? UNKNOWN}` : needsPharmacist ? 'ยังไม่ยืนยัน ต้องให้เภสัชกรดู' : now.kind ? 'ยังไม่ยืนยัน แต่ไม่กั้นการขาย' : 'ยังไม่ยืนยัน')) : missing],
        ...(fromTill ? [['เพิ่มจากหน้าขาย', fromTill.isElsewhere ? 'เพิ่มที่สาขาอื่น' : `เมื่อ ${fromTill.saidAt ? formatDateTime(fromTill.saidAt) : UNKNOWN} · เครื่องบอกว่าคนเพิ่มคือ ${fromTill.saidBy ?? UNKNOWN}`] as [string, string]] : []),
        ['หน่วยฐาน', now.baseUnit],
        ['ผู้ผลิต', only(details?.manufacturer)],
        ['เลขทะเบียน', only(details?.registrationNo)],
      ]} />
      {picture}
      <Part title="ตัวยา">{details ? <Ingredients of={details} /> : <><p>{missing}</p><CannotCheck>ไม่มีรายการตัวยาให้ดูที่นี่</CannotCheck></>}</Part>
      <Part title="หน่วยและบาร์โค้ด">{children || <p>{product ? UNKNOWN : missing}</p>}</Part>
      <Part title="ในสาขานี้">
        {isInShop ? (
          <List rows={[
            ['ที่เก็บ', (product ? shop?.storagePlace : row.storagePlace) || UNKNOWN],
            ['จุดสั่งซื้อ', only(shop?.reorderPoint == null ? null : `${shop.reorderPoint} ${now.baseUnit}`)],
            ['ปุ่มขายบ่อย', only(shop && { true: 'ใช่', false: 'ไม่ใช่' }[`${shop.isQuick}`])],
            ...(shop?.suspendedBecause ? [['ระงับขายเพราะ', shop.suspendedBecause] as [string, string]] : []),
          ]} />
        ) : <p>สาขานี้ยังไม่ได้เปิดขาย</p>}
      </Part>
    </>
  )
}
