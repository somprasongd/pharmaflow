import type { BillPayMethod, Shift, ShiftAck, ShiftElsewhere, ShiftEvent, ShiftReturns, ShiftUnsure } from '@/api/api.gen.schemas'
import { formatDateTime, isReady } from '@/ui/dates'
import { called, satang } from '@/ui/said'
import { UNKNOWN } from '@/ui/unknown'

// What the list of shifts and one shift say (test/scenarios/PAY-03.md, from S100 on). A field that is not there is of who may not see it, and
// nobody hears of it. Null is what nobody knows, and is never 0. shift-words.test.ts fails when the server has a word that is not here.

export const count = (n: number) => n.toLocaleString('en-US')
export const personOf = (id: number | null, name: string | null) => called(name) || (id === null ? UNKNOWN : `${UNKNOWN}ชื่อ (เลข ${id})`)
/** Two devices may have one name when one of them was revoked. */
export const deviceOf = ({ deviceName, deviceCode }: Pick<Shift, 'deviceName' | 'deviceCode'>) => `${called(deviceName) || `${UNKNOWN}ชื่อเครื่อง`} (${deviceCode})`

const backBy: Record<BillPayMethod, string> = { cash: 'เงินสด', promptpay: 'พร้อมเพย์', transfer: 'โอน', card: 'บัตร', other: 'อื่น ๆ' }
/** What customers got back, each way by itself, as only cash is of the drawer. */
export const returnedWords = ({ count: n, unknownCount = 0, paid }: ShiftReturns) => `${paid.map(({ method, amountSatang }) => `${backBy[method] ?? `วิธี${UNKNOWN}`} ${satang(amountSatang)}`).join(' · ') || (unknownCount ? `${UNKNOWN}ยอดเงิน` : 'ไม่มีเงินคืน')} (${count(n)} ใบคืน${unknownCount ? ` ไม่ทราบเงินที่คืนครบ ${count(unknownCount)} ใบ` : ''})`

type Words = [what: string, next: string]
const askThem = 'ถามคนที่ใช้เครื่องนั้นตามเวลาที่บันทึก'
const tellHelp = 'แจ้งคนที่ดูแลระบบ'
const waitForIt = 'ต่อเน็ตให้เครื่องนั้นแล้วรอให้ส่งครบ ถ้าเครื่องถูกเพิกถอนแล้ว จะไม่มีมาเพิ่ม'
const compare = 'เปิดดูทุกเหตุการณ์ของรอบ แล้วถามคนที่ใช้เครื่องนั้น'

/** Why somebody has to look at a shift or at one thing that happened in it. */
const looks: Record<string, Words> = {
  not_opened: ['เซิร์ฟเวอร์ยังไม่ได้รับรายการเปิดรอบ', waitForIt],
  opened_again: ['รอบนี้ถูกเปิดมากกว่าหนึ่งครั้ง', compare],
  closed_again: ['รอบนี้ถูกปิดหรือตัดยอดมากกว่าหนึ่งครั้ง อาจมีเงินที่นับอีกยอด', compare],
  overlap: ['เครื่องเปิดรอบใหม่ทั้งที่รอบก่อนยังไม่ปิด', 'ดูรอบก่อนและรอบถัดไปของเครื่องนี้คู่กัน'],
  before_open: ['มีรายการที่เกิดก่อนเปิดรอบ', compare],
  after_close: ['มีรายการที่เกิดหลังปิดหรือตัดยอดรอบ', compare],
  order_unknown: ['บอกไม่ได้ว่าเงินเข้า–ออกหรือการนับเกิดก่อนหรือหลังปิดหรือตัดยอดรอบ', compare],
  time_wrong: ['เวลาที่เครื่องบันทึกใช้ไม่ได้', 'ดูว่านาฬิกาของเครื่องนั้นตรงหรือไม่'],
  staff_unknown: ['ไม่บอกว่าใครทำ', askThem],
  staff_not_here: ['คนที่ทำไม่ใช่คนของสาขานี้ตอนนั้น หรือไม่รู้ว่าเป็นใคร', askThem],
  staff_closed: ['คนที่ทำถูกปิดใช้งานไปแล้วตอนนั้น', 'ถามว่าใครใช้ชื่อนี้ตามเวลาที่บันทึก'],
  staff_changed: ['มีคนแก้ข้อมูลหรือสิทธิ์ของคนที่ทำหลังจากนั้น จึงตรวจสิทธิ์ไม่ได้', 'ดูเองว่าตอนนั้นคนนี้ทำได้หรือไม่'],
  staff_no_right: ['คนที่ทำไม่มีสิทธิ์ทำตอนนั้น', 'ถามว่าใครใช้เครื่องนั้น และดูสิทธิ์ที่หน้าพนักงาน'],
  reason_missing: ['เงินเข้าหรือออกไม่มีเหตุผล', 'ถามคนที่บันทึก'],
  pieces_other: ['ธนบัตรและเหรียญที่นับรวมแล้วไม่เท่ายอดที่บันทึก', 'ถามคนที่นับว่ายอดใดถูก'],
  cut_other: ['เวลาตัดยอดไม่ตรงกับเวลาปิดยอดที่ตั้งไว้ตอนนี้ อาจเป็นเพราะมีคนแก้เวลาหลังเครื่องหลุดเน็ต', 'ดูเวลาปิดยอดในหน้าตั้งค่า "ร้าน เครื่อง และระบบ" ไม่ได้แปลว่าคนขายทำผิด'],
  staff_not_unlocked: ['ยังไม่พบว่าคนที่ทำปลดล็อกเครื่องอยู่ตอนนั้น', `${askThem} อาจลืมสลับคนก่อนบันทึก`],
  staff_pin_wrong: ['PIN ที่ใช้ปลดล็อกเครื่องตอนเน็ตหลุดก่อนหน้านั้นไม่ผ่านการตรวจ', `${askThem} และดูว่าคนที่ทำเพิ่งเปลี่ยน PIN หรือไม่`],
  staff_in_pause: ['ปลดล็อกเครื่องระหว่างที่ PIN ถูกพัก', askThem],
  staff_unproven: ['ยังยืนยันไม่ได้ว่าคนที่ทำใช้เครื่องอยู่ตอนนั้น', `ดูว่าเครื่องยังมีของรอส่งหรือไม่ แล้ว${askThem}`],
  counted_again: ['มีคนนับเงินของรอบนี้ซ้ำหลังตัดยอด ใช้ยอดที่นับครั้งแรก', 'ถามคนที่นับว่ายอดใดถูก'],
  count_skipped: ['รอบก่อนหน้านี้ยังรอนับ เงินที่ควรมีของรอบนี้จึงรวมเงินของรอบนั้นด้วย', 'นับรอบที่ค้างที่เครื่องขาย จะนับรวมกับรอบนี้'],
  count_unproven: ['มีคนนับแล้ว แต่บอกไม่ได้ว่าเป็นเงินของรอบนี้เท่าไร', compare],
  count_not_before: ['ปิดรอบนี้พร้อมนับเงินให้รอบอื่น ไม่ใช่รอบที่ตัดยอดก่อนหน้ารอบนี้ จึงไม่รู้เงินเริ่มต้นและผลต่างของรอบนี้', 'ถ้ารอบก่อนหน้ายังรอนับ ให้นับที่เครื่องขาย แล้วยอดจะคิดให้ใหม่ ถ้าไม่มีรอบรอนับ ให้ถามคนที่นับ'],
  count_other: ['มีการนับที่นี่ให้รอบที่เซิร์ฟเวอร์ไม่มี หรือยังไม่ได้รับว่าตัดยอด', waitForIt],
  unknown_fields: ['มีข้อมูลที่โปรแกรมบนเซิร์ฟเวอร์ไม่รู้จัก', 'ให้คนที่ดูแลระบบอัปเดตโปรแกรมให้เป็นรุ่นเดียวกัน'],
}
/** Why the sums may still change. The others are those of looks, without a count. */
const unsure: Record<string, (n: number) => Words> = {
  missing: (n) => [`รายการจากเครื่องยังมาไม่ครบ ขาด ${count(n)} รายการ อาจเป็นบิลหรือใบคืนที่ยังไม่ส่ง`, waitForIt],
  unread: (n) => [`มาถึงแล้ว ${count(n)} รายการ แต่อ่านไม่ได้ ซ้ำแต่เนื้อหาไม่ตรงกัน หรือเงินที่รับไม่ตรงกับยอดบิล`, `ดูคิวตรวจบิล ถ้าไม่มีในนั้นให้${tellHelp}`],
  clash: (n) => [`เครื่องใช้ลำดับเดียวกันกับหลายรายการ ${count(n)} ลำดับ`, tellHelp],
  series_not_given: (n) => [`${count(n)} รายการใช้ชุดเลขที่เซิร์ฟเวอร์ไม่เคยให้เครื่องนี้ อาจเป็นเพราะกู้คืนข้อมูล`, tellHelp],
  cash_unknown: (n) => [`${count(n)} รายการบอกไม่ได้ว่าเป็นเงินสดเท่าไร จึงยังไม่รวมในยอด`, 'เทียบกับใบเสร็จและเงินที่รับไว้จริง'],
  by_time: (n) => n > 0 ? [`บิลหรือใบคืน ${count(n)} ใบรู้ว่าอยู่รอบนี้จากเวลาเท่านั้น`, 'ดูว่านาฬิกาของเครื่องนั้นตรงหรือไม่']
    : ['เครื่องเปลี่ยนชุดเลข หรือส่งของที่ไม่บอกลำดับ จึงบอกไม่ได้ว่าอะไรอยู่ในรอบนี้บ้าง', compare],
}
const kept: Record<string, string> = { unreadable: 'อ่านไม่ได้', other_content: 'ซ้ำกับรายการเดิมแต่เนื้อหาไม่ตรงกัน' }

const its = <T,>(all: Record<string, T>, why: string) => (Object.hasOwn(all, why) ? all[why] : undefined)
const other = (why: string) => `เหตุที่หน้าจอนี้ยังไม่มีคำอธิบาย (${why})`
export const known = { looks: Object.keys(looks), unsure: Object.keys(unsure), kept: Object.keys(kept) }
/** These also tell a word from a later version: it is never left out. */
export const lookWords = (why: string): Words => its(looks, why) ?? [other(why), `โหลดโปรแกรมใหม่ หรือ${tellHelp}`]
export const unsureWords = ({ why, count: n }: ShiftUnsure): Words => its(unsure, why)?.(n) ?? lookWords(why)
export const keptWords = (why: string) => its(kept, why) ?? other(why)

/** What is to be looked at and is not already told as a reason why the sums are not certain. */
export const looksOf = ({ checks, cash }: Shift) => checks.filter((why) => !cash?.unsure.some((each) => each.why === why))

/** How it was opened when nobody said what was in the drawer, and that a count told it later. */
export const openNote = ({ openedAt, isByProgram, floatSatang, checks, cash }: Shift) =>
  floatSatang !== null || (openedAt === null && checks.includes('not_opened')) ? undefined
    : cash?.isFloatFromCount ? `ตอนเปิดรอบ${isByProgram ? 'ไม่มีคนนับ' : 'ไม่ได้ใส่ยอด'} เงินเริ่มต้นมาจากการนับทีหลัง` : isByProgram ? 'ไม่มีคนนับเงินเริ่มต้น' : 'ไม่ได้ใส่เงินเริ่มต้น'
export function openerOf({ openedById, openedByName, isByProgram, openedAtCut, checks }: Shift) {
  if (checks.includes('not_opened')) return 'ยังไม่ได้รับรายการเปิดรอบ'
  if (openedAtCut) return `เปิดต่อจากการตัดยอด ${formatDateTime(openedAtCut)}`
  const who = personOf(openedById, openedByName)
  return isByProgram ? `โปรแกรมเปิดให้ตอน ${who} รับเงิน` : who
}
/** Without cash nobody here knows whether a count told it later, so this says no more than that. */
export const floatWords = ({ floatSatang, openedAt, cash, differenceIn, floatFrom = differenceIn }: Shift) =>
  cash ? `${satang(cash.floatSatang)}${cash.isFloatFromCount ? floatFrom ? ` มาจากการนับ ที่ขาดหรือเกินก่อนนับอยู่ที่${cutShift(floatFrom)}` : ' มาจากการนับระหว่างรอบ เงินที่ขาดหรือเกินก่อนนับจึงไม่เห็น' : ''}`
    : floatSatang === null && openedAt !== null ? `${UNKNOWN}ตอนเปิด` : satang(floatSatang)

/** One that was counted with another says there what is not known. */
export const lacksFloat = (shift: Shift) => shift.cash?.floatSatang === null && !countedWith(shift)
const cutShift = ({ cutAt }: ShiftElsewhere) => `รอบที่ตัดยอด ${formatDateTime(cutAt)}`
/** Counted together with another shift after it was cut, so it has no sum of its own. */
export const countedWith = ({ countedInId, differenceIn }: Shift) => (countedInId && differenceIn ? `นับรวมกับ${cutShift(differenceIn)}` : undefined)

/** One that the device left behind may have been closed there, and the server only did not hear of it. */
export const stateOf = ({ isClosed, isPassed, cutAt, countedInId, unheardSince, heardAt }: Shift) => (countedInId ? 'นับแล้ว' : isClosed ? 'ปิดแล้ว' : isPassed ? cutAt ? 'ตัดยอดแล้ว ไม่ได้รับการนับ และนับที่เครื่องไม่ได้แล้ว' : 'ไม่ได้รับรายการปิด และปิดไม่ได้แล้ว' : unheardSince ? `ยังไม่ทราบว่านับแล้วหรือยัง เซิร์ฟเวอร์ไม่ได้ข่าวจากเครื่องตั้งแต่ ${formatDateTime(unheardSince)} · ${cutAt ? `ตัดยอดแล้ว ${formatDateTime(cutAt)}` : 'ถึงเวลาปิดยอด'}` : cutAt ? `รอนับ ตัดยอด ${formatDateTime(cutAt)}${heardAt ? ` · ตามข่าวล่าสุดจากเครื่องเมื่อ ${formatDateTime(heardAt)}` : ''}` : 'เปิดอยู่')
/** The reason is not there for who may not see it, and nobody hears of it. */
export const ackWords = ({ at, byId, byName, reason }: ShiftAck) => `${formatDateTime(at)} โดย ${personOf(byId, byName)}${reason === undefined ? '' : ` · เหตุผล: ${called(reason)}`}`
/** What was only known when somebody closed it. An open one is not unknown. */
export const whenClosed = ({ isClosed, isPassed, cutAt, unheardSince }: Shift, words: string) => (isClosed || isPassed || unheardSince ? words : cutAt ? 'ยังไม่นับ' : 'ยังไม่ปิด')
export const atClose = (shift: Shift, n: number | null) => countedWith(shift) ?? whenClosed(shift, satang(n))
/** Whoever closes it may leave this empty, so null is what they did and not something that went missing. Of a count that nobody can tell the sum of, the event in the other shift has it. */
export const removedWords = (shift: Shift) => countedWith(shift) ?? (shift.isClosed && shift.removedSatang === null ? (shift.countedInId && shift.checks.includes('count_unproven') ? UNKNOWN : 'ไม่ได้ใส่') : atClose(shift, shift.removedSatang))

/** That it matches is only said when nothing may change it. kind: that of the badge. */
export function differenceOf(shift: Shift, { differenceSatang: n, unsure: why }: NonNullable<Shift['cash']>): { kind?: 'done' | 'warn' | 'unknown'; words: string; now?: string } {
  const { isClosed, isPassed, cutAt, unheardSince } = shift
  const together = countedWith(shift)
  if (together) return { words: together }
  if (!isClosed && !isPassed && !unheardSince) return { words: cutAt ? 'ยังไม่นับ' : 'ยังไม่ปิด' }
  if (n === null) return { kind: 'unknown', words: UNKNOWN }
  const words = n === 0 ? 'ต่าง 0.00' : n < 0 ? `ขาด ${satang(-n)}` : `เกิน ${satang(n)}`
  if (why.length) return { kind: 'unknown', words: 'ยังไม่แน่', now: ` ตอนนี้${words}` }
  return n === 0 ? { kind: 'done', words: 'ตรง' } : { kind: 'warn', words }
}

/** What the device showed when it was closed and the server works out otherwise now. With null on either side there is nothing to compare. */
export const changedSince = ({ expectedSatang, netSatang, shownExpectedSatang, shownCashSatang }: NonNullable<Shift['cash']>) =>
  ([['เงินที่ควรมี', shownExpectedSatang, expectedSatang], ['เงินสดสุทธิ', shownCashSatang, netSatang]] as const)
    .flatMap(([name, shown, now]) => (shown === null || now === null || shown === now ? [] : [`${name} ตอนปิดเครื่องแสดง ${satang(shown)} ตอนนี้คิดได้ ${satang(now)}`]))

/** The server uses no count without an opening, or of another series, and nobody can count one that the device left behind. */
export const countHelps = ({ isClosed, isPassed, cutAt, unheardSince, cash }: Shift) => !isClosed && !isPassed && !cutAt && !unheardSince && !cash?.unsure.some(({ why }) => why === 'not_opened' || why === 'by_time')

const kinds: Record<string, string> = { open: 'เปิดรอบ', count: 'นับเงินระหว่างรอบ', cash_in: 'เงินเข้า', cash_out: 'เงินออก', close: 'ปิดรอบ', unused: 'ไม่ได้คืนของ จึงไม่ใช้ลำดับนี้', cut: 'ตัดยอด' }
export const kindOf = ({ kind, cutAt, isClosing }: ShiftEvent) => kind === 'settle' ? `นับเงินของรอบที่ตัดแล้ว ${isClosing ? 'แล้วปิดร้าน' : 'แล้วขายต่อ'}` : kind === 'open' && cutAt ? 'เปิดต่อจากการตัดยอด' : its(kinds, kind) ?? `${UNKNOWN}ว่าเป็นรายการใด (${called(kind)})`
export const notesOf = ({ kind, reason, pieces, shown, cutAt, removedSatang, checks }: ShiftEvent) => [
  ...(cutAt ? [`เวลาปิดยอด ${formatDateTime(cutAt)}`] : []),
  ...(removedSatang === undefined ? [] : [`นำออก ${satang(removedSatang)}`]),
  ...(reason === null ? [] : [`เหตุผล: ${called(reason)}`]),
  ...(pieces ? [`นับเป็น ${pieces.map(({ valueSatang, qty }) => `${satang(valueSatang)} × ${count(qty)}`).join(' · ') || UNKNOWN}`] : []),
  ...(kind === 'close' && shown ? [shown.expectedSatang === null ? 'เครื่องไม่ได้บอกเงินที่ควรมี' : `เครื่องแสดงว่าควรมี ${satang(shown.expectedSatang)}`, ...(shown.reason === null ? [] : [`${shown.expectedSatang === null ? 'หมายเหตุตอนปิด' : 'เหตุผลของผลต่าง'}: ${called(shown.reason)}`])] : []),
  ...checks.map((why) => lookWords(why).join(' · ')),
]

/** With the names of GET /api/shifts, and the shift that is open. closed: only false, those that nobody closed. waiting: only true, those of them that were cut. */
export type Filters = { from: string; to: string; deviceId: string; closed: string; waiting: string; shift: string }
const isId = (value: string) => /^[1-9]\d{0,14}$/.test(value)
/** Anybody can type something else there. */
export function filtersIn(search: string): Filters {
  const typed = new URLSearchParams(search)
  const read = (name: keyof Filters, isRight: (value: string) => boolean) => { const value = typed.get(name) ?? ''; return isRight(value) ? value : '' }
  return { from: read('from', isReady), to: read('to', isReady), deviceId: read('deviceId', isId), closed: read('closed', (value) => value === 'false'), waiting: read('waiting', (value) => value === 'true'), shift: read('shift', isId) }
}
export const searchOf = (filters: Filters) => { const text = `${new URLSearchParams(Object.entries(filters).filter(([, value]) => value))}`; return text && `?${text}` }
