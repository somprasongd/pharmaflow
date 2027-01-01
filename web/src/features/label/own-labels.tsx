import { useQuery } from '@tanstack/react-query'
import { useId, useState } from 'react'
import type { FieldProblem, OwnLabel, OwnLabelDecision, OwnRevision, OwnText, ProductLabels } from '@/api/api.gen.schemas'
import { getGetProductQueryKey, getProduct } from '@/api/catalog'
import { fieldWords, whoFor, type LabelLineField } from '@/local/label-words'
import { inTime, loaded, tooLong } from '@/ui/answers'
import { Button } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { formatDateTime } from '@/ui/dates'
import { TextField } from '@/ui/form-fields'
import { Notice, StatusBadge } from '@/ui/notice'
import { UNKNOWN } from '@/ui/unknown'
import { chosenFor, revisionChosen } from './choose-label'
import { differences, differencesThen, drugWords } from './copy-other'
import { Texts } from './texts'
import { Warned } from './warned'

export const lastAccepted = ({ revisions }: OwnLabel) => revisions.find(({ isAccepted }) => isAccepted)
/** The last revision, while it waits for a pharmacist. */
export const draftOf = ({ revisions: [last], endedAt }: OwnLabel) => (last?.isAccepted === null && !endedAt ? last : undefined)
/** What a person calls it: the name in use, or else the last one. */
export const nameOf = (label: OwnLabel) => (lastAccepted(label) ?? label.revisions[0])?.text.name ?? ''
export const whomOf = (text: OwnText) => whoFor({ code: 'OWN-', ...text })
/** Each field as it is printed: all of its lines in one. */
export const printed = ({ lines }: OwnText, field: LabelLineField) => lines.filter((line) => line.field === field).map(({ text }) => text).join(' ')
export const fields = Object.keys(fieldWords) as LabelLineField[]

/** What a draft says next to what a pharmacist accepted last. drugKey: of what is in the product now. */
function Compared({ productId, all, label, draft }: { productId: number; all: ProductLabels; label: OwnLabel; draft: OwnRevision }) {
  const { drugKey, forVersion } = all
  const { data } = useQuery({
    queryKey: [...getGetProductQueryKey(productId), 'copied', forVersion], queryFn: ({ signal }) => loaded(getProduct(productId, { signal: AbortSignal.any([signal, inTime()]) })),
    enabled: !!draft.copied, gcTime: 0, retry: false, networkMode: 'always', refetchOnWindowFocus: false,
  })
  const used = lastAccepted(label)
  const isOfOldDrug = !!used && used.drugKey !== drugKey
  // The draft goes on from these, and no pharmacist has accepted the words since. Who wrote it was told the same.
  const older = label.revisions.find(({ number, drugKey: then }) => number < draft.number && number > (used?.number ?? 0) && then !== draft.drugKey)
  const { copied, warned } = draft
  const here = data?.version === forVersion ? data.details : undefined
  // Who wrote it compared with the product as it was then, and that stays. What is another now is said as well.
  const then = copied ? differencesThen(warned?.here, copied.details) : []
  const since = copied ? differences(here, copied.details).filter((line) => !then.includes(line)) : []
  const isOlderTold = !!older && !isOfOldDrug
  const why = whyNot(draft, all)
  const rows = [['ชื่อฉลาก (ไม่พิมพ์)', ({ name }: OwnText) => name] as const, ['สำหรับ', whomOf] as const, ...fields.map((field) => [fieldWords[field], (text: OwnText) => printed(text, field)] as const)]
  return (
    <div className="flex flex-col gap-2">
      <h5 className="text-sm font-semibold text-muted-foreground">{used ? `ร่างฉบับที่ ${draft.number} เทียบกับฉบับที่ ${used.number} ที่รับล่าสุด` : `ร่างฉบับที่ ${draft.number} · ยังไม่มีฉบับที่รับแล้วให้เทียบ`}</h5>
      {why && <Notice quiet kind="warn" title={`${why} จึงรับไม่ได้`}>ต้องเขียนร่างใหม่จากข้อมูลตอนนี้</Notice>}
      <Warned of={warned && { ...warned, isOfOldDrug: warned.isOfOldDrug && !isOlderTold }} next="รับ" />
      {copied && <Notice quiet kind="warn" title={`ร่างนี้คัดลอกจากฉลากของ ${drugWords(copied.details)}`}>
        {[...then.map((line) => `ตอนเขียน: ${line}`), ...since.map((line) => `ตอนนี้: ${line}`), 'ตรวจตัวยา ความแรง ขนาดยา และอายุใหม่ทั้งหมดก่อนรับ'].map((line) => <p key={line}>{line}</p>)}
      </Notice>}
      {isOfOldDrug && <Notice quiet kind="warn" title={`ฉบับที่ ${used.number} รับไว้ก่อนข้อมูลยาของสินค้าเปลี่ยน`}>ข้อความเหมือนกันไม่ได้แปลว่าใช้กับยาตอนนี้ได้ ตรวจตัวยา ความแรง และขนาดยาของร่างใหม่ทั้งหมดก่อนรับ</Notice>}
      {isOlderTold && <Notice quiet kind="warn" title={`ฉบับที่ ${older.number} เขียนไว้ก่อนข้อมูลยาของสินค้าเปลี่ยน`}>ร่างนี้แก้ต่อจากฉบับนั้น และยังไม่มีเภสัชกรรับ ตรวจตัวยา ความแรง และขนาดยาของร่างใหม่ทั้งหมดก่อนรับ</Notice>}
      {rows.map(([title, of]) => {
        const [now, before] = [of(draft.text), used && of(used.text)]
        if (!now && !before) return null
        const change = before === undefined ? undefined : now === before ? 'เหมือนเดิม' : !before ? 'เพิ่ม' : !now ? 'ตัดออก' : 'เปลี่ยน'
        return (
          <div key={title}>
            <p><span className="text-muted-foreground">{title}: </span>{now || 'ไม่มีในร่าง'} {change === 'เหมือนเดิม' ? <span className="text-sm text-muted-foreground">({isOfOldDrug ? 'ข้อความเหมือนฉบับก่อนยาเปลี่ยน' : change})</span> : change && <StatusBadge kind="warn">{change}</StatusBadge>}</p>
            {before && now !== before && <p className="text-sm text-muted-foreground">เดิม: {before}</p>}
          </div>
        )
      })}
      <p>{printed(draft.text, 'dose') ? 'ร่างนี้มีบรรทัดขนาดยา เทียบกับเอกสารของยาก่อนรับ' : 'ร่างนี้ไม่มีบรรทัดขนาดยา คนจ่ายต้องใส่เอง'}</p>
    </div>
  )
}

/** Why nobody can accept a draft, whoever they are. */
const whyNot = ({ drugKey, isWithdrawn }: OwnRevision, all: ProductLabels) =>
  drugKey !== all.drugKey ? 'ร่างนี้เขียนไว้ก่อนข้อมูลยาของสินค้าเปลี่ยน' : isWithdrawn ? 'ข้อความกลางในร่างนี้ถูกถอนแล้ว' : undefined

/** What became of one revision of a label, now that drugKey is what the product is. */
export function stateOf(label: OwnLabel, revision: OwnRevision, drugKey: string): [kind: 'done' | 'warn' | 'unknown', words: string] {
  if (revision.isAccepted === null) return revision === draftOf(label) ? ['unknown', 'รอเภสัชกร'] : ['unknown', 'ไม่มีคนตัดสิน']
  if (!revision.isAccepted) return ['warn', 'ไม่รับ']
  if (label.endedAt || revision !== lastAccepted(label)) return ['unknown', 'เคยใช้']
  return revision.isWithdrawn || revision.drugKey !== drugKey ? ['warn', 'หยุดใช้'] : ['done', 'ใช้อยู่']
}

export type Deciding = { seen: ProductLabels; label: OwnLabel; decision: OwnLabelDecision['decision'] }
type OnDecide = (what: Omit<Deciding, 'seen'>) => void
type OwnLabelsProps = { productId: number; all: ProductLabels; some: OwnLabel[]; title: string; isBusy: boolean; /** Not there for who may only look. */ onDecide?: OnDecide; onWrite: OnWrite }
type OnWrite = (what: { label: OwnLabel; from: OwnText; of: OwnRevision }) => void

/** What the shop wrote, with every revision and who did what. */
export const OwnLabels = ({ some, title, ...rest }: OwnLabelsProps) => some.length > 0 && (
  <ul aria-label={title} className="flex flex-col gap-3">{some.map((label) => <Own key={label.id} label={label} {...rest} />)}</ul>
)

function Own({ productId, all, label, isBusy, onDecide, onWrite }: Omit<OwnLabelsProps, 'some' | 'title'> & { label: OwnLabel }) {
  const id = useId()
  const [name, draft, last] = [nameOf(label), draftOf(label), label.revisions[0]]
  const why = draft && whyNot(draft, all)
  const button = (decision: Deciding['decision'], words: string, isMain = false) => <Button size="sm" variant={isMain ? undefined : 'outline'} busy={isBusy} aria-label={`${words} ${name}`} onClick={() => onDecide?.({ label, decision })}>{words}</Button>
  return (
    <li aria-describedby={id} className="flex flex-col gap-3 rounded-lg border border-border p-4 wrap-anywhere">
      <h4 id={id} className="font-semibold">{label.endedAt ? 'เลิกใช้แล้ว' : draft ? 'ร่างรอเภสัชกร' : 'ประวัติฉลากของร้าน'}: {name}</h4>
      {label.endedAt && <p className="text-sm text-muted-foreground">คนเลิกใช้: {label.endedBy ?? UNKNOWN} · {formatDateTime(label.endedAt)}</p>}
      {draft && <Compared productId={productId} all={all} label={label} draft={draft} />}
      <details open={!draft}>
        <summary className="min-h-control cursor-pointer content-center rounded-md border border-border px-3">ทุกฉบับ ({label.revisions.length})</summary>
        <ul className="flex flex-col gap-3 pt-3">
          {label.revisions.map((each) => {
            const [kind, words] = stateOf(label, each, all.drugKey)
            return (
              <li key={each.number}>
                <p className="flex flex-wrap items-center gap-2">ฉบับที่ {each.number} <StatusBadge kind={kind}>{words}</StatusBadge></p>
                <p className="text-sm text-muted-foreground">เขียน: {each.writtenBy ?? UNKNOWN} · {formatDateTime(each.writtenAt)}{each.decidedAt && <> · {each.isAccepted ? 'รับ' : 'ไม่รับ'}: {each.decidedBy ?? UNKNOWN} · {formatDateTime(each.decidedAt)}</>}</p>
                {each.reason && <p>เหตุผลที่ไม่รับ: {each.reason}</p>}
                {each !== draft && <Texts title={whomOf(each.text)} rows={each.text.lines.map(({ field, text }) => [fieldWords[field], text])} />}
              </li>
            )
          })}
        </ul>
      </details>
      {!label.endedAt && <div className="flex flex-wrap gap-2">
        {onDecide && draft && !why && button('accept', 'รับร่าง', true)}
        {last && <Button size="sm" variant="outline" busy={isBusy} aria-label={`แก้ต่อจากฉบับที่ ${last.number} ${name}`} onClick={() => onWrite({ label, from: last.text, of: last })}>แก้ต่อจากฉบับที่ {last.number}</Button>}
        {onDecide && draft && button('refuse', 'ไม่รับร่าง')}{onDecide && button('end', 'เลิกใช้ฉลาก')}
      </div>}
    </li>
  )
}

/** For the words that say what came of it. */
export const decided = ({ label, decision }: Omit<Deciding, 'seen'>) => `${{ accept: 'รับร่างฉลาก', refuse: 'ไม่รับร่างฉลาก', end: 'เลิกใช้ฉลาก' }[decision]} ${nameOf(label)}`

export const tillsLater = 'เครื่องขายเปลี่ยนเมื่อดึงข้อมูลครั้งถัดไป เครื่องที่เน็ตหลุดยังขึ้นและพิมพ์ฉลากเดิมได้จนกว่าจะต่อเน็ตและดึงข้อมูล'
/** What the tills do after it. Nothing when they never had the label, or it stays as it is. */
export const afterwards = ({ label, decision }: Omit<Deciding, 'seen'>) => (decision === 'accept' || (decision === 'end' && lastAccepted(label)) ? tillsLater : undefined)

/** For whom a label is the one that the shops begin with, and what happens to that when it says something else. text: not there while it is not whole. it: what it is called. */
export function WhatChanges({ seen, label, text, it }: { seen: ProductLabels; label: OwnLabel; text: OwnText | undefined; it: string }) {
  const its = seen.choices.filter(({ code }) => code === `OWN-${label.id}`)
  const used = lastAccepted(label)
  const chosen = its.filter(({ stopped }) => !stopped).map(chosenFor).join(', ')
  // The server uses a choice again as soon as the label is for the same people and ages as then (of in internal/modules/label/choice.go), but never for another drug.
  const back = its.filter((each) => {
    const then = each.stopped && each.stopped !== 'drug_changed' && revisionChosen([label], each)
    return then && text && whomOf(then.text) === whomOf(text)
  }).map(chosenFor).join(', ')
  const isForOthers = !!text && !!used && whomOf(text) !== whomOf(used.text)
  return <>
    {chosen && <Notice kind="warn" title={`เป็นฉลากตั้งต้นให้${chosen}อยู่`}>{isForOthers ? `${it}ใช้กับคนหรืออายุต่างจากเดิม เมื่อเครื่องขายได้${it}แล้วจะไม่ขึ้นให้เอง จนกว่าจะเลือกฉลากตั้งต้นใหม่` : `รับแล้วข้อความที่เครื่องขายทุกสาขาจะเปลี่ยนเป็นของ${it}`}</Notice>}
    {back && <Notice kind="warn" title={`ฉลากตั้งต้นให้${back}ที่หยุดใช้อยู่จะกลับมาใช้เอง`}>รับแล้วทุกสาขาใช้{it}เป็นตั้งต้นโดยไม่ต้องเลือกใหม่ ถ้าไม่ต้องการ ให้เลิกเลือกก่อนรับ</Notice>}
  </>
}

type AskDecisionProps = { productId: number; asking: Deciding; focusAfter: () => HTMLElement | null; /** What is wrong in the fields. Undefined: this dialog is done. */ onSend: (body: OwnLabelDecision) => Promise<FieldProblem[] | undefined>; onCancel: () => void }

/** Asks before a pharmacist decides. What is decided on is what stands in it. */
export function AskDecision({ productId, asking: { seen, label, decision }, focusAfter, onSend, onCancel }: AskDecisionProps) {
  const [reason, setReason] = useState('')
  const [wrong, setWrong] = useState<string>()
  const [draft, used, name] = [draftOf(label), lastAccepted(label), nameOf(label)]
  const chosen = seen.choices.filter(({ code, stopped }) => code === `OWN-${label.id}` && !stopped).map(chosenFor).join(', ')
  const [now, later] = [used ?? label.revisions[0], afterwards({ label, decision })]
  async function send() {
    if (tooLong(reason, 200)) return
    if (decision === 'refuse' && !reason.trim()) return setWrong('ใส่เหตุผลให้คนเขียนรู้ว่าต้องแก้อะไร')
    setWrong((await onSend({ id: label.id, version: label.version, forVersion: seen.forVersion, decision, reason: decision === 'refuse' ? reason : null }))?.[0]?.message)
  }
  if (decision === 'end') return (
    <ConfirmDialog title={`เลิกใช้ฉลาก ${name}`} description="เลิกใช้ทุกสาขาของนิติบุคคลนี้ และย้อนกลับไม่ได้ ถ้าจะใช้อีกต้องเขียนใหม่" confirm="เลิกใช้ทุกสาขา" focusAfter={focusAfter} onCancel={onCancel} onConfirm={send} startAtTop>
      {now && <div className="wrap-anywhere"><p>เลข OWN-{label.id} · ฉบับที่ {now.number} · {used ? 'รับ' : 'เขียน'}เมื่อ {formatDateTime(now.decidedAt ?? now.writtenAt)}</p><Texts title={whomOf(now.text)} rows={now.text.lines.map(({ field, text }) => [fieldWords[field], text])} /></div>}
      {chosen ? <Notice kind="warn" title={`เป็นฉลากตั้งต้นให้${chosen}อยู่`}>เลิกใช้แล้วสินค้านี้ขึ้นงานค้างให้เลือกฉลากใหม่</Notice> : <p>ตอนนี้ไม่ได้เป็นฉลากตั้งต้นให้ใคร{used && ' แต่ถ้าเป็นฉบับเดียวที่ตรงกับสินค้า เครื่องขายอาจขึ้นให้เองอยู่ เลิกใช้แล้วอาจขึ้นฉบับอื่นที่เหลือแทน'}</p>}
      {later && <p>{later}</p>}
      {draft && <Notice kind="warn" title="มีร่างที่รอเภสัชกรอยู่">เลิกใช้แล้วจะไม่มีใครรับหรือแก้ร่างนี้ต่อได้</Notice>}
    </ConfirmDialog>
  )
  const isAccept = decision === 'accept'
  return (
    <ConfirmDialog title={`${isAccept ? 'รับร่าง' : 'ไม่รับร่าง'} ${name}`} description={isAccept ? 'รับแล้วใช้กับทุกสาขาของนิติบุคคลนี้ ไม่ใช่เฉพาะสาขานี้' : `${used ? `ฉบับที่ ${used.number} ที่รับไว้แล้วไม่เปลี่ยน ` : ''}คนเขียนเห็นเหตุผลนี้ในหน้าสินค้า`} confirm={isAccept ? 'รับให้ทุกสาขา' : 'ไม่รับร่างนี้'} focusAfter={focusAfter} onCancel={onCancel} onConfirm={send} startAtTop>
      {draft && <div className="wrap-anywhere"><Compared productId={productId} all={seen} label={label} draft={draft} /></div>}
      {isAccept && <WhatChanges seen={seen} label={label} text={draft?.text} it="ร่างนี้" />}
      {later && <p>{later}</p>}
      {!isAccept && <TextField label="เหตุผลที่ไม่รับ" autoComplete="off" value={reason} onChange={setReason} error={tooLong(reason, 200) ?? wrong} />}
    </ConfirmDialog>
  )
}
