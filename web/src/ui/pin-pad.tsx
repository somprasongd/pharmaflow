import { Delete } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Countdown, type Attempt } from './attempt'
import { Button } from './button'
import { quickestPerson } from './dialog'

const modifiers = ['Shift', 'Control', 'Alt', 'Meta', 'CapsLock']

type PinPadProps = {
  label: string
  length?: number
  attempt: Attempt
  /** The digits on the page cannot be pressed yet: a second press on what was there before may come. */
  isResting?: boolean
  /** What has to be done before anybody gives a PIN here. Until then it takes no digit. */
  waitsFor?: string | undefined
  /** At the last digit. The digits are gone from here when it ends. Without a promise it has ended, and the next digit counts. */
  onFull: (digits: string) => Promise<void> | undefined
}

const isField = (at: unknown): at is HTMLElement => at instanceof HTMLInputElement || at instanceof HTMLTextAreaElement
/** For a dialog where somebody types a PIN. From the moment that it is there no field behind it gets the caret or a digit, whatever the page does meanwhile: there all could read it. */
export function NothingBehind() {
  const here = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const dialog = here.current?.closest<HTMLElement>('[role=dialog]')
    if (!dialog) return
    const over = new AbortController()
    const comeBack = () => { const at = document.activeElement; if (isField(at) && !at.closest('[role=dialog]')) dialog.focus({ preventScroll: true }) }
    comeBack()
    document.addEventListener('focusin', comeBack, { signal: over.signal })
    // Chrome puts text that comes without key presses, as from a keyboard on the screen, in the field behind that had the caret last.
    for (const type of ['beforeinput', 'textInput']) document.addEventListener(type, (event) => { if (!isField(event.target) || !event.target.closest('[role=dialog]')) event.preventDefault() }, { capture: true, signal: over.signal })
    return () => over.abort()
  }, [])
  return <span ref={here} hidden />
}

/** For a PIN or a code. The page shows only how many digits there are. */
export function PinPad({ label, length = 6, attempt, isResting = false, waitsFor, onFull }: PinPadProps) {
  const digits = useRef('')
  const [count, setCount] = useState(0)
  const lastKey = useRef(-Infinity)
  const { refusal, setRefusal, busy, secondsLeft } = attempt
  const isOff = busy || secondsLeft > 0 || !!waitsFor
  /** The last digit came from a key, and may still be the first one of a scan. */
  const waiting = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(waiting.current), [])
  const latest = useRef(onFull)
  useEffect(() => { latest.current = onFull })

  function put(next: string) {
    digits.current = next
    setCount(next.length)
  }
  async function finish() {
    waiting.current = undefined
    const sending = latest.current(digits.current)
    // Whoever types on would lose a digit in even the shortest wait.
    if (sending) await sending
    put('')
  }
  async function add(digit: string, isKey = false) {
    // The last digit is there until the answer comes, also before the next render.
    if (isOff || digits.current.length === length) return
    setRefusal(undefined)
    put(digits.current + digit)
    if (digits.current.length < length) return
    // Twice as long as a scanner takes, for a page that is busy.
    if (isKey) waiting.current = setTimeout(() => void finish(), 2 * quickestPerson)
    else await finish()
  }
  function remove() {
    if (!isOff && digits.current.length < length) put(digits.current.slice(0, -1))
  }

  function onKey(event: KeyboardEvent) {
    // What somebody types in a field is no PIN.
    if (event.target instanceof HTMLInputElement) return
    if (event.ctrlKey || event.metaKey || event.altKey || modifiers.includes(event.key)) return
    const isScanned = !event.repeat && event.timeStamp - lastKey.current < quickestPerson
    lastKey.current = event.timeStamp
    const wasWaiting = waiting.current !== undefined
    clearTimeout(waiting.current)
    waiting.current = undefined
    // A person pressed this one, and so the last digit too.
    if (wasWaiting && !isScanned) void finish()
    // With a Thai keyboard the key gives a letter, and only its place says which digit is on it.
    const digit = /^\d$/.test(event.key) ? event.key : /^(?:Digit|Numpad)(\d)$/.exec(event.code)?.[1]
    if (isScanned) {
      // Enter at the end of a code would press the button that has the focus.
      event.preventDefault()
      if (isOff || (digits.current.length === length && !wasWaiting)) return
      put('')
      setRefusal({ code: '', message: 'ใส่ PIN จากเครื่องสแกนไม่ได้ กดทีละตัว' })
    } else if (digit) {
      event.preventDefault()
      if (!event.repeat) void add(digit, true)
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
      <NothingBehind />
      <p aria-live="polite" className="text-sm text-muted-foreground">{label}</p>
      <div role="img" aria-label={`ใส่แล้ว ${count} หลัก`} className="flex gap-3">
        {Array.from({ length: length }, (_, index) => <span key={index} className={`size-3.5 rounded-full border border-input ${index < count ? 'bg-primary' : 'bg-card'}`} />)}
      </div>
      {/* Always there, so a screen reader hears the words arrive. */}
      <div className="flex min-h-12 flex-col items-center text-center text-md">
        <p role="alert" className="font-semibold">{refusal?.fields?.[0]?.message ?? refusal?.message}</p>
        <p role="status" className="text-muted-foreground">{busy ? 'กำลังตรวจ…' : waitsFor}</p>
        <Countdown seconds={secondsLeft} />
      </div>
      <div className="grid w-full max-w-[18rem] grid-cols-3 gap-2">
        {[...'123456789'].map((digit) => <Button key={digit} variant="outline" size="lg" busy={isOff || isResting} onClick={() => void add(digit)}>{digit}</Button>)}
        <Button variant="outline" size="lg" className="col-start-2" busy={isOff || isResting} onClick={() => void add('0')}>0</Button>
        <Button variant="ghost" size="lg" busy={isOff} aria-label="ลบ" title="ลบ" onClick={remove}><Delete className="size-6" /></Button>
      </div>
    </div>
  )
}
