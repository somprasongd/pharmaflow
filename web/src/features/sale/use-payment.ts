import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Sale, Sold } from '@/local/bill-store'
import type { OpenBills, Paid } from '@/local/open-bill'
import type { OtherPaid } from '@/local/paid'
import { whyNoBill, type NoBill, type Unsold } from './pay-words'
import type { Payment } from './use-sale'

/** How often it looks whether the page heard of what the store has already, and how long in between, in milliseconds. */
const [looks, between] = [8, 250]
/** After this it says that it is not known yet. */
const long = 5_000

/** Takes the money for one bill at a time. sell: of the store that the page to sell on uses. onKept: a bill is kept, so the next one needs
 *  another number. isOver: this device may not sell any more, so nothing is kept from then on. era: another one when the data is of another installation, and then the
 *  bill that is being paid is not of it. What onPay gave always ends: with sold once
 *  the bill is kept, and else with back when somebody leaves, or this page goes. */
export function usePayment({ sell, bills, onKept, isOver, era = 0 }: { isOver: boolean; era?: number; sell: (sale: Omit<Sale, 'code'>) => Promise<Sold>; bills: OpenBills; onKept: () => void }) {
  const [paying, setPaying] = useState<Payment>()
  const [noBill, setNoBill] = useState<NoBill>()
  const [busy, setBusy] = useState<'busy' | 'long'>()
  // At once, for a second press before the page is drawn again, and for when the page is gone.
  const now = useRef<{ end?: ((how: Paid) => void) | undefined; isBusy: boolean; isGone: boolean }>({ isBusy: false, isGone: false })

  function leave(how: Paid) {
    now.current.end?.(how)
    now.current.end = undefined
    setPaying(undefined)
  }
  useEffect(() => {
    const its = now.current
    its.isGone = false
    // While it is being kept, how that ends counts.
    return () => { its.isGone = true; if (!its.isBusy) its.end?.('back'); bills.leave() }
  }, [bills])
  const [begun, setBegun] = useState(era)
  const isEnded = isOver || (!!paying && begun !== era)
  const over = useRef(isEnded)
  const close = useEffectEvent(() => {
    if (now.current.isBusy) return
    // At once: how it ended is heard only later, and until then nobody would know whether the bill was sold.
    bills.comeBack(true)
    leave('back')
  })
  // Before the page to sell on that went with the data says whether its bill was sold.
  useLayoutEffect(() => { over.current = isEnded; if (isEnded && paying) close() }, [isEnded, paying])

  /** The payment before this one of the same bill, which nobody waited for, ended with a sale after all. That one shows what was sold. */
  const isSold = () => !!paying && bills.stateOf(paying.checked.bill.id) === 'sold'
  const isDone = useSyncExternalStore(bills.watch, isSold)
  const finish = useEffectEvent(() => { if (!now.current.isBusy) leave('sold') })
  useEffect(() => { if (isDone) finish() }, [isDone])

  const onPay = (bill: Payment) => new Promise<Paid>((end) => {
    now.current.end = end
    setNoBill(undefined)
    setBegun(era)
    setPaying(bill)
  })

  /** Checked again each time, with the time of then. moved: the page to sell on says what is not as it was. */
  async function keep(bill: Payment, tendered: number, others: readonly OtherPaid[]): Promise<Sold | 'moved' | 'unsure'> {
    for (let left = looks; ; left--) {
      const its = bill.again(others)
      if (!its) return 'moved'
      const sold = await sell({ ...its, round: bill.round, tendered, others }).catch(() => 'unsure' as const)
      const isBehind = sold !== 'unsure' && sold.is === 'refused' && (sold.because === 'data_changed' || sold.because === 'lots_changed')
      if (!isBehind || !left || over.current) return sold
      await new Promise((done) => setTimeout(done, between))
      if (now.current.isGone || over.current) return sold
    }
  }
  /** tendered: in cash, and 0 when none is needed. others: whoever presses saw that they came in. */
  async function pay(tendered: number, others: readonly OtherPaid[] = []) {
    if (!paying || now.current.isBusy || over.current) return
    now.current.isBusy = true
    setBusy('busy')
    setNoBill(undefined)
    const timer = setTimeout(() => setBusy('long'), long)
    const sold = await keep(paying, tendered, others)
    clearTimeout(timer)
    now.current.isBusy = false
    setBusy(undefined)
    if (isSold()) return leave('sold')
    if (sold === 'moved') return leave('back')
    if (sold !== 'unsure' && sold.is === 'sold') {
      bills.tellSold(sold.bill, sold.isAgain ? 'again' : 'sold', !now.current.isGone)
      onKept()
      return leave('sold')
    }
    if (sold !== 'unsure' && sold.is === 'sold_otherwise') {
      paying.renew()
      bills.tellSold(sold.bill, 'otherwise', !now.current.isGone)
      return leave('back')
    }
    tellNoBill(paying, sold)
  }
  function tellNoBill({ checked, renew }: Payment, why: Unsold) {
    const { id } = checked.bill
    if (why === 'unsure') bills.doubt(id)
    const its = whyNoBill(why, bills.isUnsure(id))
    setNoBill({ ...its, canRetry: its.canRetry && !over.current })
    if (now.current.isGone) {
      leave('back')
      return bills.leaveWord(id, its)
    }
    // Nothing is sold with that number any more.
    if (why !== 'unsure' && why.is === 'refused' && why.because === 'unreadable') renew()
  }
  return { onPay, paying, noBill, busy, pay, back: () => { if (!now.current.isBusy) leave('back') }, isKeeping: () => now.current.isBusy }
}
