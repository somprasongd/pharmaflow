import { useQueryClient } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { ProductDetails, ProductToSell } from '@/api/api.gen.schemas'
import { addProduct, changeProduct, getListProductsQueryKey, listProducts } from '@/api/catalog'
import { Button, IconButton } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/ui/dialog'
import { Notice } from '@/ui/notice'
import { Saving } from '@/ui/saving'
import { productName } from '@/ui/unknown'
import { IngredientPicker } from './ingredient-picker'
import { nameOf } from './central-copy'
import { barcodesToScan, clean, confirmedBySaving, emptyDetails, isChanged, merge, missingFrom, unitsChanged, warningOf } from './product-draft'
import { hasField, ProductFields, wrongFields, type Errors } from './product-fields'
import { loadProduct, useChoices, type ProductSeen } from './queries'
import { useMayConfirm } from './use-may-confirm'
import { inTime, loaded, resultOf, searchFor } from './words'

type ProductFormProps = {
  /** As it was when the form opened. Nothing: add one. */
  product?: ProductSeen
  /** Of a new one: what somebody searched for before that. */
  start?: Partial<ProductDetails>
  /** It may go while the form is open. What was typed stays to be seen. */
  mayEdit: boolean
  /** Then saving also confirms the kind, the legal class and the ingredients (decided by the owner, 26 Dec 2026). */
  mayClassify: boolean
  /** The number of the product, what was sent, and whether that was sent as confirmed. Only the server says whether it is. */
  onSaved: (id: number, details: ProductDetails, asConfirmed: boolean) => void
  onCancel: () => void
  /** A new one with this name was sent and may be there. Without a name: that is known by now. */
  onMaybe?: (key: string, sent?: Pick<ProductDetails, 'tradeName' | 'strengthText'>) => void
}
/** mustLook: nobody knows what the server has now, so nothing is sent until somebody has looked. */
type Message = { kind: 'block' | 'unknown' | 'warn'; title: string; lines: string[]; mustLook?: boolean; /** Only true until this person may confirm again. */ noRight?: boolean; /** What was typed is there already, as long as nothing else is changed. */ isSame?: boolean }

export function ProductForm({ product, start, mayEdit, mayClassify, onSaved, onCancel, onMaybe }: ProductFormProps) {
  const client = useQueryClient()
  const choices = useChoices()
  const [seen, setSeen] = useState(product)
  const [blank] = useState({ ...emptyDetails, ...start })
  const [draft, setDraft] = useState(product?.details ?? blank)
  /** What was sent since the last look, and nobody knows whether the server did it. */
  const [sent, setSent] = useState<ProductDetails[]>([])
  const [errors, setErrors] = useState<Errors>({})
  const [message, setMessage] = useState<Message>()
  const [busy, setBusy] = useState(false)
  const [asking, setAsking] = useState<'leave' | 'ingredient'>()
  // The state only changes with the next render, which is too late for a second press.
  const running = useRef(false)
  /** Something was sent, and nobody knows yet whether the server did it. */
  const [isUnsure, setIsUnsure] = useState(false)
  /** What was sent last, which may be there now. */
  const last = useRef(blank)
  const form = useRef<HTMLFormElement>(null)
  const said = useRef<HTMLDivElement>(null)
  const isDirty = isChanged(draft, seen?.details ?? blank)
  const [mayStillConfirm, refuse] = useMayConfirm(mayClassify)
  const mayConfirm = mayEdit && mayStillConfirm
  /** The form said that saving confirms. When that changes, somebody reads it before anything is sent. */
  const [wasOffered, setWasOffered] = useState(false)
  if (mayConfirm && !wasOffered) {
    setWasOffered(true)
    if (message?.noRight) setMessage(undefined)
  }
  const missing = missingFrom(draft)
  /** A pharmacist confirms the units too, so without them saving does not count as that. */
  const cannotConfirm = missing ? `ยังไม่ระบุ${missing}` : seen && !seen.units ? 'ไม่ทราบหน่วยและตัวคูณของสินค้านี้ โหลดไม่ได้' : undefined
  const confirm = mayConfirm && !cannotConfirm
  const warning = confirm ? undefined : warningOf(draft, seen)
  const toScan = barcodesToScan(draft, seen)
  const unsure = seen ? 'ไม่ทราบว่าบันทึกแล้วหรือยัง' : 'ไม่ทราบว่าเพิ่มแล้วหรือยัง อาจเพิ่มไปแล้ว'
  const isThere = !!message?.isSame && !isDirty && !(confirm && !seen?.checkedAt)
  const cannotSend = !mayEdit || !!message?.mustLook

  useEffect(() => {
    const wrong = Object.keys(errors).length > 0 && form.current?.querySelector<HTMLElement>(wrongFields)
    if (wrong) wrong.focus()
    else if (message) said.current?.focus()
  }, [errors, message])
  // The page itself is closed or loaded again.
  useEffect(() => {
    if (!isDirty) return
    const ask = (event: BeforeUnloadEvent) => event.preventDefault()
    addEventListener('beforeunload', ask)
    return () => removeEventListener('beforeunload', ask)
  }, [isDirty])

  const lookAtList = () => client.invalidateQueries({ queryKey: getListProductsQueryKey() })
  async function run(work: () => Promise<void>) {
    if (running.current) return
    running.current = true
    setBusy(true)
    try { await work() } finally {
      running.current = false
      setBusy(false)
    }
  }

  function notConfirming(why: string) {
    setWasOffered(false)
    setMessage({ kind: 'block', title: 'ยังไม่ได้บันทึก', lines: [why, 'กดบันทึกอีกครั้งได้ แต่จะไม่ถือว่าคุณยืนยัน'], noRight: true })
  }

  /** Sends once, and never by itself again. */
  const save = () => run(async () => {
    if (cannotSend) return
    if (wasOffered && !mayConfirm && !cannotConfirm) return notConfirming('สิทธิ์จัดประเภทยาของคุณถูกถอนไปก่อน')
    const details = clean(draft)
    setErrors({})
    setMessage(undefined)
    last.current = details
    setIsUnsure(true)
    // Just what the form said above the button.
    const answer = await (seen ? changeProduct(seen.id, { version: seen.version, confirm, details }, { signal: inTime() }) : addProduct({ confirm, details }, { signal: inTime() })).catch(() => undefined)
    const { isDone, isUnsure: isUnknown, problem } = resultOf(answer)
    if (!seen && isDone) onMaybe?.(nameOf(details))
    if (answer && isDone) return onSaved(seen?.id ?? (answer.data as { id: number }).id, details, confirm)
    // A refusal says nothing about what was sent before it.
    setIsUnsure(isUnsure || isUnknown)
    if (isUnknown) {
      setSent((old) => [...old, details])
      if (!seen) onMaybe?.(nameOf(details), details)
      void lookAtList()
      return setMessage(seen
        ? { kind: 'unknown', title: unsure, lines: ['ที่พิมพ์ไว้ยังอยู่ โหลดค่าตอนนี้มาดูก่อน จึงจะบันทึกได้อีก'], mustLook: true }
        : { kind: 'unknown', title: unsure, lines: ['ที่พิมพ์ไว้ยังอยู่ ค้นชื่อนี้ดูก่อน จึงจะเพิ่มได้อีก จะได้ไม่มีสินค้าซ้ำ'], mustLook: true })
    }
    if (problem.code === 'changed') return setMessage({ kind: 'block', title: 'มีคนแก้ข้อมูลนี้ไปก่อน ครั้งนี้จึงยังไม่ได้บันทึก', lines: ['ที่พิมพ์ไว้ยังอยู่ โหลดค่าตอนนี้มาเทียบก่อน'], mustLook: true })
    if (problem.code === 'pharmacist_only') {
      refuse()
      return notConfirming(problem.message ?? '')
    }
    const wrong: Errors = problem.code === 'unit_in_use' ? { baseUnit: problem.message ?? '' } : Object.fromEntries((problem.fields ?? []).map(({ field, message: text }) => [field.replace(/^details\./, ''), text]))
    setErrors(wrong)
    const others = Object.entries(wrong).filter(([name]) => !hasField(name)).map(([, text]) => text)
    if (others.length > 0 || Object.keys(wrong).length === 0) setMessage({ kind: 'block', title: 'ยังไม่ได้บันทึก', lines: others.length > 0 ? others : [problem.message ?? ''] })
  })

  const look = () => run(async () => {
    try {
      if (seen) {
        const now = await loadProduct(seen.id, inTime())
        const { merged, lines } = merge(draft, sent, seen.details, now.details, choices.data)
        setSeen(now)
        setSent([])
        setIsUnsure(false)
        setDraft(merged)
        const isSame = [seen.details, ...sent].some((each) => isChanged(draft, each))
        return setMessage({ kind: 'warn', isSame, title: 'โหลดค่าตอนนี้แล้ว ตรวจก่อน แล้วกดบันทึก', lines: [...unitsChanged(seen, now), ...lines] })
      }
      const q = searchFor(last.current.tradeName)
      // Also what this shop does not sell yet: a new product is there.
      const pages = await Promise.all([loaded(listProducts({ q }, { signal: inTime() })), loaded(listProducts({ q, status: 'not_in_shop' }, { signal: inTime() }))])
      const found = pages.flatMap(({ products }) => products)
      if (found.length === 0) {
        setIsUnsure(false)
        onMaybe?.(nameOf(last.current))
      }
      setMessage(found.length === 0
        ? { kind: 'warn', title: 'ไม่พบชื่อนี้', lines: ['ถ้ายังต้องการเพิ่ม ให้กดเพิ่มสินค้าอีกครั้ง'] }
        : { kind: 'warn', title: `พบชื่อที่ตรงหรือคล้าย ${found.length} รายการ${pages.some(({ next }) => next) ? 'แรก' : ''}`, lines: [...found.map(lineOf), 'ถ้าตัวที่เพิ่งเพิ่มอยู่ในนี้แล้ว ให้ปิดฟอร์มนี้ ไม่ต้องเพิ่มอีก'] })
    } catch (error) {
      setMessage((old) => old && { ...old, lines: [`${(error as Error).message} ลองอีกครั้ง`] })
    }
  })

  const put = (part: Partial<ProductDetails>) => setDraft((old) => ({ ...old, ...part }))
  // The errors of the other rows would stand at the wrong one.
  const remove = (at: number) => { setErrors({}); put({ ingredients: draft.ingredients.filter((_, each) => each !== at) }) }
  const close = () => { if (!running.current) { if (isDirty || isUnsure) setAsking('leave'); else onCancel() } }
  return (
    <Dialog open onOpenChange={close}>
      <DialogContent className="sm:max-w-[46rem]">
        <DialogHeader>
          <DialogTitle className="min-w-0 flex-1 text-lg font-semibold wrap-anywhere">{product ? `แก้ข้อมูล: ${product.details.tradeName}` : 'เพิ่มสินค้า'}</DialogTitle>
          <IconButton label="ปิด" busy={busy} onClick={close}><X className="size-5" /></IconButton>
        </DialogHeader>
        <form ref={form} className="flex min-h-0 flex-col" onSubmit={(event) => { event.preventDefault(); void save() }}>
          <div className="flex min-h-0 flex-col gap-5 overflow-y-auto px-5 py-4">
            {choices.error && <Notice kind="warn" title={choices.error.message} actions={<Button variant="outline" busy={choices.isFetching} onClick={() => void choices.refetch()}>ลองใหม่</Button>}>โหลดตัวเลือกของรูปแบบยา ประเภทยา และหน่วยไม่ได้</Notice>}
            <Saving value={busy}><ProductFields d={draft} choices={choices.data} errors={errors} put={put} onRemove={remove} onPick={() => setAsking('ingredient')} /></Saving>
          </div>
          {/* Above the button, so it is seen before saving. */}
          <div className="flex max-h-[40dvh] shrink-0 flex-col gap-2 overflow-y-auto px-5 not-empty:py-3">
            {!mayEdit && (
              <Notice kind="block" title={isUnsure ? 'สิทธิ์แก้ทะเบียนสินค้าของคุณถูกถอนแล้ว' : 'ยังไม่ได้บันทึก สิทธิ์แก้ทะเบียนสินค้าของคุณถูกถอนไปก่อน'}>
                {isUnsure && <p>{busy && !message ? 'รอคำตอบของที่ส่งไปแล้ว' : unsure}</p>}
                <p>ให้เจ้าของปรับสิทธิ์ที่หน้าพนักงาน หรือสลับคน</p>
              </Notice>
            )}
            {toScan && <Notice kind="warn" title={toScan}>เพราะเปลี่ยนชื่อหน่วยฐาน บันทึกแล้วจะขายด้วยเลขเดิมไม่ได้จนกว่าจะยิงที่หน้าสินค้าทีละเลข</Notice>}
            {confirm && (isDirty || !seen?.checkedAt) && <Notice kind="warn" title="บันทึกแล้วถือว่าคุณยืนยันข้อมูลสินค้านี้ทั้งหมด ยกเว้นผู้ผลิต">{confirmedBySaving(draft, seen).map((line) => <p key={line} className="wrap-anywhere">{line}</p>)}</Notice>}
            {mayConfirm && cannotConfirm && <Notice kind="warn" title={`บันทึกได้ แต่ยังไม่ถือว่าคุณยืนยัน เพราะ${cannotConfirm}`}>{warning && <><p>{warning.title}</p><p>{warning.text}</p></>}</Notice>}
            {!mayConfirm && warning && <Notice kind="warn" title={warning.title}>{warning.text}</Notice>}
            {message && (
              <div ref={said} tabIndex={-1} className="rounded-md">
                <Notice kind={message.kind} title={isThere ? 'ค่าตอนนี้ตรงกับที่คุณพิมพ์แล้ว ไม่ต้องบันทึกอีก' : message.title} actions={message.mustLook && <Button variant="outline" busy={busy} onClick={() => void look()}>{seen ? 'โหลดค่าตอนนี้' : 'ค้นชื่อนี้ดูก่อน'}</Button>}>
                  {message.lines.map((line, at) => <p key={at} className="wrap-anywhere">{line}</p>)}
                </Notice>
              </div>
            )}
          </div>
          <DialogFooter>
            <p role="status" className="text-sm text-muted-foreground empty:absolute">{busy && 'กำลังทำงาน…'}</p>
            <Button variant="outline" busy={busy} onClick={close}>ไม่บันทึก</Button>
            <Button type="submit" busy={busy || cannotSend}>{product ? 'บันทึกสินค้า' : 'เพิ่มสินค้า'}</Button>
          </DialogFooter>
        </form>
        {/* Not inside the form: what they send would send the form too. */}
        {asking === 'ingredient' && (
          <IngredientPicker has={(code) => draft.ingredients.some((each) => each.code === code)} onClose={() => setAsking(undefined)} onPick={({ code, name }) => {
            setAsking(undefined)
            put({ ingredients: [...draft.ingredients, { code, name, strength: null, strengthUnit: null, perAmount: null, perUnit: null }] })
          }} />
        )}
        {asking === 'leave' && <ConfirmDialog title={isUnsure ? unsure : 'ยังไม่ได้บันทึก'} description={`${isUnsure ? (seen ? 'ดูค่าตอนนี้ก่อนแก้อีก ' : 'ก่อนเพิ่มอีก ให้ค้นชื่อนี้ดูก่อน จะได้ไม่มีสินค้าซ้ำ ') : ''}ออกแล้วที่พิมพ์ไว้จะหาย`} confirm="ทิ้งที่พิมพ์ไว้" cancel="กลับไปแก้ต่อ" onConfirm={onCancel} onCancel={() => setAsking(undefined)} />}
      </DialogContent>
    </Dialog>
  )
}

const lineOf = ({ nameTh, baseUnit, cannotSellBecause, ...one }: ProductToSell) =>
  [productName(one), nameTh, `หน่วยฐาน ${baseUnit}`, cannotSellBecause.includes('not_in_shop') && 'สาขานี้ยังไม่ได้เปิดขาย'].filter(Boolean).join(' · ')
