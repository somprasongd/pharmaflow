import { useState } from 'react'
import type { ChoiceStopped, DrugLabel, FieldProblem, LabelAudience, LabelChoice, MadeChoice, ProductLabels } from '@/api/api.gen.schemas'
import { fieldWords, isOfShop, whoFor } from '@/local/label-words'
import { Button } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { formatDateTime } from '@/ui/dates'
import { RadioField, SelectField, TextField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'
import { UNKNOWN } from '@/ui/unknown'
import { Texts } from './texts'

const people: Record<LabelAudience, string> = { any: 'ทุกคน', adult: 'ผู้ใหญ่', child: 'เด็ก' }
const stoppedWords: Record<ChoiceStopped, string> = {
  drug_changed: 'ข้อมูลยาของสินค้านี้เปลี่ยนไปแล้ว',
  label_changed: 'ฉลากออกฉบับใหม่ ที่ใช้กับกลุ่มคน อายุ หรือยาต่างจากเดิม',
  phrase_withdrawn: 'ข้อความกลางในฉลากนี้ถูกถอน',
  label_gone: 'ฉลากนี้ถูกเลิกใช้ หรือไม่อยู่ในรายการที่เลือกให้สินค้านี้ได้แล้ว',
}
const everywhere = 'มีผลกับทุกสาขาของนิติบุคคลนี้ ไม่ใช่เฉพาะสาขานี้'

/** Whom something was chosen for, and for which symptom. */
export const chosenFor = ({ audience, symptom }: Pick<MadeChoice, 'audience' | 'symptom'>) => `${people[audience]}${symptom ? ` อาการ ${symptom}` : ''}`

/** The name now, or the one that the shop gave it before it was not used any more. */
const nameOf = ({ own }: ProductLabels, { code, name }: MadeChoice) =>
  name ?? own.find(({ id }) => code === `OWN-${id}`)?.revisions.find(({ isAccepted }) => isAccepted)?.text.name ?? `เลข ${code} ซึ่งไม่ใช้แล้ว`

const by = ({ chosenBy, chosenAt }: MadeChoice) => `คนเลือก: ${chosenBy ?? UNKNOWN} · ${formatDateTime(chosenAt)}`

/** label: the one that was pressed. again: what is not used any more, and is chosen anew. With isStop nothing is chosen instead of it. */
export type Asking = { seen: ProductLabels; label?: DrugLabel; again?: MadeChoice; isStop?: boolean }
type OnAsk = (what: Omit<Asking, 'seen'>) => void

/** What was chosen, for whom, by whom and when, and why it is not used any more. onAsk is not there for who may only look. */
export function Choices({ all, isBusy, onAsk }: { all: ProductLabels; isBusy: boolean; onAsk?: OnAsk }) {
  const { choices, labels, toChoose, own, drugKey } = all
  const hasAny = labels.length + toChoose.length > 0
  const stop = (again: MadeChoice) => onAsk && <Button size="sm" variant="outline" busy={isBusy} aria-label={`เลิกเลือกฉลากให้${chosenFor(again)}`} onClick={() => onAsk({ again, isStop: true })}>เลิกเลือก</Button>
  const old = own.flatMap(({ id, revisions }) => revisions.filter(({ isAccepted }) => isAccepted).slice(0, 1).map((last) => ({ id, last })))
    .filter(({ id, last }) => (last.isWithdrawn || last.drugKey !== drugKey) && !choices.some(({ code }) => code === `OWN-${id}`))
  return <>
    {old.map(({ id, last }) => <Notice key={id} quiet kind="warn" title={`ฉลากของร้าน ${last.text.name} หยุดใช้แล้ว`}>{stoppedWords[last.drugKey === drugKey ? 'phrase_withdrawn' : 'drug_changed']} · สินค้านี้ยังอยู่ในงานค้างจนกว่าเภสัชกรจะรับฉบับใหม่ หรือเลิกใช้ฉลากนี้</Notice>)}
    {choices.length === 0 ? hasAny && <p>ยังไม่ได้เลือกฉลากตั้งต้นให้สินค้านี้</p> : <ul aria-label="ฉลากตั้งต้น" className="flex flex-col gap-3 wrap-anywhere">
      {choices.map((each) => each.stopped ? (
        <li key={chosenFor(each)}>
          <Notice quiet kind="warn" title={`ฉลากตั้งต้นให้${chosenFor(each)} หยุดใช้แล้ว ต้องเลือกใหม่`} actions={onAsk && <>
            {hasAny && <Button size="sm" busy={isBusy} aria-label={`เลือกฉลากใหม่ให้${chosenFor(each)}`} onClick={() => onAsk({ again: each })}>เลือกใหม่</Button>}{stop(each)}
          </>}>
            <p>{stoppedWords[each.stopped]}{!hasAny && ' · ตอนนี้ไม่มีฉลากให้เลือก'}</p>
            <p>เดิมคือ {nameOf(all, each)} · {by(each)}</p>
          </Notice>
        </li>
      ) : (
        <li key={chosenFor(each)} className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0"><p>ฉลากตั้งต้นให้{chosenFor(each)}: <b className="font-semibold">{nameOf(all, each)}</b></p><p className="text-sm text-muted-foreground">{by(each)}</p></div>
          {stop(each)}
        </li>
      ))}
    </ul>}
  </>
}

type AskingProps = { asking: Asking; focusAfter: () => HTMLElement | null; /** What is wrong in the fields. Undefined: this dialog is done. */ onSend: (body: LabelChoice) => Promise<FieldProblem[] | undefined>; onCancel: () => void }

/** Asks before anything is chosen, or not used any more. What is sent is what stands in it. */
export function AskChoice({ asking: { seen, label: pressed, again, isStop }, focusAfter, onSend, onCancel }: AskingProps) {
  const [code, setCode] = useState(pressed?.code ?? '')
  const [audience, setAudience] = useState<string | null>(again?.audience ?? null)
  const [typed, setTyped] = useState(again?.symptom ?? '')
  const [wrong, setWrong] = useState<FieldProblem[]>([])
  if (again && isStop) return (
    <ConfirmDialog title={`เลิกเลือกฉลากให้${chosenFor(again)}`} description={`เลิกใช้ ${nameOf(seen, again)} เป็นฉลากตั้งต้น ${everywhere} · เลือกใหม่ได้ทีหลัง`} confirm="เลิกเลือกทุกสาขา" focusAfter={focusAfter} onCancel={onCancel}
      onConfirm={async () => { await onSend({ drugKey: seen.drugKey, code: null, release: null, audience: again.audience, symptom: again.symptom, version: again.version }) }} />
  )

  const all = [...seen.labels, ...seen.toChoose]
  const label = all.find((each) => each.code === code)
  // A label that says itself whom it is for is only for them.
  const may = (['any', 'adult', 'child'] as const).filter((each) => !label || label.audience === 'any' || each === label.audience)
  const whom = may.length === 1 ? may[0] : may.find((each) => each === audience)
  const text = typed.normalize('NFC').replace(/\s+/g, ' ').trim()
  const symptom = /^[-–— ]*$/.test(text) ? null : text
  const was = seen.choices.find((each) => each.audience === whom && each.symptom === symptom)
  const errorOf = (name: string) => wrong.find(({ field }) => field === name)?.message

  async function send() {
    if (!label || !whom) return setWrong([...(label ? [] : [{ field: 'code', message: 'เลือกฉลากก่อน' }]), ...(whom ? [] : [{ field: 'audience', message: 'เลือกว่าสำหรับใครก่อน' }])])
    setWrong(await onSend({ drugKey: seen.drugKey, code, release: label.release, audience: whom, symptom, version: was?.version ?? 0 }) ?? [])
  }
  return (
    <ConfirmDialog title="เลือกฉลากตั้งต้น" description={everywhere} confirm="เลือกให้ทุกสาขา" cancel="ไม่เลือก" focusAfter={focusAfter} onCancel={onCancel} onConfirm={send} startAtTop>
      {pressed ? <p className="font-semibold wrap-anywhere">{pressed.name}</p> : <SelectField label="ฉลาก" value={code} error={errorOf('code')} onChange={setCode} options={[['', 'ยังไม่ได้เลือก'], ...all.map((each): [string, string] => [each.code, `${isOfShop(each) ? 'ของร้าน · ' : ''}${each.name}`])]} />}
      {label && <div className="flex flex-col gap-2 wrap-anywhere">
        <p className="text-sm text-muted-foreground">{whoFor(label)}</p>
        <Texts title="บรรทัดที่พิมพ์" rows={label.lines.map(({ field, text: line }) => [fieldWords[field], line])} />
        {!label.isChecked && <Notice kind="unknown" title="ยังไม่ตรวจ">ยังไม่มีเภสัชกรของร้านตรวจข้อความนี้ การเลือกไม่ได้ทำให้เป็นตรวจแล้ว</Notice>}
        {seen.toChoose.includes(label) && <Notice kind="warn" title="ยังยืนยันความแรงไม่ได้">อ่านชื่อฉลากเทียบกับกล่องยาก่อนเลือก</Notice>}
      </div>}
      <RadioField label="สำหรับ" options={may.map((each) => [each, people[each]])} value={whom ?? null} onChange={setAudience} error={errorOf('audience')} />
      <TextField label="อาการ (ไม่ใส่ก็ได้)" autoComplete="off" maxLength={60} value={typed} onChange={setTyped} error={errorOf('symptom')}
        hint={text && !symptom ? 'มีแต่ขีด จะบันทึกเป็นฉลากประจำที่ไม่แยกอาการ' : 'ใส่เมื่อใช้ฉลากนี้เฉพาะบางอาการ'} />
      {again && whom && was !== again && <Notice kind="warn" title={`ฉลากที่เลือกไว้ให้${chosenFor(again)} จะไม่ถูกแทน`}>ถ้าไม่ใช้แล้ว ให้กด “เลิกเลือก” ที่ฉบับนั้นด้วย</Notice>}
      {was && <Notice kind="warn" title={`แทนฉบับที่เลือกไว้ให้${chosenFor(was)}`}>เดิมคือ {nameOf(seen, was)}</Notice>}
    </ConfirmDialog>
  )
}
