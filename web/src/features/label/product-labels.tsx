import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useId, useRef, useState } from 'react'
import type { DrugLabel, FieldProblem, LabelChoice, LabelSource, MadeChoice } from '@/api/api.gen.schemas'
import { getGetProductQueryKey } from '@/api/catalog'
import { chooseProductLabel, getListProductLabelsQueryKey, listProductLabels } from '@/api/label'
import { getListPendingQueryKey } from '@/api/report'
import { inTime, loaded, resultOf } from '@/ui/answers'
import { Button } from '@/ui/button'
import { Notice, StatusBadge } from '@/ui/notice'
import { Part } from '@/ui/part'
import { useFocusKept } from '@/ui/use-focus-kept'
import { doseFrom, fieldWords, isOfShop, noLabelWords, whoFor } from '@/local/label-words'
import { AskChoice, Choices, chosenFor, type Asking } from './choose-label'
import { Texts } from './texts'

/** version: of the product. What is in it may be another drug after a change, so the labels of before are not shown for it. Not there: nobody knows how it is now. */
type ProductLabelsProps = { productId: number; version?: number; /** May choose which one the shops begin with. */ mayChoose: boolean; /** Somebody came for the labels, so they are there at once. */ isAsked: boolean }

/** The labels of the central data for a product (test/scenarios/LBL-03.md, from S10 on). Nothing is asked before somebody opens it. */
export function ProductLabels({ productId, version, mayChoose, isAsked }: ProductLabelsProps) {
  const [isOpen, setIsOpen] = useState(isAsked)
  return (
    <Part title="ฉลากยา">
      <div><Button variant="outline" aria-expanded={isOpen} onClick={() => setIsOpen(!isOpen)}>{isOpen ? 'ซ่อนฉลาก' : 'ดูฉลากจากฐานกลาง'}</Button></div>
      {isOpen && (version === undefined ? <Notice kind="unknown" title="ยังไม่รู้ว่าฉลากใดตรงกับสินค้านี้">ยังไม่ได้ข้อมูลตอนนี้ของสินค้า จึงไม่แสดงฉลาก เมื่อโหลดได้แล้วจะแสดงเอง</Notice> : <Labels productId={productId} version={version} mayChoose={mayChoose} isAsked={isAsked} />)}
    </Part>
  )
}

const refusals: Record<string, string> = {
  forbidden: 'คุณไม่มีสิทธิ์ของเภสัชกรในสาขานี้แล้ว',
  drug_changed: 'ข้อมูลยาของสินค้านี้เปลี่ยนไปก่อน',
  changed: 'มีคนเลือกหรือเลิกเลือกฉลากให้คนกลุ่มนี้ไปก่อน',
  label_changed: 'ฉลากนี้มีฉบับใหม่กว่าที่คุณเห็น',
}

function Labels({ productId, version, mayChoose, isAsked }: Required<ProductLabelsProps>) {
  const said = useRef<HTMLParagraphElement>(null)
  const keepFocus = useFocusKept(said)
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: [...getListProductLabelsQueryKey(productId), version],
    queryFn: ({ signal }) => loaded(listProductLabels(productId, { signal: AbortSignal.any([signal, inTime()]) })),
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
    gcTime: 0, // opened again, it shows nothing of before
  })
  const client = useQueryClient()
  const [asking, setAsking] = useState<Asking>()
  /** Where the focus goes after the dialog: what came of it stands above the labels, out of sight of the button that opened it. */
  const back = useRef<HTMLElement>(null)
  /** What came of the last choice. */
  const [came, setCame] = useState<{ done?: string; title?: string; isUnsure?: boolean }>({})
  const [hasNoRight, setHasNoRight] = useState(false)
  // Nobody chooses from what may be old.
  const isBusy = isFetching || !!error
  const onAsk = mayChoose && !hasNoRight && data ? (what: Omit<Asking, 'seen'>) => { back.current = document.activeElement as HTMLElement; setCame({}); setAsking({ ...what, seen: data }) } : undefined
  const mustGo = useRef(isAsked)
  useEffect(() => { if (mustGo.current && data) { mustGo.current = false; said.current?.focus() } }, [data])

  /** Sends once, and whatever comes of it loads what there is now. */
  async function send(body: LabelChoice): Promise<FieldProblem[] | undefined> {
    const answer = await chooseProductLabel(productId, body, { signal: inTime() }).catch(() => undefined)
    const { isDone, isUnsure, problem } = resultOf(answer)
    const typed = problem.fields?.filter(({ field }) => field === 'audience' || field === 'symptom')
    if (typed?.length) return typed
    const what = body.code === null ? 'เลิกเลือก' : 'เลือก'
    if (problem.code === 'forbidden') setHasNoRight(true)
    setCame(isDone ? { done: `${what}ฉลากให้${chosenFor(body)}แล้ว ทุกสาขา` }
      : isUnsure ? { isUnsure, title: `ไม่ทราบว่า${what}ฉลากให้${chosenFor(body)}แล้วหรือยัง` }
      : { title: `ยังไม่ได้${what}ฉลาก ${refusals[problem.code ?? ''] ?? problem.fields?.[0]?.message ?? problem.message}` })
    back.current = said.current
    setAsking(undefined)
    void client.invalidateQueries({ queryKey: getListPendingQueryKey() })
    if (problem.code === 'drug_changed') void client.invalidateQueries({ queryKey: getGetProductQueryKey(productId) }) // it may show another drug
    void refetch()
    return undefined
  }
  const cards = { choices: data?.choices ?? [], isBusy, onAsk }
  const { labels = [], toChoose = [], noneBecause } = data ?? {}
  const central = labels.filter((each) => !isOfShop(each)).length
  const counted = [labels.length > central && `ฉลากของร้าน ${labels.length - central} ฉบับ`, central && `ตรงตัวยา รูปแบบ ทางที่ใช้ และความแรง ${central} ฉบับ`].filter(Boolean).join(' · ')
  return (
    <>
      <p ref={said} role="status" tabIndex={-1} className="rounded-sm text-sm text-muted-foreground empty:absolute">
        {came.done && `${came.done} · `}{!data ? !error && 'กำลังโหลดฉลาก…' : labels.length > 0 && `${counted}${labels.length > 1 ? ' โปรแกรมไม่เลือกให้ ดูว่าฉบับใดเหมาะ' : ''}`}
      </p>
      {error && <Notice kind="warn" title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => { keepFocus(); void refetch() }}>ลองใหม่</Button>}>{data ? 'ที่เห็นด้านล่างอาจเป็นค่าเก่า โหลดใหม่ก่อน จึงจะเลือกฉลากได้' : 'โหลดฉลากไม่ได้ จึงยังไม่รู้ว่ายานี้มีฉลากหรือไม่'}</Notice>}
      {came.title && <Notice kind={came.isUnsure ? 'unknown' : 'block'} title={came.title}>{isBusy ? 'ยังไม่ได้โหลดค่าตอนนี้' : hasNoRight ? 'ให้เจ้าของปรับสิทธิ์ที่หน้าพนักงาน' : came.isUnsure ? 'ที่เห็นด้านล่างคือค่าตอนนี้ ดูก่อนว่าเป็นอย่างที่ต้องการแล้วหรือยัง ถ้ายัง ให้กดใหม่' : 'ที่เห็นด้านล่างคือค่าตอนนี้ ดูใหม่แล้วกดอีกครั้งถ้ายังต้องการ'}</Notice>}
      {data && <Choices all={data} isBusy={isBusy} onAsk={onAsk} />}
      {noneBecause && <Notice kind="unknown" title={noLabelWords[noneBecause][0]}>{noLabelWords[noneBecause][1]}</Notice>}
      <Cards {...cards} labels={labels} />
      {toChoose.length > 0 && <>
        <Notice kind="warn" title={`ตรงตัวยา แต่ยังยืนยันความแรงไม่ได้ ${toChoose.length} ฉบับ`}>แต่ละฉบับอาจเป็นของคนละความแรงและขนาดยาไม่เท่ากัน อ่านชื่อฉลากเทียบกับกล่องแล้วเลือกเอง · อาจมีฉบับอื่นที่เทียบหน่วยของความแรงไม่ได้และไม่ได้แสดงไว้ · เรียงตามเลขเนื้อหา ไม่ได้แนะนำฉบับใด</Notice>
        <Cards {...cards} labels={toChoose} isUnsure />
      </>}
      {asking && <AskChoice asking={asking} focusAfter={() => back.current} onSend={send} onCancel={() => setAsking(undefined)} />}
    </>
  )
}

/** isUnsure: whether they are for the strength of the product. */
type Shown = { isUnsure?: boolean; choices: MadeChoice[]; isBusy: boolean; onAsk?: (what: { label: DrugLabel }) => void }
const Cards = ({ labels, ...rest }: Shown & { labels: DrugLabel[] }) => labels.length > 0 && <ul className="flex flex-col gap-3">{labels.map((each) => <Card key={each.code} label={each} {...rest} />)}</ul>

function Card({ label, isUnsure, choices, isBusy, onAsk }: Shown & { label: DrugLabel }) {
  const name = useId()
  const { lines, sources, note } = label
  const whole: [string, string | null][] = [['ใช้สำหรับ', label.usedFor], ['วิธีใช้', label.howToUse], ['คำเตือน', label.warnings], ...(label.notice ? [['ประกาศที่ให้มีคำเตือน', label.notice] as [string, string]] : [])]
  return (
    <li aria-labelledby={name} className="flex flex-col gap-3 rounded-lg border border-border p-4 wrap-anywhere">
      <div className="flex flex-col gap-1">
        <h4 id={name} className="font-semibold">{label.name}</h4>
        <p className="flex flex-wrap items-center gap-2">{isOfShop(label) && <StatusBadge kind="done">ฉลากของร้าน</StatusBadge>}{!label.isChecked && <StatusBadge kind="unknown">ยังไม่ตรวจ</StatusBadge>}{isUnsure && <StatusBadge kind="warn">ยังยืนยันความแรงไม่ได้</StatusBadge>}{whoFor(label)}</p>
        <p className="flex flex-wrap gap-2 empty:hidden">
          {choices.filter(({ code }) => code === label.code).map((each) => <StatusBadge key={chosenFor(each)} kind={each.stopped ? 'warn' : 'done'}>{each.stopped ? `เคยเลือกให้${chosenFor(each)} หยุดใช้แล้ว ดูเหตุด้านบน` : `เลือกไว้ให้${chosenFor(each)}`}</StatusBadge>)}
        </p>
        {!label.isChecked && <p className="text-sm text-muted-foreground">ยังไม่มีเภสัชกรของร้านตรวจข้อความนี้ ให้ตรวจสอบก่อนใช้</p>}
      </div>
      {!label.hasDose && <Notice kind="warn" quiet title="บรรทัดที่พิมพ์ไม่มีขนาดยา คนจ่ายต้องใส่เอง">{isOfShop(label) ? 'ร้านเขียนฉลากนี้ไว้โดยไม่มีบรรทัดขนาด' : `อ่านข้อความเต็มและแหล่งอ้างอิงด้านล่างก่อนใส่ · ${doseFrom[label.doseSource]}`}</Notice>}
      {label.hasUnsourced && <Notice kind="warn" quiet title="มีข้อความที่ไม่มีเอกสารอ้างอิง">ดูหมายเหตุของผู้ร่างว่าเป็นส่วนใด</Notice>}
      <Texts title="บรรทัดที่พิมพ์" rows={lines.map(({ field, text }) => [fieldWords[field], text])} />
      {note && <Texts title="หมายเหตุของผู้ร่าง" rows={[['', note]]} />}
      {!isOfShop(label) && <details>
        <summary className="min-h-control cursor-pointer content-center rounded-md border border-border px-3">ข้อความเต็มและแหล่งอ้างอิง</summary>
        <div className="flex flex-col gap-3 pt-3">
          <Texts title="ข้อความเต็ม" rows={whole} />
          <div>
            <h5 className="text-sm font-semibold text-muted-foreground">แหล่งอ้างอิง</h5>
            {sources.length === 0 ? <p>ฉลากนี้ไม่มีแหล่งอ้างอิง</p> : <ul className="flex flex-col gap-2">{sources.map((each, at) => <li key={at}><Source of={each} /></li>)}</ul>}
          </div>
          <p className="text-sm text-muted-foreground">เลขเนื้อหา {label.code} · ข้อมูลกลางรุ่น {label.release}</p>
        </div>
      </details>}
      {onAsk && <div><Button variant="outline" size="sm" busy={isBusy} aria-label={`เลือก ${label.name} เป็นฉลากตั้งต้น`} onClick={() => onAsk({ label })}>เลือกเป็นฉลากตั้งต้น</Button></div>}
    </li>
  )
}

/** Only a link: this page loads nothing from there, and tells nobody there where it was opened from. */
const Source = ({ of: { kind, title, url, section } }: { of: LabelSource }) => <>
  {URL.canParse(url) && new URL(url).protocol.slice(0, -1) === 'https' ? <a href={url} target="_blank" rel="noreferrer" className="text-link underline underline-offset-3">{title} (เปิดหน้าต่างใหม่)</a> : title}
  <span className="block text-sm text-muted-foreground">{[kind, section].filter(Boolean).join(' · ')}</span>
</>
