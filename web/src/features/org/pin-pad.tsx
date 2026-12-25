import { Delete } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { unlockDevice } from '@/api/org'
import { Button } from '@/ui/button'
import { Countdown, noAnswer, type useAttempt } from './attempt'

const LENGTH = 6
/** In milliseconds. A scanner that works as a keyboard is faster between two keys, a person is slower. */
const quickestPerson = 50
const modifiers = ['Shift', 'Control', 'Alt', 'Meta', 'CapsLock']

type PinPadProps = {
  staffId: number
  attempt: ReturnType<typeof useAttempt>
  onDone: () => Promise<void>
  /** No answer came, so the server may have unlocked. */
  onLost: () => void
}

/** Sends the PIN of this person at the last digit. The page shows only how many digits there are. */
export function PinPad({ staffId, attempt, onDone, onLost }: PinPadProps) {
  const digits = useRef('')
  const [count, setCount] = useState(0)
  const lastKey = useRef(-Infinity)
  const { send, refusal, setRefusal, busy, secondsLeft } = attempt
  const isOff = busy || secondsLeft > 0

  function put(next: string) {
    digits.current = next
    setCount(next.length)
  }
  async function add(digit: string) {
    // The last digit is there until the answer comes, also before the next render.
    if (isOff || digits.current.length === LENGTH) return
    setRefusal(undefined)
    put(digits.current + digit)
    if (digits.current.length < LENGTH) return
    const refused = await send(async () => {
      const answer = await unlockDevice({ staffId, pin: digits.current }, { signal: AbortSignal.timeout(10_000) })
      if (answer.status < 300) await onDone()
      return answer
    })
    if (refused) put('')
    if (refused === noAnswer) onLost()
  }
  function remove() {
    if (!isOff && digits.current.length < LENGTH) put(digits.current.slice(0, -1))
  }

  function onKey(event: KeyboardEvent) {
    if (event.ctrlKey || event.metaKey || event.altKey || modifiers.includes(event.key)) return
    const isScanned = !event.repeat && event.timeStamp - lastKey.current < quickestPerson
    lastKey.current = event.timeStamp
    // With a Thai keyboard the key gives a letter, and only its place says which digit is on it.
    const digit = /^\d$/.test(event.key) ? event.key : /^(?:Digit|Numpad)(\d)$/.exec(event.code)?.[1]
    if (isScanned) {
      // Enter at the end of a code would press the button that has the focus.
      event.preventDefault()
      if (isOff || digits.current.length === LENGTH) return
      put('')
      setRefusal({ code: '', message: 'ใส่ PIN จากเครื่องสแกนไม่ได้ กดทีละตัว' })
    } else if (digit) {
      event.preventDefault()
      if (!event.repeat) void add(digit)
    } else if (event.key === 'Backspace') {
      event.preventDefault()
      remove()
    }
  }
  useEffect(() => {
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  })

  return (
    <div className="flex flex-col items-center gap-3">
      <p className="text-sm text-muted-foreground">ใส่ PIN {LENGTH} หลัก</p>
      <div role="img" aria-label={`ใส่แล้ว ${count} หลัก`} className="flex gap-3">
        {Array.from({ length: LENGTH }, (_, index) => <span key={index} className={`size-3.5 rounded-full border border-input ${index < count ? 'bg-primary' : 'bg-card'}`} />)}
      </div>
      {/* Always there, so a screen reader hears the words arrive. */}
      <div className="flex min-h-12 flex-col items-center text-center text-md">
        <p role="alert" className="font-semibold">{refusal?.message}</p>
        <p role="status" className="text-muted-foreground">{busy && 'กำลังตรวจ…'}</p>
        <Countdown seconds={secondsLeft} />
      </div>
      <div className="grid w-full max-w-[18rem] grid-cols-3 gap-2">
        {[...'123456789'].map((digit) => <Button key={digit} variant="outline" size="lg" busy={isOff} onClick={() => void add(digit)}>{digit}</Button>)}
        <Button variant="outline" size="lg" className="col-start-2" busy={isOff} onClick={() => void add('0')}>0</Button>
        <Button variant="ghost" size="lg" busy={isOff} aria-label="ลบ" title="ลบ" onClick={remove}><Delete className="size-6" /></Button>
      </div>
    </div>
  )
}
