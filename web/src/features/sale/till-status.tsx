import { useEffect, useState } from 'react'
import type { Queue } from '@/local/bill-store'
import type { Held } from '@/local/sale-pull'
import type { ShiftSeen } from '@/local/shift-store'
import { StatusBadge } from '@/ui/notice'
import { shiftWords, timeOf, type Told } from './till-words'

// The one line over the page to sell on: whether the server is there, how many bills wait to be sent, how old the data is, and whether a shift is open (OFF-02,
// test/scenarios/OFF-01.md, from S213 on, and PAY-03.md, S55). It is always as high, so nothing moves under a hand that is about to press.

/** What is over sooner is not told: a bill is sent in a moment, and is tried again after five seconds. In milliseconds. */
const short = 10_000
/** Whether it has been so for that long. It ends at once. */
function useLasting(is: boolean) {
  const [lasts, setLasts] = useState(false)
  if (lasts && !is) setLasts(false)
  useEffect(() => {
    if (!is) return
    const timer = setTimeout(() => setLasts(true), short)
    return () => clearTimeout(timer)
  }, [is])
  return is && lasts
}

/** Whether the server is away, by whoever heard of it last: the data to sell with, asked for every few minutes, or a bill, sent when it is sold.
 *  A bill that does not get through is no more than a doubt until it lasts. isWaiting: bills have been waiting for a while. */
export function useServer(pull: Held['pull'], queue: Queue | undefined) {
  const [last, setLast] = useState<{ pull: Held['pull']; queue: Queue | undefined; is: 'there' | 'doubt' | 'away' }>({ pull, queue, is: 'there' })
  if (last.pull !== pull || last.queue !== queue) setLast({ pull, queue, is: last.pull !== pull ? (pull?.is === 'no_answer' ? 'away' : 'there') : byBills(last, queue) })
  const isLong = useLasting(last.is === 'doubt')
  return { isAway: last.is === 'away' || isLong, isWaiting: useLasting((queue?.waiting ?? 0) > 0) }
}
function byBills({ queue: was, is }: { queue: Queue | undefined; is: 'there' | 'doubt' | 'away' }, now: Queue | undefined) {
  // What the store says at first may be from yesterday.
  if (!was || !now || (now.because === was.because && now.times === was.times && now.waiting >= was.waiting)) return is
  // One that somebody has to look at may be why itself.
  if (now.because === 'no_answer') return is === 'there' && now.waiting > 0 && (was.because !== 'no_answer' || now.times !== was.times) ? 'doubt' : is
  // The store of this device says nothing about the server.
  return now.because === 'storage' ? is : 'there'
}

/** away: why, when the server is away. waiting: how many bills, once that is worth telling. It is not read out by itself: the page reads the title of away, once. */
export function TillStatus({ away, isAsked, waiting, shift, at }: { away: Told | undefined; isAsked: boolean; waiting: number; shift: ShiftSeen | undefined; at: number }) {
  // What went wrong with it comes before what a narrow page may cut.
  const [isOpen, ofShift] = [shift?.is === 'open', shiftWords(shift)]
  const words = [
    !away && isAsked && 'ต่อเซิร์ฟเวอร์ได้', waiting > 0 && `รอส่ง ${waiting.toLocaleString('en-US')} บิล`, !isOpen && ofShift, `ข้อมูลขายล่าสุด ${timeOf(at)}`, isOpen && ofShift,
    away?.text,
  ].filter(Boolean).join(' · ')
  // Always as high, and only its end is cut when the page is narrow.
  return (
    <div data-slot="till-status" className="shrink-0 border-b border-border px-3 text-sm text-muted-foreground">
      <p className="flex h-14 items-center gap-2 sm:h-9">
        {away && <span className="shrink-0"><StatusBadge kind="warn">{away.title}</StatusBadge></span>}
        <span className="line-clamp-2 sm:line-clamp-1">{words}</span>
      </p>
    </div>
  )
}
