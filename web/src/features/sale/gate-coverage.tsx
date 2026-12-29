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
/** A narrow page cuts the end off, so a warning stands before what is missing. That there is none is only said when nothing of that is missing (S7). */
export function coverageWords(its: Coverage) {
  const missing = (why: string) => new Set(its.subjects.flatMap(({ gaps }) => gaps.flatMap((g) => (g.why === why ? [g.topic] : [])))).size
  const [toAsk, unknown] = [missing('not_asked'), missing('unknown')]
  const isNothing = its.subjects.filter(({ checked }) => checked === 'none').length
  return [countOf(its), ...(its.isWarned ? ['พบคำเตือน'] : []), ...(isNothing ? [`ยังไม่ได้ตรวจ ${isNothing} เรื่อง`] : []), ...(toAsk ? [`ควรถาม ${toAsk} ข้อ`] : []), ...(unknown ? [`ไม่ทราบคำตอบ ${unknown} ข้อ`] : []), ...(its.undecided ? [`เทียบไม่ได้ ${its.undecided} ข้อ`] : []), ...(its.isNoneFound ? ['ไม่พบคำเตือนจากข้อมูลที่มี'] : [])].join(' · ')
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
  /** The others that nobody can compare for the same reasons: the gates say those together with the drugs. */
  const others = [...new Set(contents.flatMap(({ lines }) => lines.map((i) => bill.lines[i]!.productId)))].filter((id) => !drugs.some(({ productId }) => productId === id))
  const whyNot = (productId: number) => contents.filter(({ lines }) => lines.some((i) => bill.lines[i]!.productId === productId)).map(({ because }) => <p key={because}>{reasons[because]?.[0]} · {reasons[because]?.[1]}</p>)
  const why = (f: Finding, n: number) => {
    const words = `${reasons[f.because]?.[0] ?? f.because}: ${namesOf(f)}`
    return f.notCovered?.length ? <details key={n}><summary className={foldLook}>{notCoveredTitle(f.notCovered)}</summary><p>{words}</p>{f.notCovered.map((said) => <p key={said}>เอกสารบอกว่า: {said}</p>)}</details> : <p key={n}>{words}</p>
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
          {drugs.map(({ productId, checked, lacks, isConfirmed, isUnbuilt }) => {
            const its = whyNot(productId)
            return (
              <div key={productId}>
                <p>{productName(productId)}: {ofDrug[checked]}</p>
                <div className="flex flex-col gap-1 text-sm text-muted-foreground">
                  {its}
                  {!its.length && lacks.length > 0 && <p>ข้อมูลไม่ครบเรื่อง {lacks.map((subject) => subjectNames[subject]).join(' · ')}</p>}
                  {isUnbuilt && <p>มีเรื่องที่โปรแกรมยังไม่มีกติกาหรือยังไม่มีที่ให้ยืนยัน จึงยังไม่นับว่าตรวจครบ</p>}
                  {checked !== 'none' && !isConfirmed && <p>ตัวยาของสินค้านี้ยังไม่ตรวจ ให้ตรวจสอบก่อน</p>}
                </div>
              </div>
            )
          })}
        </section>
        {others.length > 0 && <section className="flex flex-col gap-3">
          <h3 className="font-semibold">สินค้าอื่นที่ตรวจไม่ได้หรือตรวจได้ไม่ครบ</h3>
          {others.map((id) => <div key={id}><p>{productName(id)}</p><div className="flex flex-col gap-1 text-sm text-muted-foreground">{whyNot(id)}</div></div>)}
        </section>}
        <p className="text-sm">เรื่องที่ตรวจได้ไม่ครบไม่กั้นการขาย ไม่แน่ใจให้ถามเภสัชกรก่อนส่งยา</p>
      </div>
    </details>
  )
}
