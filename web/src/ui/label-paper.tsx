import { useEffect, useLayoutEffect, useReducer, useRef, type ReactNode, type Ref } from 'react'
import { fieldWords, type LabelLineField } from '@/local/label-words'

/** What stands on one label. Empty: nobody knows, and there is a line to write it on. */
export interface OnLabel { shop: string; address: string; phone: string; day: string; taker: string; drug: string; generic: string; strength: string; quantity: string; texts: Record<LabelLineField, string>; pharmacist: string }

/** In pt, the first one that fits. Smaller than the last one is hard to read on paper. */
const sizes = [10, 9.5, 9, 8.5, 8, 7.5, 7]
export const smallest = sizes.at(-1)!
/** A hand needs more room than print. Only the smallest letters go without, before anything is too long. */
const look = (size: number) => ({ fontSize: `${size}pt`, '--room': size > smallest ? '.6em' : '0em' })
/** null: it does not fit at all. */
function fitIn(box: HTMLElement) {
  for (const size of sizes) {
    box.style.fontSize = look(size).fontSize
    box.style.setProperty('--room', look(size)['--room'])
    if (box.scrollHeight <= box.clientHeight && box.scrollWidth <= box.clientWidth) return size
  }
  return null
}

/** With a line to write on when there is nothing. */
const Said = ({ name, isNamed, children }: { name: string; isNamed?: boolean; children: string }) =>
  children ? <span className="min-w-0">{isNamed && `${name} `}{children}</span> : <span data-blank className="flex min-w-[9em] flex-1 gap-[.3em] pt-(--room)">{name}<span className="flex-1 border-b border-dotted border-current" /></span>
const Row = ({ className = '', children }: { className?: string; children: ReactNode }) => <div className={`flex flex-wrap items-end justify-between gap-x-[.8em] has-data-blank:grow ${className}`}>{children}</div>

/** One label of 70 by 50 mm, black on white: the same on the screen and on paper. */
export function LabelPaper({ on: { texts, ...on }, size, box }: { on: OnLabel; size: number; box?: Ref<HTMLDivElement> }) {
  return (
    <div className="h-[50mm] w-[70mm] overflow-hidden px-[2mm] py-[1.5mm]">
      <div ref={box} style={look(size)} className="flex h-full flex-col leading-[1.3] wrap-anywhere">
        <Row><span className="flex min-w-0 flex-1 font-semibold"><Said name="ชื่อร้าน">{on.shop}</Said></span><Said name="โทร" isNamed>{on.phone}</Said></Row>
        <Row className="border-b border-current pb-[.2em]"><Said name="ที่อยู่ร้าน">{on.address}</Said></Row>
        <Row className="pt-[.2em]"><Said name="ชื่อผู้รับยา" isNamed>{on.taker}</Said><Said name="วันที่" isNamed>{on.day}</Said></Row>
        <Row className="items-baseline"><span className="min-w-0 text-[1.15em] font-semibold">{on.drug}</span><Said name="จำนวน" isNamed>{on.quantity}</Said></Row>
        <Row>{on.generic && <span className="min-w-0">{on.generic}</span>}<Said name="ความแรง" isNamed>{on.strength}</Said></Row>
        <Row><Said name={fieldWords.used_for} isNamed>{texts.used_for}</Said></Row>
        <Row className="justify-start! font-semibold"><Said name={fieldWords.dose} isNamed>{texts.dose}</Said><Said name={fieldWords.frequency}>{texts.frequency}</Said>{texts.meal && <span className="min-w-0">{texts.meal}</span>}</Row>
        <Row><Said name={fieldWords.warning} isNamed>{texts.warning}</Said></Row>
        {/* The letters reach a little out of their line, and here that would count as too long. */}
        <Row className="mt-auto pt-[3mm] pb-[.2em]"><Said name="เภสัชกร">{''}</Said>{on.pharmacist && <span className="min-w-0">({on.pharmacist})</span>}</Row>
      </div>
    </div>
  )
}

/** On the screen, as large as on paper. onFit: the size that it fits in, or null, each time that it is drawn. */
export function LabelPreview({ on, size, onFit }: { on: OnLabel; size: number | null; onFit: (size: number | null) => void }) {
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => { onFit(fitIn(box.current!)) })
  // Measured again with the letters that it is printed in: until they are here, others stand there.
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    const { fonts } = document as Partial<Document>
    fonts?.addEventListener('loadingdone', redraw)
    return () => fonts?.removeEventListener('loadingdone', redraw)
  }, [])
  return <div role="group" aria-label={`ตัวอย่างฉลาก ${on.drug} 70×50 มม.`} className="paper-preview w-fit shrink-0 border border-border"><LabelPaper on={on} size={size ?? smallest} box={box} /></div>
}
