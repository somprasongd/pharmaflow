import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { BillLine, BillPrescription as Paper, FieldProblem, PrescriptionFields as Fields, PrescriptionGlance } from '@/api/api.gen.schemas'
import { getListPendingQueryKey } from '@/api/report'
import { fillBillPrescription, getBillPrescription, getGetBillPrescriptionQueryKey } from '@/api/sale'
import { countOf, inTime, loaded, plainText, problemOf, resultOf, withDigits } from '@/ui/answers'
import { Button } from '@/ui/button'
import { formatDateTime } from '@/ui/dates'
import { EditForm, type Draft } from '@/ui/edit-form'
import { CheckboxField, SelectField, TextField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'
import { List, Part } from '@/ui/part'
import { knownOf, paperNames, professions, saysNone } from '@/ui/prescription-words'
import { goodsOf } from '@/ui/return-money'
import { called, count } from '@/ui/said'
import { afterStray, english, hasCode, isLikeCode, keysWith, noKeys, useStray } from '@/ui/scan'
import { UNKNOWN } from '@/ui/unknown'
import type { PaperRights } from './bill-words'
import { sellerOf } from './queue-entry'

// The prescription of a bill (test/scenarios/POS-07.md, from S160 on). It names a patient and whoever looks is in the trace, so nothing is asked for before somebody presses.

const states: Record<PrescriptionGlance['state'], [title: string, more?: string]> = {
  came: ['มีใบสั่งยา'],
  not_arrived: ['ใบสั่งยาไม่มาถึงเซิร์ฟเวอร์', 'บิลบอกว่าขายตามใบสั่ง ดูจากใบกระดาษ'],
  other: ['ใบสั่งยาที่มาไม่ตรงกับบิล', 'จึงไม่แสดงค่าจากใบนั้น เพราะอาจเป็นของคนอื่น ดูจากใบกระดาษ'],
}
function Status({ state, missing }: PrescriptionGlance) {
  const [title, more] = states[state]
  const words = `${title} · ${missing > 0 ? `ขาด ${count(missing)} ช่อง` : 'ครบทุกช่องแล้ว'}`
  return missing > 0 || more ? <Notice kind="warn" quiet title={words}>{more}</Notice> : <p>{words}</p>
}

type Props = { billId: number; /** What the bill is called. */ no: string; glance: PrescriptionGlance; lines: BillLine[]; paper: PaperRights; /** The bill says something else now. */ onChanged: () => void }

export function BillPrescription({ billId, no, glance, lines, paper, onChanged }: Props) {
  const [isOpen, setOpen] = useState(false)
  const [told, setTold] = useState('')
  const box = useRef<HTMLDivElement>(null)
  const slow = useRef(noKeys)
  const isStray = useStray()
  // From the pending work.
  useEffect(() => {
    if (location.hash !== '#prescription') return
    box.current?.focus({ preventScroll: true })
    box.current?.scrollIntoView({ block: 'start' })
  }, [])
  /** Also of the form, which is above the page but inside this. The Enter of a slow scanner would show the names, or save. */
  function onKeys(event: KeyboardEvent) {
    if (event.key !== 'Enter') slow.current = keysWith(slow.current, event.nativeEvent, afterStray)
    const isText = event.target instanceof HTMLInputElement && event.target.type === 'text'
    if (isStray(event) && (event.key === 'Enter' ? !isText || isLikeCode(slow.current.text) : event.key === ' ' && !isText)) event.preventDefault()
  }
  return (
    <div ref={box} tabIndex={-1} onKeyDownCapture={onKeys} className="rounded-sm wrap-anywhere">
      <Part title="ใบสั่งยา">
        {isOpen && paper.sees ? <Opened billId={billId} no={no} glance={glance} lines={lines} mayFill={paper.fills} me={paper.me} onChanged={onChanged} onTold={setTold} onBarred={() => { setOpen(false); setTold('คุณไม่มีสิทธิ์ดูหรือเติมใบสั่งยานี้แล้ว') }} /> : <>
          <Status {...glance} />
          {paper.sees ? <><p className="text-sm">ชื่อผู้ป่วยและผู้สั่งเป็นข้อมูลสุขภาพ การเปิดดูลงร่องรอยไว้ว่าใครเปิด</p><div><Button variant="outline" onClick={() => { box.current?.focus({ preventScroll: true }); setTold(''); setOpen(true) }}>เปิดดูใบสั่งยา</Button></div></>
            : <p>ชื่อผู้ป่วยและผู้สั่งเป็นข้อมูลสุขภาพ คุณไม่มีสิทธิ์ดู · คนที่มีสิทธิ์ เช่น เภสัชกร เปิดดูได้</p>}
        </>}
        <p role="status" className="empty:absolute">{told}</p>
      </Part>
    </div>
  )
}

const wordOf = (code: string | null) => professions.find(([each]) => each === code)?.[1] ?? called(code)
const ageOf = ({ patientYears: years, patientMonths: months }: Fields) => [years !== null && `${years} ปี`, months !== null && `${months} เดือน`].filter(Boolean).join(' ')
/** Of all that the register needs, always as many rows. */
const wordsOf = (its: Fields): [string, string][] => [
  [paperNames.prescriberName, called(its.prescriberName)], [paperNames.prescriberProfession, wordOf(its.prescriberProfession)], [paperNames.prescriptionNo, its.hasNoNumber ? 'ใบสั่งไม่มีเลข' : called(its.prescriptionNo)],
  [paperNames.patientName, called(its.patientName)], ['อายุผู้ป่วย', ageOf(its)], [paperNames.patientAddress, called(its.patientAddress)], [paperNames.prescriberPlace, called(its.prescriberPlace)],
].map(([name = '', value]) => [name, value || UNKNOWN])
const nothing: Fields = { patientName: null, patientYears: null, patientMonths: null, patientAddress: null, prescriberName: null, prescriberProfession: null, prescriberPlace: null, prescriptionNo: null, hasNoNumber: false }

const names = { ...paperNames, hasNoNumber: 'ใบสั่งไม่มีเลข' }
type Name = keyof typeof names
/** What came with the bill stays as it is. */
const cameWith = ({ sold }: Paper, name: Name) =>
  name === 'patientYears' || name === 'patientMonths' ? sold.patientYears !== null || sold.patientMonths !== null : sold[name === 'hasNoNumber' ? 'prescriptionNo' : name] !== null
/** In words, as the form says them when somebody else filled it in first. */
const valuesOf = ({ fields: its }: Paper): Draft<Name> => ({
  prescriberName: its.prescriberName ?? '', prescriberProfession: wordOf(its.prescriberProfession), prescriptionNo: its.prescriptionNo ?? '', patientName: its.patientName ?? '',
  patientYears: `${its.patientYears ?? ''}`, patientMonths: `${its.patientMonths ?? ''}`, patientAddress: its.patientAddress ?? '', prescriberPlace: its.prescriberPlace ?? '', hasNoNumber: its.hasNoNumber ? 'ใช่' : '',
})
/** All that is filled in from now on, and nothing that came. */
function fieldsOf(draft: Draft<Name>, paper: Paper): Fields {
  const its = (name: Name) => (cameWith(paper, name) ? null : knownOf(draft[name]) || null)
  return {
    patientName: its('patientName'), patientYears: countOf(its('patientYears') ?? '') ?? null, patientMonths: countOf(its('patientMonths') ?? '') ?? null, patientAddress: its('patientAddress'), prescriberName: its('prescriberName'),
    prescriberProfession: professions.find(([, word]) => word === its('prescriberProfession'))?.[0] ?? null, prescriberPlace: its('prescriberPlace'), prescriptionNo: its('prescriptionNo'), hasNoNumber: !!its('hasNoNumber'),
  }
}
const asKept = (name: Name, typed: string) => { const its = plainText(knownOf(typed)); return its === '-' ? '' : name === 'patientYears' || name === 'patientMonths' ? `${countOf(its) ?? withDigits(its)}` : its }
function problemsOf(draft: Draft<Name>, paper: Paper): FieldProblem[] {
  const isOver = (name: Name, most: number) => { const n = countOf(knownOf(draft[name])); return n === undefined || (n ?? 0) > most }
  const wrong: [Name, boolean, string][] = [
    ...(['prescriberName', 'patientName'] as const).map((name): [Name, boolean, string] => [name, hasCode(draft[name]), 'มีเลขเหมือน Barcode ลบออกก่อนบันทึก']),
    ['patientYears', isOver('patientYears', 150), 'ใส่ 0 ถึง 150 ปี'], ['patientMonths', isOver('patientMonths', 11), 'ใส่ 0 ถึง 11 เดือน'],
    ['prescriptionNo', saysNone(draft.prescriptionNo), `ใบสั่งไม่มีเลขให้เลือก “${names.hasNoNumber}” แทนการพิมพ์`],
    ['hasNoNumber', !!draft.hasNoNumber && !!knownOf(draft.prescriptionNo), 'ใส่เลขใบสั่ง หรือบอกว่าไม่มีเลข อย่างใดอย่างหนึ่ง'],
  ]
  return wrong.flatMap(([field, is, message]) => (is && !cameWith(paper, field) ? [{ field, message }] : []))
}
/** A number of a prescription may be as long as a barcode, and an address may have a phone. */
async function doubt(draft: Draft<Name>, paper: Paper) {
  const long = (['prescriptionNo', 'patientAddress', 'prescriberPlace'] as const).filter((name) => !cameWith(paper, name) && draft[name] !== valuesOf(paper)[name] && [draft[name], english(draft[name])].some((its) => /\d{8,}/.test(its)))
  return long.length ? { kind: 'warn' as const, title: 'มีเลขยาวที่อาจมาจากเครื่องยิง Barcode', lines: [`ดูว่าตรงกับใบสั่ง: ${long.map((name) => names[name]).join(' · ')}`], confirm: 'บันทึกตามที่พิมพ์' } : undefined
}

/** What was filled in before the one that the bill was sold with came, until somebody saves again. */
function Differs({ paper }: { paper: Paper }) {
  const was = wordsOf(paper.fills.at(-1)?.fields ?? nothing)
  const lines = wordsOf(paper.sold).flatMap(([name, value], i) => { const old = was[i]?.[1]; return value === UNKNOWN || old === UNKNOWN || old === value ? [] : [`${name}: เคยเติมว่า ${old} ใบที่มาเป็น ${value}`] })
  return lines.length > 0 && <Notice kind="warn" quiet title="ที่เคยเติมต่างจากใบสั่งที่มากับบิล ใช้ตามใบที่มา">{lines.map((line) => <p key={line}>{line}</p>)}</Notice>
}

type OpenedProps = Omit<Props, 'paper'> & { mayFill: boolean; me: PaperRights['me']; onTold: (text: string) => void; onBarred: () => void }

/** Nothing of it is kept anywhere: it goes with this. */
function Opened({ billId, no, glance, lines, mayFill, me, onChanged, onTold, onBarred }: OpenedProps) {
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: getGetBillPrescriptionQueryKey(billId), queryFn: ({ signal }) => loaded(getBillPrescription(billId, { signal: AbortSignal.any([signal, inTime()]) })),
    gcTime: 0, retry: false, networkMode: 'always', refetchOnWindowFocus: false, refetchOnReconnect: false,
  })
  const client = useQueryClient()
  const [editing, setEditing] = useState<Paper>()
  /** What was sent and got no answer, and after how many fills. */
  const lost = useRef<{ n: number; fields: Fields }>(undefined)
  const [keptBy, setKeptBy] = useState<KeptBy>()
  const isBarred = problemOf(error).code === 'forbidden'
  useEffect(() => { if (isBarred) onBarred() }, [isBarred, onBarred])
  async function look() {
    const now = await again()
    if (!now.isSuccess) return undefined
    const [{ fills }, its] = [now.data, lost.current]
    // The last one is what the form compares with itself.
    const same = its ? fills.slice(its.n, -1).filter(({ fields }) => `${wordsOf(fields)}` === `${wordsOf(its.fields)}`) : []
    setKeptBy(same.some(({ staffId, deviceName }) => staffId === me?.id && deviceName === me.device) ? 'me' : same.length ? 'somebody' : undefined)
    lost.current = undefined
    return now.data
  }
  const again = () => { onChanged(); void client.invalidateQueries({ queryKey: getListPendingQueryKey() }); return refetch() }
  async function send(draft: Draft<Name>, seen: Paper) {
    setKeptBy(undefined)
    lost.current = { n: seen.fills.length, fields: fieldsOf(Object.fromEntries(Object.entries(draft).map(([name, typed]) => [name, asKept(name as Name, typed)])) as Draft<Name>, seen) }
    const answer = await fillBillPrescription(billId, { fillsSeen: seen.fills.length, fields: fieldsOf(draft, seen) }, { signal: inTime() })
    const { isUnsure, problem } = resultOf(answer)
    if (!isUnsure) lost.current = undefined
    if (problem.code === 'forbidden') onBarred()
    // What the form calls it when the server has something else by now.
    return problem.code === 'prescription_filled' || problem.code === 'prescription_has_it' ? { status: answer.status, data: { ...problem, code: 'changed' } } : answer
  }
  if (isBarred) return null
  const shown = error ? undefined : data
  const sold = shown && wordsOf(shown.sold)
  const isWhole = shown && (Object.keys(names) as Name[]).every((name) => cameWith(shown, name))
  return (
    <>
      <Status {...(shown ? { state: shown.state, missing: shown.missing.length } : glance)} />
      {!data && !error && <p role="status">กำลังโหลด…</p>}
      {error && <Notice kind="unknown" title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => void refetch()}>ลองใหม่</Button>}>เปิดใบสั่งยาไม่ได้</Notice>}
      {shown && sold && <>
        {shown.isVoid && <Notice kind="warn" quiet title="บิลนี้ยกเลิกทั้งใบแล้ว" />}
        <Differs paper={shown} />
        <p>{shown.lines.length ? `ครอบ ${shown.lines.map((n) => goodsOf(lines)(n).name).join(' · ')}` : `${UNKNOWN}ว่าครอบรายการใด`}</p>
        <List rows={wordsOf(shown.fields).map(([name, value], i) => [name, value !== UNKNOWN && sold[i]?.[1] === UNKNOWN ? `${value} · เติมหลังขาย` : value])} />
        {shown.fills.length > 0 && <><h4 className="font-semibold">การเติมหลังขาย</h4><ul className="flex list-disc flex-col gap-2 pl-5">{shown.fills.map(({ staffId, staffName, deviceName, at, fields }, i) => {
          const before = wordsOf(shown.fills[i - 1]?.fields ?? nothing)
          return <li key={i}>{sellerOf({ sellerId: staffId, sellerName: staffName }, false)} เติมเมื่อ {formatDateTime(at)} ที่เครื่อง {called(deviceName) || UNKNOWN}{wordsOf(fields).map(([name, value], j) => value !== before[j]?.[1] && <p key={name} className="text-sm">{name}: {value} (เดิม {before[j]?.[1]})</p>)}</li>
        })}</ul></>}
        {!isWhole && (mayFill ? <div><Button variant="outline" busy={isFetching} onClick={() => { onTold(''); setKeptBy(undefined); lost.current = undefined; setEditing(shown) }}>{shown.missing.length ? 'เติมช่องที่ขาด' : 'แก้ที่เติมไว้'}</Button></div> : <p>คุณดูได้แต่เติมไม่ได้ · ให้เภสัชกรที่มีสิทธิ์พิมพ์และแก้ ขย. เติม</p>)}
      </>}
      {editing && mayFill && (
        <EditForm title={`เติมใบสั่งยา ${no}`} confirm="บันทึก" names={names} seen={editing} valuesOf={valuesOf} asKept={asKept} check={(draft) => problemsOf(draft, data ?? editing)} doubt={doubt} send={send}
          look={look}
          onDone={() => { setEditing(undefined); onTold('บันทึกที่เติมแล้ว'); void again() }} onCancel={(isOld) => { setEditing(undefined); if (isOld) void again() }}>
          {(draft, put, errorOf) => <Blanks paper={data ?? editing} keptBy={keptBy} draft={draft} put={put} errorOf={errorOf} />}
        </EditForm>
      )}
    </>
  )
}

/** Whose fill is the same as what got no answer, when somebody changed it since. somebody: nobody knows whether it was this one. */
type KeptBy = 'me' | 'somebody' | undefined
function Blanks({ paper, keptBy, draft, put, errorOf }: { paper: Paper; keptBy: KeptBy; draft: Draft<Name>; put: (part: Partial<Draft<Name>>) => void; errorOf: (name: Name) => string | undefined }) {
  const isTyped = Object.entries(valuesOf(paper)).some(([name, value]) => draft[name as Name] !== value)
  // The page itself is closed or loaded again.
  useEffect(() => {
    if (!isTyped) return
    const ask = (event: Event) => event.preventDefault()
    addEventListener('beforeunload', ask)
    return () => removeEventListener('beforeunload', ask)
  }, [isTyped])
  const came = wordsOf(paper.sold).filter(([, value]) => value !== UNKNOWN)
  const field = (name: Name, more: { hint?: string; inputMode?: 'numeric' } = {}) => !cameWith(paper, name) && <TextField {...more} label={names[name]} autoComplete="off" spellCheck={false} value={draft[name]} error={errorOf(name)} onChange={(to) => put({ [name]: to })} />
  return (
    <>
      <p className="text-sm text-muted-foreground">กรอกตามใบสั่งตัวจริง ไม่รู้เว้นว่างไว้ · โปรแกรมเก็บชื่อคุณ เวลา และค่าเดิมไว้ทุกครั้ง</p>
      {keptBy && <Notice kind="warn" title={keptBy === 'me' ? 'ที่คุณส่งครั้งก่อนบันทึกแล้ว แต่มีคนแก้ต่อจากนั้น' : 'มีการเติมตรงกับที่คุณส่งครั้งก่อน แล้วมีคนแก้ต่อจากนั้น'}>{keptBy === 'somebody' && 'ไม่ทราบว่าเป็นของคุณหรือไม่ ดูชื่อและเวลาได้ที่การเติมหลังขาย'}</Notice>}
      <Differs paper={paper} />
      {came.length > 0 && <><p className="text-sm">ช่องเหล่านี้มากับบิล แก้ไม่ได้ เพราะเป็นหลักฐานของตอนขาย</p><List rows={came} /></>}
      <div className="grid items-start gap-x-6 gap-y-4 sm:grid-cols-2">
        {field('prescriberName')}
        {!cameWith(paper, 'prescriberProfession') && <SelectField label={names.prescriberProfession} hint="วิชาชีพอื่นโปรแกรมยังไม่เก็บ" options={[['', UNKNOWN], ...professions.map(([, word]): [string, string] => [word, word])]} value={draft.prescriberProfession} error={errorOf('prescriberProfession')} onChange={(to) => put({ prescriberProfession: to })} />}
        {field('prescriptionNo')}
        {!cameWith(paper, 'hasNoNumber') && <CheckboxField label={names.hasNoNumber} hint="เลือกเมื่อดูใบสั่งตัวจริงแล้ว" checked={!!draft.hasNoNumber} error={errorOf('hasNoNumber')} onChange={(is) => put({ hasNoNumber: is ? 'ใช่' : '' })} />}
        {field('patientName')}
        {!cameWith(paper, 'patientYears') && <div className="grid grid-cols-2 gap-3">{field('patientYears', { inputMode: 'numeric' })}{field('patientMonths', { inputMode: 'numeric' })}</div>}
        {field('patientAddress')}
        {field('prescriberPlace')}
      </div>
    </>
  )
}
