import { isOnServer, type Queue } from '@/local/bill-store'
import { mostWaiting, type CartTrouble, type NotMoved } from '@/local/cart-store'
import type { saleClock } from '@/local/clock'
import type { Doubt, LeftOut, Words } from '@/local/open-bill'
import type { Held } from '@/local/sale-pull'
import type { Numbers } from '@/local/series-pull'
import type { ShiftSeen } from '@/local/shift-store'
import { formatDateTime, formatTime } from '@/ui/dates'
import { bahtOf } from '@/ui/money'
import { UNKNOWN } from '@/ui/unknown'

// What the page to sell on says of the data that it sells from, and of the time (test/scenarios/OFF-01.md, from S57 on).

/** can: what somebody may press. ask: ask the server now. load: load the page again. seen, left, sent: say that they know. */
export interface Told { kind: 'block' | 'warn' | 'unknown'; title: string; text: string; can?: 'ask' | 'load' | 'seen' | 'left' | 'sent' | 'labels' | 'lost' | 'lostCustomers' }

export const timeOf = (at: number) => formatDateTime(new Date(at).toISOString())

export function howLong(ms: number) {
  const minutes = Math.round(ms / 60_000)
  const [days, hours, rest] = [Math.floor(minutes / 1440), Math.floor(minutes / 60) % 24, minutes % 60]
  if (!minutes) return 'ไม่ถึง 1 นาที'
  return [days && `${days.toLocaleString('en-US')} วัน`, hours && `${hours} ชั่วโมง`, !days && rest && `${rest} นาที`].filter(Boolean).join(' ')
}

/** For the line over the page: never how much money (PAY-03/S55). */
export function shiftWords(its: ShiftSeen | undefined) {
  if (its?.is === 'open') return its.shift.floatSatang === null ? 'รอบขาย ยังไม่นับเงิน' : `รอบขาย เปิด ${timeOf(its.shift.openedAt)}`
  return its && { none: 'ยังไม่เปิดรอบขาย', left_out: 'เปิดรอบขายไม่ได้ ขายต่อได้', unread: 'อ่านรอบขายไม่ได้ ขายต่อได้' }[its.is]
}

/** So long before that time people are told, in milliseconds. */
const early = 15 * 60_000
/** What is said before ปิดยอด and the time while that is still to come. */
export const soon = 'ใกล้ถึงเวลา'
/** Of the time at which the shop closes its shifts. Null: nothing has to be said yet. What is said stays the same until then, as it is read out. */
export function cutoffWords(its: ShiftSeen | undefined, now: number) {
  const due = its?.is === 'open' ? its.shift.due : undefined
  if (!due || due.at - now > early) return null
  if (due.at > now) return `${soon}ปิดยอด ${formatTime(new Date(due.at).toISOString())}`
  // One that is cut is cut now.
  return due.mode === 'remind' ? `ถึงเวลาปิดยอดแล้ว ${timeOf(due.at)}` : null
}

type Failure = Extract<Held['pull'] | Held['store'], { is: 'failed' }>['because']
export const failures: Record<Failure, Pick<Told, 'title' | 'text' | 'can'>> = {
  no_room: { title: 'พื้นที่ของเครื่องนี้เต็ม', text: 'ลบไฟล์ที่ไม่ใช้ออกจากเครื่องนี้ อย่าล้างข้อมูลของเบราว์เซอร์', can: 'ask' },
  storage: { title: 'เบราว์เซอร์เก็บข้อมูลในเครื่องนี้ไม่ได้', text: 'ถ้าเปิดแบบไม่ระบุตัวตน ให้เปิดหน้าต่างปกติ ถ้าไม่ใช่ ให้ปิดเบราว์เซอร์แล้วเปิดใหม่', can: 'ask' },
  no_answer: { title: 'ที่เก็บข้อมูลในเครื่องไม่ตอบ', text: 'ปิดแท็บอื่นของโปรแกรมนี้', can: 'ask' },
  newer_page: { title: 'หน้านี้เป็นโปรแกรมรุ่นเก่า', text: 'มีแท็บอื่นใช้รุ่นใหม่แล้ว ต้องโหลดหน้านี้ใหม่', can: 'load' },
}

/** What the server sent cannot be read. Only names are said, never what is wrong in it. */
function strange({ pull }: Held): Pick<Told, 'title' | 'text' | 'can'> | null {
  if (pull?.is !== 'refused' || pull.because !== 'wrong') return null
  const names = [...new Set(pull.wrong.flatMap(({ name }) => name ?? []))]
  const which = names.length ? ` · สินค้าที่อ่านไม่ได้: ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` และอีก ${names.length - 3} รายการ` : ''}` : ''
  return { title: 'อ่านข้อมูลจากเซิร์ฟเวอร์ไม่ได้', text: `หน้านี้อาจเป็นโปรแกรมคนละรุ่นกับเซิร์ฟเวอร์ ให้โหลดหน้าใหม่ ถ้ายังเป็นอยู่ให้แจ้งเจ้าของร้าน${which}`, can: 'load' }
}

/** Why there is nothing to sell from, and what to do. */
export function whyNothing(held: Held): Told {
  const { store, pull } = held
  if (pull?.is === 'revoked') return { kind: 'block', title: 'เครื่องนี้ถูกเพิกถอนแล้ว', text: `ขายจากเครื่องนี้ไม่ได้ อย่าล้างข้อมูลของเครื่อง และแจ้งเจ้าของร้านให้เข้าใช้ร้านที่เครื่องนี้ใหม่${pull.left ? ' · ข้อมูลขายเดิมยังลบไม่สำเร็จ โปรแกรมจะลองลบใหม่เอง' : ''}`, can: 'ask' }
  const failed = pull?.is === 'failed' ? pull : store?.is === 'failed' ? store : null
  if (failed) return { kind: 'block', ...failures[failed.because] }
  const wrong = strange(held)
  if (wrong) return { kind: 'block', ...wrong }
  const kept = store?.is === 'other' ? 'ข้อมูลขายในเครื่องนี้เป็นของสาขาอื่น' : store?.is === 'broken' ? 'ข้อมูลขายในเครื่องนี้ไม่ครบ' : null
  if (pull?.is === 'signed_out') return { kind: 'block', title: kept ?? 'ยังไม่มีข้อมูลขายในเครื่องนี้', text: 'เครื่องนี้ไม่ได้เข้าใช้ร้านอยู่ ให้เจ้าของเข้าใช้ร้านก่อน', can: 'ask' }
  if (pull?.is === 'no_answer') return { kind: 'block', title: kept ?? 'ยังไม่มีข้อมูลขายในเครื่องนี้', text: 'ติดต่อเซิร์ฟเวอร์ไม่ได้ จึงดึงข้อมูลของสาขานี้ไม่ได้ ตรวจว่าเครื่องต่อกับเซิร์ฟเวอร์ของร้านอยู่', can: 'ask' }
  if (pull?.is === 'busy') return { kind: 'block', title: kept ?? 'ยังไม่มีข้อมูลขายในเครื่องนี้', text: 'เซิร์ฟเวอร์กำลังส่งข้อมูลให้เครื่องนี้อยู่แล้ว อาจมีแท็บอื่นของโปรแกรมนี้เปิดอยู่ รอสักครู่แล้วกดลองใหม่', can: 'ask' }
  if (pull?.is === 'server_error') return { kind: 'block', title: kept ?? 'ยังไม่มีข้อมูลขายในเครื่องนี้', text: 'เซิร์ฟเวอร์ตอบว่าผิดพลาด ไม่ใช่เน็ตหลุด กดลองใหม่ ถ้ายังเป็นอยู่ให้แจ้งเจ้าของร้าน', can: 'ask' }
  // It answered, and there is still nothing: that does not come right by waiting.
  if (pull?.is === 'saved' && store?.is === 'other') return { kind: 'block', title: 'เครื่องนี้เข้าใช้อีกสาขาอยู่', text: 'หน้านี้เป็นของสาขาอื่น จึงขายไม่ได้ ให้เปิดหน้าขายของสาขาที่เข้าใช้อยู่ หรือให้เจ้าของเข้าใช้สาขานี้ที่เครื่องนี้แล้วกดลองใหม่', can: 'ask' }
  if (pull?.is === 'refused') return { kind: 'block', title: kept ?? 'ได้ข้อมูลขายที่ขัดกับแท็บอื่น', text: 'อาจมีแท็บอื่นเพิ่งเปลี่ยนสาขาหรือเครื่อง ให้ปิดแท็บอื่นของโปรแกรมนี้แล้วกดลองใหม่', can: 'ask' }
  if (pull) return { kind: 'unknown', title: kept ?? 'กำลังเปิดข้อมูลขาย', text: 'ได้คำตอบจากเซิร์ฟเวอร์แล้ว ถ้าหน้าขายยังไม่เปิด ให้กดลองใหม่', can: 'ask' }
  return { kind: 'unknown', title: kept ?? 'กำลังดึงข้อมูลขายครั้งแรก', text: `${kept ? 'กำลังดึงข้อมูลของสาขานี้ใหม่' : 'ร้านที่มีสินค้ามากอาจใช้เวลาหลายนาที'} เสร็จแล้วหน้าขายจะเปิดเอง` }
}

/** What whoever sells should know while the page goes on. isStopped: nobody can sell now, such as before somebody said that the day is right.
 *  isAway: the server is, by whoever heard of it last. Then what it said before is not told, and that it is away comes first. */
export function notesOf(held: Held, clock: Pick<ReturnType<typeof saleClock>, 'off' | 'moved' | 'peek' | 'bothSaid' | 'silence' | 'wentBack'>, isStopped = false, isAway = held.pull?.is === 'no_answer'): Told[] {
  const { store, pull, drugPull, set } = held
  const all: Told[] = []
  const warn = (title: string, text: string, can?: Told['can']) => all.push({ kind: 'warn', title, text, can })
  const failed = store?.is === 'failed' ? store : pull?.is === 'failed' ? pull : null
  const isOld = failed?.because === 'newer_page'
  const [maySell, finish] = [isStopped || isOld ? () => '' : (words = 'ขายต่อได้') => ` ${words}`, isStopped || isOld ? '' : 'จบบิลนี้ก่อน']

  const silence = clock.silence()
  const since = silence === null ? `มานานเท่าใด${UNKNOWN}` : `มา ${howLong(silence)}`
  const said = isAway ? null : pull?.is
  if (isAway) warn(`เน็ตหลุด${maySell()}`, `ติดต่อเซิร์ฟเวอร์ไม่ได้${since} โปรแกรมจะลองใหม่เอง`)
  if (said === 'signed_out') warn(`เครื่องนี้ไม่ได้เข้าใช้ร้านอยู่${maySell('ขายจากข้อมูลเดิมได้')}`, `ไม่ได้ข้อมูลใหม่${since} ให้เจ้าของเข้าใช้ร้านเมื่อว่าง`)
  if (said === 'busy') warn(`ยังไม่ได้ข้อมูลใหม่${maySell()}`, `เซิร์ฟเวอร์กำลังส่งข้อมูลให้เครื่องนี้อยู่แล้ว อาจมีแท็บอื่นเปิดอยู่ ไม่ได้ข้อมูลใหม่${since} โปรแกรมจะลองใหม่เอง`)
  if (said === 'server_error') warn(`เซิร์ฟเวอร์ตอบว่าผิดพลาด${maySell()}`, `ไม่ใช่เน็ตหลุด ไม่ได้ข้อมูลใหม่${since} โปรแกรมจะลองใหม่เอง ถ้ายังเป็นอยู่ให้แจ้งเจ้าของร้าน`)
  // Whatever keeps the set away is said above, and keeps this away too. That there are none is said all the same.
  const isWithout = !!pull && !!set && !set.drugs
  if (pull?.is === 'saved' ? drugPull && drugPull.is !== 'saved' : isWithout) warn('ดึงข้อมูลตัวยาไม่ได้', `${set?.drugs ? 'ตรวจยาจากข้อมูลเดิม ซึ่งอาจไม่ล่าสุด' : 'เครื่องนี้ยังไม่มีข้อมูลตัวยา จึงตรวจยาไม่ได้'} โปรแกรมจะลองใหม่เอง ถ้ายังเป็นอยู่ให้แจ้งเจ้าของร้าน`)
  if (!pull && !isAway) all.push({ kind: 'unknown', title: 'กำลังติดต่อเซิร์ฟเวอร์', text: `ไม่ได้ข้อมูลใหม่${since}` })

  // It let go of the store, so it cannot keep a bill any more.
  if (isOld) all.push({ kind: 'block', title: `${failures.newer_page.title} จบการขายที่หน้านี้ไม่ได้`, text: 'มีแท็บอื่นใช้รุ่นใหม่แล้ว หน้านี้จึงเก็บบิลไม่ได้ ถ้ามีของในตะกร้าให้จดไว้ แล้วโหลดหน้าใหม่', can: 'load' })
  else if (failed) warn(`${failures[failed.because].title}${maySell('ขายต่อได้ แต่') || ' '}อย่าปิดหน้านี้`, `ปิดหรือโหลดหน้านี้ใหม่แล้วอาจไม่มีข้อมูลขาย ${finish && `${finish} แล้ว`}${failures[failed.because].text}`)
  const wrong = strange(held)
  if (wrong) warn(`${wrong.title}${maySell('ขายจากข้อมูลเดิมได้')}`, `${finish && `${finish} · `}${wrong.text}`, failed ? undefined : wrong.can)

  const [off, moved, back] = [clock.off(), clock.moved(), clock.wentBack()]
  const { here, server, isNow } = clock.bothSaid()
  if (off?.is === 'unsure') warn('นาฬิกาของเครื่องนี้ถูกตั้งถอย', `ถอยไปราว ${howLong(off.byMs)} จึงไม่รู้ว่าเวลาใดถูก โปรแกรมใช้เวลาล่าสุดที่เคยใช้ไปก่อน ให้ตั้งวันและเวลาของเครื่องให้ตรง แล้วต่อกับเซิร์ฟเวอร์`)
  else if (off) {
    // Whoever sets this one by a server that is wrong sells what has expired.
    warn(`นาฬิกาของเครื่องนี้${off.is === 'fast' ? 'เร็ว' : 'ช้า'}กว่าเซิร์ฟเวอร์`, `${isNow ? 'เวลาเซิร์ฟเวอร์ตอนติดต่อครั้งล่าสุด กับเวลาของเครื่องนี้ตอนนี้' : 'เป็นเวลาตอนติดต่อครั้งล่าสุด'} ต่างกัน ${howLong(off.byMs)} เครื่องนี้บอก ${timeOf(here)} เซิร์ฟเวอร์บอก ${timeOf(server)} เทียบกับนาฬิกาจริงก่อน ถ้าเครื่องนี้ผิด ให้ตั้งเครื่องนี้ให้ตรง ถ้าเซิร์ฟเวอร์ผิด อย่าตั้งเครื่องนี้ตาม ให้แจ้งเจ้าของร้าน`)
  }
  // The two above say it already.
  if (moved !== null && off?.is !== 'unsure' && !(off && isNow)) warn('นาฬิกาของเครื่องนี้เปลี่ยนไประหว่างเปิดหน้านี้', `${moved > 0 ? 'เดินหน้า' : 'ถอย'}ไปราว ${howLong(Math.abs(moved))} อาจมีคนตั้งเวลา หรือเครื่องพักไป ตอนนี้โปรแกรมใช้เวลา ${timeOf(clock.peek())} ดูของหมดอายุและราคา ถ้าไม่ตรงกับนาฬิกาจริง อย่าเพิ่งขาย ให้ต่อกับเซิร์ฟเวอร์ก่อน`)
  if (back !== null) warn('เวลาของเซิร์ฟเวอร์ถอยหลัง', `ถอยไป ${howLong(back)} จากที่เคยบอก ให้เจ้าของดูวันและเวลาของเครื่องเซิร์ฟเวอร์ก่อน แล้วจึงดูของเครื่องนี้`)
  return all
}

/** What is in the cart is on this page alone. An old page says already that it cannot sell. */
export function cartNote(trouble: CartTrouble | null, isStopped: boolean): Told[] {
  if (!trouble || trouble === 'newer_page') return []
  if (trouble === 'other_tab') return [{ kind: 'warn', title: 'บิลนี้เปิดอยู่ที่อีกแท็บ', text: 'ขายที่แท็บเดียว ที่แก้ในแท็บนี้ไม่ได้เก็บไว้ในเครื่อง ปิดแท็บนี้แล้วจะหาย' }]
  return [{ kind: 'warn', title: `เก็บตะกร้าในเครื่องไม่ได้ ${isStopped ? '' : 'ขายต่อได้ แต่'}อย่าปิดหน้านี้`, text: `ปิดหรือโหลดหน้านี้ใหม่แล้วของในตะกร้าจะหาย · ${failures[trouble].title} ${failures[trouble].text}` }]
}

export const notParked = 'ยังไม่ได้พักบิล บิลยังอยู่บนจอ'
/** Why nothing was put aside or brought back. */
export function notMovedWords(why: NotMoved | 'busy') {
  if (typeof why === 'object') return `ของในบิลนี้ไม่อยู่ในเครื่องนี้แล้ว: ${why.missing.join(', ')} · บิลยังพักอยู่`
  switch (why) {
    case 'taken': return 'บิลนี้ถูกเรียกกลับ ทิ้ง หรือขายไปแล้ว อาจทำจากอีกแท็บ'
    case 'full': return `พักได้ไม่เกิน ${mostWaiting} ใบ เรียกกลับหรือทิ้งใบเก่าก่อน`
    case 'unsure': return 'ไม่รู้ว่าบิลบนจอขายแล้วหรือยัง กดไปรับเงินที่บิลนั้นเพื่อดูผลก่อน'
    case 'other_tab': return 'บิลบนจอเปิดอยู่ที่อีกแท็บ ขายที่แท็บเดียว'
    case 'other_till': return 'เครื่องนี้เปลี่ยนเป็นอีกเครื่องหรืออีกสาขาแล้ว'
    case 'busy': return 'บิลบนจอกำลังรับเงินหรือกำลังพักอยู่ รอสักครู่แล้วลองใหม่'
    default: return `${failures[why].title} ${failures[why].text}`
  }
}

/** Beside a bill that a page which was closed left. */
export const broughtBack: Words = {
  unsold: { kind: 'warn', title: 'บิลนี้ค้างจากก่อนปิดหน้า ยังไม่ได้ขาย', text: 'คิดราคาใหม่แล้ว ถ้ารับเงินจากลูกค้าไปแล้ว ให้กดรับเงินที่บิลนี้ · การซักประวัติและการยืนยันก่อนหน้านี้ต้องทำใหม่' },
  unsure: { kind: 'unknown', title: 'บิลนี้ค้างจากก่อนปิดหน้า ไม่รู้ว่าขายแล้วหรือยัง', text: 'บิลที่เก็บไว้ในเครื่องอ่านไม่ได้ ดูก่อนว่ารับเงินจากลูกค้าหรือยัง และแจ้งเจ้าของร้าน' },
  waited: { kind: 'warn', title: 'บิลที่พักไว้ ยังไม่ได้ขาย', text: 'คิดราคาใหม่แล้ว ถ้ารับเงินจากลูกค้าไปแล้ว ให้กดรับเงินที่บิลนี้ · การซักประวัติและการยืนยันก่อนหน้านี้ต้องทำใหม่' },
  partly: (no, goods) => ({ kind: 'block', title: 'ของบางอย่างในบิลนี้ขายไปแล้ว เอาออกก่อนรับเงิน', text: `${goods.filter(Boolean).join(', ')} ขายไปแล้วในบิล ${no} เทียบจำนวนกับบิลนั้น แล้วรับเงินเฉพาะส่วนที่เหลือ · การซักประวัติและการยืนยันก่อนหน้านี้ต้องทำใหม่` }),
}
/** Beside the next bill: the same customer may be asked for the same goods twice. */
export const doubtWords = ({ asked }: Doubt) => ({ kind: 'warn' as const, title: 'ยังไม่รู้ว่าบิลก่อนขายแล้วหรือยัง', text: `${asked ? `กดรับเงินเมื่อ ${timeOf(asked.at)} ยอด ${asked.total === null ? UNKNOWN : bahtOf(asked.total)} · ` : ''}ก่อนขายของเดิมให้ลูกค้าคนเดิม ดูว่ารับเงินไปแล้วหรือยัง` })
export function leftOutWords({ missing, isDiscountGone, others, areWaiting, latest }: LeftOut) {
  if (latest !== undefined) return { title: 'อ่านบิลที่ค้างจากก่อนปิดหน้าไม่ได้', text: `ไม่รู้ว่ามีของที่ยังไม่ได้ขาย หรือบิลที่ขายแล้วแต่ยังไม่มีใครเห็นผลหรือไม่ ${latest ? `บิลล่าสุดที่ขายแล้วในเครื่องนี้คือ ${latest.no} ยอด ${bahtOf(latest.content.total)} ` : ''}ดูก่อนขายของเดิมซ้ำ · โหลดหน้าใหม่เพื่อลองอ่านอีกครั้ง` }
  const title = missing.length ? `ของ ${missing.length.toLocaleString('en-US')} รายการในบิลที่ค้างไว้กลับมาไม่ได้` : isDiscountGone ? 'ส่วนลดของบิลที่ค้างไว้กลับมาไม่ได้' : 'มีบิลค้างจากแท็บที่ปิดไปอีก'
  return { title, text: [missing.length && `${missing.join(', ')} · ดูของในมือแล้วใส่ใหม่`, isDiscountGone && 'ส่วนลดท้ายบิลถูกเอาออก', others && `ยังมีบิลค้างอีก ${others.toLocaleString('en-US')} ใบ ${areWaiting ? 'อยู่กับบิลที่พักไว้' : 'เปิดหน้าขายอีกแท็บเพื่อขายต่อ'}`].filter(Boolean).join(' · ') }
}

/** Why no bill can be paid here now, though there is a set to sell from, and what to do. null: it can. isOut: see Queue. It asks again by itself. */
export function whyNoPay({ series, ask }: Numbers, isOut: boolean): Told | null {
  const why = (title: string, text: string, kind: Told['kind'] = 'block'): Told => ({ kind, title, text })
  if (isOut) return why('ยังรับเงินไม่ได้ รอข้อมูลขายชุดแรกหลังเข้าใช้ร้าน', 'มีหน้าเข้าใช้ร้านขึ้นที่เบราว์เซอร์นี้ จึงต้องต่อกับเซิร์ฟเวอร์ก่อน เพื่อให้รู้ว่าบิลเป็นของร้านใด ได้ข้อมูลแล้วรับเงินได้เอง ของในตะกร้ายังอยู่')
  if (series) return null
  const none = 'ยังรับเงินไม่ได้ เครื่องนี้ยังไม่มีชุดเลขบิล'
  switch (ask?.is) {
    case 'failed': { const { title, text, can } = failures[ask.because]; return { ...why(`ยังรับเงินไม่ได้ ${title}`, `โปรแกรมจะลองใหม่เอง ถ้ายังเป็นอยู่: ${text}`), ...(can === 'load' && { can }) } }
    case 'revoked': return why('ยังรับเงินไม่ได้ เครื่องนี้ถูกเพิกถอนแล้ว', `${inBrowser}ให้เข้าใช้ร้านที่เครื่องนี้ใหม่`)
    case 'used_up': return why(none, ask.says)
    case 'signed_out': return why(none, 'เครื่องนี้ไม่ได้เข้าใช้ร้านอยู่ ให้เจ้าของเข้าใช้ร้านก่อน')
    case 'locked': return why(none, 'เซิร์ฟเวอร์บอกว่าจอล็อกอยู่ ให้ล็อกจอแล้วใส่ PIN ใหม่')
    case 'may_not_sell': return why(none, 'คนที่ใช้เครื่องอยู่ไม่มีสิทธิ์ขาย ให้คนที่มีสิทธิ์เปิดจอ')
    case 'no_answer': return why(none, 'ติดต่อเซิร์ฟเวอร์ไม่ได้ ตรวจว่าเครื่องต่อกับเซิร์ฟเวอร์ของร้านอยู่ โปรแกรมจะขอใหม่เอง')
    case 'server_error': case 'refused': return why(none, 'เซิร์ฟเวอร์ตอบผิดพลาดหรือตอบไม่ตรงกับเครื่องนี้ โปรแกรมจะขอใหม่เอง ถ้ายังเป็นอยู่ให้แจ้งเจ้าของร้าน')
    default: return why('กำลังขอชุดเลขบิล', 'ได้แล้วรับเงินได้เอง', 'unknown')
  }
}

export const inBrowser = 'อย่าล้างข้อมูลของเบราว์เซอร์ และแจ้งเจ้าของร้าน'
/** Nobody can sign in as a device that was revoked, and this browser may not know that it was. */
export const ifSame = 'ถ้าเครื่องที่ขายบิลยังไม่ถูกเพิกถอน ให้เจ้าของเข้าใช้เบราว์เซอร์นี้เป็นเครื่องนั้น บิลที่รออยู่จึงจะส่งได้ ถ้าถูกเพิกถอนแล้ว บิลจะไม่ถูกส่ง รวมถึงเมื่อกู้เซิร์ฟเวอร์แล้วไม่มีเครื่องนั้นอยู่'

const count = (n: number) => n.toLocaleString('en-US')
const billsOf = (its: Queue['stuck'], all: number) => [...its.slice(0, 3).map(({ no }) => no), all > 3 || all > its.length ? `รวม ${count(all)} ใบ` : ''].filter(Boolean).join(', ')
const told = (n: number, title: string, text: string, can?: 'seen' | 'left' | 'sent'): Told[] => (n ? [{ kind: 'warn', title: `มีบิล ${count(n)} ใบ${title}`, text, ...(can && { can }) }] : [])

/** n: of how many bills labels went with the data of the shop. */
export const lostNote = (n: number): Told => ({ kind: 'warn', title: `ฉลากที่พิมพ์แล้วของบิล ${count(n)} ใบไม่ได้ไปอยู่กับบิลในระบบ`, text: 'เบราว์เซอร์นี้ลบข้อมูลของร้านแล้ว ก่อนเซิร์ฟเวอร์ได้รับฉลากเหล่านี้ บิลไม่ถูกลบ แจ้งเจ้าของร้าน', can: 'lost' })

/** n: how many customers that were added here went before the server had them. Never who. */
export const lostCustomersNote = (n: number): Told => ({ kind: 'warn', title: `ลูกค้าที่เพิ่มที่เครื่องนี้ ${count(n)} รายหายไปก่อนถึงเซิร์ฟเวอร์`, text: 'เบราว์เซอร์นี้ลบข้อมูลของร้านแล้ว ชื่อที่ยังไม่ได้ส่งจึงถูกลบด้วย บิลไม่ถูกลบ ถ้าลูกค้ามาอีกให้ค้นชื่อก่อน ไม่พบจึงเพิ่มใหม่', can: 'lostCustomers' })

/** bills: the numbers of those with a label that the server does not take or never gets. Never for whom it was. */
export const labelNotes = (bills: readonly string[]): Told[] => (bills.length ? [{ kind: 'warn', title: `มีฉลากของบิล ${count(bills.length)} ใบที่ไม่ได้ไปอยู่กับบิลในระบบ`, text: `บิลและฉลากที่พิมพ์ไปไม่เปลี่ยน แต่เซิร์ฟเวอร์ไม่มีฉลากนี้ (${bills.slice(0, 3).map((no) => no || 'ไม่ทราบเลขบิล').join(', ')}${bills.length > 3 ? ' และบิลอื่น' : ''}) แจ้งเจ้าของร้าน แล้วกดรับทราบ`, can: 'labels' }] : [])

/** Of the bills that are not on the server only those that somebody has to do something about. The others go by themselves. */
export function queueNotes(queue: Pick<Queue, 'stuck' | 'unreadable' | 'otherServer' | 'left' | 'elsewhere' | 'sentElsewhere'> | undefined, isStopped = false): Told[] {
  if (!queue) return []
  const goesOn = isStopped ? '' : 'ขายต่อได้ '
  const { stuck, unreadable, otherServer, left, elsewhere, sentElsewhere } = queue
  const [there, held, here] = [stuck.filter((b) => isOnServer(b) && !b.isSeen), stuck.filter((b) => b.why === 'old_server'), stuck.filter((b) => !isOnServer(b) && b.why !== 'old_server')]
  const only = here.length + unreadable
  return [
    ...told(only, 'ที่ต้องให้คนดู', `เซิร์ฟเวอร์ยังไม่ได้รับบิลนี้ บิลอยู่ในเบราว์เซอร์นี้เท่านั้น (${billsOf(here, only)}) ${inBrowser}`),
    ...told(held.length, 'ที่มีใบสั่งยาและยังส่งไม่ได้', `เซิร์ฟเวอร์รุ่นนี้ยังรับใบสั่งยาไม่ได้ แจ้งผู้ดูแลร้านให้อัปเดตเซิร์ฟเวอร์ แล้วบิลจะไปเอง (${billsOf(held, held.length)}) ${inBrowser}`),
    ...told(there.length, 'ที่เซิร์ฟเวอร์บันทึกไม่ได้', `เซิร์ฟเวอร์มีบิลนี้แล้ว และรอเจ้าของร้านตรวจ ${goesOn}(${billsOf(there, there.length)}) แจ้งเจ้าของร้าน แล้วกดรับทราบ`, 'seen'),
    ...told(elsewhere, 'ของเครื่องหรือสาขาอื่นที่ยังไม่ได้ส่ง', `บิลเหล่านี้ขายตอนที่เบราว์เซอร์นี้เป็นเครื่องอื่น ${inBrowser} · ${ifSame}`),
    ...told(sentElsewhere, 'ของเครื่องหรือสาขาอื่นที่เคยส่งแล้วก่อนกู้เซิร์ฟเวอร์', `บางใบอาจไม่อยู่ในไฟล์สำรองที่ใช้กู้ ${goesOn}${inBrowser} แล้วกดรับทราบ`, 'sent'),
    ...told(otherServer, 'จากฐานข้อมูลเดิมของเซิร์ฟเวอร์', `เซิร์ฟเวอร์ใช้ฐานข้อมูลอื่นแล้ว ไม่ทราบว่ากู้คืนหรือติดตั้งใหม่ จึงยังไม่ส่งบิลเหล่านี้ ${inBrowser}`),
    ...told(left.all, 'ของระบบที่ติดตั้งไว้เดิม', `เซิร์ฟเวอร์นี้ติดตั้งใหม่ ไม่ได้กู้จากระบบเดิม จึงไม่ส่งบิลเหล่านี้เข้ามา บิลยังอยู่ในเบราว์เซอร์นี้ ในนั้นมี ${count(left.unsent)} ใบที่ระบบเดิมยังไม่ได้รับ ${goesOn}${inBrowser} แล้วกดรับทราบ`, 'left'),
  ]
}
