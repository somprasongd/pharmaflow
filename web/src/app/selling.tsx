import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { Me } from '@/api/api.gen.schemas'
import { findCustomers } from '@/api/customer'
import { listPharmacistPosts } from '@/api/org'
import { listLotCosts } from '@/api/stock'
import { whyNot, type Why } from '@/features/org/own-unlock'
import { notInCharge, type Duty } from '@/features/sale/duty-bar'
import { TillPage, type Day } from '@/features/sale/till-page'
import { answerOf, type CheckPin } from '@/local/approve'
import { ceilingOf } from '@/local/give'
import type { OpenBills } from '@/local/open-bill'
import { mayOf } from '@/local/unlock'
import type { DutyHere, GoesOnDuty, OnDuty, unlockStore } from '@/local/unlock-store'
import { inTime, loaded } from '@/ui/answers'
import { Notice } from '@/ui/notice'
import { navigate } from './location'
import { usePeople } from './locked'

// The page to sell on, for whoever the server says is here (test/scenarios/PAY-01.md, from S14 on).

type Pins = ReturnType<typeof unlockStore>
/** bills, day, names and pins are made above the lock. names: of those who had the page open since the program was loaded, for a bill that somebody else began. */
export interface Selling { me: Me; bills: OpenBills; day?: Day; names: Map<number, string>; pins: Pins }

/** What GET /api/me says of this person. Of a duty or a shift it says nothing. */
export function sellerOf({ id, roles, rights }: Pick<Me, 'id' | 'roles' | 'rights'>) {
  const may = mayOf(rights)
  return {
    person: { id, seesCost: rights.includes('view-cost'), ceiling: ceilingOf({ roles, ...may }), sellerPinAt: null },
    staff: [{ id, ...may }],
  }
}

/** The server takes no more lots in one request. */
const most = 50
/** What is in the cart costs so much. Nobody keeps the answer, and the server decides who may have it (POS-02/S181). */
export async function askCosts(lots: number[], signal: AbortSignal) {
  const pages = Array.from({ length: Math.ceil(lots.length / most) }, (_, i) => lots.slice(i * most, (i + 1) * most).join(','))
  const all = await Promise.all(pages.map((ids) => loaded(listLotCosts({ ids }, { signal: AbortSignal.any([signal, inTime()]) }))))
  return new Map(all.flatMap((page) => page.lots.map(({ id, cost }) => [id, cost.perUnit] as const)))
}
/** Names stay no longer than they are looked at, and the server decides who may have them. */
export const askCustomers = (q: string, signal: AbortSignal) => loaded(findCustomers({ q }, { signal: AbortSignal.any([signal, inTime()]) }))
/** Only for a hint on an empty bill. Nothing that is sold waits for it (ADR 0006). */
export const hasPost = async () => (await loaded(listPharmacistPosts({ signal: inTime() }))).posts.some(({ state }) => state === 'now' || state === 'later')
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
    const pharmacists = all.flatMap(({ id, name, mayDispense, shut }) => (mayDispense ? [{ id, name, why: shut ? whyNoPin({ is: shut }) : undefined }] : []))
    return { can, pharmacists, whyNobody: its?.why ? whyNoPin(its.why) : undefined, names: new Map(all.map(({ id, name }) => [id, name])), pins: { of: can.map(({ id }) => id), whyNobody: why, classify: can.flatMap(({ id, name, mayClassify }) => (mayClassify ? [{ id, name }] : [])) } }
  }, [its])
}

const unknown: DutyHere = { posts: null, on: null }
const noOne: readonly OnDuty[] = []
/** Who is on duty on this device, also when another tab says so. Whoever gave the PIN for it is at once, as the bill that they confirmed waits for that, and is not any more when it could not be kept. */
function useDuty(pins: Pins, day: Day | undefined): Pick<Duty, 'posts' | 'on' | 'goOn' | 'goOff'> & { checkPin: CheckPin } {
  const [kept, setKept] = useState(unknown)
  const [fresh, setFresh] = useState(noOne)
  const reads = useRef({ last: 0, writing: 0, held: 0 })
  const look = useCallback(() => {
    const all = reads.current
    const [mine, isAfter] = [++all.last, !all.writing]
    void pins.duty().then((now) => {
      // What could not be read says nothing, so what was known before stays.
      if (mine !== all.last || all.held || 'is' in now) return
      if (isAfter) setFresh(noOne)
      setKept((was) => (JSON.stringify(was) === JSON.stringify(now) ? was : now))
    })
  }, [pins])
  useEffect(() => {
    const [all, stop, timer] = [reads.current, pins.watchEvents(look), setInterval(look, 30_000)]
    return () => { all.last++; stop(); clearInterval(timer) }
  }, [pins, look])
  const goOn = useCallback(async (staffId: number, at: number, isNew: GoesOnDuty) => {
    const all = reads.current
    // What is being read now does not know of it yet.
    all.last++
    all.writing++
    if (isNew) setFresh((those) => [...those, { staffId, since: at, seen: at }])
    const is = isNew === 'kept' ? { is: 'on' as const } : await pins.goOnDuty(staffId, at, isNew)
    all.writing--
    if (is.is !== 'on') setFresh(noOne)
    look()
    return is.is === 'on' ? null : is.is === 'not_in_charge' ? notInCharge : whyNoPin(is)
  }, [pins, look])
  const goOff = useCallback(async (staffId: number) => {
    const failed = await pins.goOffDuty(staffId, day?.clock.now().at ?? Date.now())
    look()
    return failed && (failed.is === 'cannot' ? `เครื่องนี้เก็บการออกเวรไม่ได้ · ${whyNot(failed)[1]}` : failed.is === 'no_series' ? `เครื่องนี้ยังไม่มีชุดเลขบิล จึงเก็บการออกเวรไม่ได้ · ${online}` : whyNoPin(failed))
  }, [pins, look, day])
  /** With a PIN that is for a duty too this device keeps that first. The page hears of it only after what the PIN is for, or the bill would not be as it was seen any more. */
  const checkPin = useCallback((...[staffId, pin, its, signal]: Parameters<CheckPin>) => {
    const [all, answer] = [reads.current, checkWith(pins)(staffId, pin, its, signal)]
    if (!its?.isDuty) return answer
    all.held++
    return answer.finally(() => setTimeout(() => { all.held--; look() }))
  }, [pins, look])
  const { posts, on } = kept
  return { posts, on: useMemo(() => (fresh.length ? [...(on ?? []), ...fresh.filter(({ staffId }) => !on?.some((o) => o.staffId === staffId))] : on), [on, fresh]), goOn, goOff, checkPin }
}
const checkWith = (pins: Pins): CheckPin => async (staffId, pin, its, signal) => {
  // Whoever went back before the answer is not on duty after it.
  const tried = await (its ? pins.approve(staffId, pin, its, its.isDuty && (() => !signal.aborted)) : pins.fits(staffId, pin))
  if (tried.is === 'not_in_charge') return { cannot: notInCharge }
  const answer = answerOf(tried)
  return answer === 'cannot' && tried.is !== 'approved' && tried.is !== 'wrong' && tried.is !== 'paused' ? { cannot: whyNoPin(tried) } : answer
}

export function SellPage({ me, bills, day, names, pins }: Selling) {
  const { person, staff: own } = useMemo(() => sellerOf(me), [me])
  const others = useApprovers(pins)
  const { checkPin, ...ofDuty } = useDuty(pins, day)
  const duty = { ...ofDuty, pharmacists: others.pharmacists, whyNobody: others.whyNobody }
  const staff = useMemo(() => [...own, ...others.can.filter((p) => p.id !== person.id).map(({ id, mayDispense, mayOverrideSafety, mayExceedDiscount }) => ({ id, mayDispense, mayOverrideSafety, mayExceedDiscount }))], [own, others, person])
  const { id, name } = me
  // They stay for as long as the page, as the bill may name one who can confirm nothing any more.
  useEffect(() => { for (const [each, its] of [...others.names, [id, name] as const]) names.set(each, its) }, [names, others, id, name])
  return <TillPage askCosts={person.seesCost ? askCosts : undefined} shopId={me.shopId} deviceCode={me.deviceCode} person={person} staff={staff} duty={duty} mayManageShop={me.rights.includes('manage-shop')} mayMoveCash={me.rights.includes('manage-cash')} seesExpected={me.rights.includes('view-expected-cash')} rights={me.rights} askCustomers={askCustomers} mayRefund={me.rights.includes('refund')} salesScope={me.salesScope} onBills={(bill) => navigate(`/sale/bills${bill === undefined ? '' : `?bill=${bill}`}`)} mayAddDrug={me.rights.includes('edit-products') && me.rights.includes('edit-prices')} firstSteps={{ rights: me.rights, onGo: navigate, hasPost }} staffName={(its) => (its === id ? name : (others.names.get(its) ?? names.get(its) ?? null))} checkPin={checkPin} pins={others.pins} bills={bills} {...(day && { day })} />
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
