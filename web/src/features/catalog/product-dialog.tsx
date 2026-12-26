import { useQuery, useQueryClient } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { FieldProblem, Product, ProductDetails, ProductToSell } from '@/api/api.gen.schemas'
import { getGetProductQueryKey, getListProductsQueryKey, getProduct, saveProductInShop, suspendProduct } from '@/api/catalog'
import { Button, IconButton } from '@/ui/button'
import { formatDateTime } from '@/ui/dates'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/ui/dialog'
import { Notice } from '@/ui/notice'
import { UNKNOWN } from '@/ui/unknown'
import { ProductForm } from './product-form'
import { InShopForm, SuspendForm } from './product-forms'
import { SellStatus } from './sell-status'
import { useFocusKept } from './use-focus-kept'
import { inTime, kindOf, legalClassOf, loaded, problemOf, resultOf, strengthOf } from './words'

type ProductDialogProps = {
  /** What the list says, for who may not see more and until the rest is there. */
  row: ProductToSell
  /** The list says it now, and not only when this was opened. */
  isCurrent: boolean
  mayEdit: boolean
  /** What was done just before it opened. */
  begunWith?: string
  /** Where the focus goes when it closes. true: where it was before. */
  focusAfter: () => HTMLElement | true | null
  onClose: () => void
}
/** What came of the last thing that was sent, when it was not simply done. */
type Outcome = { isUnsure: boolean; title: string; typed?: string }

export function ProductDialog({ row, isCurrent, mayEdit, begunWith = '', focusAfter, onClose: leave }: ProductDialogProps) {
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
  const [asking, setAsking] = useState<{ form: 'shop' | 'suspend'; seen: Product }>()
  const [editing, setEditing] = useState<Product>()
  const [outcome, setOutcome] = useState<Outcome>()
  /** Nobody knows what the server has now, so nothing else is changed until it was loaded. */
  const [mustLook, setMustLook] = useState(false)
  const [done, setDone] = useState(begunWith)
  const [isSending, setIsSending] = useState(false)
  /** The server just did something, so what is here is old. */
  const [isLooking, setIsLooking] = useState(false)
  const said = useRef<HTMLParagraphElement>(null)
  const keepFocus = useFocusKept(said)
  const isGone = useRef(false)
  useEffect(() => { isGone.current = false; return () => { isGone.current = true } }, [])

  const isReader = !mayEdit || problemOf(error).code === 'forbidden'
  const product = isReader ? undefined : data
  // Without the right a form goes too, but not silently. What is on its way still gets its answer.
  if (isReader && asking && !isSending) {
    setAsking(undefined)
    setOutcome({ isUnsure: false, title: 'ยังไม่ได้บันทึก สิทธิ์แก้ทะเบียนสินค้าของคุณถูกถอนไปก่อน' })
  }
  // The buttons go, also the one that had the focus.
  useEffect(() => { if (isReader && !asking && !editing && !said.current?.closest('[role=dialog]')?.contains(document.activeElement)) said.current?.focus() }, [isReader, asking, editing])

  const lookAtList = () => client.invalidateQueries({ queryKey: getListProductsQueryKey() })
  /** Both what is here and the list behind it. Asks nothing after the screen was locked. */
  async function look() {
    if (isGone.current) return false
    void lookAtList()
    setIsLooking(true)
    const { isSuccess } = await refetch()
    setIsLooking(false)
    setMustLook(!isSuccess)
    return isSuccess
  }

  /** Sends once. Whatever comes of it, somebody looks at what there is now before they send anything else. */
  async function send(request: Promise<{ status: number; data: unknown }>, what: string, typed: string): Promise<FieldProblem[] | undefined> {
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
    if (isDone) setDone(what)
    else setOutcome({ isUnsure, typed, title: isUnsure ? 'ไม่ทราบว่าบันทึกแล้วหรือยัง' : problem.code === 'changed' ? 'มีคนแก้ข้อมูลนี้ไปก่อน ครั้งนี้จึงยังไม่ได้บันทึก' : `ยังไม่ได้บันทึก ${problem.message}` })
    // Together: a form that is still open with nothing on its way would say that nothing was saved.
    setIsSending(false)
    setAsking(undefined)
  }

  function ask(form: 'shop' | 'suspend') {
    if (!product) return
    setOutcome(undefined)
    setDone('')
    setAsking({ form, seen: product })
  }

  async function lookAgain() {
    keepFocus()
    if (!(await look())) return
    setOutcome(undefined)
    setDone(outcome?.isUnsure ? 'นี่คือค่าตอนนี้ ดูก่อนว่าครั้งก่อนบันทึกแล้วหรือยัง ถ้ายัง ให้กดใหม่' : 'นี่คือค่าตอนนี้')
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
              {isStale ? <p>ที่เห็นด้านบนอาจเป็นค่าเก่า โหลดค่าตอนนี้มาดูก่อน จึงจะแก้ต่อได้</p> : isReader ? <p>ให้เจ้าของปรับสิทธิ์ที่หน้าพนักงาน หรือสลับคน</p> : isLooking ? <p>{loading}</p> : <p>ด้านบนคือค่าตอนนี้ ดูก่อน ถ้ายังต้องการเปลี่ยน ให้กดใหม่</p>}
            </Notice>
          )}
          {!outcome && isStale && <Notice kind="warn" title={error?.message ?? 'โหลดค่าตอนนี้ไม่ได้'} actions={again}>{product ? 'ที่เห็นด้านบนอาจเป็นค่าเก่า' : 'โหลดรายละเอียดไม่ได้ เห็นเท่าที่รายการบอก'}</Notice>}
          <p ref={said} role="status" tabIndex={-1} className="rounded-sm text-sm text-muted-foreground empty:absolute">{done}</p>
        </div>
        <DialogFooter>
          {/* Busy and not gone, so the button that opened a form gets the focus back. */}
          {product && <Button variant={shop ? 'outline' : 'default'} busy={isBusy} onClick={() => ask('shop')}>{shop ? 'แก้ที่เก็บและจุดสั่งซื้อ' : 'เปิดขายในสาขานี้'}</Button>}
          {shop && <Button variant="outline" busy={isBusy} onClick={() => ask('suspend')}>{shop.suspendedBecause === null ? 'ระงับขาย' : 'เลิกระงับขาย'}</Button>}
          {product && <Button variant="outline" busy={isBusy} onClick={() => { setOutcome(undefined); setDone(''); setEditing(product) }}>แก้ข้อมูลสินค้า</Button>}
          <Button variant="outline" onClick={onClose}>ปิด</Button>
        </DialogFooter>
        {editing && <ProductForm product={editing} mayEdit={!isReader} onCancel={() => { setEditing(undefined); void look() }} onSaved={() => { setEditing(undefined); setDone('บันทึกแล้ว'); void look() }} />}
        {asking?.form === 'shop' && <InShopForm seen={asking.seen} onCancel={() => setAsking(undefined)} onSend={(body, typed) => send(saveProductInShop(row.id, body, { signal: inTime() }), asking.seen.shop ? 'บันทึกแล้ว' : 'เปิดขายในสาขานี้แล้ว', typed)} />}
        {asking?.form === 'suspend' && <SuspendForm seen={asking.seen} onCancel={() => setAsking(undefined)} onSend={(body, typed) => send(suspendProduct(row.id, body, { signal: inTime() }), body.suspend ? 'ระงับขายแล้ว' : 'เลิกระงับขายแล้ว', typed)} />}
      </DialogContent>
    </Dialog>
  )
}

/** missing: why something is not here that the list does not say. That is not the same as unknown. */
function Facts({ row, isCurrent, isOld, loading, product, missing }: { row: ProductToSell; isCurrent: boolean; /** What is in product may have changed: nobody could load it again. */ isOld: boolean; loading?: string; product?: Product; missing: string }) {
  const { details, shop, checkedAt, checkedBy, needsPharmacist } = product ?? {}
  const now = details ?? row
  const only = (value?: string | null) => (product ? value || UNKNOWN : missing)
  const isInShop = product ? !!shop : !row.cannotSellBecause.includes('not_in_shop')
  return (
    <>
      {loading ? <p>{loading}</p> : !isOld && (product || isCurrent) ? <SellStatus product={product ?? row} /> : <Notice kind="unknown" title="ไม่ทราบว่าตอนนี้ขายได้หรือไม่">{isOld ? 'รายละเอียดนี้อาจเป็นค่าเก่า โหลดค่าตอนนี้มาดูก่อน' : 'ที่เห็นด้านล่างอาจเป็นค่าเก่า ปิดแล้วค้นใหม่เพื่อดูค่าตอนนี้'}</Notice>}
      <List rows={[
        ['ชื่ออังกฤษ', now.tradeName],
        ['ชื่อไทย', now.nameTh || UNKNOWN],
        ['ชื่อสามัญ', now.genericName || UNKNOWN],
        ['ความแรงตามกล่อง', now.strengthText || UNKNOWN],
        ['ชนิด', kindOf(now)],
        ['ประเภทตามกฎหมาย', legalClassOf(now, (product ?? row).cannotSellBecause)],
        ['การยืนยันของเภสัชกร', isOld ? UNKNOWN : product ? (loading ?? (checkedAt ? `ยืนยันเมื่อ ${formatDateTime(checkedAt)} โดย ${checkedBy ?? UNKNOWN}` : needsPharmacist ? 'ยังไม่ยืนยัน ต้องให้เภสัชกรดู' : 'ยังไม่ยืนยัน')) : missing],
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

const Part = ({ title, children }: { title: string; children: ReactNode }) => <section className="flex flex-col gap-3 border-t border-border pt-4"><h3 className="font-semibold">{title}</h3>{children}</section>
const List = ({ rows }: { rows: [string, string][] }) => (
  <dl className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
    {rows.map(([name, value]) => <div key={name}><dt className="font-display text-sm font-semibold text-muted-foreground">{name}</dt><dd className="wrap-anywhere">{value}</dd></div>)}
  </dl>
)
const CannotCheck = ({ children }: { children: ReactNode }) => <Notice kind="unknown" quiet title="ตรวจยาตีกันจากข้อมูลนี้ไม่ได้">{children}</Notice>

/** Only a full list of ingredients that are all in the register can be checked. Anything else says that it cannot. */
function Ingredients({ of: { ingredientsKnown, ingredients, baseUnit } }: { of: ProductDetails }) {
  if (ingredientsKnown === 'none') return <p>ไม่มีตัวยา</p>
  const isFull = ingredientsKnown === 'complete' && ingredients.length > 0
  const why = ingredients.length === 0 ? 'ไม่ทราบตัวยา' : !isFull ? 'รู้ตัวยาไม่ครบ' : ingredients.some(({ code }) => !code) && 'มีตัวยาที่ไม่อยู่ในทะเบียนตัวยา'
  return (
    <>
      {ingredients.length > 0 && (
        <ul className="flex list-disc flex-col gap-1 pl-5">
          {ingredients.map((each, at) => <li key={at} className="wrap-anywhere">{each.name || UNKNOWN} · {strengthOf(each, baseUnit)}{!each.code && ' · ไม่อยู่ในทะเบียนตัวยา'}</li>)}
        </ul>
      )}
      {why && <CannotCheck>{why}</CannotCheck>}
    </>
  )
}
