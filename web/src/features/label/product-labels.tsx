import { useQuery } from '@tanstack/react-query'
import { useId, useRef, useState } from 'react'
import type { DrugLabel, LabelSource } from '@/api/api.gen.schemas'
import { getListProductLabelsQueryKey, listProductLabels } from '@/api/label'
import { inTime, loaded } from '@/ui/answers'
import { Button } from '@/ui/button'
import { Notice, StatusBadge } from '@/ui/notice'
import { Part } from '@/ui/part'
import { useFocusKept } from '@/ui/use-focus-kept'
import { doseFrom, fieldWords, isOfShop, noLabelWords, whoFor } from '@/local/label-words'

/** version: of the product. What is in it may be another drug after a change, so the labels of before are not shown for it. Not there: nobody knows how it is now. */
type ProductLabelsProps = { productId: number; version?: number }

/** The labels of the central data for a product (test/scenarios/LBL-03.md, from S10 on). Nothing is asked before somebody opens it. */
export function ProductLabels({ productId, version }: ProductLabelsProps) {
  const [isOpen, setIsOpen] = useState(false)
  return (
    <Part title="ฉลากยา">
      <div><Button variant="outline" aria-expanded={isOpen} onClick={() => setIsOpen(!isOpen)}>{isOpen ? 'ซ่อนฉลาก' : 'ดูฉลากจากฐานกลาง'}</Button></div>
      {isOpen && (version === undefined ? <Notice kind="unknown" title="ยังไม่รู้ว่าฉลากใดตรงกับสินค้านี้">ยังไม่ได้ข้อมูลตอนนี้ของสินค้า จึงไม่แสดงฉลาก เมื่อโหลดได้แล้วจะแสดงเอง</Notice> : <Labels productId={productId} version={version} />)}
    </Part>
  )
}

function Labels({ productId, version }: Required<ProductLabelsProps>) {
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
  const { labels = [], toChoose = [], noneBecause } = data ?? {}
  const central = labels.filter((each) => !isOfShop(each)).length
  const counted = [labels.length > central && `ฉลากของร้าน ${labels.length - central} ฉบับ`, central && `ตรงตัวยา รูปแบบ ทางที่ใช้ และความแรง ${central} ฉบับ`].filter(Boolean).join(' · ')
  return (
    <>
      <p ref={said} role="status" tabIndex={-1} className="rounded-sm text-sm text-muted-foreground empty:absolute">
        {!data ? !error && 'กำลังโหลดฉลาก…' : labels.length > 0 && `${counted}${labels.length > 1 ? ' โปรแกรมไม่เลือกให้ ดูว่าฉบับใดเหมาะ' : ''}`}
      </p>
      {error && <Notice kind="warn" title={error.message} actions={<Button variant="outline" busy={isFetching} onClick={() => { keepFocus(); void refetch() }}>ลองใหม่</Button>}>โหลดฉลากไม่ได้ จึงยังไม่รู้ว่ายานี้มีฉลากหรือไม่</Notice>}
      {noneBecause && <Notice kind="unknown" title={noLabelWords[noneBecause][0]}>{noLabelWords[noneBecause][1]}</Notice>}
      <Cards labels={labels} />
      {toChoose.length > 0 && <>
        <Notice kind="warn" title={`ตรงตัวยา แต่ยังยืนยันความแรงไม่ได้ ${toChoose.length} ฉบับ`}>แต่ละฉบับอาจเป็นของคนละความแรงและขนาดยาไม่เท่ากัน อ่านชื่อฉลากเทียบกับกล่องแล้วเลือกเอง · อาจมีฉบับอื่นที่เทียบหน่วยของความแรงไม่ได้และไม่ได้แสดงไว้ · เรียงตามเลขเนื้อหา ไม่ได้แนะนำฉบับใด</Notice>
        <Cards labels={toChoose} isUnsure />
      </>}
    </>
  )
}

/** isUnsure: whether they are for the strength of the product. */
const Cards = ({ labels, isUnsure }: { labels: DrugLabel[]; isUnsure?: boolean }) => labels.length > 0 && <ul className="flex flex-col gap-3">{labels.map((each) => <Card key={each.code} label={each} isUnsure={isUnsure} />)}</ul>

function Card({ label, isUnsure }: { label: DrugLabel; isUnsure?: boolean }) {
  const name = useId()
  const { lines, sources, note } = label
  const whole: [string, string | null][] = [['ใช้สำหรับ', label.usedFor], ['วิธีใช้', label.howToUse], ['คำเตือน', label.warnings], ...(label.notice ? [['ประกาศที่ให้มีคำเตือน', label.notice] as [string, string]] : [])]
  return (
    <li aria-labelledby={name} className="flex flex-col gap-3 rounded-lg border border-border p-4 wrap-anywhere">
      <div className="flex flex-col gap-1">
        <h4 id={name} className="font-semibold">{label.name}</h4>
        <p className="flex flex-wrap items-center gap-2">{isOfShop(label) && <StatusBadge kind="done">ฉลากของร้าน</StatusBadge>}{!label.isChecked && <StatusBadge kind="unknown">ยังไม่ตรวจ</StatusBadge>}{isUnsure && <StatusBadge kind="warn">ยังยืนยันความแรงไม่ได้</StatusBadge>}{whoFor(label)}</p>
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
    </li>
  )
}

/** Word for word, and with the lines as they were written. */
const Texts = ({ title, rows }: { title: string; rows: [name: string, text: string | null][] }) => (
  <div>
    <h5 className="text-sm font-semibold text-muted-foreground">{title}</h5>
    {rows.map(([name, text], at) => <p key={at} className="whitespace-pre-line">{name && <span className="text-muted-foreground">{name}: </span>}{text ?? <span className="text-muted-foreground">ต้นฉบับไม่บอก</span>}</p>)}
  </div>
)

/** Only a link: this page loads nothing from there, and tells nobody there where it was opened from. */
const Source = ({ of: { kind, title, url, section } }: { of: LabelSource }) => <>
  {URL.canParse(url) && new URL(url).protocol.slice(0, -1) === 'https' ? <a href={url} target="_blank" rel="noreferrer" className="text-link underline underline-offset-3">{title} (เปิดหน้าต่างใหม่)</a> : title}
  <span className="block text-sm text-muted-foreground">{[kind, section].filter(Boolean).join(' · ')}</span>
</>
