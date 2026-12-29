import type { Checked, Coverage, Finding, Subject } from '@pharmaflow/rules'
import type { CheckedCart } from '@/local/cart-check'
import { Button } from '@/ui/button'
import { gapsIn, type Names } from './gate-items'
import { notCoveredTitle, reasons, topicsAsked } from './gate-words'

// How much of the drugs in a bill could be checked, in one line and behind it (test/scenarios/SAF-04.md). Others see this screen too: it names what was
// asked about, and never what somebody answered.

export const foldLook = 'min-h-control cursor-pointer content-center rounded-md border border-border px-3'
const subjectNames: Record<Subject, string> = { allergies: 'แพ้ยา', duplicates: 'ยาซ้ำ', interactions: 'ยาตีกัน', patient: 'คำเตือนตามคนใช้ยา' }
const ofDrug: Record<Checked, string> = { all: 'ตรวจได้ครบ', part: 'ตรวจได้บางเรื่อง', none: 'ตรวจไม่ได้' }
const ofSubject: Record<Checked, string> = { all: 'ตรวจแล้ว', part: 'ตรวจได้บางส่วน', none: 'ยังไม่ได้ตรวจ' }

const countOf = ({ drugs }: Coverage) => `${(Object.keys(ofDrug) as Checked[]).flatMap((is) => { const n = drugs.filter(({ checked }) => checked === is).length; return n ? [`${ofDrug[is]} ${n}`] : [] }).join(' · ')} จาก ${drugs.length} ยา`
/** A narrow page cuts the end off, so that there is a warning stands before what is missing, and that there is none after it. */
export function coverageWords(its: Coverage) {
  const missing = (why: string) => new Set(its.subjects.flatMap(({ gaps }) => gaps.flatMap((g) => (g.why === why ? [g.topic] : [])))).size
  const [toAsk, unknown] = [missing('not_asked'), missing('unknown')]
  const isNoneFound = !its.isWarned && its.drugs.some(({ checked }) => checked !== 'none')
  return [countOf(its), ...(its.isWarned ? ['พบคำเตือน'] : []), ...(toAsk ? [`ควรถาม ${toAsk} เรื่อง`] : []), ...(unknown ? [`ไม่ทราบคำตอบ ${unknown} เรื่อง`] : []), ...(isNoneFound ? ['ไม่พบคำเตือนจากข้อมูลที่มี'] : [])].join(' · ')
}
/** For who confirms the bill with a PIN. */
export const lacksWords = (its: Coverage) => [countOf(its), ...its.subjects.flatMap(({ subject, checked }) => (checked === 'all' ? [] : [`${subjectNames[subject]}: ${ofSubject[checked]}`]))]

export function CoverageLine({ coverage, isPaying, onOpen }: { coverage: Coverage; isPaying: boolean; onOpen: () => void }) {
  return (
    <div role="group" aria-label="สรุปการตรวจยา" className="flex h-control-sm shrink-0 items-center max-md:-my-2 justify-between gap-2 text-sm">
      <span className="min-w-0 truncate">{coverageWords(coverage)}</span>
      <Button size="sm" variant="outline" data-does="coverage" aria-label="ดูสรุปการตรวจยา" busy={isPaying} onClick={onOpen}>ดู</Button>
    </div>
  )
}

/** One subject after the other, and then one drug after the other. */
export function CoverageFold({ coverage, result: { bill }, isOpen, productName }: Pick<Names, 'productName'> & { coverage: Coverage; result: CheckedCart; isOpen: boolean }) {
  const { drugs, subjects, contents, ask } = coverage
  const namesOf = ({ lines }: Finding) => [...new Set(lines.map((i) => productName(bill.lines[i]!.productId)))].join(' · ')
  const why = (f: Finding) => {
    const words = `${reasons[f.because]?.[0] ?? f.because}: ${namesOf(f)}`
    return f.notCovered?.length ? <details key={f.because}><summary className={foldLook}>{notCoveredTitle(f.notCovered)}</summary><p>{words}</p>{f.notCovered.map((said) => <p key={said}>เอกสารบอกว่า: {said}</p>)}</details> : <p key={f.because}>{words}</p>
  }
  return (
    <details open={isOpen}>
      <summary className={foldLook}>{coverageWords(coverage)}</summary>
      <div className="flex flex-col gap-4 pt-3 wrap-anywhere">
        {ask.length > 0 && <p className="font-semibold">ควรถาม: {ask.map((topic) => topicsAsked[topic]).join(' · ')} เพราะยาในบิลมีคำเตือนเรื่องนี้</p>}
        {subjects.some(({ gaps }) => gaps.length) && <p>{reasons.history_incomplete![0]} · ทางไปต่อ: {reasons.history_incomplete![1]}</p>}
        <section className="flex flex-col gap-3">
          <h3 className="font-semibold">ตามเรื่องที่ตรวจ</h3>
          {subjects.map(({ subject, checked, gaps, why: its }) => (
            <div key={subject}>
              <p>{subjectNames[subject]}: {ofSubject[checked]}</p>
              <div className="flex flex-col gap-1 text-sm text-muted-foreground">{gapsIn({ gaps }).map((line) => <p key={line}>{line}</p>)}{its.map(why)}</div>
            </div>
          ))}
        </section>
        <section className="flex flex-col gap-3">
          <h3 className="font-semibold">ตามยาในบิล</h3>
          {drugs.map(({ productId, checked, lacks, isConfirmed }) => {
            const its = contents.filter(({ lines }) => lines.some((i) => bill.lines[i]!.productId === productId))
            return (
              <div key={productId}>
                <p>{productName(productId)}: {ofDrug[checked]}</p>
                <div className="flex flex-col gap-1 text-sm text-muted-foreground">
                  {its.map(({ because }) => <p key={because}>{reasons[because]?.[0]} · {reasons[because]?.[1]}</p>)}
                  {!its.length && lacks.length > 0 && <p>ข้อมูลไม่ครบเรื่อง {lacks.map((subject) => subjectNames[subject]).join(' · ')}</p>}
                  {checked !== 'none' && !isConfirmed && <p>ตัวยาของสินค้านี้ยังไม่ตรวจ ให้ตรวจสอบก่อน</p>}
                </div>
              </div>
            )
          })}
        </section>
        <p className="text-sm">เรื่องที่ตรวจได้ไม่ครบไม่กั้นการขาย ไม่แน่ใจให้ถามเภสัชกรก่อนส่งยา</p>
      </div>
    </details>
  )
}
