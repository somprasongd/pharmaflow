import { useQuery, useQueryClient } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { DrugLabel, LabelAudience, OwnCopied, OwnLabel, OwnLine, OwnRevision, OwnText, OwnWarned, ProductLabels } from '@/api/api.gen.schemas'
import { getGetProductQueryKey, getProduct } from '@/api/catalog'
import { getListLabelPhrasesQueryKey, getListProductLabelsQueryKey, listLabelPhrases, listProductLabels, writeOwnLabel } from '@/api/label'
import { getGetShopQueryKey, getShop } from '@/api/org'
import { getListPendingQueryKey } from '@/api/report'
import { fieldWords, isOfShop, type LabelLineField } from '@/local/label-words'
import { countOf, inTime, loaded, plainText, resultOf, same, tooLong } from '@/ui/answers'
import { Button, IconButton } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/ui/dialog'
import { RadioField, SelectField, TextField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'
import { Saving } from '@/ui/saving'
import { UNKNOWN } from '@/ui/unknown'
import { people } from './choose-label'
import { differences, differencesThen, drugWords, FromOther } from './copy-other'
import { draftOf, fields, lastAccepted, nameOf, printed, stateOf, tillsLater, WhatChanges, whomOf } from './own-labels'
import { PhrasePicker } from './phrase-picker'
import { Texts } from './texts'
import { labelWords, Warned } from './warned'

type Boxes = Record<LabelLineField, string>
/** What the page that prints draws (features/sale), so what stands here is what comes out. size: null: it does not fit. */
export type LabelPreviewer = (its: { shop: string; address: string; phone: string; drug: string; generic: string; strength: string; texts: Boxes; size: number | null; onFit: (size: number | null) => void }) => ReactNode

/** seen: what the product had when somebody began. label: the one that gets another revision. Not there: it is a new one. from: what to begin with, and copied says of what it is a copy, and code and release of which label. of: the revision that it was, if it is of the shop. */
export type Writing = { seen: ProductLabels; label?: OwnLabel | undefined; from?: OwnText; of?: OwnRevision | undefined; copied?: { code: string; release: number; title: string; about: string[]; /** The other product that it is of, so everything has to be read anew. */ there?: OwnCopied } }

/** A label to begin another one with, of this product or of another one. What a phrase of the central data says goes on being that phrase. */
export function copyOf(label: DrugLabel, { own, toChoose }: ProductLabels, there?: OwnCopied): Pick<Writing, 'from' | 'of' | 'copied'> {
  const { code, release, name, audience, minAgeMonths, maxAgeMonths, note } = label
  const its = own.find(({ id }) => code === `OWN-${id}`)
  const of = its && lastAccepted(its)
  const lines = label.lines.map(({ field, text, phrase = null, numbers = [] }): OwnLine => ({ field, text, phrase, numbers }))
  return {
    ...(!there && { of }), from: of?.text ?? { name, audience, minAgeMonths, maxAgeMonths, lines },
    copied: { code, release, ...(there && { there }), title: `คัดลอกจาก ${name} ของ${there ? ` ${drugWords(there.details)}` : 'สินค้านี้'}`, about: [
      `เลข ${code} · ${isOfShop(label) ? 'ฉบับที่' : 'ข้อมูลกลางรุ่น'} ${release} · บันทึกแล้วเป็นฉลากใหม่ ใบเดิมไม่เปลี่ยน`,
      ...labelWords({ isStrengthUnsure: toChoose.includes(label), hasUnsourced: label.hasUnsourced, note }, 'บันทึก'),
    ] },
  }
}

type Age = { count: string; unit: 'years' | 'months' }
type Typed = { name: string; audience: LabelAudience | null; from: Age; below: Age; boxes: Boxes }
const ageFrom = (months: number | null | undefined): Age => (months && months % 12 ? { count: `${months}`, unit: 'months' } : { count: months ? `${months / 12}` : '', unit: 'years' })
/** In months. Null: left empty. Undefined: no age. */
const monthsOf = ({ count, unit }: Age) => { const n = countOf(count); return n === null ? null : n && n < 1000 ? n * (unit === 'years' ? 12 : 1) : undefined }
const start = (text?: OwnText): Typed => ({
  name: text?.name ?? '', audience: text?.audience ?? null, from: ageFrom(text?.minAgeMonths), below: ageFrom(text?.maxAgeMonths),
  boxes: Object.fromEntries(fields.map((field) => [field, text ? printed(text, field) : ''])) as Boxes,
})
const joined = (lines: OwnLine[]) => lines.map(({ text }) => text).join(' ')
/** Where the words did not change they are still the lines that they were, each with its phrase and its numbers. The words between those are of the shop. */
function linesIn(field: LabelLineField, typed: string, base: OwnLine[]): OwnLine[] {
  const text = plainText(typed)
  const before = base.filter((line) => line.field === field).map((line) => (line.phrase ? line : { ...line, text: plainText(line.text) }))
  const [upTo, since] = [(n: number) => plainText(joined(before.slice(0, n))), (n: number) => plainText(joined(before.slice(n)))]
  let [head, tail] = [0, before.length]
  for (let n = 1; n <= before.length && `${text} `.startsWith(`${upTo(n)} `); n++) head = n
  const [least, room] = [head, text.length - upTo(head).length + (head ? 0 : 1)]
  for (let n = before.length - 1; n >= least && ` ${text}`.endsWith(` ${since(n)}`) && since(n).length < room; n--) tail = n
  const between = () => text.slice(upTo(head).length, text.length - since(tail).length).trim()
  // Words that stand at a phrase may turn it round, so it is no phrase any more.
  if (between() && head === tail) [head, tail] = [Math.max(0, head - 1), Math.min(before.length, tail + 1)]
  // Also when they are joined to the end of the one before it.
  else if (tail > 0 && between().includes(before[tail - 1]!.text) && !between().endsWith(before[tail - 1]!.text)) tail = Math.min(before.length, tail + 1)
  return [...before.slice(0, head), ...(between() ? [{ field, text: between(), phrase: null, numbers: [] }] : []), ...before.slice(tail)]
}
const partsOf = ({ name, audience, minAgeMonths, maxAgeMonths, lines }: OwnText) => [name, audience, minAgeMonths, maxAgeMonths, lines.map(({ field, text, phrase, numbers }) => [field, text, phrase, numbers.map(({ mark, value }) => [mark, value])]).toSorted(([a], [b]) => fields.indexOf(a as LabelLineField) - fields.indexOf(b as LabelLineField))]
/** The last time that the label says this, for this drug. */
const sameIn = (label: OwnLabel | undefined, text: OwnText, drugKey: string) => label?.revisions.find((its) => its.drugKey === drugKey && isSame(its.text, text))
const isSame = (a: OwnText, b: OwnText) => same(partsOf(a), partsOf(b))
/** The label that says this already, where saving it once more would change nothing (write in internal/modules/label/own.go). */
const already = (text: OwnText, { own, drugKey }: ProductLabels, id: number | undefined, isPharmacist: boolean) => own.find((each) => {
  if (id !== undefined && id !== each.id) return false
  const [draft, used] = [draftOf(each), lastAccepted(each)]
  return [!isPharmacist && draft, id !== undefined && draft ? undefined : used].some((its) => its && !its.isWithdrawn && its.drugKey === drugKey && isSame(its.text, text))
})

/** What wrongPhrase in internal/modules/label/own.go says, and nothing else that can be wrong with a line. */
const isGone = (why: string) => why.includes('ข้อความกลางเปลี่ยนไปแล้ว')
/** What came of what was saved, by what stateOf says of it. */
const came: Record<string, string> = { รอเภสัชกร: 'เป็นร่างรอเภสัชกร ยังเลือกและพิมพ์ไม่ได้', ใช้อยู่: `รับแล้ว ทุกสาขา · ${tillsLater}`, ไม่รับ: 'เภสัชกรไม่รับ จึงไม่ได้ใช้ ดูเหตุผลที่ประวัติ' }

const refusals: Record<string, string> = {
  forbidden: 'คุณไม่มีสิทธิ์แก้ทะเบียนสินค้าในสาขานี้แล้ว ให้เจ้าของปรับสิทธิ์ที่หน้าพนักงาน',
  drug_changed: 'ข้อมูลยาของสินค้านี้ถูกแก้ไปก่อน',
  changed: 'มีคนแก้ ตัดสิน หรือเลิกใช้ฉลากนี้ไปก่อน',
}
const blank: Boxes = {
  used_for: 'เว้นว่างได้ ฉลากมีที่ให้เขียนมือ', dose: 'เว้นว่างได้ แต่คนจ่ายต้องใส่ขนาดเองทุกครั้ง', frequency: 'เว้นว่างได้ ฉลากมีที่ให้เขียนมือ', meal: 'เว้นว่างได้ ส่วนนี้จะไม่ขึ้นบนฉลาก', warning: 'เว้นว่างได้ ฉลากมีที่ให้เขียนมือ',
}

type Message = { kind: 'block' | 'warn' | 'unknown'; title: string; lines: string[]; /** The label as it is now, to compare with. */ now?: OwnLabel; /** Nothing is sent before what is there now was loaded. */ mustLook?: { isMoved: boolean } }
type WriteLabelProps = { productId: number; writing: Writing; /** What they save is accepted at once. */ isPharmacist: boolean; renderPreview: LabelPreviewer; focusAfter: () => HTMLElement | null; onDone: (words: string, /** The version of the product that they are true of. */ of: number | undefined) => void; onCancel: () => void }

/** Writes a label of the shop, or another revision of one (test/scenarios/LBL-03.md, from S77 on). Every word is of somebody who typed it, or of the label that they copied. */
export function WriteLabel({ productId, writing, isPharmacist, renderPreview, focusAfter, onDone, onCancel }: WriteLabelProps) {
  const client = useQueryClient()
  const options = { gcTime: 0, retry: false, networkMode: 'always', refetchOnWindowFocus: false } as const
  const product = useQuery({ ...options, queryKey: [...getGetProductQueryKey(productId), 'label'], queryFn: () => loaded(getProduct(productId, { signal: inTime() })) })
  const shop = useQuery({ ...options, queryKey: [...getGetShopQueryKey(), 'label'], queryFn: () => loaded(getShop({ signal: inTime() })) })
  const phrases = useQuery({ ...options, queryKey: getListLabelPhrasesQueryKey(), queryFn: () => loaded(listLabelPhrases({ signal: inTime() })) })
  const [picking, setPicking] = useState<LabelLineField>()
  const [begun] = useState(() => start(writing.from))
  const [typed, setTyped] = useState(begun)
  const [base, setBase] = useState(writing.from?.lines ?? [])
  const [seen, setSeen] = useState(writing.seen)
  const [label, setLabel] = useState(writing.label)
  /** Another product that the words are of, until a pharmacist accepted them. */
  const source = writing.copied?.there ?? (writing.of?.isAccepted ? undefined : writing.of?.copied)
  /** Whatever becomes of the label meanwhile, the words began there. */
  const began = { drugKey: writing.seen.drugKey, version: writing.seen.forVersion, code: writing.copied?.code ?? (writing.label && writing.of ? `OWN-${writing.label.id}` : null), release: writing.copied?.release ?? writing.of?.number ?? null }
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [message, setMessage] = useState<Message>()
  /** What was sent and got no answer. */
  const [unsure, setUnsure] = useState<OwnText>()
  const [isLeaving, setLeaving] = useState(false)
  const [size, setSize] = useState<number | null>(10)
  const [busy, setBusy] = useState(false)
  const running = useRef(false)
  const form = useRef<HTMLFormElement>(null)
  const said = useRef<HTMLDivElement>(null)
  const isDirty = !!unsure || !same(typed, begun)

  useEffect(() => {
    const wrong = Object.keys(errors).length > 0 && form.current?.querySelector<HTMLElement>('input[aria-invalid], [aria-invalid] [role=radio]')
    if (wrong) wrong.focus()
    else if (message) said.current?.focus()
  }, [errors, message])
  useEffect(() => {
    if (!isDirty) return
    const ask = (event: BeforeUnloadEvent) => event.preventDefault()
    addEventListener('beforeunload', ask)
    return () => removeEventListener('beforeunload', ask)
  }, [isDirty])

  const lines = fields.flatMap((field) => linesIn(field, typed.boxes[field], base))
  const inBox = (field: LabelLineField) => lines.filter((line) => line.field === field)
  const setBox = (field: LabelLineField, its: OwnLine[]) => {
    setBase([...base.filter((line) => line.field !== field), ...its])
    put({ boxes: { ...typed.boxes, [field]: joined(its) } })
  }
  const [from, below] = [monthsOf(typed.from), monthsOf(typed.below)]
  const text: OwnText | undefined = typed.audience && from !== undefined && below !== undefined ? { name: plainText(typed.name), audience: typed.audience, minAgeMonths: from, maxAgeMonths: below, lines } : undefined
  const put = (part: Partial<Typed>) => setTyped((old) => ({ ...old, ...part }))

  async function run(work: () => Promise<void>) {
    if (running.current) return
    running.current = true
    setBusy(true)
    try { await work() } finally {
      running.current = false
      setBusy(false)
    }
  }
  /** What the product has now, also behind this form. */
  async function load() {
    void client.invalidateQueries({ queryKey: getListProductLabelsQueryKey(productId) })
    void client.invalidateQueries({ queryKey: getGetProductQueryKey(productId) })
    void client.invalidateQueries({ queryKey: getListPendingQueryKey() })
    return loaded(listProductLabels(productId, { signal: inTime() })).catch(() => undefined)
  }
  /** Says what the server has of it now, and not what this page thought that it would. */
  function finish(now: ProductLabels | undefined, its: OwnLabel | undefined, sent: OwnText) {
    const revision = now && its && sameIn(its, sent, seen.drugKey)
    const [, state] = revision ? stateOf(its, revision, now.drugKey) : []
    onDone(`บันทึกฉลาก ${sent.name} แล้ว · ${!state ? 'ไม่ทราบว่าใช้ได้แล้วหรือรอเภสัชกร ดูที่ประวัติก่อน' : came[state] ?? `ตอนนี้ไม่ได้ใช้ (${state}) ดูที่ประวัติ`}`, now?.forVersion)
  }

  /** Loads what is there now after something went wrong, and leaves what is typed. Nothing is sent again by itself. */
  async function look(title: string, sent: OwnText | undefined, isMoved: boolean) {
    const now = await load()
    const unknown = (why: string) => setMessage({ kind: sent ? 'unknown' : 'block', title, lines: [`${why} ที่พิมพ์ไว้ยังอยู่`], mustLook: { isMoved } })
    if (!now) return unknown('โหลดของตอนนี้ไม่ได้')
    const done = sent && now.own.find((each) => (!label || each.id === label.id) && (sameIn(each, sent, seen.drugKey)?.number ?? 0) > (seen.own.find(({ id }) => id === each.id)?.revisions[0]?.number ?? 0))
    if (done && text && isSame(text, sent)) return finish(now, done, sent)
    if ((await product.refetch({ cancelRefetch: false })).data?.version !== now.forVersion) return unknown('โหลดข้อมูลสินค้าของตอนนี้ไม่ได้ ชื่อและความแรงบนจออาจเป็นของเดิม')
    setSeen(now)
    setUnsure(undefined)
    const its = done ?? now.own.find(({ id }) => id === label?.id)
    setLabel(its)
    setMessage({ kind: 'warn', title, now: its, lines: [
      done ? 'ที่ส่งไปบันทึกแล้ว กดบันทึกอีกครั้งจะเป็นการแก้ใบนั้น' : sent ? 'โหลดของตอนนี้แล้ว ยังไม่มีที่ส่งไป ถ้ายังต้องการให้กดบันทึกอีกครั้ง'
        : label && !its ? 'ฉลากนี้ถูกเลิกใช้แล้ว กดบันทึกจะเป็นฉลากใหม่' : !label && !isMoved ? 'ชื่อและข้อความนี้ตรงกับฉลากที่ไม่รับ ถูกแทน หรือเลิกใช้ไปแล้ว ถ้าจะใช้อีกให้เปลี่ยนชื่อฉลาก' : 'โหลดของตอนนี้แล้ว ที่พิมพ์ไว้ยังอยู่ เทียบก่อน แล้วกดบันทึกอีกครั้ง',
    ] })
  }

  const save = () => run(async () => {
    setMessage(undefined)
    const wrong = { ...(!plainText(typed.name) && { name: 'ใส่ชื่อฉลาก' }), ...(!typed.audience && { audience: 'เลือกว่าฉลากนี้สำหรับใคร' }), ...(from === undefined && { from: 'ใส่เลขตั้งแต่ 1 หรือเว้นว่าง' }), ...(below === undefined && { below: 'ใส่เลขตั้งแต่ 1 หรือเว้นว่าง' }), ...(!lines.length && { used_for: 'ใส่ข้อความอย่างน้อยหนึ่งช่อง' }) }
    if (tooLong(typed.name, 100) || fields.some((field) => tooLong(typed.boxes[field]))) return form.current?.querySelector<HTMLElement>('input[aria-invalid]')?.focus()
    setErrors(wrong)
    if (!text || Object.keys(wrong).length > 0) return
    if (already(text, seen, label?.id, isPharmacist)) return setMessage({ kind: 'warn', title: 'เหมือนที่บันทึกไว้แล้วทุกอย่าง จึงไม่ต้องบันทึกอีก', lines: [] })
    const answer = await writeOwnLabel(productId, { id: label?.id ?? null, version: label?.version ?? 0, drugKey: seen.drugKey, text, began: { ...began, seenVersion: seen.forVersion }, ...(source && { copied: { productId: source.productId, version: source.version } }) }, { signal: inTime() }).catch(() => undefined)
    const { isDone, isUnsure, problem } = resultOf(answer)
    if (isDone) {
      const now = await load()
      return finish(now, now?.own.find((each) => (!label || each.id === label.id) && sameIn(each, text, seen.drugKey)), text)
    }
    if (isUnsure) {
      setUnsure(text)
      return look('ไม่ทราบว่าบันทึกแล้วหรือยัง', text, false)
    }
    if (problem.code === 'changed' || problem.code === 'drug_changed') return look(`ยังไม่ได้บันทึก ${refusals[problem.code]}`, undefined, problem.code === 'drug_changed')
    // The words are of the drug as it was, so they are never saved as of what it is now.
    if (problem.code === 'source_changed') return setMessage({ kind: 'block', title: 'ยังไม่ได้บันทึก ยาต้นทางถูกแก้หลังคัดลอก', lines: ['ฉลากนี้คัดลอกจากข้อมูลก่อนแก้ จึงบันทึกไม่ได้ ปิดแล้วคัดลอกจากยานั้นใหม่', 'ที่พิมพ์ไว้ยังอยู่จนกว่าจะปิด'] })
    const gone = new Set<OwnLine>()
    const found = Object.fromEntries((problem.fields ?? []).toReversed().map(({ field, message: why }) => {
      const at = field.replace(/^text\./, '')
      const line = at.startsWith('lines.') ? lines[Number(at.slice(6))] : undefined
      if (line?.phrase && isGone(why)) gone.add(line)
      return line && [...gone].some((each) => each.field === line.field) ? [line.field, 'ข้อความกลางของช่องนี้เปลี่ยนหรือถูกถอนแล้ว อ่านใหม่ก่อน ถ้ายังจะใช้คำนี้ กดบันทึกอีกครั้งจะเป็นข้อความของร้าน'] : [line?.field ?? { maxAgeMonths: 'below', lines: 'used_for' }[at] ?? at, why]
    })) as Record<string, string>
    setBase(base.map((line) => (gone.has(line) ? { ...line, phrase: null, numbers: [] } : line)))
    if (gone.size) void phrases.refetch()
    setErrors(found)
    if (!Object.keys(found).length) setMessage({ kind: 'block', title: `ยังไม่ได้บันทึก ${refusals[problem.code ?? ''] ?? problem.message}`, lines: ['ที่พิมพ์ไว้ยังอยู่'] })
  })

  const close = () => { if (!running.current) { if (isDirty) setLeaving(true); else onCancel() } }
  const { tradeName, genericName, strengthText } = product.data?.details ?? {}
  const ageField = (key: 'from' | 'below', words: string) => (
    <div className="grid grid-cols-2 items-start gap-2">
      <TextField label={words} inputMode="numeric" autoComplete="off" value={typed[key].count} error={errors[key]} onChange={(count) => put({ [key]: { ...typed[key], count } })} />
      <SelectField label="หน่วย" aria-label={`หน่วยของ${words}`} options={[['years', 'ปี'], ['months', 'เดือน']]} value={typed[key].unit} onChange={(unit) => put({ [key]: { ...typed[key], unit: unit as Age['unit'] } })} />
    </div>
  )
  const waits = label && draftOf(label)
  /** What stands here of the drug and of its labels is not of the same moment, so nobody can compare the one with the other. */
  const isApart = product.data?.version !== seen.forVersion
  const before = writing.of?.isAccepted ? undefined : writing.of
  /** As the server will keep it (warned in internal/modules/label/warned.go). */
  const warned: OwnWarned = {
    isOfOldDrug: (writing.of ?? writing.seen).drugKey !== seen.drugKey || !!before?.warned?.isOfOldDrug, label: before?.warned?.label ?? null, here: [], isUnknown: (!!before && (before.warned?.isUnknown ?? true)) || (!!source && began.version !== seen.forVersion),
    refused: before?.isAccepted === false ? { number: before.number, reason: before.reason } : before?.warned?.refused ?? null,
  }
  const now = product.data && source ? differences(product.data.details, source.details) : []
  const then = source ? differencesThen(before?.warned?.here, source.details).filter((line) => !now.includes(line)).map((line) => `ตอนเขียนฉบับก่อน: ${line}`) : []
  const last = message?.now?.revisions[0]
  return (
    <Dialog open onOpenChange={close}>
      <DialogContent className="sm:max-w-[60rem]" startAtTop finalFocus={focusAfter}>
        <DialogHeader>
          <DialogTitle className="min-w-0 flex-1 text-lg font-semibold wrap-anywhere">{label ? `แก้ฉลาก ${nameOf(label)}` : 'เขียนฉลากของร้าน'}</DialogTitle>
          <IconButton label="ปิด" busy={busy} onClick={close}><X className="size-5" /></IconButton>
        </DialogHeader>
        <form ref={form} className="flex min-h-0 flex-col" onSubmit={(event) => { event.preventDefault(); void save() }}>
          <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 py-4 wrap-anywhere">
            <DialogDescription>{tradeName ? [tradeName, genericName, strengthText ?? `ความแรง${UNKNOWN}`].filter(Boolean).join(' · ') : product.isFetching ? 'กำลังโหลดชื่อยา…' : 'โหลดชื่อและความแรงของยาไม่ได้ ดูที่หน้าสินค้าก่อนเขียน'}</DialogDescription>
            {writing.copied && !writing.copied.there && <Notice quiet kind="warn" title={writing.copied.title}>{writing.copied.about.map((line) => <p key={line}>{line}</p>)}</Notice>}
            <div className="grid items-start gap-5 md:grid-cols-[minmax(0,1fr)_auto]">
              <Saving value={busy}>
                <div className="flex min-w-0 flex-col gap-4">
                  <TextField label="ชื่อฉลาก (ไม่พิมพ์)" autoComplete="off" value={typed.name} error={tooLong(typed.name, 100) ?? errors.name} onChange={(name) => put({ name })} />
                  <RadioField label="สำหรับ" options={Object.entries(people)} value={typed.audience} error={errors.audience} onChange={(audience) => put({ audience: audience as LabelAudience })} />
                  <div className="grid gap-4 sm:grid-cols-2">{ageField('from', 'อายุตั้งแต่')}{ageField('below', 'อายุต่ำกว่า')}</div>
                  {fields.map((field) => <div key={field} className="flex flex-col items-stretch gap-2">
                    <TextField label={fieldWords[field]} hint={blank[field]} autoComplete="off" value={typed.boxes[field]} error={tooLong(typed.boxes[field]) ?? errors[field]} onChange={(words) => put({ boxes: { ...typed.boxes, [field]: words } })} />
                    {(inBox(field).length > 1 || inBox(field)[0]?.phrase) && <ul aria-label={`ข้อความในช่อง ${fieldWords[field]}`} className="flex flex-col">
                      {inBox(field).map((line, at, all) => <li key={at} className="flex items-center gap-2">
                        <span className="text-sm text-muted-foreground">{line.phrase ? 'สำเร็จรูป' : 'ของร้าน'}</span><span className="min-w-0 flex-1">{line.text}</span>
                        <IconButton label={`เอา ${line.text} ออก`} busy={busy} onClick={({ currentTarget }) => { currentTarget.closest('div')?.querySelector('input')?.focus(); setBox(field, all.filter((each) => each !== line)) }}><X className="size-4" /></IconButton>
                      </li>)}
                    </ul>}
                    <Button variant="outline" size="sm" className="self-start" busy={busy} aria-label={`เลือกข้อความสำเร็จรูป ${fieldWords[field]}`} onClick={() => setPicking(field)}>เลือกข้อความสำเร็จรูป</Button>
                  </div>)}
                </div>
              </Saving>
              <div className="flex flex-col gap-2 md:sticky md:top-0 md:w-[72mm]">
                {renderPreview({ shop: shop.data?.printed.name ?? '', address: shop.data?.printed.addressShort ?? '', phone: shop.data?.printed.phone ?? '', drug: tradeName ?? `ชื่อยา${UNKNOWN}`, generic: genericName ?? '', strength: strengthText ?? '', size, onFit: setSize,
                  texts: Object.fromEntries(fields.map((field) => [field, joined(inBox(field))])) as Boxes })}
                <p className="text-sm text-muted-foreground">ตัวอย่าง 70×50 มม. · ส่วนที่รู้ตอนขายเว้นไว้{shop.error && ' · โหลดชื่อร้านไม่ได้'}</p>
                {size === null && <Notice kind="warn" title="ข้อความยาวเกินดวง">ย่อตัวอักษรเล็กสุดแล้วยังไม่พอ บันทึกได้ แต่หน้าขายพิมพ์ไม่ได้จนกว่าจะตัดให้สั้นลง</Notice>}
              </div>
            </div>
          </div>
          {/* Above the button, so it is seen before saving. */}
          <div className="flex max-h-[40dvh] shrink-0 flex-col gap-2 overflow-y-auto border-t border-border px-5 py-3 wrap-anywhere">
            {message && <div ref={said} tabIndex={-1} className="rounded-md">
              <Notice kind={message.kind} title={message.title} actions={message.mustLook && <Button variant="outline" busy={busy} onClick={() => void run(() => look(message.title, unsure, message.mustLook!.isMoved))}>โหลดของตอนนี้</Button>}>
                {message.lines.map((line) => <p key={line}>{line}</p>)}
                {last && <Texts title={`ฉบับที่ ${last.number} ในระบบตอนนี้ · ${last.text.name} · ${whomOf(last.text)}`} rows={last.text.lines.map((line) => [fieldWords[line.field], line.text])} />}
              </Notice>
            </div>}
            {isApart && !message?.mustLook && !product.isFetching && !busy && <Notice kind="block" title={product.data ? 'สินค้านี้ถูกแก้หลังเปิดฟอร์ม' : 'โหลดชื่อและความแรงของยาไม่ได้'} actions={<Button variant="outline" onClick={() => void run(() => look('ยังไม่ได้บันทึก', undefined, true))}>โหลดของตอนนี้</Button>}>จึงยังบันทึกไม่ได้ ที่พิมพ์ไว้ยังอยู่</Notice>}
            <Warned of={warned} next="บันทึก" />
            {source && <FromOther here={product.data?.details} there={source.details} title={writing.copied?.title} more={[...then, 'ตรวจตัวยา ความแรง ขนาดยา และอายุใหม่ทั้งหมดก่อนบันทึก และแก้ชื่อฉลากที่ยังเป็นของยาต้นทาง', ...(writing.copied?.about ?? [])]} />}
            {waits && <Notice quiet kind="warn" title={`บันทึกแล้วแทนร่างฉบับที่ ${waits.number} ที่รอเภสัชกรอยู่`} />}
            {isPharmacist && label && <WhatChanges seen={seen} label={label} text={text} it="ฉบับนี้" />}
            <p>{isPharmacist ? `บันทึกแล้วถือว่าคุณรับข้อความนี้ ใช้ได้ทันทีทุกสาขาของนิติบุคคลนี้ · ${tillsLater}` : `บันทึกแล้วเป็นร่างรอเภสัชกรรับ ยังเลือกและพิมพ์ไม่ได้${label && lastAccepted(label) ? ' ฉบับที่ใช้อยู่ไม่เปลี่ยนจนกว่าเภสัชกรจะรับ' : ''}`}</p>
          </div>
          <DialogFooter>
            <p role="status" className="text-sm text-muted-foreground empty:absolute">{busy && 'กำลังทำงาน…'}</p>
            <Button variant="outline" busy={busy} onClick={close}>ไม่บันทึก</Button>
            <Button type="submit" busy={busy} disabledReason={message?.mustLook ? 'โหลดของตอนนี้ก่อน' : isApart ? 'ยังไม่ได้ข้อมูลยาของตอนนี้' : undefined}>{isPharmacist ? 'บันทึกและใช้ทุกสาขา' : 'บันทึกเป็นร่าง'}</Button>
          </DialogFooter>
        </form>
        {/* Not inside the form: what it sends would save the label. */}
        {picking && <PhrasePicker field={picking} isPharmacist={isPharmacist} list={phrases} here={inBox(picking)} onCancel={() => setPicking(undefined)} onAdd={(more) => { setBox(picking, [...inBox(picking), ...more]); setPicking(undefined) }} />}
        {isLeaving && <ConfirmDialog title={unsure ? 'ไม่ทราบว่าบันทึกแล้วหรือยัง' : 'ยังไม่ได้บันทึก'} description="ออกแล้วที่พิมพ์ไว้จะหาย" confirm="ทิ้งที่พิมพ์ไว้" cancel="กลับไปแก้ต่อ" onConfirm={onCancel} onCancel={() => setLeaving(false)} />}
      </DialogContent>
    </Dialog>
  )
}
