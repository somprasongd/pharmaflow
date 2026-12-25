import { useQuery } from '@tanstack/react-query'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import type { LegalEntityChange, Problem, ShopChange, ShopPrinted } from '@/api/api.gen.schemas'
import { changeLegalEntity, changeShop, getGetShopQueryKey, getShop } from '@/api/org'
import { Button } from '@/ui/button'
import { useScanGuard } from '@/ui/dialog'
import { RadioField, TextField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'
import { Saving } from '@/ui/saving'
import { UNKNOWN } from '@/ui/unknown'
import { inTime } from './attempt'
import { entityForm, failureOf, inWords, loaded, percentOf, shopForm, wrongHere, type Failure, type FormInfo, type Texts } from './shop-form'

export const NoRight = () => <Notice kind="block" title="ไม่มีสิทธิ์จัดการร้านแล้ว">ให้เจ้าของปรับสิทธิ์ที่หน้าพนักงาน หรือสลับคน</Notice>

/** shows: whether the search left it on the page. */
export function ShopForms({ shows = () => true }: { shows?: (id: 'shop' | 'entity') => boolean }) {
  // The server may be this machine or in the shop, so it also answers when the browser says that there is no internet.
  const { data: shop, error, isFetching, refetch } = useQuery({ queryKey: [...getGetShopQueryKey(), 'forms'], queryFn: () => loaded(getShop(inTime())), retry: false, networkMode: 'always' })
  const reload = async () => (await refetch()).isSuccess
  const retry = <Button variant="outline" busy={isFetching} onClick={() => void reload()}>ลองใหม่</Button>
  const forms = shop?.forms
  return (
    <>
      {!shop && !error && <p role="status" className="text-muted-foreground">กำลังโหลด…</p>}
      {error && <Notice kind="warn" title={error.message} actions={retry}>{shop && 'โหลดข้อมูลล่าสุดไม่ได้ ที่เห็นอาจเป็นค่าเก่า'}</Notice>}
      {shop && !forms && <NoRight />}
      {forms && <div hidden={!shows('shop')}><DetailsForm title="ข้อมูลร้าน" info={shopForm} now={forms.shop} save={changeShop} button="บันทึกข้อมูลร้าน" onReload={reload} /></div>}
      <div hidden={!shows('entity')} className="empty:hidden">
        {forms?.legalEntity && (
          // ADR 0028: a single shop does not hear of the layer above it.
          <DetailsForm title={forms.otherShops ? 'นิติบุคคลและภาษี' : 'ผู้เสียภาษีและ VAT'} info={entityForm} now={forms.legalEntity} save={changeLegalEntity} button={forms.otherShops ? `บันทึกทั้ง ${forms.otherShops + 1} สาขา` : 'บันทึกข้อมูลผู้เสียภาษี'} onReload={reload}>
            {forms.otherShops > 0 && <Notice kind="warn" title={`อีก ${forms.otherShops} สาขาใช้ข้อมูลนี้ร่วมกัน`}>บันทึกแล้วเปลี่ยนที่สาขาเหล่านั้นด้วยทันที</Notice>}
          </DetailsForm>
        )}
        {shop && forms && !forms.legalEntity && <EntityToRead printed={shop.printed} otherShops={forms.otherShops} />}
      </div>
    </>
  )
}

export const card = 'flex w-full max-w-4xl flex-col gap-4 rounded-lg border border-border bg-card p-4 text-card-foreground md:p-5'

/**
 * now: what the server had when somebody began to type. Its version goes with everything they save.
 * typed: only the fields that they typed in, also when that is the old value again.
 */
type Edit<Change> = { now: Change; typed: Texts; isSaved?: true }

type DetailsFormProps<Change extends ShopChange | LegalEntityChange> = {
  title: string
  info: FormInfo<Change['details']>
  /** What the server has. It may change while somebody types, and then changes nothing in what they typed. */
  now: Change
  save: (change: Change, options: RequestInit) => Promise<{ status: number; data: unknown }>
  button: string
  /** False when that did not work. */
  onReload: () => Promise<boolean>
  /** Good to know before saving. */
  children?: ReactNode
}

function DetailsForm<Change extends ShopChange | LegalEntityChange>({ title, info, now, save, button, onReload, children }: DetailsFormProps<Change>) {
  const [begun, setEdit] = useState<Edit<Change>>()
  const [failure, setFailure] = useState<Failure>()
  const [done, setDone] = useState('')
  const [busy, setBusy] = useState(false)
  // The state only changes with the next render, which is too late for a second press.
  const running = useRef(false)
  /** The version that was sent with a save that nobody knows the result of. */
  const unsure = useRef<number>(undefined)
  const form = useRef<HTMLFormElement>(null)
  const message = useRef<HTMLDivElement>(null)
  const said = useRef<HTMLParagraphElement>(null)
  const id = useId()
  const latest = info.textsOf(now.details)
  // Saved, and what the server made of it came later.
  const edit = begun?.isSaved && begun.now !== now ? undefined : begun
  const texts = edit ? { ...info.textsOf(edit.now.details), ...edit.typed } : latest
  const shown = info.fields.filter(({ isShown }) => !isShown || isShown(texts))
  useEffect(() => {
    if (failure) (form.current?.querySelector<HTMLElement>('input[aria-invalid=true]') ?? message.current)?.focus()
  }, [failure])

  async function run(work: () => Promise<void>) {
    if (running.current) return
    running.current = true
    setBusy(true)
    try {
      await work()
    } catch { // Nobody thought of this. It may have been saved all the same.
      setFailure(failureOf([]))
    } finally {
      running.current = false
      setBusy(false)
    }
  }

  const submit = () => run(async () => {
    if (failure?.isOld) return
    const sent: Edit<Change> = { now: edit?.now ?? now, typed: edit?.typed ?? {} }
    const read = info.read(texts)
    setEdit(sent)
    setDone('')
    setFailure(undefined)
    if ('wrong' in read) return setFailure(wrongHere(read.wrong))
    const answer = await save({ ...sent.now, details: read.details }, inTime()).catch(() => undefined)
    const problem = answer?.data as Partial<Problem> | undefined
    const failed = answer && answer.status < 300 ? undefined : failureOf(shown.map(({ name }) => name), problem, unsure.current === sent.now.version)
    if (failed && !problem?.message) unsure.current = sent.now.version
    // Without the right, the forms and the tax number go with the new answer.
    if (failed?.isOld || answer?.status === 403) await onReload()
    if (failed) return setFailure(failed)
    const isNew = await onReload()
    if (!isNew) unsure.current = sent.now.version
    setEdit(isNew ? undefined : { ...sent, isSaved: true })
    setDone('บันทึกแล้ว')
  })

  function choose(next: Edit<Change> | undefined, what: string) {
    setEdit(next)
    setFailure(undefined)
    setDone(what)
    said.current?.focus()
  }

  function conflict(mine: Edit<Change>) {
    const before = info.textsOf(mine.now.details)
    if (mine.now.version === now.version) {
      return <Notice kind="block" title={failure?.title ?? ''} actions={<Button variant="outline" busy={busy} onClick={() => void run(async () => { await onReload() })}>โหลดค่าตอนนี้</Button>}>โหลดค่าตอนนี้มาเทียบไม่ได้ ที่พิมพ์ไว้ยังอยู่</Notice>
    }
    const kept: Texts = { ...latest, ...mine.typed }
    const rows = info.fields.filter(({ name, isShown }) =>
      (before[name] !== latest[name] || kept[name] !== latest[name]) && (!isShown || isShown(latest) || isShown(kept) || name in mine.typed))
    return (
      <Notice
        kind="block"
        title={failure?.title ?? ''}
        actions={
          <>
            <Button variant="outline" onClick={() => choose({ now, typed: mine.typed }, 'ที่คุณแก้ยังอยู่ ช่องอื่นเป็นค่าตอนนี้แล้ว ตรวจแล้วกดบันทึก')}>เก็บที่พิมพ์ไว้</Button>
            <Button variant="outline" onClick={() => choose(undefined, 'ใช้ค่าตอนนี้แล้ว')}>ใช้ค่าตอนนี้ ทิ้งที่พิมพ์ไว้</Button>
          </>
        }
      >
        <ul>
          {rows.map((field) => (
            <li key={field.name} className="wrap-anywhere">
              {field.label} ตอนนี้: {field.isShown?.(latest) === false ? 'ไม่มี' : inWords(field, latest[field.name])}
              {kept[field.name] !== latest[field.name] && ` · ที่คุณพิมพ์: ${inWords(field, kept[field.name])}${field.isShown?.(kept) === false ? ` จะไม่ถูกใช้ เพราะ${field.whyNot}` : ''}`}
            </li>
          ))}
        </ul>
      </Notice>
    )
  }

  return (
    <form ref={form} aria-labelledby={id} className={card} {...useScanGuard()} onSubmit={(event) => { event.preventDefault(); void submit() }}>
      <h2 id={id} className="text-lg font-semibold">{title}</h2>
      <Saving value={busy}>
        <div className="grid gap-4 md:grid-cols-2">
          {shown.map(({ name, label, hint, wide, inputMode, options }) => {
            const own = { label, hint, error: failure?.fields[name], onChange: (text: string) => { setDone(''); setEdit({ now: edit?.now ?? now, typed: { ...edit?.typed, [name]: text } }) } }
            return (
              <div key={name} className={wide && 'md:col-span-2'}>
                {options ? <RadioField {...own} options={options} value={texts[name] ?? ''} /> : <TextField {...own} autoComplete="off" inputMode={inputMode} placeholder={name === 'name' ? undefined : UNKNOWN} value={texts[name] ?? ''} />}
              </div>
            )
          })}
        </div>
      </Saving>
      {children}
      {failure && (
        <div ref={message} tabIndex={-1} className="rounded-md">
          {failure.isOld && edit ? conflict(edit) : <Notice kind="block" title={failure.title}>{failure.lines.map((line) => <p key={line}>{line}</p>)}</Notice>}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Button type="submit" busy={busy} disabledReason={failure?.isOld ? 'เลือกก่อนว่าจะใช้ค่าใด' : undefined}>{button}</Button>
        <p ref={said} role="status" tabIndex={-1} className="rounded-sm text-sm text-muted-foreground empty:absolute">{busy ? 'กำลังบันทึก…' : done}</p>
      </div>
    </form>
  )
}

/** For somebody who may not change it: what the server lets them see. */
function EntityToRead({ printed, otherShops }: { printed: ShopPrinted; otherShops: number }) {
  const { legalName, taxId, vatRegistered, vatRate } = printed
  const rows: [string, string][] = [
    ['ชื่อผู้เสียภาษี', legalName],
    // Without VAT the server does not send the number, and does not say whether there is one.
    ['เลขประจำตัวผู้เสียภาษี', taxId ?? (vatRegistered ? UNKNOWN : 'เห็นได้เฉพาะคนที่แก้ข้อมูลนี้ได้')],
    ['VAT', vatRegistered === null ? UNKNOWN : vatRegistered ? 'จด VAT' : 'ไม่จด VAT'],
  ]
  if (vatRegistered) rows.push(['อัตรา VAT', vatRate === null ? UNKNOWN : `${percentOf(vatRate)}%`])
  return (
    <section className={card}>
      <h2 className="text-lg font-semibold">นิติบุคคลและภาษี</h2>
      <p className="text-md text-muted-foreground">ใช้ร่วมกับอีก {otherShops} สาขา แก้ได้เฉพาะคนที่เป็นเจ้าของทุกสาขาของนิติบุคคลนี้</p>
      <dl className="grid gap-4 md:grid-cols-2">
        {rows.map(([name, value]) => <div key={name}><dt className="font-display text-sm font-semibold">{name}</dt><dd className="wrap-anywhere">{value}</dd></div>)}
      </dl>
    </section>
  )
}
