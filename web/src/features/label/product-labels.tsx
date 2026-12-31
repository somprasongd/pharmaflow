import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useId, useRef, useState, type RefObject } from 'react'
import type { DrugLabel, FieldProblem, LabelChoice, LabelSource, MadeChoice, OwnLabelDecision, ProductLabels as Seen } from '@/api/api.gen.schemas'
import { getGetProductQueryKey } from '@/api/catalog'
import { chooseProductLabel, decideOwnLabel, getListProductLabelsQueryKey, listProductLabels } from '@/api/label'
import { getListPendingQueryKey } from '@/api/report'
import { inTime, loaded, resultOf } from '@/ui/answers'
import { Button } from '@/ui/button'
import { Notice, StatusBadge } from '@/ui/notice'
import { Part } from '@/ui/part'
import { useFocusKept } from '@/ui/use-focus-kept'
import { fieldWords, isOfShop, noLabelWords, whoFor } from '@/local/label-words'
import { AskChoice, Choices, chosenFor, type Asking } from './choose-label'
import { CopyOther, type DrugFinder } from './copy-other'
import { afterwards, AskDecision, decided, draftOf, lastAccepted, OwnLabels, type Deciding } from './own-labels'
import { Lacks, Texts } from './texts'
import { copyOf, WriteLabel, type LabelPreviewer, type Writing } from './write-label'

/** version: of the product. What is in it may be another drug after a change, so the labels of before are not shown for it. Not there: nobody knows how it is now. */
type ProductLabelsProps = { productId: number; version?: number; /** May choose which one the shops begin with. */ mayChoose: boolean; renderPreview: LabelPreviewer; finder: DrugFinder; /** Somebody came for the labels, so they are there at once. */ isAsked: boolean }

/** The labels of the central data for a product (test/scenarios/LBL-03.md, from S10 on). Nothing is asked before somebody opens it. */
export function ProductLabels({ productId, version, mayChoose, renderPreview, finder, isAsked }: ProductLabelsProps) {
  const [isOpen, setIsOpen] = useState(isAsked)
  // The labels go and come back while the product is loaded again, and these stay.
  const mustGoRef = useRef(isAsked)
  const [hasNoRight, setHasNoRight] = useState(false)
  /** Somebody changed the product after it came on the screen. */
  const [isMoved, setMoved] = useState(false)
  /** What came of the last thing that was done. */
  const [came, setCame] = useState<Came>({})
  const saidRef = useRef<HTMLParagraphElement>(null)
  /** Where the focus goes after a dialog: what came of it stands above the labels, out of sight of the button that opened it. */
  const backRef = useRef<HTMLElement>(null)
  const [writing, setWriting] = useState<Writing>()
  /** What this product had when somebody went to look for a label of another one. */
  const [copying, setCopying] = useState<Seen>()
  const isPharmacist = mayChoose && !hasNoRight
  return (
    <Part title="ฉลากยา">
      <div><Button variant="outline" aria-expanded={isOpen} onClick={() => { setIsOpen(!isOpen); setCame({}) }}>{isOpen ? 'ซ่อนฉลาก' : 'ดูฉลากจากฐานกลาง'}</Button></div>
      {isOpen && (version === undefined ? <Notice kind="unknown" title="ยังไม่รู้ว่าฉลากใดตรงกับสินค้านี้">ยังไม่ได้ข้อมูลตอนนี้ของสินค้า จึงไม่แสดงฉลาก เมื่อโหลดได้แล้วจะแสดงเอง</Notice> : <Labels productId={productId} version={version} mayChoose={isPharmacist} mustGoRef={mustGoRef} isMoved={isMoved} onMoved={setMoved} onNoRight={() => setHasNoRight(true)} came={version > (came.of ?? version) ? nothing : came} onCame={setCame} saidRef={saidRef} backRef={backRef} onWrite={setWriting} onOther={setCopying} />)}
      {/* Here, because the labels go while the product is loaded again, and what somebody typed stays. */}
      {copying && <CopyOther productId={productId} finder={finder} onCancel={() => setCopying(undefined)} onPick={(label, { labels, ...its }) => { setCopying(undefined); setWriting({ seen: copying, ...copyOf(label, labels, its) }) }} />}
      {writing && <WriteLabel productId={productId} writing={writing} isPharmacist={isPharmacist} renderPreview={renderPreview} focusAfter={() => backRef.current} onCancel={() => setWriting(undefined)}
        onDone={(done, of) => { backRef.current = saidRef.current; setCame({ done, of }); setWriting(undefined) }} />}
    </Part>
  )
}

const refusals: Record<string, string> = {
  forbidden: 'คุณไม่มีสิทธิ์ของเภสัชกรในสาขานี้แล้ว',
  drug_changed: 'ข้อมูลของสินค้านี้ถูกแก้ไปก่อน',
  changed: 'มีคนเลือกหรือเลิกเลือกฉลากให้คนกลุ่มนี้ไปก่อน',
  label_changed: 'ฉลากนี้มีฉบับใหม่กว่าที่คุณเห็น',
}
const refusedDecisions: Record<string, string> = {
  ...refusals,
  changed: 'มีคนแก้ ตัดสิน หรือเลิกใช้ฉลากนี้ไปก่อน',
  phrase_changed: 'ข้อความกลางในร่างนี้เปลี่ยนไปหรือถูกถอนแล้ว ต้องเขียนร่างใหม่',
}

const nothing: Came = {}
/** of: the version of the product that it is true of. After another change it may not be. */
type Came = { of?: number | undefined; done?: string; title?: string; isUnsure?: boolean }
type LabelsProps = { productId: number; version: number; mayChoose: boolean; mustGoRef: RefObject<boolean>; isMoved: boolean; onMoved: (is: boolean) => void; onNoRight: () => void; came: Came; onCame: (its: Came) => void; saidRef: RefObject<HTMLParagraphElement | null>; backRef: RefObject<HTMLElement | null>; onWrite: (what: Writing) => void; onOther: (seen: Seen) => void }

function Labels({ productId, version, mayChoose, mustGoRef, isMoved, onMoved, onNoRight, came, onCame: setCame, saidRef, backRef, onWrite, onOther }: LabelsProps) {
  const keepFocus = useFocusKept(saidRef)
  const { data: latest, error, isFetching, refetch } = useQuery({
    queryKey: [...getListProductLabelsQueryKey(productId), version],
    queryFn: ({ signal }) => loaded(listProductLabels(productId, { signal: AbortSignal.any([signal, inTime()]) })),
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
    gcTime: 0, // opened again, it shows nothing of before
  })
  const client = useQueryClient()
  // Of another version than what is on the screen: nothing of it is shown, and nobody chooses, until the product was loaded again.
  const other = latest && latest.forVersion !== version ? latest.forVersion : undefined
  const isOther = other !== undefined
  const data = isOther ? undefined : latest
  useEffect(() => {
    if (other === undefined) return
    onMoved(true)
    void client.invalidateQueries({ queryKey: getGetProductQueryKey(productId) })
  }, [other, client, productId, onMoved])
  const [asking, setAsking] = useState<Asking>()
  const [deciding, setDeciding] = useState<Deciding>()
  // Nobody chooses from what may be old.
  const isBusy = isFetching || !!error
  const begin = () => { backRef.current = document.activeElement as HTMLElement; setCame({}) }
  const onAsk = mayChoose && data ? (what: Omit<Asking, 'seen'>) => { begin(); setAsking({ ...what, seen: data }) } : undefined
  const onDecide = mayChoose && data ? (what: Omit<Deciding, 'seen'>) => { begin(); setDeciding({ ...what, seen: data }) } : undefined
  const write = (what: Omit<Writing, 'seen'> = {}) => { if (data) { begin(); onWrite({ ...what, seen: data }) } }
  useEffect(() => { if (came.done || came.title) saidRef.current?.scrollIntoView({ block: 'center' }) }, [came, saidRef]) // the focus alone does not bring it into view
  useEffect(() => { if (mustGoRef.current && data) { mustGoRef.current = false; saidRef.current?.focus() } }, [data, mustGoRef, saidRef])

  /** Sends once, and whatever comes of it loads what there is now. what: was done, and not: for a refusal. fields: stand in the dialog. */
  async function send(request: Promise<{ status: number; data: unknown }>, what: string, not: string, words: typeof refusals, fields: string[], after?: string): Promise<FieldProblem[] | undefined> {
    const answer = await request.catch(() => undefined)
    const { isDone, isUnsure, problem } = resultOf(answer)
    const typed = problem.fields?.filter(({ field }) => fields.includes(field))
    if (typed?.length) return typed
    if (problem.code === 'forbidden') onNoRight()
    if (isDone) onMoved(false)
    setCame(isDone ? { of: version, done: [`${what}แล้ว ทุกสาขา`, after].filter(Boolean).join(' · ') }
      : isUnsure ? { isUnsure, title: `ไม่ทราบว่า${what}แล้วหรือยัง` }
      : { title: `ยังไม่ได้${not} ${words[problem.code ?? ''] ?? problem.fields?.[0]?.message ?? problem.message}` })
    backRef.current = saidRef.current
    setAsking(undefined)
    setDeciding(undefined)
    void client.invalidateQueries({ queryKey: getListPendingQueryKey() })
    void refetch()
    return undefined
  }
  function choose(body: LabelChoice) {
    const verb = body.code === null ? 'เลิกเลือกฉลาก' : 'เลือกฉลาก'
    return send(chooseProductLabel(productId, body, { signal: inTime() }), `${verb}ให้${chosenFor(body)}`, verb, refusals, ['audience', 'symptom'])
  }
  const decide = (what: Deciding) => (body: OwnLabelDecision) => send(decideOwnLabel(productId, body, { signal: inTime() }), decided(what), decided(what), refusedDecisions, ['reason'], afterwards(what))
  const cards = { choices: data?.choices ?? [], isBusy, onAsk, onCopy: (label: DrugLabel) => { if (data) write(copyOf(label, data)) }, onEdit: (label: DrugLabel) => {
    const its = data?.own.find(({ id }) => label.code === `OWN-${id}`)
    const of = its && lastAccepted(its)
    if (of) write({ label: its, from: of.text, of })
  } }
  const { labels = [], toChoose = [], noneBecause } = data ?? {}
  const central = labels.filter((each) => !isOfShop(each)).length
  const counted = [labels.length > central && `ฉลากของร้าน ${labels.length - central} ฉบับ`, central && `ตรงตัวยา รูปแบบ ทางที่ใช้ และความแรง ${central} ฉบับ`].filter(Boolean).join(' · ')
  return (
    <>
      <p ref={saidRef} role="status" tabIndex={-1} className="rounded-sm text-sm text-muted-foreground empty:-mb-3">
        {came.done}{came.done && labels.length > 0 && ' · '}{!data ? !error && 'กำลังโหลดฉลาก…' : labels.length > 0 && `${counted}${labels.length > 1 ? ' โปรแกรมไม่เลือกให้ ดูว่าฉบับใดเหมาะ' : ''}`}
      </p>
      {error && <Notice kind="warn" title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => { keepFocus(); void refetch() }}>ลองใหม่</Button>}>{data ? 'ที่เห็นด้านล่างอาจเป็นค่าเก่า โหลดใหม่ก่อน จึงจะเลือกฉลากได้' : 'โหลดฉลากไม่ได้ จึงยังไม่รู้ว่ายานี้มีฉลากหรือไม่'}</Notice>}
      {came.title && <Notice kind={came.isUnsure ? 'unknown' : 'block'} title={came.title}>{isBusy ? 'ยังไม่ได้โหลดค่าตอนนี้' : !mayChoose ? 'ให้เจ้าของปรับสิทธิ์ที่หน้าพนักงาน' : came.isUnsure ? 'ที่เห็นด้านล่างคือค่าตอนนี้ ดูก่อนว่าเป็นอย่างที่ต้องการแล้วหรือยัง ถ้ายัง ให้กดใหม่' : 'ที่เห็นด้านล่างคือค่าตอนนี้ ดูใหม่แล้วกดอีกครั้งถ้ายังต้องการ'}</Notice>}
      {isMoved && <Notice kind="warn" title="สินค้านี้ถูกแก้หลังจากที่คุณเปิดหน้านี้">{isOther ? 'กำลังโหลดข้อมูลใหม่ของสินค้า' : 'ด้านบนเป็นข้อมูลใหม่แล้ว ดูชื่อและความแรงอีกครั้งก่อนเลือกฉลาก'}</Notice>}
      {data && <OwnLabels productId={productId} title="ร่างรอเภสัชกร" all={data} some={data.own.filter(draftOf)} isBusy={isBusy} onDecide={onDecide} onWrite={write} />}
      {data && <Choices all={data} isBusy={isBusy} onAsk={onAsk} />}
      {noneBecause && <Notice kind="unknown" title={noLabelWords[noneBecause][0]}>{noLabelWords[noneBecause][1]}</Notice>}
      {data && <div className="flex flex-wrap gap-2"><Button variant="outline" busy={isBusy} onClick={() => write()}>เขียนฉลากของร้าน</Button><Button variant="outline" busy={isBusy} onClick={() => { begin(); onOther(data) }}>คัดลอกจากยาอื่น</Button></div>}
      <Cards {...cards} labels={labels} />
      {toChoose.length > 0 && <>
        <Notice kind="warn" title={`ตรงตัวยา แต่ยังยืนยันความแรงไม่ได้ ${toChoose.length} ฉบับ`}>แต่ละฉบับอาจเป็นของคนละความแรงและขนาดยาไม่เท่ากัน อ่านชื่อฉลากเทียบกับกล่องแล้วเลือกเอง · อาจมีฉบับอื่นที่เทียบหน่วยของความแรงไม่ได้และไม่ได้แสดงไว้ · เรียงตามเลขเนื้อหา ไม่ได้แนะนำฉบับใด</Notice>
        <Cards {...cards} labels={toChoose} isUnsure />
      </>}
      {data && <OwnLabels productId={productId} title="ประวัติฉลากของร้าน" all={data} some={[...data.own.filter((each) => !draftOf(each)), ...data.ended]} isBusy={isBusy} onDecide={onDecide} onWrite={write} />}
      {asking && <AskChoice asking={asking} focusAfter={() => backRef.current} onSend={choose} onCancel={() => setAsking(undefined)} />}
      {deciding && <AskDecision productId={productId} asking={deciding} focusAfter={() => backRef.current} onSend={decide(deciding)} onCancel={() => setDeciding(undefined)} />}
    </>
  )
}

/** isUnsure: whether they are for the strength of the product. */
type Shown = { isUnsure?: boolean; choices: MadeChoice[]; isBusy: boolean; onAsk?: (what: { label: DrugLabel }) => void; onCopy: (label: DrugLabel) => void; onEdit: (label: DrugLabel) => void }
const Cards = ({ labels, ...rest }: Shown & { labels: DrugLabel[] }) => labels.length > 0 && <ul className="flex flex-col gap-3">{labels.map((each) => <Card key={each.code} label={each} {...rest} />)}</ul>

function Card({ label, isUnsure, choices, isBusy, onAsk, onCopy, onEdit }: Shown & { label: DrugLabel }) {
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
      <Lacks label={label} />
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
      <div className="flex flex-wrap gap-2">
        {onAsk && <Button variant="outline" size="sm" busy={isBusy} aria-label={`เลือก ${label.name} เป็นฉลากตั้งต้น`} onClick={() => onAsk({ label })}>เลือกเป็นฉลากตั้งต้น</Button>}
        {isOfShop(label) && <Button variant="outline" size="sm" busy={isBusy} aria-label={`แก้ฉลาก ${label.name}`} onClick={() => onEdit(label)}>แก้ฉลาก</Button>}
        <Button variant="outline" size="sm" busy={isBusy} aria-label={`คัดลอก ${label.name} แล้วแก้`} onClick={() => onCopy(label)}>คัดลอกแล้วแก้</Button>
      </div>
    </li>
  )
}

/** Only a link: this page loads nothing from there, and tells nobody there where it was opened from. */
const Source = ({ of: { kind, title, url, section } }: { of: LabelSource }) => <>
  {URL.canParse(url) && new URL(url).protocol.slice(0, -1) === 'https' ? <a href={url} target="_blank" rel="noreferrer" className="text-link underline underline-offset-3">{title} (เปิดหน้าต่างใหม่)</a> : title}
  <span className="block text-sm text-muted-foreground">{[kind, section].filter(Boolean).join(' · ')}</span>
</>
