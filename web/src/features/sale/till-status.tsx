import { useEffect, useState } from 'react'
import type { Queue } from '@/local/bill-store'
import type { Held } from '@/local/sale-pull'
import { StatusBadge } from '@/ui/notice'
import { timeOf, type Told } from './till-words'

// The one line over the page to sell on: whether the server is there, how many bills wait to be sent, and how old the data is (OFF-02,
// test/scenarios/OFF-01.md, from S213 on). It is always as high, so nothing moves under a hand that is about to press.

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
  const [because, waiting] = [queue?.because ?? null, queue?.waiting ?? 0]
  const [last, setLast] = useState<{ pull: Held['pull']; because: Queue['because']; waiting: number; is: 'there' | 'doubt' | 'away' }>({ pull, because, waiting, is: 'there' })
  if (last.pull !== pull || last.because !== because || last.waiting !== waiting) {
    const isThrough = because !== 'no_answer' && (last.because === 'no_answer' || waiting < last.waiting)
    const is = last.pull !== pull ? (pull?.is === 'no_answer' ? 'away' : 'there') : isThrough ? 'there' : because === 'no_answer' && last.because !== because && last.is === 'there' ? 'doubt' : last.is
    setLast({ pull, because, waiting, is })
  }
  const isLong = useLasting(last.is === 'doubt')
  return { isAway: last.is === 'away' || isLong, isWaiting: useLasting(waiting > 0) }
}

/** The data as the line says it: the last to hear of the server may be a bill. What else the server said of the data stays. */
export const asHeard = (held: Held, isAway: boolean): Held =>
  isAway === (held.pull?.is === 'no_answer') || (held.pull?.is !== 'no_answer' && held.pull?.is !== 'saved') ? held : { ...held, pull: { is: isAway ? 'no_answer' : 'saved' } }

/** away: why, when the server is away. waiting: how many bills, once that is worth telling. It is not read out by itself: the page reads the title of away, once. */
export function TillStatus({ away, isAsked, waiting, isLasting, at }: { away: Told | undefined; isAsked: boolean; waiting: number; isLasting: boolean | null; at: number }) {
  const words = [
    !away && isAsked && 'ต่อเซิร์ฟเวอร์ได้', waiting > 0 && `รอส่ง ${waiting.toLocaleString('en-US')} บิล`, `ข้อมูลขายล่าสุด ${timeOf(at)}`,
    away?.text, isLasting === false && 'เบราว์เซอร์นี้ไม่รับปากว่าจะเก็บข้อมูลไว้ถาวร', // a narrow page cuts the end
  ].filter(Boolean).join(' · ')
  return (
    <p className="flex h-9 shrink-0 items-center gap-2 border-b border-border px-3 text-sm text-muted-foreground">
      {away && <span className="shrink-0"><StatusBadge kind="warn">{away.title}</StatusBadge></span>}
      <span className="truncate">{words}</span>
    </p>
  )
}
