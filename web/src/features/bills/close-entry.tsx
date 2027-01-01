import { useContext, useEffect, useRef, useState } from 'react'
import type { BillQueueEntry } from '@/api/api.gen.schemas'
import { closeBillQueueEntry } from '@/api/sale'
import { inTime, resultOf } from '@/ui/answers'
import { Button } from '@/ui/button'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { formatDateTime } from '@/ui/dates'
import { TextField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'
import { List, Part } from '@/ui/part'
import { Saving } from '@/ui/saving'
import { UNKNOWN } from '@/ui/unknown'
import { BillLabels } from './bill-labels'
import { BillReasons } from './bill-reasons'
import { addedTo, countsOf, entryName, factsOf, hasRecorded, isOnlyReturns, keptWords, lineWords, mayHaveMoreReturns, returnsIn, wordsIn } from './queue-entry'
import { partyWords } from './queue-words'

/** What came of it. isGone: the ref of what does not wait any more. */
export type Came = { kind: 'done' | 'warn' | 'unknown'; title: string; text: string; isGone?: string }

/** In milliseconds. A press sooner is the second one of a double click, meant for what was there before. */
const quickestReader = 600
/** The first four come only after the server looked at the entry (closeEntry in internal/modules/sale/close.go). The last would have come to the same request before too. */
const looked = ['own_bill', 'entry_changed', 'entry_closed', 'not_found', 'invalid']

type Props = {
  entry: BillQueueEntry
  seesCosts: boolean
  seesPeople: boolean
  seesHealth: boolean
  mayClose: boolean
  onBill: ((id: number) => void) | undefined
  /** Null: it is not there any more. Undefined: it could not be loaded. */
  onFind: (was: BillQueueEntry) => Promise<BillQueueEntry | null | undefined>
  onOnlyOwn: () => void
  onNoRight: () => void
  onClose: (came?: Came) => void
  focusAfter: () => HTMLElement | null
}

/** Not while the entry is being closed: whoever left would not learn what came of it. */
const OpenBill = ({ onClick }: { onClick: () => void }) => <div><Button variant="outline" size="sm" busy={useContext(Saving)} onClick={onClick}>เปิดบิลนี้</Button></div>

/** Closes only what stands here when somebody presses. What came since is shown first, and never closed by itself. */
export function CloseEntry({ entry, seesCosts, seesPeople, seesHealth, mayClose, onBill, onFind, onOnlyOwn, onNoRight, onClose, focusAfter }: Props) {
  const [shown, setShown] = useState(entry)
  const [added, setAdded] = useState<string[]>()
  const [reason, setReason] = useState('')
  const [wrong, setWrong] = useState<string>()
  const [refused, setRefused] = useState<{ title: string; text: string }>()
  const [isUnsure, setIsUnsure] = useState(false)
  const [isMissing, setIsMissing] = useState(false)
  /** How often it turned out to be another one than what stands here. What was read of it goes then, also when the new one does not come. */
  const [changes, setChanges] = useState(0)
  const notes = useRef<HTMLDivElement>(null)
  // On a small screen somebody has scrolled down to the button.
  useEffect(() => { if (refused || isUnsure || added) notes.current?.scrollIntoView({ block: 'start' }) }, [refused, isUnsure, added])
  /** The page is closed or the screen is locked: another person may use the device by now. */
  const isGone = useRef(false)
  useEffect(() => { isGone.current = false; return () => { isGone.current = true } }, [])
  const shownAt = useRef(-Infinity)

  const name = entryName(shown)
  const notClosed = `ยังไม่ได้ปิดรายการ ${name}`
  async function confirm() {
    if (performance.now() - shownAt.current < quickestReader) return
    setRefused(undefined)
    if (!reason.trim()) return setWrong('ใส่เหตุผลก่อน เช่น ดูแล้วพบอะไร')
    setWrong(undefined)
    const answer = await closeBillQueueEntry({ ref: shown.ref, reason: reason.trim() }, { signal: inTime() }).catch(() => undefined)
    if (isGone.current) return
    if (answer?.status === 200) return onClose({ kind: 'done', title: `ปิดรายการแล้ว: ${name}`, text: partyWords(answer.data.isByParty), isGone: shown.ref })
    const { isUnsure: isLost, problem } = resultOf(answer)
    if (isLost) return setIsUnsure(true)
    if (problem.code === 'forbidden') return onNoRight()
    if (problem.code === 'entry_closed' || problem.code === 'not_found') return onClose({ kind: 'warn', title: `ไม่ได้ปิดรายการ ${name} ครั้งนี้`, text: `${problem.message} ถ้ามีของเพิ่มหลังจากนั้น รายการจะขึ้นในคิวอีกครั้ง`, isGone: shown.ref })
    if (problem.code === 'own_bills_only') onOnlyOwn()
    const isKnown = !isUnsure || looked.includes(problem.code ?? '')
    if (isKnown) setIsUnsure(false) // what was sent before had not closed it
    if (problem.code !== 'entry_changed') {
      setWrong(problem.fields?.find(({ field }) => field === 'reason')?.message)
      return setRefused({ title: problem.code === 'own_bills_only' ? 'คุณปิดรายการไม่ได้' : isKnown ? notClosed : 'ส่งอีกครั้งไม่สำเร็จ', text: problem.fields?.find(({ field }) => field === 'ref')?.message ?? problem.message ?? '' })
    }
    setChanges((n) => n + 1)
    const now = await onFind(shown)
    if (isGone.current) return
    if (now === null) setIsMissing(true)
    if (!now || now.ref === shown.ref) return setRefused({ title: notClosed, text: now === null ? 'รายการเปลี่ยนไปแล้ว และหาในคิวที่โหลดใหม่ไม่พบ คัดลอกเหตุผลไว้ก่อนได้ แล้วปิดกล่องนี้เพื่อโหลดคิวใหม่ ถ้ายังไม่เห็นให้กดดูเพิ่ม เพราะอาจเลื่อนไปหน้าถัดไป' : 'รายการมีของเพิ่มหลังเปิดดู แต่โหลดของล่าสุดไม่ได้ กดปิดอีกครั้งเพื่อลองโหลดใหม่' })
    setAdded(addedTo(shown, now))
    setShown(now)
    shownAt.current = performance.now()
  }
  const cancel = () => onClose(isUnsure ? { kind: 'unknown', title: `ไม่ทราบว่าปิดรายการ ${name} แล้วหรือยัง`, text: 'ถ้ายังอยู่ในคิวที่โหลดใหม่ แปลว่ายังมีเรื่องที่ไม่ได้ปิด' }
    : isMissing ? { kind: 'warn', title: notClosed, text: 'รายการเปลี่ยนไปแล้ว ให้ดูใหม่ในคิว ถ้าไม่เห็นให้กดดูเพิ่ม' } : undefined)

  const { billId, lastClosing, kept, lines, reasons } = shown
  const unseen = shown.lineCount - lines.length
  const [isReturn, isRecorded, returns] = [isOnlyReturns(shown), hasRecorded(shown), returnsIn(shown)]
  const ofBill = lines.map((each) => ({ ...each, whys: reasons.filter(({ line, returnNo }) => line === each.line && !returnNo).map(({ why }) => why) })).filter(({ line: at, whys }) => whys.length > 0 || !reasons.some(({ line }) => line === at))
  const canClose = mayClose && !isMissing
  /** As in closeEntry of the server: what the stock lacked stays, as it waits for a lot and not for somebody here. */
  const leavesShort = countsOf(shown).map(([why]) => why).toSorted().join(' ') === 'below_cost short'
  return (
    <ConfirmDialog startAtTop title={`ตรวจรายการ ${name}`} confirm={canClose ? 'ปิดรายการนี้' : undefined} cancel={canClose ? 'ยังไม่ปิด' : 'ปิดกล่องนี้'} focusAfter={focusAfter} onConfirm={confirm} onCancel={cancel}>
      <div ref={notes} role="status" className="flex flex-col gap-3 empty:hidden">
        {isUnsure && <Notice quiet kind="unknown" title="ไม่ทราบว่าปิดแล้วหรือยัง">ไม่ได้คำตอบจากเซิร์ฟเวอร์ {canClose ? 'กดปิดอีกครั้งได้ ผลไม่ซ้ำ' : 'ให้โหลดคิวใหม่เพื่อดูว่ายังอยู่หรือไม่'}</Notice>}
        {refused && <Notice quiet kind="block" title={refused.title}>{refused.text}</Notice>}
        {added && !refused && !isUnsure && <Notice quiet kind="warn" title={`${notClosed} เพราะมีของเพิ่มหลังเปิดดู`}>ที่เห็นคือของล่าสุด{added.length > 0 && ` ที่เพิ่มหรือเปลี่ยนคือ ${added.map((why) => wordsIn(shown, why)[0]).join(' · ')}`} ดูใหม่แล้วกดปิดอีกครั้ง</Notice>}
      </div>
      {isRecorded && <Notice kind="warn" title="มีใบคืนรหัสเดียวกันบันทึกไว้แล้ว ต้องเทียบก่อน">ฉบับนี้เนื้อหาไม่เหมือนใบที่บันทึกไว้ อาจเป็นการคืนครั้งเดียวกัน ของและเงินอาจอยู่ในระบบแล้ว การปิดรายการไม่เปลี่ยนใบที่บันทึกไว้</Notice>}
      {isReturn && !isRecorded && <Notice kind="warn" title="ยังไม่ได้บันทึกเป็นใบคืน">ของยังไม่เข้า Stock และเงินที่จ่ายลูกค้าไปยังไม่อยู่ในยอดรอบขาย การปิดรายการไม่ทำให้เป็นใบคืน</Notice>}
      {shown.billId === null && !isReturn && <Notice kind="warn" title="ยังไม่เป็นบิล และยังไม่ตัด Stock">เซิร์ฟเวอร์เก็บของที่เครื่องส่งมาไว้ให้ดูเท่านั้น การปิดรายการไม่ทำให้เป็นบิล และไม่ตัด Stock ให้</Notice>}
      <List rows={[...factsOf(shown), ['เซิร์ฟเวอร์ได้รับ', formatDateTime(shown.receivedAt)]]} />
      {billId !== null && onBill && <OpenBill onClick={() => onBill(billId)} />}
      {lastClosing && <Notice kind="warn" title={`เคยปิดเมื่อ ${formatDateTime(lastClosing.at)} โดย ${lastClosing.by ?? UNKNOWN}`}>{partyWords(lastClosing.isByParty)} · ที่เห็นตอนนี้คือส่วนที่ครั้งนั้นไม่ได้ปิด{seesCosts && ' อาจมาเพิ่มทีหลัง หรือเป็นเรื่องทุนที่คนปิดไม่มีสิทธิ์เห็น'}</Notice>}
      <Part title={`เรื่องที่ต้องดู การปิดจะปิด${leavesShort ? 'เฉพาะเรื่องต่ำกว่าทุน' : 'ทั้งหมดนี้'}`}>
        {leavesShort && <p>เรื่องของในระบบไม่พอไม่ถูกปิด คนที่มีสิทธิ์รับเข้าทำต่อที่แท็บค้างรับเข้าในหน้าใบรับ</p>}
        <ul className="flex flex-col gap-3">
          {countsOf(shown).map(([why, where]) => <li key={why}><p className="font-semibold wrap-anywhere">{wordsIn(shown, why)[0]}</p><p className="text-sm text-muted-foreground">{where} · {wordsIn(shown, why)[1]}</p></li>)}
        </ul>
        {unseen > 0 && <Notice kind="warn" title={`อีก ${unseen.toLocaleString('en-US')} บรรทัดไม่ได้แสดง และจะถูกปิดด้วย${leavesShort ? ' เฉพาะเรื่องต่ำกว่าทุน' : ''}`}>บิลใหญ่เกินกว่าจะแสดงครบ เหตุของทุกบรรทัดนับรวมไว้ข้างบนแล้ว{mayHaveMoreReturns(shown) && ' แต่อาจมีใบคืนที่ไม่ได้แสดงที่นี่ เปิดบิลดูใบคืนให้ครบก่อนปิด'}</Notice>}
      </Part>
      {kept.length > 0 && <Part title={isRecorded ? 'ฉบับที่เครื่องส่งมา และไม่เหมือนใบที่บันทึกไว้' : `ของที่เครื่องส่งมาและไม่ได้เป็น${isReturn ? 'ใบคืน' : 'บิล'}`}><ul className="flex list-disc flex-col gap-2 pl-5 text-md wrap-anywhere">{kept.map((each, i) => <li key={i}>{wordsIn(shown, each.why)[0]} · {keptWords(each)}</li>)}</ul></Part>}
      {returns.length > 0 && (
        <Part title="ใบคืนที่มีเรื่องต้องดู">
          <ul className="flex flex-col gap-2 text-md wrap-anywhere">{returns.map(({ no, cash, about }) => <li key={no}>ใบคืน {no} · เงินสดที่จ่าย {cash}{about.map((each) => <span key={each} className="block text-sm text-muted-foreground">{each}</span>)}</li>)}</ul>
        </Part>
      )}
      {ofBill.length > 0 && (
        <Part title="บรรทัดที่มีเรื่องต้องดู">
          <ul className="flex flex-col gap-2 text-md wrap-anywhere">
            {ofBill.map((each) => <li key={each.line}>บรรทัดที่ {each.line} · {lineWords(each)}<span className="block text-sm text-muted-foreground">{each.whys.map((why) => wordsIn(shown, why)[0]).join(' · ')}</span></li>)}
          </ul>
        </Part>
      )}
      {billId === null && shown.hasGateReasons && <BillReasons key={`reasons ${changes} ${shown.ref}`} of={{ entry: shown.ref, count: shown.gateReasonCount, mayBeOfOther: kept.length > 1 || !!lastClosing }} has seesHealth={seesHealth} rights={`${seesHealth} ${changes}`} />}
      {!isReturn && <BillLabels key={shown.ref} of={shown.billId === null ? { entry: shown.ref } : { bill: shown.billId, no: shown.no }} rights={`${seesPeople}`} />}
      {mayClose && <TextField label="เหตุผลที่ปิด" hint="บอกว่าดูแล้วพบอะไร ไม่เกิน 200 ตัวอักษร · อย่าใส่ชื่อหรือข้อมูลของลูกค้า" autoComplete="off" maxLength={200} error={wrong} value={reason} onChange={setReason} readOnly={isUnsure || isMissing} />}
    </ConfirmDialog>
  )
}
