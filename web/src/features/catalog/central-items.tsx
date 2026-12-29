import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import type { CentralItem, CentralItemCopied, ProductDetails, ProductToSell } from '@/api/api.gen.schemas'
import { copyCentralItems, findCentralItems, getFindCentralItemsQueryKey, getListProductsQueryKey, getProduct } from '@/api/catalog'
import { Button, IconButton } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/ui/dialog'
import { CheckboxField, SelectField, TextField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'
import { Saving } from '@/ui/saving'
import { useScanField } from '@/ui/scan'
import { useFocusKept } from '@/ui/use-focus-kept'
import { doubtOf, factsOf, isCountedInTyped, justTyped, mostAtOnce, nameOf, notBound, outlookOf, resultOfCopy, rowOf, startWith, typedWords, waitsFor, type AddedProduct } from './central-copy'
import { ProductDialog, type Done } from './product-dialog'
import { limitWarning } from './product-draft'
import { ClassConflict, Condition } from './product-facts'
import { ProductForm } from './product-form'
import { nameIn, useChoices, type ProductSeen } from './queries'
import { inTime, legalClassOf, loaded, problemOf, resultOf } from './words'

export type CentralItemsProps = {
  mayEdit: boolean
  mayClassify: boolean
  mayPrice?: boolean
  /** How many there are, in the details of a product. */
  stock?: (product: ProductToSell) => ReactNode
  /** As in the details of a product. */
  onReceive?: (() => void) | null
  renderLabels?: ComponentProps<typeof ProductDialog>['renderLabels']
  /** Somebody typed one instead, and nothing here is left to do. As in ProductForm. */
  onAdded: (id: number, details: ProductDetails, asConfirmed: boolean) => void
  onClose: () => void
  /** For another page that adds products. start: what was searched there. code: what was scanned there, and no product has. */
  start?: string
  code?: string
  /** Those that are there now, as soon as that is known. */
  onProducts?: (products: AddedProduct[]) => void
  /** Somebody closed the details of this product, and what it is by then. */
  onSeen?: (id: number, now?: ProductSeen) => void
  /** This one was sent and may be there. Without sent: what came of it is known by now. */
  onMaybe?: (key: string, sent?: Pick<CentralItem, 'tradeName' | 'strengthText'>) => void
  /** Somebody chose these, and by now they are left out or not. */
  onLeftOut?: (ids: number[], isLeftOut: boolean) => void
  /** Where the focus goes when it closes. Without it: where it was before. */
  focusAfter?: () => HTMLElement | true | null
}
type Message = { kind: 'block' | 'unknown' | 'warn'; title: string; lines: string[] }
type Copied = { wasUnsure: boolean; rows: (CentralItemCopied & { item: CentralItem })[] }
const noUnit = 'ใส่หน่วยเล็กที่สุดที่ขายหรือจ่าย'
const unsure = 'ไม่ทราบว่าคัดลอกแล้วหรือยัง'

/** Adds products: copies of what comes with the program, or else one that somebody types. */
export function CentralItems({ mayEdit, mayClassify, mayPrice, stock, onReceive, renderLabels, onAdded, onClose, start = '', code: scanned, onProducts, onSeen, onMaybe, onLeftOut, focusAfter }: CentralItemsProps) {
  const client = useQueryClient()
  const choices = useChoices().data
  const { q, typed, setTyped, onKeyDown, isCode } = useScanField({ isWords: true, start })
  const [step, setStep] = useState<'pick' | 'check' | 'done'>('pick')
  const [picked, setPicked] = useState<CentralItem[]>([])
  /** What a person typed, by the number of the item. Nothing is suggested: the strength is counted in this unit. */
  const [units, setUnits] = useState<Record<number, string>>({})
  const [many, setMany] = useState({ form: '', unit: '' })
  /** With the unit it was said of: once that is changed, it says nothing any more. */
  const [errors, setErrors] = useState<Record<number, { unit: string; words: string }>>({})
  const [sellHere, setSellHere] = useState(true)
  const [message, setMessage] = useState<Message>()
  /** Something was sent, and nobody knows what came of it. It stays until the server takes them. */
  const [isUnsure, setIsUnsure] = useState(false)
  const [copied, setCopied] = useState<Copied>()
  const [busy, setBusy] = useState(false)
  // The state only changes with the next render, which is too late for a second press.
  const running = useRef(false)
  const [isLeaving, setIsLeaving] = useState(false)
  const [own, setOwn] = useState<Partial<ProductDetails>>()
  const [opened, setOpened] = useState<{ row: ProductToSell; done?: Done }>()
  const said = useRef<HTMLParagraphElement>(null)
  const saidWrong = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const keepFocus = useFocusKept(said)

  const { data, error, isFetching, isFetchNextPageError, hasNextPage, fetchNextPage, refetch } = useInfiniteQuery({
    queryKey: [...getFindCentralItemsQueryKey({ q }), 'pages'],
    queryFn: ({ pageParam, signal }) => loaded(findCentralItems({ q, ...(pageParam && { page: pageParam }) }, { signal: AbortSignal.any([signal, inTime()]) })),
    initialPageParam: '',
    getNextPageParam: (last) => last.next,
    enabled: !!q && step === 'pick',
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
    gcTime: 0,
  })
  const wrong = problemOf(error).fields?.find(({ field }) => field === 'q')?.message
  const isSearching = typed.trim() !== q || (isFetching && !data)
  const found = q && !isSearching ? data?.pages.flatMap(({ items }) => items) : undefined
  const notFound = found?.length === 0 && !error
  const isFull = picked.length >= mostAtOnce

  const lastStep = useRef({ step, at: 0 })
  useEffect(() => { if (lastStep.current.step !== step) { said.current?.focus(); lastStep.current = { step, at: performance.now() } } }, [step])
  useEffect(() => { if (message) saidWrong.current?.focus() }, [message])
  useEffect(() => { if (Object.keys(errors).length > 0) list.current?.querySelector<HTMLElement>('input[aria-invalid=true]')?.focus() }, [errors])

  const formOf = (item: CentralItem) => nameIn(choices?.dosageForms, item.dosageForm)
  const typedUnit = ({ id }: CentralItem) => units[id]?.trim() ?? ''
  const withoutUnit = picked.filter(({ baseUnit }) => !baseUnit)
  const empty = withoutUnit.filter((item) => !typedUnit(item))
  const errorAt = (item: CentralItem) => (errors[item.id]?.unit === typedUnit(item) ? errors[item.id]?.words : undefined)
  const doubt = (item: CentralItem) => (item.baseUnit ? undefined : doubtOf(typedUnit(item), item, formOf(item)))
  const doubtful = picked.filter(doubt).length
  const target = empty.filter(({ dosageForm }) => !many.form || `${dosageForm}` === many.form)
  // Also those that are full: another choice in its place would fill others than somebody chose.
  const forms = [...new Map(withoutUnit.map((item) => [`${item.dosageForm}`, formOf(item)]))].map(([code, form]): [string, string] => [code, empty.some(({ dosageForm }) => `${dosageForm}` === code) ? `ที่ยังว่าง รูปแบบ ${form}` : `รูปแบบ ${form} ใส่ครบแล้ว`])
  const toggle = (item: CentralItem, on: boolean) => setPicked((old) => (on ? [...old.filter(({ id }) => id !== item.id), item].slice(0, mostAtOnce) : old.filter(({ id }) => id !== item.id)))

  function go(next: 'pick' | 'check') {
    setMessage(undefined)
    setErrors({})
    setMany({ form: '', unit: '' })
    setStep(next)
  }
  function remove(item: CentralItem) {
    keepFocus()
    toggle(item, false)
    setMany({ form: '', unit: '' })
    if (picked.length === 1) go('pick')
  }

  async function run(work: () => Promise<void>) {
    if (running.current) return
    running.current = true
    setBusy(true)
    try { await work() } finally {
      running.current = false
      setBusy(false)
    }
  }

  /** Sends once, and never by itself again. Sent again by a person, the server adds nothing twice. */
  const copy = () => run(async () => {
    if (!mayEdit) return
    setMessage(undefined)
    setErrors(Object.fromEntries(empty.map(({ id }) => [id, { unit: '', words: noUnit }])))
    if (empty.length > 0) return
    const items = picked.map((item) => ({ id: item.id, baseUnit: item.baseUnit ?? typedUnit(item) }))
    // Never as confirmed: not all that a pharmacist would sign for is shown here.
    const answer = await copyCentralItems({ items, sellHere, confirm: false }, { signal: inTime() }).catch(() => undefined)
    const { isUnsure: isUnknown, problem } = resultOf(answer)
    if (answer?.status === 200 || isUnknown) {
      void client.invalidateQueries({ queryKey: getListProductsQueryKey() })
      void client.invalidateQueries({ queryKey: getFindCentralItemsQueryKey() })
    }
    if (answer?.status === 200) {
      for (const { id, productId } of answer.data.items) { onMaybe?.(`${id}`); onLeftOut?.([id], !productId) }
      onProducts?.(answer.data.items.flatMap(({ id, result, productId }) => { const item = picked.find((each) => each.id === id); return item && productId ? [{ id: productId, name: nameOf(item), ...(result === 'added' && { isSoldHere: sellHere, isChecked: false }) }] : [] }))
      setCopied({ wasUnsure: isUnsure, rows: answer.data.items.flatMap((each) => { const item = picked.find(({ id }) => id === each.id); return item ? [{ ...each, item }] : [] }) })
      setPicked([])
      setUnits({})
      setIsUnsure(false)
      return setStep('done')
    }
    if (isUnknown) {
      for (const item of picked) onMaybe?.(`${item.id}`, item)
      setIsUnsure(true)
      return setMessage({ kind: 'unknown', title: unsure, lines: ['กดคัดลอกอีกครั้งได้ ตัวที่เพิ่มไปแล้วจะไม่ถูกเพิ่มซ้ำ และจะบอกว่ามีอยู่แล้ว'] })
    }
    const ofUnits: typeof errors = {}
    const others: string[] = []
    for (const { field, message: words } of problem.fields ?? []) {
      const item = items[Number(/^items\.(\d+)\.baseUnit$/.exec(field)?.[1])]
      if (item) ofUnits[item.id] = { unit: item.baseUnit, words }
      else others.push(words)
    }
    setErrors(ofUnits)
    if (others.length > 0 || Object.keys(ofUnits).length === 0) setMessage({ kind: 'block', title: isUnsure ? 'ครั้งนี้ยังไม่ได้คัดลอก' : 'ยังไม่ได้คัดลอก', lines: others.length > 0 ? others : [problem.message ?? ''] })
  })

  /** Loaded first: the shop may have changed it, so what the central data says is not what the product is. */
  const look = (id: number) => run(async () => {
    setMessage(undefined)
    try {
      const product = await loaded(getProduct(id, { signal: inTime() }))
      setOpened({ row: rowOf(product) })
    } catch (problem) {
      setMessage({ kind: 'warn', title: (problem as Error).message, lines: ['เปิดดูสินค้าไม่ได้ ลองอีกครั้ง'] })
    }
  })
  const lookButton = (id: number, item: CentralItem) => <div><Button variant="outline" busy={busy} onClick={() => void look(id)}>เปิดดูสินค้า<span className="sr-only"> {nameOf(item)}</span></Button></div>
  const shown = (item: CentralItem) => <><p className="text-sm wrap-anywhere text-muted-foreground">{factsOf(item, formOf(item))}</p><Condition text={item.conditionText} />{item.classSources === 'differs' && <ClassConflict registration={item.registeredClass} label={item.labelClass}>จะลงค่าที่เข้มกว่า: {legalClassOf(item, [])}</ClassConflict>}</>

  /** What was taken, or came of it, is not lost because one was typed. */
  function added(id: number, details: ProductDetails, asConfirmed: boolean) {
    if (picked.length === 0 && !isUnsure && step !== 'done') return onAdded(id, details, asConfirmed)
    onProducts?.([{ id, name: nameOf(details), isSoldHere: false, isChecked: asConfirmed ? undefined : false }])
    setOwn(undefined)
    setOpened({ row: justTyped(id, details), done: { text: typedWords, asConfirmed } })
    void client.invalidateQueries({ queryKey: getListProductsQueryKey() })
    void client.invalidateQueries({ queryKey: getFindCentralItemsQueryKey() })
  }

  const close = () => { if (!running.current) { if (picked.length > 0 || isUnsure) setIsLeaving(true); else onClose() } }
  const counts = (result: 'added' | 'already_there') => copied?.rows.filter((each) => each.result === result).length ?? 0
  return (
    <Dialog open onOpenChange={close}>
      <DialogContent className="sm:max-w-[52rem]" finalFocus={focusAfter}>
        <DialogHeader>
          <DialogTitle className="min-w-0 flex-1 text-lg font-semibold">{step === 'pick' ? 'เพิ่มสินค้าจากฐานกลาง' : step === 'check' ? 'ตรวจก่อนคัดลอก' : 'ผลการคัดลอก'}</DialogTitle>
          <IconButton label="ปิด" busy={busy} onClick={close}><X className="size-5" /></IconButton>
        </DialogHeader>
        <Saving value={busy}>
          <div key={step} className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 py-4">
            {step === 'pick' && <TextField label="ค้นในฐานกลาง" type="search" autoComplete="off" maxLength={100} hint="ชื่อ ตัวยา หรือเลขทะเบียนเต็ม · เป็นข้อมูลที่มากับโปรแกรม ยังไม่มีเภสัชกรตรวจ" value={typed} onChange={setTyped} onKeyDown={onKeyDown} error={isSearching ? undefined : wrong} />}
            {step === 'pick' && scanned && <p className="text-sm wrap-anywhere">เลขที่ยิง {scanned} · ฐานกลางค้นด้วยบาร์โค้ดไม่ได้ ค้นด้วยชื่อหรือเลขทะเบียนบนกล่อง</p>}
            <p ref={said} role="status" tabIndex={-1} className="rounded-sm text-sm text-muted-foreground empty:absolute">
              {step === 'check' ? `เลือกไว้ ${picked.length} รายการ${empty.length > 0 ? ` ยังไม่มีหน่วยฐาน ${empty.length} รายการ` : ''}`
                : step === 'done' ? `เพิ่มแล้ว ${counts('added')} · มีอยู่แล้ว ${counts('already_there')} · ไม่ได้เพิ่ม ${(copied?.rows.length ?? 0) - counts('added') - counts('already_there')}`
                : [q && isSearching ? 'กำลังค้นหา…' : notFound ? 'ไม่พบในฐานกลาง' : found && `แสดง ${found.length} รายการ ${hasNextPage ? 'ยังมีอีก' : 'ครบแล้ว'}`, isFull && `เลือกครบ ${mostAtOnce} รายการแล้ว คัดลอกชุดนี้ก่อน จึงเลือกเพิ่มได้`].filter(Boolean).join(' · ')}
            </p>

            {step === 'pick' && (
              <>
                {notFound && (isCode ? <p className="text-sm wrap-anywhere">{q} เป็นรหัส ไม่ใช่ชื่อ ค้นด้วยชื่อหรือเลขทะเบียนบนกล่อง</p> : <div><Button onClick={() => setOwn(startWith(q))}>พิมพ์เอง “{q}”</Button></div>)}
                <ul className="flex flex-col gap-4 empty:hidden">
                  {found?.map((item) => {
                    const isPicked = picked.some(({ id }) => id === item.id)
                    return (
                      <li key={item.id} className="flex flex-col gap-2 border-b border-border pb-4 last:border-0">
                        {item.productId ? <p className="font-semibold wrap-anywhere">{nameOf(item)} · มีเป็นสินค้าของร้านแล้ว</p> : <CheckboxField label={nameOf(item)} checked={isPicked} disabled={isFull && !isPicked} onChange={(on) => toggle(item, on)} />}
                        {shown(item)}
                        {item.productId && lookButton(item.productId, item)}
                      </li>
                    )
                  })}
                </ul>
                {error && !wrong && !isSearching && <Notice kind="warn" title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => { keepFocus(); void (isFetchNextPageError ? fetchNextPage() : refetch()) }}>ลองใหม่</Button>}>{found ? 'โหลดรายการต่อไปไม่ได้ ที่เห็นอยู่ยังไม่ครบ' : 'ค้นฐานกลางไม่ได้ ระหว่างนี้พิมพ์เองได้'}</Notice>}
                {found && hasNextPage && !error && <div><Button variant="outline" busy={isFetching} onClick={() => { keepFocus(); void fetchNextPage() }}>ดูเพิ่ม</Button></div>}
              </>
            )}

            {step === 'check' && (
              <>
                <Notice kind="warn" title="ถ้ากดคัดลอก" quiet>{outlookOf(picked, sellHere, mayClassify).map((line) => <p key={line}>{line}</p>)}</Notice>
                <CheckboxField label="เปิดขายในสาขานี้" checked={sellHere} onChange={setSellHere} />
                <p className="border-t border-border pt-4">หน่วยฐานคือหน่วยเล็กที่สุดที่ขายหรือจ่าย เช่น เม็ด ไม่ใช่กล่องหรือแผง ความแรงของยานับต่อหนึ่งหน่วยนี้</p>
                {empty.length > 1 && (
                  <div className="grid items-end gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
                    <SelectField label="ใส่หน่วยเดียวกันให้" options={[['', 'ทุกตัวที่ยังว่าง'], ...forms]} value={many.form} onChange={(form) => setMany({ ...many, form })} />
                    <TextField label="หน่วยที่จะใส่" autoComplete="off" maxLength={50} value={many.unit} onChange={(unit) => setMany({ ...many, unit })} />
                    <Button variant="outline" busy={busy || !many.unit.trim() || target.length === 0} onClick={() => { keepFocus(); setUnits({ ...units, ...Object.fromEntries(target.map(({ id }) => [id, many.unit.trim()])) }); setMany({ form: '', unit: '' }) }}>ใส่ให้ {target.length} ตัว</Button>
                  </div>
                )}
                <ul ref={list} className="flex flex-col gap-4">
                  {picked.map((item) => (
                    <li key={item.id} className="flex flex-col gap-2 border-t border-border pt-4">
                      <p className="font-semibold wrap-anywhere">{nameOf(item)}</p>
                      {shown(item)}
                      <div className="flex flex-wrap items-center gap-3">
                        {item.baseUnit ? <p>หน่วยฐาน: {item.baseUnit}</p> : <TextField label={`หน่วยฐานของ ${nameOf(item)}`} hint={`รูปแบบยา: ${formOf(item)}`} autoComplete="off" maxLength={50} value={units[item.id] ?? ''} onChange={(unit) => setUnits({ ...units, [item.id]: unit })} error={errorAt(item)} />}
                        <Button variant="outline" busy={busy} onClick={() => remove(item)}>เอาออก<span className="sr-only"> {nameOf(item)}</span></Button>
                      </div>
                      {doubt(item) && <Notice kind="warn" title={`ดูหน่วยอีกครั้ง ${doubt(item)}`} quiet>ถ้าไม่ใช่หน่วยเล็กที่สุดที่ขายหรือจ่าย ให้แก้ก่อน ความแรงของยาจะนับต่อหนึ่ง{typedUnit(item)}</Notice>}
                    </li>
                  ))}
                </ul>
              </>
            )}

            {step === 'done' && copied && (
              <>
                {scanned && <Notice kind="warn" title="เลขที่ยิงต้องยืนยันกับหน่วยเอง" quiet>{notBound(scanned)}</Notice>}
                {copied.wasUnsure && counts('already_there') > 0 && <Notice kind="warn" title="ตัวที่ขึ้นว่ามีอยู่แล้ว อาจเพิ่มไปตั้งแต่ครั้งก่อนที่ไม่ได้คำตอบ" quiet>ค่าที่ใช้คือของครั้งก่อน เปิดดูก่อนว่าหน่วยตรงกับที่ต้องการ</Notice>}
                {mayEdit && mayClassify && counts('added') > 0 && <p>ตัวที่เพิ่มยังไม่มีใครยืนยัน คุณยืนยันทีละตัวได้ที่รายละเอียดสินค้า หรือดูทั้งหมดโดยเลือก “เฉพาะที่ยังไม่ตรวจ” ที่หน้ารายการสินค้า</p>}
                <ul className="flex flex-col gap-4">
                  {copied.rows.map(({ item, result, productId }) => (
                    <li key={item.id} className="flex flex-col gap-2 border-b border-border pb-4 last:border-0">
                      <p className="font-semibold wrap-anywhere">{nameOf(item)}</p>
                      <p>{resultOfCopy(result)}{result === 'added' && waitsFor(item, mayClassify) && ` · ต้องรอเภสัชกรยืนยัน: ${waitsFor(item, mayClassify)}`}{result === 'added' && !mayClassify && isCountedInTyped(item, mayClassify) && ` · ${limitWarning.title}`}</p>
                      {productId ? lookButton(productId, item) : result === 'cannot_copy' && <div><Button variant="outline" onClick={() => setOwn(startWith(item.tradeName))}>พิมพ์เอง<span className="sr-only"> {nameOf(item)}</span></Button></div>}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        </Saving>
        {/* Above the buttons, so it is seen wherever the list stands. */}
        <div className="flex max-h-[40dvh] shrink-0 flex-col gap-2 overflow-y-auto px-5 not-empty:py-3">
          {!mayEdit && <Notice kind="block" title="สิทธิ์แก้ทะเบียนสินค้าของคุณถูกถอนแล้ว">ให้เจ้าของปรับสิทธิ์ที่หน้าพนักงาน หรือสลับคน</Notice>}
          {step === 'check' && doubtful > 0 && <Notice kind="warn" title={`${doubtful} รายการ ควรดูหน่วยฐานอีกครั้ง`}>ดูตัวที่มีคำเตือนก่อนคัดลอก</Notice>}
          {isUnsure && message?.kind !== 'unknown' && <Notice kind="unknown" title="ไม่ทราบผลของครั้งก่อน">บางตัวอาจเพิ่มไปแล้ว ดูได้ในรายการสินค้า กดคัดลอกอีกครั้งก็จะไม่ถูกเพิ่มซ้ำ</Notice>}
          {message && <div ref={saidWrong} tabIndex={-1} className="rounded-md"><Notice kind={message.kind} title={message.title}>{message.lines.map((line) => <p key={line}>{line}</p>)}</Notice></div>}
        </div>
        {/* The next step has another button at the same place, and a double click must not press that too. A key has no detail. */}
        <DialogFooter onClickCapture={(event) => { if (event.detail > 0 && performance.now() - lastStep.current.at < 600) event.stopPropagation() }}>
          <p role="status" className="text-sm text-muted-foreground empty:absolute">{busy && 'กำลังทำงาน…'}</p>
          {step === 'pick' && <><Button variant="outline" onClick={() => setOwn({})}>พิมพ์เอง</Button><Button busy={picked.length === 0} onClick={() => go('check')}>ต่อไป เลือกไว้ {picked.length}</Button></>}
          {step === 'check' && <><Button variant="outline" busy={busy} onClick={() => go('pick')}>กลับไปเลือก</Button><Button busy={busy || !mayEdit} onClick={() => void copy()}>คัดลอก {picked.length} รายการ</Button></>}
          {step === 'done' && <><Button variant="outline" onClick={() => go('pick')}>เพิ่มอีก</Button><Button onClick={onClose}>เสร็จแล้ว</Button></>}
        </DialogFooter>
        {own && <ProductForm start={own} mayEdit={mayEdit} mayClassify={mayClassify} onMaybe={onMaybe} onCancel={() => setOwn(undefined)} onSaved={added} />}
        {opened && <ProductDialog key={opened.row.id} row={opened.row} stock={stock?.(opened.row)} isNew={!!opened.done || copied?.rows.some(({ productId, result }) => productId === opened.row.id && result === 'added')} begunWith={opened.done} isCurrent={false} mayEdit={mayEdit} mayClassify={mayClassify} mayPrice={mayPrice} onReceive={onReceive} renderLabels={renderLabels} focusAfter={() => true} onOpen={(row, now) => { onSeen?.(opened.row.id, now); setOpened({ row }) }} onClose={(now) => { onSeen?.(opened.row.id, now); setOpened(undefined) }} />}
        {isLeaving && <ConfirmDialog title={isUnsure ? unsure : 'ยังไม่ได้คัดลอก'} description={[isUnsure && 'บางตัวอาจเพิ่มไปแล้ว ดูได้ในรายการสินค้า', picked.length > 0 && `ออกแล้วที่เลือกไว้ ${picked.length} รายการจะหาย`].filter(Boolean).join(' ')} confirm={picked.length > 0 ? 'ทิ้งที่เลือกไว้' : 'ออก'} cancel="กลับไปทำต่อ" onConfirm={() => { onLeftOut?.(picked.map(({ id }) => id), true); onClose() }} onCancel={() => setIsLeaving(false)} />}
      </DialogContent>
    </Dialog>
  )
}
