import { X } from 'lucide-react'
import { Fragment, useState } from 'react'
import type { LabelPhrase, LabelWarning } from '@/api/api.gen.schemas'
import { plainText, withDigits } from './answers'
import { IconButton } from './button'
import { CheckboxField, TextField } from './form-fields'
import { Notice } from './notice'

// Ready words for a label that somebody ticks: where a label of the shop is written, and where one is printed (test/scenarios/LBL-03.md from S93 on, and LBL-05.md). It ticks none, and fills in no number.

/** What can be ticked. id: a warning that the shop keeps, which is words of the shop on the label. Not there: a phrase of the central data. */
export type Phrase = LabelPhrase & { id?: number }
export type Ticked = { phrase: Phrase; numbers: Record<string, string> }
/** Somebody may keep the same words again after they were taken off the list: another number, and still one warning. */
export const isOne = (a: Phrase, b: Phrase) => a.code === b.code || (a.id !== undefined && b.id !== undefined && a.text === b.text)
export const ofShop = ({ id, text }: LabelWarning): Phrase => ({ code: `SHOP-${id}`, id, part: 'warning', text, marks: [] })

/** As the server takes it (number in internal/modules/drugref/labels.go). */
const isNumber = (typed: string) => /^[0-9¼-¾⅐-⅞]+([./–-][0-9¼-¾⅐-⅞]+)*$/.test(typed)
export const numberOf = (typed = '') => withDigits(typed.trim())
const shown = ({ text }: Phrase) => text.replace(/\{[a-z_]+\}/g, '…')
export const isFilled = ({ phrase, numbers }: Ticked) => phrase.marks.every((mark) => isNumber(numberOf(numbers[mark])))
export const textOf = ({ phrase, numbers }: Ticked) => phrase.marks.reduce((all, mark) => all.replaceAll(`{${mark}}`, numberOf(numbers[mark])), phrase.text)

/** picked: in the order in which somebody ticked them. isHere: it is in the field already. isTried: somebody pressed on without a number. onEnd: takes one of the shop off the list for good. */
type PhrasesProps = { listed: Phrase[]; /** In place of the search, while the list is not here. */ wait?: string | undefined; picked: Ticked[]; onPick: (change: (old: Ticked[]) => Ticked[]) => void; isHere: (phrase: Phrase) => boolean; isTried: boolean; isBusy?: boolean; onEnd?: ((phrase: Phrase) => void) | undefined }
export function Phrases({ listed, wait, picked, onPick, isHere, isTried, isBusy = false, onEnd }: PhrasesProps) {
  const [q, setQ] = useState('')
  const words = plainText(q).split(' ')
  // What is ticked goes in, also when somebody took it off the list meanwhile.
  const offered = [...picked.map(({ phrase }) => phrase).filter((phrase) => !listed.some((each) => isOne(each, phrase))), ...listed]
  const pickOf = (its: Phrase) => picked.find(({ phrase }) => isOne(phrase, its))
  const found = offered.filter((each) => pickOf(each) || words.every((word) => shown(each).includes(word)))
  const groups = [true, false].map((isOfShop) => found.filter(({ id }) => (id !== undefined) === isOfShop))
  return <>
    {wait !== '' && <TextField label="ค้นข้อความสำเร็จรูป" type="search" autoComplete="off" maxLength={100} value={q} onChange={setQ} />}
    <p role="status" className="text-sm text-muted-foreground empty:absolute">{wait ?? (found.length === 0 && 'ไม่พบข้อความนี้ พิมพ์เองได้')}</p>
    {groups[1]!.length > 0 && <Notice quiet kind="unknown" title="ข้อความสำเร็จรูปยังไม่ตรวจ">ข้อความกลาง ยังไม่มีเภสัชกรตรวจ อ่านเทียบกับยานี้ก่อนใช้</Notice>}
    {offered.length > 0 && <div className="flex max-h-[max(10rem,30dvh)] shrink-0 scroll-pt-10 flex-col gap-2 overflow-y-auto px-1 pb-1">{groups.map((some, isCentral) => some.length > 0 && <Fragment key={isCentral}>
      <p className="sticky top-0 z-10 bg-popover py-1 text-sm font-semibold">{isCentral ? 'ข้อความกลาง ยังไม่ตรวจ' : 'คำเตือนของร้าน เภสัชกรใส่เอง'}</p>
      <ul aria-label={isCentral ? 'ข้อความสำเร็จรูป' : 'คำเตือนของร้าน'} className="flex flex-col gap-1">{some.map((each) => {
        const its = pickOf(each)
        const isThere = isHere(each)
        return (
          <li key={each.code} className={each.id === undefined ? 'flex flex-col gap-2' : 'flex items-start justify-between gap-2'}>
            <CheckboxField label={shown(each)} checked={!!its} disabled={isThere} {...(isThere && { hint: 'อยู่ในช่องนี้แล้ว' })} onChange={(is) => onPick((old) => (is ? [...old, { phrase: each, numbers: {} }] : old.filter((one) => one !== its)))} />
            {its && each.marks.map((mark, at) => {
              const typed = its.numbers[mark] ?? ''
              return <TextField key={mark} label={each.marks.length > 1 ? `ตัวเลขที่ ${at + 1}` : 'ตัวเลข'} aria-label={`ตัวเลข${each.marks.length > 1 ? `ที่ ${at + 1} ` : ''}ของ ${shown(each)}`} autoFocus={at === 0} autoComplete="off" value={typed}
                error={isTried && !isNumber(numberOf(typed)) ? 'ใส่ตัวเลข เศษส่วนอย่าง ½ หรือช่วงอย่าง 4-6 ก็ได้' : undefined} onChange={(number) => onPick((old) => old.map((one) => (one.phrase.code === each.code ? { ...one, numbers: { ...one.numbers, [mark]: number } } : one)))} />
            })}
            {each.id !== undefined && onEnd && <IconButton label={`เลิกใช้คำเตือน ${each.text}`} busy={isBusy} onClick={() => onEnd(each)}><X className="size-4" /></IconButton>}
          </li>
        )
      })}</ul>
    </Fragment>)}</div>}
  </>
}
