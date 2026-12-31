import { useState } from 'react'
import type { LabelPhrasePart, LabelPhrases, OwnLine } from '@/api/api.gen.schemas'
import { addLabelWarning, retireLabelWarning } from '@/api/label'
import { fieldWords, type LabelLineField } from '@/local/label-words'
import { inTime, plainText, resultOf, tooLong } from '@/ui/answers'
import { Button } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { TextField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'
import { isFilled, isOne, numberOf, ofShop, Phrases, textOf, type Phrase, type Ticked } from '@/ui/phrases'

/** Nobody says of a usage whether it is how much or how often, so both fields have all of them. */
const partsOf: Record<LabelLineField, LabelPhrasePart[]> = { used_for: ['indication'], dose: ['usage'], frequency: ['usage'], meal: ['time'], warning: ['warning', 'storage'] }
/** list: undefined while it is not there. here: what the field has already. */
type PhrasePickerProps = { field: LabelLineField; /** May keep a warning for the shop, and take it off the list. */ isPharmacist: boolean; list: { data: LabelPhrases | undefined; error: Error | null; isFetching: boolean; refetch: () => unknown }; here: OwnLine[]; onAdd: (lines: OwnLine[]) => void; onCancel: () => void }

/** Phrases of the central data for one field, in the order in which somebody ticks them (test/scenarios/LBL-03.md, from S93 on). It ticks none, and fills in no number. */
export function PhrasePicker({ field, isPharmacist, list, here, onAdd, onCancel }: PhrasePickerProps) {
  const [own, setOwn] = useState('')
  const [picked, setPicked] = useState<Ticked[]>([])
  const [isTried, setTried] = useState(false)
  /** What came of keeping a warning or taking it off. isWrong: it stands at the field. */
  const [came, setCame] = useState<{ words: string; isWrong?: boolean }>()
  const [ending, setEnding] = useState<Phrase>()
  const [isBusy, setBusy] = useState(false)
  const listed: Phrase[] = [...(list.data?.warnings ?? []).map(ofShop), ...(list.data?.phrases ?? [])].filter(({ part }) => partsOf[field].includes(part))
  const isEmpty = !picked.length && !plainText(own)
  const isTwice = [...here, ...picked.map(({ phrase }) => phrase)].some(({ text }) => text === plainText(own))

  async function add() {
    setTried(true)
    if (isEmpty || isTwice || tooLong(own) || !picked.every(isFilled)) return
    onAdd([...picked.map((its): OwnLine => ({
      field, phrase: its.phrase.id === undefined ? its.phrase.code : null, numbers: its.phrase.marks.map((mark) => ({ mark, value: numberOf(its.numbers[mark]) })).toSorted((x, y) => (x.mark < y.mark ? -1 : 1)), text: textOf(its),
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
  const retire = (its: Phrase) => send(retireLabelWarning(its.id!, {}, { signal: inTime() }), 'เลิกใช้คำเตือน', () => {
    setPicked((old) => old.filter(({ phrase }) => !isOne(phrase, its)))
    return `เลิกใช้คำเตือน “${its.text}” แล้ว`
  }).then(() => setEnding(undefined))
  // In place of the other one, not in it: what it sends would put the phrases in the field. What is ticked and typed stays.
  if (ending) return <ConfirmDialog key="end" title="เลิกใช้คำเตือนของร้าน" description={`“${ending.text}” จะหายจากรายการของทุกสาขา · ฉลากที่เขียนหรือพิมพ์ไปแล้วไม่เปลี่ยน`} confirm="เลิกใช้ทุกสาขา" onCancel={() => setEnding(undefined)} onConfirm={() => retire(ending)} />
  return (
    <ConfirmDialog title={`เลือกข้อความ: ${fieldWords[field]}`} confirm="ใส่ในช่อง" cancel="ไม่ใส่" onCancel={onCancel} onConfirm={add}>
      {list.error && <Notice kind="warn" title={list.error.message} actions={<Button variant="outline" size="sm" busy={list.isFetching} onClick={() => void list.refetch()}>ลองใหม่</Button>}>โหลดข้อความสำเร็จรูปไม่ได้ ยังพิมพ์เองได้</Notice>}
      <Phrases listed={listed} wait={list.error ? '' : list.data ? undefined : 'กำลังโหลดข้อความ…'} picked={picked} onPick={setPicked} isTried={isTried}
        isHere={({ id, code, text: words }) => here.some(({ phrase, text }) => (id === undefined ? phrase === code : !phrase && text === words))}
        isBusy={isBusy} onEnd={isPharmacist ? setEnding : undefined} />
      <TextField label="พิมพ์เอง" hint="ใส่ต่อท้าย เป็นข้อความของร้าน" autoComplete="off" value={own} onChange={(typed) => { setOwn(typed); setCame(undefined) }} error={tooLong(own) ?? (came?.isWrong ? came.words : undefined) ?? (!isTried ? undefined : isEmpty ? 'ติ๊กหรือพิมพ์ข้อความก่อน' : isTwice ? 'มีข้อความนี้แล้ว ไม่ต้องพิมพ์ซ้ำ' : undefined)} />
      {field === 'warning' && isPharmacist && <Button variant="outline" size="sm" className="self-start" busy={isBusy} onClick={() => { if (!plainText(own)) setCame({ words: 'พิมพ์คำเตือนก่อน', isWrong: true }); else if (!tooLong(own)) void keep() }}>เก็บเป็นคำเตือนของร้านไว้ใช้ครั้งต่อไป</Button>}
      <p role="status" className="text-sm empty:absolute">{!came?.isWrong && came?.words}</p>
    </ConfirmDialog>
  )
}
