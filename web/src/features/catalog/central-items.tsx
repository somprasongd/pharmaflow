import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { CentralItem, CentralItemCopied, ProductDetails, ProductToSell } from '@/api/api.gen.schemas'
import { copyCentralItems, findCentralItems, getFindCentralItemsQueryKey, getListProductsQueryKey, getProduct } from '@/api/catalog'
import { Button, IconButton } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/ui/dialog'
import { CheckboxField, SelectField, TextField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'
import { Saving } from '@/ui/saving'
import { doubtOf, factsOf, mostAtOnce, nameOf, outlookOf, resultOfCopy, startWith, waitsFor } from './central-copy'
import { ProductDialog } from './product-dialog'
import { ClassConflict, Condition } from './product-facts'
import { ProductForm } from './product-form'
import { nameIn, useChoices, usePaused } from './queries'
import { useFocusKept } from './use-focus-kept'
import { useMayConfirm } from './use-may-confirm'
import { inTime, legalClassOf, loaded, problemOf, resultOf } from './words'

type CentralItemsProps = {
  mayEdit: boolean
  mayClassify: boolean
  /** Somebody typed one instead. As in ProductForm. */
  onAdded: (id: number, details: ProductDetails, asConfirmed: boolean) => void
  onClose: () => void
}
type Message = { kind: 'block' | 'unknown' | 'warn'; title: string; lines: string[] }
type Copied = { sellHere: boolean; confirm: boolean; wasUnsure: boolean; rows: (CentralItemCopied & { item: CentralItem })[] }
const noUnit = 'ใส่หน่วยเล็กที่สุดที่ขายหรือจ่าย'
const unsure = 'ไม่ทราบว่าคัดลอกแล้วหรือยัง'

/** Adds products: copies of what comes with the program, or else one that somebody types. */
export function CentralItems({ mayEdit, mayClassify, onAdded, onClose }: CentralItemsProps) {
  const client = useQueryClient()
  const choices = useChoices().data
  const [typed, setTyped] = useState('')
  const q = usePaused(typed)
  const [step, setStep] = useState<'pick' | 'check' | 'done'>('pick')
  const [picked, setPicked] = useState<CentralItem[]>([])
  /** What a person typed, by the number of the item. Nothing is suggested: the strength is counted in this unit. */
  const [units, setUnits] = useState<Record<number, string>>({})
  const [many, setMany] = useState({ form: '', unit: '' })
  const [errors, setErrors] = useState<Record<number, string>>({})
  const [sellHere, setSellHere] = useState(true)
  const [wantsToConfirm, setWantsToConfirm] = useState(false)
  const [message, setMessage] = useState<Message>()
  const [isUnsure, setIsUnsure] = useState(false)
  const [copied, setCopied] = useState<Copied>()
  const [busy, setBusy] = useState(false)
  // The state only changes with the next render, which is too late for a second press.
  const running = useRef(false)
  const [isLeaving, setIsLeaving] = useState(false)
  const [own, setOwn] = useState<Partial<ProductDetails>>()
  const [opened, setOpened] = useState<ProductToSell>()
  const [mayStillConfirm, refuse] = useMayConfirm(mayClassify)
  const mayConfirm = mayEdit && mayStillConfirm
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

  const lastStep = useRef(step)
  useEffect(() => { if (lastStep.current !== step) said.current?.focus(); lastStep.current = step }, [step])
  useEffect(() => { if (message) saidWrong.current?.focus() }, [message])
  useEffect(() => { if (Object.keys(errors).length > 0) list.current?.querySelector<HTMLElement>('input[aria-invalid=true]')?.focus() }, [errors])

  const formOf = (item: CentralItem) => nameIn(choices?.dosageForms, item.dosageForm)
  const isWithoutUnit = (item: CentralItem) => !item.baseUnit && !units[item.id]?.trim()
  const empty = picked.filter(isWithoutUnit)
  const doubt = (item: CentralItem) => (item.baseUnit ? undefined : doubtOf(units[item.id] ?? '', item, formOf(item)))
  const doubtful = picked.filter(doubt).length
  const target = empty.filter(({ dosageForm }) => !many.form || `${dosageForm}` === many.form)
  const forms = [...new Map(empty.map((item) => [`${item.dosageForm}`, formOf(item)])).entries()]
  const toggle = (item: CentralItem, on: boolean) => setPicked((old) => (on ? [...old.filter(({ id }) => id !== item.id), item].slice(0, mostAtOnce) : old.filter(({ id }) => id !== item.id)))

  function go(next: 'pick' | 'check') {
    setMessage(undefined)
    setErrors({})
    setStep(next)
  }
  function remove(item: CentralItem) {
    keepFocus()
    toggle(item, false)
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
  function notConfirming(why: string) {
    setWantsToConfirm(false)
    setMessage({ kind: 'block', title: 'ยังไม่ได้คัดลอก', lines: [why, 'กดคัดลอกอีกครั้งได้ แต่จะไม่ถือว่าคุณยืนยัน'] })
  }

  /** Sends once, and never by itself again. Sent again by a person, the server adds nothing twice. */
  const copy = () => run(async () => {
    if (!mayEdit) return
    if (wantsToConfirm && !mayConfirm) return notConfirming('สิทธิ์จัดประเภทยาของคุณถูกถอนไปก่อน')
    setMessage(undefined)
    setErrors(Object.fromEntries(empty.map(({ id }) => [id, noUnit])))
    if (empty.length > 0) return
    const items = picked.map(({ id, baseUnit }) => ({ id, baseUnit: baseUnit ?? units[id]?.trim() ?? null }))
    const answer = await copyCentralItems({ items, sellHere, confirm: wantsToConfirm }, { signal: inTime() }).catch(() => undefined)
    const { isUnsure: isUnknown, problem } = resultOf(answer)
    if (answer?.status === 200 || isUnknown) {
      void client.invalidateQueries({ queryKey: getListProductsQueryKey() })
      void client.invalidateQueries({ queryKey: getFindCentralItemsQueryKey() })
    }
    if (answer?.status === 200) {
      setCopied({ sellHere, confirm: wantsToConfirm, wasUnsure: isUnsure, rows: answer.data.items.flatMap((each) => { const item = picked.find(({ id }) => id === each.id); return item ? [{ ...each, item }] : [] }) })
      setPicked([])
      setUnits({})
      setIsUnsure(false)
      return setStep('done')
    }
    if (isUnknown) {
      setIsUnsure(true)
      return setMessage({ kind: 'unknown', title: unsure, lines: ['กดคัดลอกอีกครั้งได้ ตัวที่เพิ่มไปแล้วจะไม่ถูกเพิ่มซ้ำ และจะบอกว่ามีอยู่แล้ว'] })
    }
    if (problem.code === 'pharmacist_only') {
      refuse()
      return notConfirming(problem.message ?? '')
    }
    const ofUnits: Record<number, string> = {}
    const others: string[] = []
    for (const { field, message: words } of problem.fields ?? []) {
      const item = items[Number(/^items\.(\d+)\.baseUnit$/.exec(field)?.[1])]
      if (item) ofUnits[item.id] = words
      else others.push(words)
    }
    setErrors(ofUnits)
    if (others.length > 0 || Object.keys(ofUnits).length === 0) setMessage({ kind: 'block', title: 'ยังไม่ได้คัดลอก', lines: others.length > 0 ? others : [problem.message ?? ''] })
  })

  /** Loaded first: the shop may have changed it, so what the central data says is not what the product is. */
  const look = (id: number) => run(async () => {
    setMessage(undefined)
    try {
      const { details, shop, canSell, cannotSellBecause, checkedAt } = await loaded(getProduct(id, { signal: inTime() }))
      setOpened({ ...details, id, storagePlace: shop?.storagePlace ?? null, canSell, cannotSellBecause, isChecked: !!checkedAt })
    } catch (problem) {
      setMessage({ kind: 'warn', title: (problem as Error).message, lines: ['เปิดดูสินค้าไม่ได้ ลองอีกครั้ง'] })
    }
  })
  const lookButton = (id: number, item: CentralItem) => <div><Button variant="outline" busy={busy} onClick={() => void look(id)}>เปิดดูสินค้า<span className="sr-only"> {nameOf(item)}</span></Button></div>
  const shown = (item: CentralItem) => <><p className="text-sm wrap-anywhere text-muted-foreground">{factsOf(item, formOf(item))}</p><Condition text={item.conditionText} />{item.classSources === 'differs' && <ClassConflict registration={item.registeredClass} label={item.labelClass}>จะลงค่าที่เข้มกว่า: {legalClassOf(item, [])}</ClassConflict>}</>

  const close = () => { if (!running.current) { if (picked.length > 0 || isUnsure) setIsLeaving(true); else onClose() } }
  const counts = (result: 'added' | 'already_there') => copied?.rows.filter((each) => each.result === result).length ?? 0
  return (
    <Dialog open onOpenChange={close}>
      <DialogContent className="sm:max-w-[52rem]">
        <DialogHeader>
          <DialogTitle className="min-w-0 flex-1 text-lg font-semibold">{step === 'pick' ? 'เพิ่มสินค้าจากฐานกลาง' : step === 'check' ? 'ตรวจก่อนคัดลอก' : 'ผลการคัดลอก'}</DialogTitle>
          <IconButton label="ปิด" busy={busy} onClick={close}><X className="size-5" /></IconButton>
        </DialogHeader>
        <Saving value={busy}>
          <div key={step} className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 py-4">
            {step === 'pick' && <TextField label="ค้นในฐานกลาง" type="search" autoComplete="off" maxLength={100} hint="ชื่อ ตัวยา หรือเลขทะเบียนเต็ม · เป็นข้อมูลที่มากับโปรแกรม ยังไม่มีเภสัชกรตรวจ" value={typed} onChange={setTyped} error={isSearching ? undefined : wrong} />}
            <p ref={said} role="status" tabIndex={-1} className="rounded-sm text-sm text-muted-foreground empty:absolute">
              {step === 'check' ? `เลือกไว้ ${picked.length} รายการ${empty.length > 0 ? ` ยังไม่มีหน่วยฐาน ${empty.length} รายการ` : ''}`
                : step === 'done' ? `เพิ่มแล้ว ${counts('added')} · มีอยู่แล้ว ${counts('already_there')} · ไม่ได้เพิ่ม ${(copied?.rows.length ?? 0) - counts('added') - counts('already_there')}`
                : [q && isSearching ? 'กำลังค้นหา…' : notFound ? 'ไม่พบในฐานกลาง' : found && `แสดง ${found.length} รายการ ${hasNextPage ? 'ยังมีอีก' : 'ครบแล้ว'}`, isFull && `เลือกครบ ${mostAtOnce} รายการแล้ว คัดลอกชุดนี้ก่อน จึงเลือกเพิ่มได้`].filter(Boolean).join(' · ')}
            </p>

            {step === 'pick' && (
              <>
                {notFound && <div><Button onClick={() => setOwn(startWith(q))}>พิมพ์เอง “{q}”</Button></div>}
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
                <Notice kind="warn" title="ถ้ากดคัดลอก" quiet>{outlookOf(picked, wantsToConfirm && mayConfirm, sellHere).map((line) => <p key={line}>{line}</p>)}</Notice>
                <CheckboxField label="เปิดขายในสาขานี้" checked={sellHere} onChange={setSellHere} />
                {mayConfirm && <CheckboxField label="ยืนยันทั้งชุดในชื่อฉัน" hint="เลือกเมื่อดูครบทุกตัวแล้วเท่านั้น โปรแกรมจะลงชื่อคุณทุกตัวที่เพิ่มว่ายืนยันชนิด ประเภทยา ตัวยา และทุกช่องยกเว้นผู้ผลิต เว้นแต่ตัวที่ไม่มีประเภทยา · ไม่เลือก แล้วตรวจทีละตัวทีหลังได้" checked={wantsToConfirm} onChange={setWantsToConfirm} />}
                <p className="border-t border-border pt-4">หน่วยฐานคือหน่วยเล็กที่สุดที่ขายหรือจ่าย เช่น เม็ด ไม่ใช่กล่องหรือแผง ความแรงของยานับต่อหนึ่งหน่วยนี้</p>
                {empty.length > 1 && (
                  <div className="grid items-end gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
                    <SelectField label="ใส่หน่วยเดียวกันให้" options={[['', 'ทุกตัวที่ยังว่าง'], ...forms.map(([code, form]): [string, string] => [code, `ที่ยังว่าง รูปแบบ ${form}`])]} value={many.form} onChange={(form) => setMany({ ...many, form })} />
                    <TextField label="หน่วยที่จะใส่" autoComplete="off" maxLength={50} value={many.unit} onChange={(unit) => setMany({ ...many, unit })} />
                    <Button variant="outline" busy={busy || !many.unit.trim() || target.length === 0} onClick={() => { keepFocus(); setErrors({}); setUnits({ ...units, ...Object.fromEntries(target.map(({ id }) => [id, many.unit.trim()])) }); setMany({ form: '', unit: '' }) }}>ใส่ให้ {target.length} ตัว</Button>
                  </div>
                )}
                <ul ref={list} className="flex flex-col gap-4">
                  {picked.map((item) => (
                    <li key={item.id} className="flex flex-col gap-2 border-t border-border pt-4">
                      <p className="font-semibold wrap-anywhere">{nameOf(item)}</p>
                      {shown(item)}
                      <div className="flex flex-wrap items-center gap-3">
                        {item.baseUnit ? <p>หน่วยฐาน: {item.baseUnit}</p> : <TextField label={`หน่วยฐานของ ${nameOf(item)}`} hint={`รูปแบบยา: ${formOf(item)}`} autoComplete="off" maxLength={50} value={units[item.id] ?? ''} onChange={(unit) => setUnits({ ...units, [item.id]: unit })} error={errors[item.id] === noUnit && !isWithoutUnit(item) ? undefined : errors[item.id]} />}
                        <Button variant="outline" busy={busy} onClick={() => remove(item)}>เอาออก<span className="sr-only"> {nameOf(item)}</span></Button>
                      </div>
                      {doubt(item) && <Notice kind="warn" title={`ดูหน่วยอีกครั้ง ${doubt(item)}`} quiet>ถ้าขายหรือจ่ายหน่วยที่เล็กกว่านี้ได้ ให้แก้ก่อน ความแรงของยาจะนับต่อหนึ่ง{units[item.id]?.trim()}</Notice>}
                    </li>
                  ))}
                </ul>
              </>
            )}

            {step === 'done' && copied && (
              <>
                {copied.wasUnsure && counts('already_there') > 0 && <Notice kind="warn" title="ตัวที่ขึ้นว่ามีอยู่แล้ว อาจเพิ่มไปตั้งแต่ครั้งก่อนที่ไม่ได้คำตอบ" quiet>ค่าที่ใช้คือของครั้งก่อน เปิดดูก่อนว่าหน่วยและการยืนยันตรงกับที่ต้องการ</Notice>}
                <ul className="flex flex-col gap-4">
                  {copied.rows.map(({ item, result, productId }) => (
                    <li key={item.id} className="flex flex-col gap-2 border-b border-border pb-4 last:border-0">
                      <p className="font-semibold wrap-anywhere">{nameOf(item)}</p>
                      <p>{resultOfCopy(result, copied.sellHere)}{result === 'added' && waitsFor(item, copied.confirm) && ` · ต้องรอเภสัชกรยืนยัน: ${waitsFor(item, copied.confirm)}`}</p>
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
          {step === 'check' && doubtful > 0 && <Notice kind="warn" title={`${doubtful} รายการ หน่วยฐานอาจไม่ใช่หน่วยเล็กที่สุด`}>ดูตัวที่มีคำเตือนก่อนคัดลอก</Notice>}
          {message && <div ref={saidWrong} tabIndex={-1} className="rounded-md"><Notice kind={message.kind} title={message.title}>{message.lines.map((line) => <p key={line}>{line}</p>)}</Notice></div>}
        </div>
        <DialogFooter>
          <p role="status" className="text-sm text-muted-foreground empty:absolute">{busy && 'กำลังทำงาน…'}</p>
          {step === 'pick' && <><Button variant="outline" onClick={() => setOwn({})}>พิมพ์เอง</Button><Button busy={picked.length === 0} onClick={() => go('check')}>ต่อไป เลือกไว้ {picked.length}</Button></>}
          {step === 'check' && <><Button variant="outline" busy={busy} onClick={() => go('pick')}>กลับไปเลือก</Button><Button busy={busy || !mayEdit} onClick={() => void copy()}>คัดลอก {picked.length} รายการ</Button></>}
          {step === 'done' && <><Button variant="outline" onClick={() => go('pick')}>เพิ่มอีก</Button><Button onClick={onClose}>เสร็จแล้ว</Button></>}
        </DialogFooter>
        {own && <ProductForm start={own} mayEdit={mayEdit} mayClassify={mayClassify} onCancel={() => setOwn(undefined)} onSaved={onAdded} />}
        {opened && <ProductDialog key={opened.id} row={opened} isCurrent={false} mayEdit={mayEdit} mayClassify={mayClassify} focusAfter={() => true} onClose={() => setOpened(undefined)} />}
        {isLeaving && <ConfirmDialog title={isUnsure ? unsure : 'ยังไม่ได้คัดลอก'} description={`${isUnsure ? 'บางตัวอาจเพิ่มไปแล้ว ดูได้ในรายการสินค้า ' : ''}ออกแล้วที่เลือกไว้ ${picked.length} รายการจะหาย`} confirm="ทิ้งที่เลือกไว้" cancel="กลับไปทำต่อ" onConfirm={onClose} onCancel={() => setIsLeaving(false)} />}
      </DialogContent>
    </Dialog>
  )
}
