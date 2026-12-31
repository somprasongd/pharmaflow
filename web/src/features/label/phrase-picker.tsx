import { X } from 'lucide-react'
import { Fragment, useState } from 'react'
import type { LabelPhrase, LabelPhrasePart, LabelPhrases, LabelWarning, OwnLine } from '@/api/api.gen.schemas'
import { addLabelWarning, retireLabelWarning } from '@/api/label'
import { fieldWords, type LabelLineField } from '@/local/label-words'
import { inTime, plainText, resultOf, withDigits } from '@/ui/answers'
import { Button, IconButton } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { CheckboxField, TextField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'
import { tooLong } from './texts'

/** Nobody says of a usage whether it is how much or how often, so both fields have all of them. */
const partsOf: Record<LabelLineField, LabelPhrasePart[]> = { used_for: ['indication'], dose: ['usage'], frequency: ['usage'], meal: ['time'], warning: ['warning', 'storage'] }
/** As the server takes it (number in internal/modules/drugref/labels.go). */
const isNumber = (typed: string) => /^[0-9¼-¾⅐-⅞]+([./–-][0-9¼-¾⅐-⅞]+)*$/.test(typed)
const numberOf = (typed = '') => withDigits(typed.trim())
const shown = ({ text }: LabelPhrase) => text.replace(/\{[a-z_]+\}/g, '…')

/** What can be ticked. id: a warning that the shop keeps, which is words of the shop on the label. Not there: a phrase of the central data. */
type Offered = LabelPhrase & { id?: number }
/** Somebody may keep the same words again after they were taken off the list: another number, and still one warning. */
const isOne = (a: Offered, b: Offered) => a.code === b.code || (a.id !== undefined && b.id !== undefined && a.text === b.text)
const ofShop = ({ id, text }: LabelWarning): Offered => ({ code: `SHOP-${id}`, id, part: 'warning', text, marks: [] })

/** list: undefined while it is not there. here: what the field has already. */
type PhrasePickerProps = { field: LabelLineField; /** May keep a warning for the shop, and take it off the list. */ isPharmacist: boolean; list: { data: LabelPhrases | undefined; error: Error | null; isFetching: boolean; refetch: () => unknown }; here: OwnLine[]; onAdd: (lines: OwnLine[]) => void; onCancel: () => void }

/** Phrases of the central data for one field, in the order in which somebody ticks them (test/scenarios/LBL-03.md, from S93 on). It ticks none, and fills in no number. */
export function PhrasePicker({ field, isPharmacist, list, here, onAdd, onCancel }: PhrasePickerProps) {
  const [q, setQ] = useState('')
  const [own, setOwn] = useState('')
  const [picked, setPicked] = useState<{ phrase: Offered; numbers: Record<string, string> }[]>([])
  const [isTried, setTried] = useState(false)
  /** What came of keeping a warning or taking it off. isWrong: it stands at the field. */
  const [came, setCame] = useState<{ words: string; isWrong?: boolean }>()
  const [ending, setEnding] = useState<Offered>()
  const [isBusy, setBusy] = useState(false)
  const words = plainText(q).split(' ')
  const listed: Offered[] = [...(list.data?.warnings ?? []).map(ofShop), ...(list.data?.phrases ?? [])].filter(({ part }) => partsOf[field].includes(part))
  // What is ticked goes in, also when somebody took it off the list meanwhile.
  const offered = [...picked.map(({ phrase }) => phrase).filter((phrase) => !listed.some((each) => isOne(each, phrase))), ...listed]
  const pickOf = (its: Offered) => picked.find(({ phrase }) => isOne(phrase, its))
  const found = offered.filter((each) => pickOf(each) || words.every((word) => shown(each).includes(word)))
  const groups = [true, false].map((isOfShop) => found.filter(({ id }) => (id !== undefined) === isOfShop))
  const isEmpty = !picked.length && !plainText(own)
  const isTwice = [...here, ...picked.map(({ phrase }) => phrase)].some(({ text }) => text === plainText(own))

  async function add() {
    setTried(true)
    if (isEmpty || isTwice || tooLong(own) || picked.some(({ phrase: { marks }, numbers }) => !marks.every((mark) => isNumber(numberOf(numbers[mark]))))) return
    onAdd([...picked.map(({ phrase: { id, code, text, marks }, numbers }): OwnLine => ({
      field, phrase: id === undefined ? code : null, numbers: marks.map((mark) => ({ mark, value: numberOf(numbers[mark]) })).toSorted((a, b) => (a.mark < b.mark ? -1 : 1)),
      text: marks.reduce((all, mark) => all.replaceAll(`{${mark}}`, numberOf(numbers[mark])), text),
    })), ...(plainText(own) ? [{ field, text: plainText(own), phrase: null, numbers: [] }] : [])])
  }
  /** Sends once. The same once more changes nothing, so nobody has to look first after no answer. */
  async function send<Answer extends { status: number; data: unknown }>(request: Promise<Answer>, what: string, done: (data: Extract<Answer, { status: 200 | 204 }>['data']) => string) {
    setCame(undefined)
    setBusy(true)
    const answer = await request.catch(() => undefined)
    setBusy(false)
    const { isDone, isUnsure, problem } = resultOf(answer)
    const wrong = problem.fields?.[0]?.message
    setCame(isDone && answer ? { words: done(answer.data) } : wrong ? { words: wrong, isWrong: true } : { words: isUnsure ? `ไม่ทราบว่า${what}แล้วหรือยัง กดอีกครั้งได้` : `ยังไม่ได้${what} ${problem.message}` })
    if (isDone) void list.refetch()
  }
  const keep = () => send(addLabelWarning({ text: own }, { signal: inTime() }), 'เก็บคำเตือน', ({ id, text, isNew }) => {
    const phrase = ofShop({ id, text })
    const isHere = here.some((line) => !line.phrase && line.text === text)
    setPicked((old) => (isHere || old.some((one) => isOne(one.phrase, phrase)) ? old : [...old, { phrase, numbers: {} }]))
    setOwn((now) => (now === own ? '' : now)) // somebody may type on meanwhile
    return isNew ? 'เก็บเป็นคำเตือนของร้านแล้ว ใช้ได้ทุกสาขา' : 'ร้านมีคำเตือนนี้อยู่แล้ว ไม่ได้เพิ่มซ้ำ'
  })
  const retire = (its: Offered) => send(retireLabelWarning(its.id!, {}, { signal: inTime() }), 'เลิกใช้คำเตือน', () => {
    setPicked((old) => old.filter(({ phrase }) => !isOne(phrase, its)))
    return `เลิกใช้คำเตือน “${its.text}” แล้ว`
  }).then(() => setEnding(undefined))
  // In place of the other one, not in it: what it sends would put the phrases in the field. What is ticked and typed stays.
  if (ending) return <ConfirmDialog key="end" title="เลิกใช้คำเตือนของร้าน" description={`“${ending.text}” จะหายจากรายการของทุกสาขา · ฉลากที่เขียนหรือพิมพ์ไปแล้วไม่เปลี่ยน`} confirm="เลิกใช้ทุกสาขา" onCancel={() => setEnding(undefined)} onConfirm={() => retire(ending)} />
  return (
    <ConfirmDialog title={`เลือกข้อความ: ${fieldWords[field]}`} confirm="ใส่ในช่อง" cancel="ไม่ใส่" onCancel={onCancel} onConfirm={add}>
      {list.error && <Notice kind="warn" title={list.error.message} actions={<Button variant="outline" size="sm" busy={list.isFetching} onClick={() => void list.refetch()}>ลองใหม่</Button>}>โหลดข้อความสำเร็จรูปไม่ได้ ยังพิมพ์เองได้</Notice>}
      {!list.error && <TextField label="ค้นข้อความสำเร็จรูป" type="search" autoComplete="off" maxLength={100} value={q} onChange={setQ} />}
      <p role="status" className="text-sm text-muted-foreground empty:absolute">{list.error ? '' : !list.data ? 'กำลังโหลดข้อความ…' : found.length === 0 && 'ไม่พบข้อความนี้ พิมพ์เองได้ด้านล่าง'}</p>
      {groups[1]!.length > 0 && <Notice quiet kind="unknown" title="ข้อความสำเร็จรูปยังไม่ตรวจ">ข้อความกลาง ยังไม่มีเภสัชกรตรวจ อ่านเทียบกับยานี้ก่อนใช้</Notice>}
      {offered.length > 0 && <div className="flex max-h-[40dvh] flex-col gap-2 overflow-y-auto p-1">{groups.map((some, isCentral) => some.length > 0 && <Fragment key={isCentral}>
        <p className="text-sm font-semibold">{isCentral ? 'ข้อความกลาง ยังไม่ตรวจ' : 'คำเตือนของร้าน เภสัชกรใส่เอง'}</p>
        <ul aria-label={isCentral ? 'ข้อความสำเร็จรูป' : 'คำเตือนของร้าน'} className="flex flex-col gap-1">{some.map((each) => {
          const its = pickOf(each)
          const isHere = here.some(({ phrase, text }) => (each.id === undefined ? phrase === each.code : !phrase && text === each.text))
          return (
            <li key={each.code} className={each.id === undefined ? 'flex flex-col gap-2' : 'flex items-start justify-between gap-2'}>
              <CheckboxField label={shown(each)} checked={!!its} disabled={isHere} {...(isHere && { hint: 'อยู่ในช่องนี้แล้ว' })} onChange={(is) => setPicked((old) => (is ? [...old, { phrase: each, numbers: {} }] : old.filter((one) => one !== its)))} />
              {its && each.marks.map((mark, at) => {
                const typed = its.numbers[mark] ?? ''
                return <TextField key={mark} label={each.marks.length > 1 ? `ตัวเลขที่ ${at + 1}` : 'ตัวเลข'} aria-label={`ตัวเลข${each.marks.length > 1 ? `ที่ ${at + 1} ` : ''}ของ ${shown(each)}`} autoFocus={at === 0} autoComplete="off" value={typed}
                  error={isTried && !isNumber(numberOf(typed)) ? 'ใส่ตัวเลข เศษส่วนอย่าง ½ หรือช่วงอย่าง 4-6 ก็ได้' : undefined} onChange={(number) => setPicked((old) => old.map((one) => (one.phrase.code === each.code ? { ...one, numbers: { ...one.numbers, [mark]: number } } : one)))} />
              })}
              {isPharmacist && each.id !== undefined && <IconButton label={`เลิกใช้คำเตือน ${each.text}`} busy={isBusy} onClick={() => setEnding(each)}><X className="size-4" /></IconButton>}
            </li>
          )
        })}</ul>
      </Fragment>)}</div>}
      <TextField label="พิมพ์เอง" hint="ใส่ต่อท้าย เป็นข้อความของร้าน" autoComplete="off" value={own} onChange={(typed) => { setOwn(typed); setCame(undefined) }} error={tooLong(own) ?? (came?.isWrong ? came.words : undefined) ?? (!isTried ? undefined : isEmpty ? 'ติ๊กหรือพิมพ์ข้อความก่อน' : isTwice ? 'มีข้อความนี้แล้ว ไม่ต้องพิมพ์ซ้ำ' : undefined)} />
      {field === 'warning' && isPharmacist && <Button variant="outline" size="sm" className="self-start" busy={isBusy} onClick={() => { if (!plainText(own)) setCame({ words: 'พิมพ์คำเตือนก่อน', isWrong: true }); else if (!tooLong(own)) void keep() }}>เก็บเป็นคำเตือนของร้านไว้ใช้ครั้งต่อไป</Button>}
      <p role="status" className="text-sm empty:absolute">{!came?.isWrong && came?.words}</p>
    </ConfirmDialog>
  )
}
