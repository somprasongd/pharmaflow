import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { BillReturn, BillReturnable, BillReturnedLineCondition, BillReturnPaid } from '@/api/api.gen.schemas'
import { returnStore, type Outcome, type Untold } from '@/local/return-store'
import { openStore, type Failed } from '@/local/store'
import { Button } from '@/ui/button'
import { formatDate, formatDateTime } from '@/ui/dates'
import { bahtOf } from '@/ui/money'
import { Notice } from '@/ui/notice'
import { called, satang } from '@/ui/said'
import { UNKNOWN } from '@/ui/unknown'
import { methods } from './bill-words'
import { qtyWords, type Unit } from './return-money'

// What came of a return, for whoever gives the money (test/scenarios/BIL-03.md, from S50 on). Only what is returned may be paid, and only once.

/** Whoever gives money back here. */
export interface Giver { staffId: number; shopId: number; now: () => number }
type Store = ReturnType<typeof returnStore>
/** untold: undefined until it was read. */
export interface Returns { store: () => Store | undefined; untold: Untold[] | undefined; failed: Failed | undefined }

/** What this device asked for and nobody was told of, as it is now. */
export function useReturns(isOn: boolean): Returns {
  const [is, setIs] = useState<Untold[] | Failed>()
  const store = useRef<Store>(undefined)
  useEffect(() => {
    if (!isOn) return
    const opened = openStore()
    const its = store.current = returnStore(opened)
    let last = 0
    const stop = its.watch(() => { const n = ++last; void its.untold().then((now) => { if (n === last) setIs(now) }) })
    return () => { last = -1; stop(); store.current = undefined; opened.db.close() }
  }, [isOn])
  const failed = is && 'is' in is ? is : undefined
  return { store: () => store.current, untold: failed ? undefined : is as Untold[] | undefined, failed }
}

const wayOf = ({ method, channel }: BillReturnPaid) => called(channel) || (methods.find(([each]) => each === method)?.[1] ?? `วิธี${UNKNOWN}`)
export const waysOf = (payments: BillReturnPaid[]) => payments.map((each) => `${wayOf(each)} ${satang(each.amountSatang)}`).join(' + ')
export const lotName = ({ lotNo, expiresOn, isExpired }: BillReturnable['lots'][number]) => `Lot ${called(lotNo) || UNKNOWN} หมดอายุ ${formatDate(expiresOn)}${isExpired ? ' (หมดอายุแล้ว)' : ''}`
export const conditions: [BillReturnedLineCondition, string][] = [['unchecked', 'ยังไม่ตรวจ'], ['sellable', 'ขายต่อได้'], ['unsellable', 'ขายต่อไม่ได้']]
/** One return of before. */
export function Before({ its: { no, at, receivedAt, staffId, staffName, amountSatang, isVoid, reason, isReasonUnknown, lines, payments }, goods, lotOf }: { its: BillReturn; goods: (line: number) => { name: string; unit: Unit }; lotOf: (line: number, lotId: number) => BillReturnable['lots'][number] | undefined }) {
  return (
    <li>
      <span className="font-semibold">{no}{isVoid && ' (ยกเลิกทั้งบิล)'}</span> · {at ? formatDateTime(at) : `${UNKNOWN}เวลาที่คืน (เซิร์ฟเวอร์ได้รับ ${receivedAt ? formatDateTime(receivedAt) : UNKNOWN})`} · {called(staffName) || (staffId === null ? `${UNKNOWN}คนคืน` : `${UNKNOWN}ชื่อ (เลข ${staffId})`)} · คืนเงิน {satang(amountSatang)}{payments.length > 0 && ` (${waysOf(payments)})`}
      {lines.map(({ line, lotId, qty, condition }, i) => { const [{ name, unit }, lot] = [goods(line), lotOf(line, lotId)]; return <span key={i} className="block text-sm">{name} {qtyWords(qty, unit)} · {lot ? lotName(lot) : `Lot ${UNKNOWN}`} · {conditions.find(([each]) => each === condition)?.[1] ?? UNKNOWN}</span> })}
      {(reason || isReasonUnknown) && <span className="block text-sm">เหตุผล: {called(reason ?? '') || UNKNOWN}</span>}
    </li>
  )
}

/** What this device refuses by itself. The server says the rest in its own words. */
const own: Record<string, string> = {
  wrong: 'ข้อมูลที่จะส่งไม่ถูกต้อง โหลดหน้านี้ใหม่แล้วลองอีกครั้ง', other_till: 'เบราว์เซอร์นี้เปลี่ยนสาขาหรือเครื่องไปแล้ว โหลดหน้านี้ใหม่',
  look_first: 'มีการคืนของบิลนี้ที่ยังไม่ได้รับทราบผล ปิดหน้าต่างนี้แล้วดูผลนั้นก่อน', still_sending: 'ใบคืนของบิลนี้ที่ทำตอนเน็ตหลุดยังส่งไม่ถึงเซิร์ฟเวอร์ รอให้ส่งเสร็จแล้วลองใหม่',
  waits_for_people: 'เครื่องนี้คืนเงินของบิลนี้ตอนเน็ตหลุดไปแล้ว และใบนั้นรอคนตรวจในคิวตรวจบิล ดูใบนั้นก่อน ถ้าตรวจแล้วและลูกค้าคืนของเพิ่มจริง กดคืนอีกครั้ง',
  number_unknown: 'ไม่ทราบเลขลำดับของเครื่องนี้ ต่อเซิร์ฟเวอร์แล้วเปิดหน้าขายหนึ่งครั้ง แล้วลองใหม่',
}
export const whyRefused = ({ because: { code, message, fields, line } }: Extract<Outcome, { is: 'refused' }>) =>
  [line && !message?.includes(`${line}`) && `รายการที่ ${line}`, own[code] ?? message ?? `เซิร์ฟเวอร์ไม่รับ (${code}) เปิดบิลใหม่แล้วดูอีกครั้ง`, ...(fields ?? []).map((each) => each.message)].filter(Boolean).join(' · ')
const whyUnknown: Partial<Record<Extract<Outcome, { is: 'unknown' }>['because'], string>> = {
  not_in: 'เซิร์ฟเวอร์ไม่รู้ว่าใครใช้เครื่องอยู่ ล็อกจอแล้วใส่ PIN ใหม่', server_error: 'เซิร์ฟเวอร์มีปัญหา', newer_page: 'มีหน้าโปรแกรมรุ่นใหม่กว่าเปิดอยู่ โหลดหน้านี้ใหม่',
  no_room: 'ที่เก็บในเครื่องนี้เต็ม', storage: 'อ่านหรือเขียนที่เก็บในเครื่องนี้ไม่ได้',
}
/** Also when nothing was sent. */
export const whyNotKnown = ({ because }: Extract<Outcome, { is: 'unknown' }>) => whyUnknown[because] ?? 'ยังไม่ได้คำตอบจากเซิร์ฟเวอร์ ดูว่าต่อเซิร์ฟเวอร์ได้หรือไม่'

type ToldProps = { its: Omit<Untold, 'id'>; /** Whoever pressed is still here, so nobody can have given the money yet. */ isFresh?: boolean; onSeen: () => Promise<unknown> | undefined; children?: ReactNode }
/** One return, and what to do with the money. children: more buttons. */
export function Told({ its: { at, amountSatang, cashSatang, over, outcome }, isFresh, onSeen, children }: ToldProps) {
  const [notKept, setNotKept] = useState(false)
  const [busy, setBusy] = useState(false)
  const seen = async () => { setBusy(true); const is = await onSeen(); setBusy(false); setNotKept(typeof is === 'object' && is !== null && 'is' in is) }
  const actions = (words: string) => <>{outcome.is !== 'unknown' && <Button variant="outline" busy={busy} onClick={() => void seen()}>{words}</Button>}{children}{notKept && <span role="alert">จดในเครื่องนี้ไม่ได้ ลองกดอีกครั้ง</span>}</>
  const when = !isFresh && <p>กดคืนเมื่อ {formatDateTime(new Date(at).toISOString())} ยอดคืน {bahtOf(amountSatang)} บาท</p>
  if (outcome.is === 'refused') return <Notice kind="block" title="ไม่ได้คืน ห้ามจ่ายเงิน" actions={actions('รับทราบ')}>{when}{whyRefused(outcome)}</Notice>
  if (outcome.is === 'unknown') return <Notice kind="unknown" title="ยังไม่รู้ว่าคืนแล้วหรือไม่ ห้ามจ่ายเงินจนกว่าจะรู้ผล" actions={actions('')}>{when}{whyNotKnown(outcome)} · โปรแกรมถามต่อเองจนรู้ผล ผลจะขึ้นที่หน้าบิลนี้</Notice>
  if (!amountSatang) return <Notice kind="warn" title="คืนสินค้าแล้ว ไม่มีเงินต้องคืน" actions={actions('รับทราบ')}>{when}เลขใบคืน {outcome.no}</Notice>
  const parts = [cashSatang > 0 && `เงินสด ${bahtOf(cashSatang)} บาท`, amountSatang > cashSatang && `วิธีอื่นที่ไม่ใช่เงินสด ${bahtOf(amountSatang - cashSatang)} บาท`].filter(Boolean).join(' และ ')
  return (
    <Notice kind="warn" title={isFresh ? `คืนแล้ว ให้เงินลูกค้า ${bahtOf(amountSatang)} บาท` : `คืนแล้ว จ่ายเงินลูกค้า ${bahtOf(amountSatang)} บาทไปแล้วหรือยัง`} actions={actions('จ่ายแล้ว')}>
      {when}<p>{parts} · เลขใบคืน {outcome.no}</p>
      {!isFresh && <p>อาจจ่ายไปแล้ว ถามคนที่กดคืนก่อน ถ้ายังไม่ได้จ่าย ให้จ่ายแล้วจึงกด</p>}
      {over && cashSatang > 0 && <p className="font-semibold">{over === 'closed' ? 'เงินสดนี้เป็นของรอบขายที่ปิดไปแล้ว แจ้งคนที่นับเงินรอบนั้น'
        : 'เงินสดนี้เป็นของรอบขายที่ตัดยอดไปแล้ว ไม่ใช่ของรอบที่เปิดอยู่ แจ้งคนที่นับเงิน ถ้านับเงินของรอบที่เปิดอยู่ไปก่อนรู้ผลนี้ จ่ายแล้วเงินจะน้อยกว่าที่ควรมีเท่านี้ บอกเป็นเหตุผลตอนปิดรอบ'}</p>}
    </Notice>
  )
}
