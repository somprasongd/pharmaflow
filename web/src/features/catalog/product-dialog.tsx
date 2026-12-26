import { useQuery, useQueryClient } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { FieldProblem, Product, ProductToSell } from '@/api/api.gen.schemas'
import { changeProduct, getGetProductQueryKey, getListProductsQueryKey, getProduct, saveProductInShop, suspendProduct } from '@/api/catalog'
import { Button, IconButton } from '@/ui/button'
import { formatDateTime } from '@/ui/dates'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/ui/dialog'
import { Notice } from '@/ui/notice'
import { UNKNOWN } from '@/ui/unknown'
import { ConfirmProduct, confirmedWords, missingOf, whyNotConfirmed } from './confirm-product'
import { CannotCheck, Condition, Ingredients, List, Part, ProductConflict } from './product-facts'
import { ProductForm } from './product-form'
import { InShopForm, SuspendForm } from './product-forms'
import { SellStatus } from './sell-status'
import { useFocusKept } from './use-focus-kept'
import { useMayConfirm } from './use-may-confirm'
import { inTime, kindOf, legalClassOf, loaded, problemOf, resultOf } from './words'

type ProductDialogProps = {
  /** What the list says, for who may not see more and until the rest is there. */
  row: ProductToSell
  /** The list says it now, and not only when this was opened. */
  isCurrent: boolean
  mayEdit: boolean
  /** May say that the kind, the legal class and the ingredients are right. The server also asks for mayEdit. */
  mayClassify: boolean
  /** What was done just before it opened. */
  begunWith?: Done
  /** Where the focus goes when it closes. true: where it was before. */
  focusAfter: () => HTMLElement | true | null
  onClose: () => void
}
/** What was just done. asConfirmed: it was sent as confirmed, and what is loaded after that says whether it is. */
export type Done = { text: string; asConfirmed?: boolean }
type Verb = 'บันทึก' | 'ยืนยัน'
/** What came of the last thing that was sent, when it was not simply done. */
type Outcome = { isUnsure: boolean; title: string; typed?: string; /** Somebody else has to do it. */ noRight?: boolean; verb: Verb }

export function ProductDialog({ row, isCurrent, mayEdit, mayClassify, begunWith, focusAfter, onClose: leave }: ProductDialogProps) {
  const client = useQueryClient()
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: [...getGetProductQueryKey(row.id), 'dialog'],
    queryFn: ({ signal }) => loaded(getProduct(row.id, { signal: AbortSignal.any([signal, inTime()]) })),
    enabled: mayEdit, // the server gives the rest only to them
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
    gcTime: 0, // opened again, it shows nothing of before
  })
  const [asking, setAsking] = useState<{ form: 'shop' | 'suspend' | 'confirm'; seen: Product }>()
  const [editing, setEditing] = useState<Product>()
  const [outcome, setOutcome] = useState<Outcome>()
  /** Nobody knows what the server has now, so nothing else is changed until it was loaded. */
  const [mustLook, setMustLook] = useState(false)
  const [done, setDone] = useState(begunWith)
  const [isSending, setIsSending] = useState(false)
  /** The server just did something, so what is here is old. */
  const [isLooking, setIsLooking] = useState(false)
  const [mayStillConfirm, refuse] = useMayConfirm(mayClassify)
  const said = useRef<HTMLParagraphElement>(null)
  const keepFocus = useFocusKept(said)
  const isGone = useRef(false)
  useEffect(() => { isGone.current = false; return () => { isGone.current = true } }, [])

  const isReader = !mayEdit || problemOf(error).code === 'forbidden'
  const product = isReader ? undefined : data
  // Without the right a form goes too, but not silently. What is on its way still gets its answer.
  const mayConfirm = !isReader && mayStillConfirm
  const isConfirming = asking?.form === 'confirm'
  if (asking && !isSending && (isReader || (isConfirming && !mayConfirm))) {
    setAsking(undefined)
    setOutcome({ isUnsure: false, noRight: true, verb: isConfirming ? 'ยืนยัน' : 'บันทึก', title: `ยังไม่ได้${isConfirming ? 'ยืนยัน' : 'บันทึก'} สิทธิ์${isReader ? 'แก้ทะเบียนสินค้า' : 'จัดประเภทยา'}ของคุณถูกถอนไปก่อน` })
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
    setIsLooking(true)
    const { isSuccess, data: now } = await refetch()
    setIsLooking(false)
    setMustLook(!isSuccess)
    return isSuccess ? now : undefined
  }

  /** Sends once. Whatever comes of it, somebody looks at what there is now before they send anything else. */
  async function send(request: Promise<{ status: number; data: unknown }>, what: string, typed?: string, verb: Verb = 'บันทึก'): Promise<FieldProblem[] | undefined> {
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
    if (isDone) setDone({ text: what, asConfirmed: verb === 'ยืนยัน' })
    else setOutcome({ isUnsure, typed, verb, noRight, title: isUnsure ? `ไม่ทราบว่า${verb}แล้วหรือยัง` : problem.code === 'changed' ? `มีคนแก้ข้อมูลนี้ไปก่อน ครั้งนี้จึงยังไม่ได้${verb}` : `ยังไม่ได้${verb} ${problem.message}` })
    // Together: a form that is still open with nothing on its way would say that nothing was saved.
    setIsSending(false)
    setAsking(undefined)
  }

  function ask(form: 'shop' | 'suspend' | 'confirm') {
    if (!product) return
    setOutcome(undefined)
    setDone(undefined)
    setAsking({ form, seen: product })
  }

  function edit(seen: Product) {
    setOutcome(undefined)
    setDone(undefined)
    setEditing(seen)
  }

  async function lookAgain() {
    keepFocus()
    if (!(await look())) return
    setOutcome(undefined)
    setDone({ text: outcome?.isUnsure ? `นี่คือค่าตอนนี้ ดูก่อนว่าครั้งก่อน${outcome.verb}แล้วหรือยัง ถ้ายัง ให้กดใหม่` : 'นี่คือค่าตอนนี้' })
    said.current?.focus()
  }

  /** The server may have been slower than the list that was loaded then. */
  function onClose() {
    if (mustLook) void lookAtList()
    leave()
  }

  const isStale = !isReader && (mustLook || !!error)
  const again = <Button variant="outline" busy={isFetching} onClick={() => void lookAgain()}>โหลดค่าตอนนี้</Button>
  const { shop } = product ?? {}
  const isBusy = isStale || isFetching
  const missing = product && missingOf(product)
  // Only what was loaded after that says so. That the server took it says nothing.
  const isKnown = !!product && !isStale
  const isWaiting = !done?.asConfirmed || isLooking || (isFetching && !product)
  const confirmed = isWaiting ? undefined : !isKnown ? 'ยังไม่ทราบว่ายืนยันแล้วหรือไม่' : product.checkedAt && confirmedWords(product)
  const notConfirmed = !isWaiting && isKnown && !product.checkedAt && whyNotConfirmed(product)
  const loading = 'กำลังโหลดค่าตอนนี้…'
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent startAtTop finalFocus={focusAfter} className="sm:max-w-[46rem]">
        <DialogHeader>
          <DialogTitle className="min-w-0 flex-1 text-lg font-semibold wrap-anywhere">{(product?.details ?? row).tradeName}</DialogTitle>
          <IconButton label="ปิด" onClick={onClose}><X className="size-5" /></IconButton>
        </DialogHeader>
        <div className="flex min-h-0 flex-col gap-5 overflow-y-auto px-5 py-4" tabIndex={0} role="region" aria-label="รายละเอียดสินค้า">
          <Facts row={row} isCurrent={isCurrent} isOld={isStale && !!product} loading={isLooking || (isFetching && !product && !isCurrent) ? loading : undefined} product={product} missing={isReader ? 'เห็นได้เฉพาะคนที่แก้ทะเบียนสินค้าได้' : error ? 'โหลดไม่ได้' : 'กำลังโหลด…'} />
        </div>
        <div className="flex flex-col gap-2 px-5 not-empty:pb-3">
          {outcome && (
            <Notice kind={outcome.isUnsure ? 'unknown' : 'block'} title={outcome.title} actions={isStale && again}>
              {outcome.typed && <p className="wrap-anywhere">ที่คุณพิมพ์ {outcome.typed}</p>}
              {isStale ? <p>ที่เห็นด้านบนอาจเป็นค่าเก่า โหลดค่าตอนนี้มาดูก่อน จึงจะแก้ต่อได้</p> : isReader || outcome.noRight ? <p>ให้เจ้าของปรับสิทธิ์ที่หน้าพนักงาน หรือสลับคน</p> : isLooking ? <p>{loading}</p> : <p>ด้านบนคือค่าตอนนี้ ดูก่อน ถ้ายังต้องการเปลี่ยน ให้กดใหม่</p>}
            </Notice>
          )}
          {!outcome && isStale && <Notice kind="warn" title={error?.message ?? 'โหลดค่าตอนนี้ไม่ได้'} actions={again}>{product ? 'ที่เห็นด้านบนอาจเป็นค่าเก่า' : 'โหลดรายละเอียดไม่ได้ เห็นเท่าที่รายการบอก'}</Notice>}
          <p ref={said} role="status" tabIndex={-1} className="rounded-sm text-sm text-muted-foreground empty:absolute">{[done?.text, confirmed].filter(Boolean).join(' · ')}</p>
          {notConfirmed && <Notice kind="warn" title={notConfirmed}>{mayConfirm ? 'ดูให้แน่ก่อน แล้วกด “ยืนยันชนิดและประเภทยา” ด้านล่าง' : 'ให้เภสัชกรดูและยืนยัน'}</Notice>}
        </div>
        <DialogFooter>
          {/* Busy and not gone, so the button that opened a form gets the focus back. */}
          {product && <Button variant={shop ? 'outline' : 'default'} busy={isBusy} onClick={() => ask('shop')}>{shop ? 'แก้ที่เก็บและจุดสั่งซื้อ' : 'เปิดขายในสาขานี้'}</Button>}
          {shop && <Button variant="outline" busy={isBusy} onClick={() => ask('suspend')}>{shop.suspendedBecause === null ? 'ระงับขาย' : 'เลิกระงับขาย'}</Button>}
          {product && mayConfirm && !product.checkedAt && (missing ? <Button variant="outline" busy={isBusy} onClick={() => edit(product)}>{missing}</Button> : <Button variant="outline" busy={isBusy} onClick={() => ask('confirm')}>ยืนยันชนิดและประเภทยา</Button>)}
          {product && <Button variant="outline" busy={isBusy} onClick={() => edit(product)}>แก้ข้อมูลสินค้า</Button>}
          <Button variant="outline" onClick={onClose}>ปิด</Button>
        </DialogFooter>
        {editing && <ProductForm product={editing} mayEdit={!isReader} mayClassify={mayConfirm} onCancel={() => { setEditing(undefined); void look() }} onSaved={(_id, _details, asConfirmed) => { setEditing(undefined); setDone({ text: 'บันทึกแล้ว', asConfirmed }); void look() }} />}
        {asking?.form === 'shop' && <InShopForm seen={asking.seen} onCancel={() => setAsking(undefined)} onSend={(body, typed) => send(saveProductInShop(row.id, body, { signal: inTime() }), asking.seen.shop ? 'บันทึกแล้ว' : 'เปิดขายในสาขานี้แล้ว', typed)} />}
        {asking?.form === 'suspend' && <SuspendForm seen={asking.seen} onCancel={() => setAsking(undefined)} onSend={(body, typed) => send(suspendProduct(row.id, body, { signal: inTime() }), body.suspend ? 'ระงับขายแล้ว' : 'เลิกระงับขายแล้ว', typed)} />}
        {asking?.form === 'confirm' && <ConfirmProduct seen={asking.seen} onCancel={() => setAsking(undefined)} onSend={() => send(changeProduct(row.id, { version: asking.seen.version, confirm: true, details: asking.seen.details }, { signal: inTime() }), '', undefined, 'ยืนยัน')} />}
      </DialogContent>
    </Dialog>
  )
}

/** missing: why something is not here that the list does not say. That is not the same as unknown. */
function Facts({ row, isCurrent, isOld, loading, product, missing }: { row: ProductToSell; isCurrent: boolean; /** What is in product may have changed: nobody could load it again. */ isOld: boolean; loading?: string; product?: Product; missing: string }) {
  const { details, shop, checkedAt, checkedBy, needsPharmacist, conditionText } = product ?? {}
  const now = details ?? row
  const only = (value?: string | null) => (product ? value || UNKNOWN : missing)
  const isInShop = product ? !!shop : !row.cannotSellBecause.includes('not_in_shop')
  return (
    <>
      {loading ? <p>{loading}</p> : !isOld && (product || isCurrent) ? <SellStatus product={product ?? row} isChecked={product ? !!product.checkedAt : row.isChecked} /> : <Notice kind="unknown" title="ไม่ทราบว่าตอนนี้ขายได้หรือไม่">{isOld ? 'รายละเอียดนี้อาจเป็นค่าเก่า โหลดค่าตอนนี้มาดูก่อน' : 'ที่เห็นด้านล่างอาจเป็นค่าเก่า ปิดแล้วค้นใหม่เพื่อดูค่าตอนนี้'}</Notice>}
      {product ? <Condition text={conditionText} /> : <p>เงื่อนไขของทะเบียน: {missing}</p>}
      {product ? <ProductConflict of={product.classConflict} /> : row.kind === 'drug' && <p>ไม่ทราบว่าทะเบียนยากับฉลากร่างบอกประเภทยาตรงกันหรือไม่: {missing}</p>}
      <List rows={[
        ['ชื่ออังกฤษ', now.tradeName],
        ['ชื่อไทย', now.nameTh || UNKNOWN],
        ['ชื่อสามัญ', now.genericName || UNKNOWN],
        ['ความแรงตามกล่อง', now.strengthText || UNKNOWN],
        ['ชนิด', kindOf(now)],
        ['ประเภทตามกฎหมาย', legalClassOf(now, (product ?? row).cannotSellBecause)],
        ['การยืนยันของเภสัชกร', isOld ? UNKNOWN : product ? (loading ?? (checkedAt ? `ยืนยันเมื่อ ${formatDateTime(checkedAt)} โดย ${checkedBy ?? UNKNOWN}` : needsPharmacist ? 'ยังไม่ยืนยัน ต้องให้เภสัชกรดู' : now.kind ? 'ยังไม่ยืนยัน แต่ไม่กั้นการขาย' : 'ยังไม่ยืนยัน')) : missing],
        ['หน่วยฐาน', now.baseUnit],
        ['ผู้ผลิต', only(details?.manufacturer)],
        ['เลขทะเบียน', only(details?.registrationNo)],
      ]} />
      <Part title="ตัวยา">{details ? <Ingredients of={details} /> : <><p>{missing}</p><CannotCheck>ไม่มีรายการตัวยาให้ดูที่นี่</CannotCheck></>}</Part>
      <Part title="ในสาขานี้">
        {isInShop ? (
          <List rows={[
            ['ที่เก็บ', (product ? shop?.storagePlace : row.storagePlace) || UNKNOWN],
            ['จุดสั่งซื้อ', only(shop?.reorderPoint == null ? null : `${shop.reorderPoint} ${now.baseUnit}`)],
            ...(shop?.suspendedBecause ? [['ระงับขายเพราะ', shop.suspendedBecause] as [string, string]] : []),
          ]} />
        ) : <p>สาขานี้ยังไม่ได้เปิดขาย</p>}
      </Part>
    </>
  )
}
