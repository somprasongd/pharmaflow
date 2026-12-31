import { useState } from 'react'
import type { LabelPhrase, LabelPhrasePart, OwnLine } from '@/api/api.gen.schemas'
import { fieldWords, type LabelLineField } from '@/local/label-words'
import { plainText, withDigits } from '@/ui/answers'
import { Button } from '@/ui/button'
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

/** list: undefined while it is not there. here: what the field has already. */
type PhrasePickerProps = { field: LabelLineField; list: { data: { phrases: LabelPhrase[] } | undefined; error: Error | null; isFetching: boolean; refetch: () => unknown }; here: OwnLine[]; onAdd: (lines: OwnLine[]) => void; onCancel: () => void }

/** Phrases of the central data for one field, in the order in which somebody ticks them (test/scenarios/LBL-03.md, from S93 on). It ticks none, and fills in no number. */
export function PhrasePicker({ field, list, here, onAdd, onCancel }: PhrasePickerProps) {
  const [q, setQ] = useState('')
  const [own, setOwn] = useState('')
  const [picked, setPicked] = useState<{ phrase: LabelPhrase; numbers: Record<string, string> }[]>([])
  const [isTried, setTried] = useState(false)
  const words = plainText(q).split(' ')
  const offered = (list.data?.phrases ?? []).filter(({ part }) => partsOf[field].includes(part))
  const pickOf = ({ code }: LabelPhrase) => picked.find(({ phrase }) => phrase.code === code)
  const found = offered.filter((each) => pickOf(each) || words.every((word) => shown(each).includes(word)))
  const isEmpty = !picked.length && !plainText(own)

  async function add() {
    setTried(true)
    if (isEmpty || tooLong(own) || picked.some(({ phrase: { marks }, numbers }) => !marks.every((mark) => isNumber(numberOf(numbers[mark]))))) return
    onAdd([...picked.map(({ phrase: { code, text, marks }, numbers }): OwnLine => ({
      field, phrase: code, numbers: marks.map((mark) => ({ mark, value: numberOf(numbers[mark]) })).toSorted((a, b) => (a.mark < b.mark ? -1 : 1)),
      text: marks.reduce((all, mark) => all.replaceAll(`{${mark}}`, numberOf(numbers[mark])), text),
    })), ...(plainText(own) ? [{ field, text: plainText(own), phrase: null, numbers: [] }] : [])])
  }
  return (
    <ConfirmDialog title={`เลือกข้อความ: ${fieldWords[field]}`} confirm="ใส่ในช่อง" cancel="ไม่ใส่" onCancel={onCancel} onConfirm={add}>
      {list.error && <Notice kind="warn" title={list.error.message} actions={<Button variant="outline" size="sm" busy={list.isFetching} onClick={() => void list.refetch()}>ลองใหม่</Button>}>โหลดข้อความสำเร็จรูปไม่ได้ ยังพิมพ์เองได้</Notice>}
      {!list.error && <TextField label="ค้นข้อความสำเร็จรูป" type="search" autoComplete="off" maxLength={100} value={q} onChange={setQ} />}
      <p role="status" className="text-sm text-muted-foreground empty:absolute">{list.error ? '' : !list.data ? 'กำลังโหลดข้อความ…' : found.length === 0 && 'ไม่พบข้อความนี้ พิมพ์เองได้ด้านล่าง'}</p>
      {offered.length > 0 && <Notice quiet kind="unknown" title="ข้อความสำเร็จรูปยังไม่ตรวจ">ยังไม่มีเภสัชกรตรวจ อ่านเทียบกับยานี้ก่อนใช้</Notice>}
      {found.length > 0 && <ul aria-label="ข้อความสำเร็จรูป" className="flex max-h-[40dvh] flex-col gap-1 overflow-y-auto p-1">
        {found.map((each) => {
          const its = pickOf(each)
          const isHere = here.some(({ phrase }) => phrase === each.code)
          return (
            <li key={each.code} className="flex flex-col gap-2">
              <CheckboxField label={shown(each)} checked={!!its} disabled={isHere} {...(isHere && { hint: 'อยู่ในช่องนี้แล้ว' })} onChange={(is) => setPicked((old) => (is ? [...old, { phrase: each, numbers: {} }] : old.filter((one) => one !== its)))} />
              {its && each.marks.map((mark, at) => {
                const typed = its.numbers[mark] ?? ''
                return <TextField key={mark} label={each.marks.length > 1 ? `ตัวเลขที่ ${at + 1}` : 'ตัวเลข'} aria-label={`ตัวเลข${each.marks.length > 1 ? `ที่ ${at + 1} ` : ''}ของ ${shown(each)}`} autoFocus={at === 0} autoComplete="off" value={typed}
                  error={isTried && !isNumber(numberOf(typed)) ? 'ใส่ตัวเลข เศษส่วนอย่าง ½ หรือช่วงอย่าง 4-6 ก็ได้' : undefined} onChange={(number) => setPicked((old) => old.map((one) => (one.phrase.code === each.code ? { ...one, numbers: { ...one.numbers, [mark]: number } } : one)))} />
              })}
            </li>
          )
        })}
      </ul>}
      <TextField label="พิมพ์เอง" hint="ใส่ต่อท้าย เป็นข้อความของร้าน" autoComplete="off" value={own} onChange={setOwn} error={tooLong(own) ?? (isTried && isEmpty ? 'ติ๊กหรือพิมพ์ข้อความก่อน' : undefined)} />
    </ConfirmDialog>
  )
}
