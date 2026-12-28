import { useEffect, useMemo, useSyncExternalStore } from 'react'
import type { Me } from '@/api/api.gen.schemas'
import { TillPage, type Day } from '@/features/sale/till-page'
import { ceilingOf } from '@/local/give'
import type { OpenBills } from '@/local/open-bill'
import { Notice } from '@/ui/notice'

// The page to sell on, for whoever the server says is here (test/scenarios/PAY-01.md, from S14 on).

/** bills, day and names are made above the lock. names: of those who had the page open since the program was loaded, for a bill that somebody else began. */
export interface Selling { me: Me; bills: OpenBills; day?: Day; names: Map<number, string> }

/** What GET /api/me says of this person. Of anybody else, a duty or a shift it says nothing, so nothing is known of those. */
export function sellerOf({ id, roles, rights }: Pick<Me, 'id' | 'roles' | 'rights'>) {
  const mayExceedDiscount = rights.includes('exceed-discount-limit')
  return {
    person: { id, seesCost: rights.includes('view-cost'), ceiling: ceilingOf({ roles, mayExceedDiscount }), sellerPinAt: null },
    staff: [{ id, mayDispense: rights.includes('dispense-controlled'), mayExceedDiscount }],
  }
}

export function SellPage({ me, bills, day, names }: Selling) {
  const { person, staff } = useMemo(() => sellerOf(me), [me])
  const { id, name } = me
  useEffect(() => { names.set(id, name) }, [names, id, name])
  return <TillPage shopId={me.shopId} deviceCode={me.deviceCode} person={person} staff={staff} mayManageShop={me.rights.includes('manage-shop')} mayMoveCash={me.rights.includes('manage-cash')} seesExpected={me.rights.includes('view-expected-cash')} staffName={(its) => (its === id ? name : (names.get(its) ?? null))} bills={bills} {...(day && { day })} />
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
