import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { Me } from '@/api/api.gen.schemas'
import { whyNot, type Why } from '@/features/org/own-unlock'
import { TillPage, type Day } from '@/features/sale/till-page'
import { answerOf, type CheckPin } from '@/local/approve'
import { ceilingOf } from '@/local/give'
import type { OpenBills } from '@/local/open-bill'
import { mayOf } from '@/local/unlock'
import type { unlockStore } from '@/local/unlock-store'
import { Notice } from '@/ui/notice'
import { usePeople } from './locked'

// The page to sell on, for whoever the server says is here (test/scenarios/PAY-01.md, from S14 on).

type Pins = ReturnType<typeof unlockStore>
/** bills, day, names and pins are made above the lock. names: of those who had the page open since the program was loaded, for a bill that somebody else began. */
export interface Selling { me: Me; bills: OpenBills; day?: Day; names: Map<number, string>; pins: Pins }

/** What GET /api/me says of this person. Of a duty or a shift it says nothing, so nothing is known of those. */
export function sellerOf({ id, roles, rights }: Pick<Me, 'id' | 'roles' | 'rights'>) {
  const may = mayOf(rights)
  return {
    person: { id, seesCost: rights.includes('view-cost'), ceiling: ceilingOf({ roles, ...may }), sellerPinAt: null },
    staff: [{ id, ...may }],
  }
}

const online = 'ต่อกับเซิร์ฟเวอร์ให้ได้ก่อน'
const notHere = {
  no_data: ['เครื่องนี้ไม่มีข้อมูลสำหรับตรวจ PIN', online],
  expired: ['ข้อมูลสำหรับตรวจ PIN ในเครื่องนี้ครบอายุแล้ว', `ดูว่าวันและเวลาของเครื่องนี้ถูกหรือไม่ แล้ว${online}`],
  no_role: ['วันนี้ไม่มีบทบาทที่ยืนยันบิลได้แล้ว', 'ให้เจ้าของดูวันสุดท้ายของบทบาทเมื่อต่อเซิร์ฟเวอร์ได้'],
  no_pin: ['เครื่องนี้ยังไม่มีข้อมูลสำหรับตรวจ PIN ของคนนี้', 'ตั้งหรือใส่ PIN ที่จอล็อกเมื่อต่อเซิร์ฟเวอร์ได้'],
  go_online: ['ต้องใส่ PIN กับเซิร์ฟเวอร์ก่อน', 'รอจนต่อเซิร์ฟเวอร์ได้แล้วใส่ PIN ที่จอล็อก'],
  no_series: ['เครื่องนี้ยังไม่มีชุดเลขบิล จึงเก็บการยืนยันไม่ได้', online],
} as const
/** Why a PIN confirms nothing here, and what to do about it. The lock screen has its own words for it. */
const whyNoPin = (why: NonNullable<Why>) => (why.is === 'cannot' ? ['เครื่องนี้ตรวจหรือเก็บการยืนยันไม่ได้', whyNot(why)[1]] : notHere[why.is]).join(' · ')
const noRight = 'วันนี้ไม่มีคนที่มีสิทธิ์ให้ส่วนลดเกินเพดานในข้อมูลของเครื่องนี้ · ให้เจ้าของดูบทบาทและสิทธิ์เมื่อต่อเซิร์ฟเวอร์ได้'

/** Who can confirm a bill here with their PIN, by the data that this device is unlocked with. The page to sell on gets no more than what the gates ask of them: nothing of a PIN. */
function useApprovers(pins: Pins) {
  const now = usePeople(pins, pins.approvers)
  // It is looked at again whenever something is written, and the bill is checked anew only when it is not the same.
  const [its, setIts] = useState(now)
  // What could not be read says nothing of them, so those from before stay.
  const isUnread = now?.why?.is === 'cannot' && !!its && !its.why
  if (!isUnread && JSON.stringify(now) !== JSON.stringify(its)) setIts(now)
  return useMemo(() => {
    const [all, can] = [its?.people ?? [], (its?.people ?? []).filter(({ shut }) => !shut)]
    const barred = all.flatMap(({ name, mayExceedDiscount, shut }) => (mayExceedDiscount && shut ? [`${name}: ${whyNoPin({ is: shut })}`] : []))
    const why = !its || can.some((p) => p.mayExceedDiscount) ? undefined : its.why ? whyNoPin(its.why) : barred.join(' · ') || noRight
    return { can, names: new Map(all.map(({ id, name }) => [id, name])), pins: { of: can.map(({ id }) => id), whyNobody: why } }
  }, [its])
}
const checkWith = (pins: Pins): CheckPin => async (staffId, pin, its) => {
  // To go on duty is no event that the server knows yet.
  if (!its) return 'cannot'
  const tried = await pins.approve(staffId, pin, its)
  const answer = answerOf(tried)
  return answer === 'cannot' && tried.is !== 'approved' && tried.is !== 'wrong' && tried.is !== 'paused' ? { cannot: whyNoPin(tried) } : answer
}

export function SellPage({ me, bills, day, names, pins }: Selling) {
  const { person, staff: own } = useMemo(() => sellerOf(me), [me])
  const others = useApprovers(pins)
  const checkPin = useMemo(() => checkWith(pins), [pins])
  const staff = useMemo(() => [...own, ...others.can.filter((p) => p.id !== person.id).map(({ id, mayDispense, mayExceedDiscount }) => ({ id, mayDispense, mayExceedDiscount }))], [own, others, person])
  const { id, name } = me
  // They stay for as long as the page, as the bill may name one who can confirm nothing any more.
  useEffect(() => { for (const [each, its] of [...others.names, [id, name] as const]) names.set(each, its) }, [names, others, id, name])
  return <TillPage shopId={me.shopId} deviceCode={me.deviceCode} person={person} staff={staff} mayManageShop={me.rights.includes('manage-shop')} mayMoveCash={me.rights.includes('manage-cash')} seesExpected={me.rights.includes('view-expected-cash')} staffName={(its) => (its === id ? name : (others.names.get(its) ?? names.get(its) ?? null))} checkPin={checkPin} pins={others.pins} bills={bills} {...(day && { day })} />
}

const words = {
  open: ['มีบิลที่ยังไม่ได้ขายค้างอยู่ที่เครื่องนี้', 'ให้คนที่มีสิทธิ์ขายเปิดจอแล้วเปิดหน้าขายมาขายต่อ'],
  unsure: ['มีบิลที่ไม่รู้ว่าขายแล้วหรือยังค้างอยู่ที่เครื่องนี้', 'อย่าเพิ่งรับหรือคืนเงิน ให้คนที่มีสิทธิ์ขายเปิดจอแล้วเปิดหน้าขายมาดูผล'],
  paying: ['กำลังเก็บบิลที่รับเงินไว้ ยังไม่รู้ผล', 'อย่าเพิ่งรับหรือคืนเงิน รอสักครู่'],
  sold: ['บิลที่รับเงินล่าสุดเก็บแล้ว', 'ให้คนที่มีสิทธิ์ขายเปิดจอแล้วเปิดหน้าขายดูเลขบิลและเงินทอน'],
} as const
/** For who may not sell any more while a bill is not over. */
export function BillLeft({ bills }: Pick<Selling, 'bills'>) {
  const now = useSyncExternalStore(bills.watch, () => { const its = bills.now(); return its === 'open' && bills.isOpenUnsure() ? 'unsure' : its })
  const wouldGo = useSyncExternalStore(bills.watch, bills.wouldGo)
  return now && <Notice kind="warn" title={words[now][0]}>{words[now][1]}{(now === 'open' || now === 'unsure') && wouldGo && ' อย่าโหลดหน้าใหม่หรือปิดแท็บนี้ บิลจะหาย'}</Notice>
}
