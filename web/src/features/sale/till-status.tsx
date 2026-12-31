import { useEffect, useState } from 'react'
import type { Queue } from '@/local/bill-store'
import type { Held } from '@/local/sale-pull'
import type { ShiftSeen } from '@/local/shift-store'
import { Button } from '@/ui/button'
import { StatusBadge } from '@/ui/notice'
import { shiftWords, soon, timeOf, type Told } from './till-words'

// The one line over the page to sell on: whether the server is there, how many bills and returns wait to be sent, how old the data is, and whether a shift is open (OFF-02,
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

/** returns: how many wait. The last of these: whether they have for a while.
 *  Whether the server is away, by whoever heard of it last: the data to sell with, asked for every few minutes, or a bill, sent when it is sold.
 *  A bill that does not get through is no more than a doubt until it lasts. isWaiting: bills have been waiting for a while. */
export function useServer(pull: Held['pull'], queue: Queue | undefined, returns = 0) {
  const [last, setLast] = useState<{ pull: Held['pull']; queue: Queue | undefined; is: 'there' | 'doubt' | 'away' }>({ pull, queue, is: 'there' })
  if (last.pull !== pull || last.queue !== queue) setLast({ pull, queue, is: last.pull !== pull ? (pull?.is === 'no_answer' ? 'away' : 'there') : byBills(last, queue) })
  const isLong = useLasting(last.is === 'doubt')
  return { isAway: last.is === 'away' || isLong, isWaiting: useLasting((queue?.waiting ?? 0) > 0), areReturnsWaiting: useLasting(returns > 0) }
}
function byBills({ queue: was, is }: { queue: Queue | undefined; is: 'there' | 'doubt' | 'away' }, now: Queue | undefined) {
  // What the store says at first may be from yesterday.
  if (!was || !now || (now.because === was.because && now.times === was.times && now.waiting >= was.waiting)) return is
  // One that somebody has to look at may be why itself.
  if (now.because === 'no_answer') return is === 'there' && now.waiting > 0 && (was.because !== 'no_answer' || now.times !== was.times) ? 'doubt' : is
  // The store of this device says nothing about the server.
  return now.because === 'storage' ? is : 'there'
}

/** away: why, when the server is away. waiting: how many bills, once that is worth telling, and returns: how many of those. It is not read out by itself: the page reads the title of away, once.
 *  cutoff: of the time to close the shift. It goes before the rest, which is cut first.
 *  onShift: opens what there is to do with the shift. Missing: nothing can be sold here yet. */
export function TillStatus({ away, isAsked, waiting, returns = 0, shift, cutoff, at, onShift }: { cutoff: string | null; onShift?: (() => void) | undefined; away: Told | undefined; isAsked: boolean; waiting: number; returns?: number; shift: ShiftSeen | undefined; at: number }) {
  const ofShift = shiftWords(shift)
  const isWaiting = waiting > 0 || returns > 0
  /** On a narrow page one line is left under away. When something waits it takes that, and the time that is near goes to the shift. */
  const near = away && isWaiting && cutoff?.startsWith(soon) ? cutoff.slice(soon.length) : null
  const theShift = near ? <><span className="sm:hidden">รอบขาย {near}</span><span className="max-sm:hidden">{ofShift}</span></> : ofShift
  const words = [
    !away && isAsked && 'ต่อเซิร์ฟเวอร์ได้', isWaiting && `รอส่ง ${[waiting > 0 && `${waiting.toLocaleString('en-US')} บิล`, returns > 0 && `ใบคืน ${returns.toLocaleString('en-US')} ใบ`].filter(Boolean).join(' และ ')}`, `ข้อมูลขายล่าสุด ${timeOf(at)}`, away?.text,
  ].filter(Boolean).join(' · ')
  // Always as high. When the page is narrow only the end of words is cut, and never what is said of the shift.
  return (
    <div data-slot="till-status" className="box-content flex h-14 shrink-0 items-center gap-2 border-b border-border pl-3 text-sm text-muted-foreground sm:h-9">
      <p className="flex min-w-0 flex-1 items-center gap-x-2 max-sm:flex-wrap">
        {away && <span className="shrink-0"><StatusBadge kind="warn">{away.title}</StatusBadge></span>}
        <span className={`min-w-0 sm:line-clamp-1 ${away ? 'line-clamp-1' : 'line-clamp-2'}`}>{cutoff && <span className={near ? 'max-sm:hidden' : undefined}><strong className="font-semibold text-foreground">{cutoff}</strong> · </span>}{words}</span>
      </p>
      {ofShift && (onShift ? <Button size="sm" variant="ghost" className="h-full! max-w-36 rounded-none! border-y-0 border-r-0 border-l-border! text-foreground whitespace-normal! sm:max-w-none" onClick={onShift}>{theShift}</Button> : <span className="max-w-36 shrink-0 pr-3 sm:max-w-none">{theShift}</span>)}
    </div>
  )
}
