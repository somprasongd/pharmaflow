import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react'
import { afterStray } from '@/ui/scan'

/** Around a dialog whose submit button merges or splits files. The keyboard presses it only when no other key came just before or after: a scanner may be as slow as a person, and a space or an Enter may stand anywhere in what it sends. */
export function MeantPress({ isTooSoon, children }: { /** What has to be read first came only just now. */ isTooSoon?: () => boolean; children: ReactNode }) {
  const last = useRef(-Infinity)
  const waiting = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(waiting.current), [])
  function onKeyDownCapture(event: KeyboardEvent) {
    const { key, target, timeStamp, repeat } = event
    const isAlone = !repeat && timeStamp - last.current >= afterStray
    if (!repeat) clearTimeout(waiting.current)
    // Tab is how somebody gets to the button.
    if (key !== 'Tab' && key !== 'Shift') last.current = timeStamp
    if (!(target instanceof HTMLButtonElement) || target.type !== 'submit' || (key !== 'Enter' && key !== ' ')) return
    event.preventDefault()
    if (isAlone && !isTooSoon?.()) waiting.current = setTimeout(() => { if (document.activeElement === target) target.click() }, afterStray)
  }
  return <div className="contents" onKeyDownCapture={onKeyDownCapture}>{children}</div>
}

/** Without it somebody would press again before the button did anything. */
export const HowByKeys = ({ name }: { name: string }) => <p className="basis-full text-sm text-muted-foreground">ใช้แป้นพิมพ์: เลื่อนไปที่ปุ่ม “{name}” กด Enter หนึ่งครั้ง แล้วรอครู่เดียว</p>

/** What is said below what a small screen shows. */
export const bringUp = (place: HTMLElement | null) => place?.scrollIntoView({ block: 'nearest' })
