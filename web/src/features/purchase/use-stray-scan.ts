import { useRef, type KeyboardEvent } from 'react'
import { isLikeBarcode } from '@/ui/answers'
import { quickestPerson } from '@/ui/dialog'

/** A text may be all digits. Nobody can tell a lot number from a barcode. */
const isText = (target: EventTarget) => target instanceof HTMLInputElement && target.type !== 'date' && !target.getAttribute('inputmode')

type Run = { digits: string; at: number; undo: () => void }

/**
 * A box that is scanned while the focus is not in the field to scan in. The code stands in a field by the time its Enter
 * says what it was, so begin is asked with every first digit how to put back what was there. The time only says which
 * digits came together: no person types eight in a row that fast.
 */
export function useStrayScan(begin: () => () => void) {
  const run = useRef<Run>(undefined)
  return {
    isRunning: () => !!run.current && performance.now() - run.current.at < quickestPerson,
    /** For onKeyDownCapture. With the Enter of a scan: its code, and everything is put back. */
    codeOf(event: KeyboardEvent<HTMLElement>): string | undefined {
      const { key, target, currentTarget, timeStamp: at } = event
      const last = run.current && at - run.current.at < quickestPerson ? run.current : undefined
      run.current = undefined
      // A dialog that was opened from here is not in here.
      if (event.repeat || isText(target) || !currentTarget.contains(target as Node)) return undefined
      if (/^\d$/.test(key)) run.current = { digits: (last?.digits ?? '') + key, at, undo: last?.undo ?? begin() }
      // A day has eight digits, and 10000000 is the most that a bill can come to.
      const isDay = target instanceof HTMLInputElement && target.type === 'date'
      if (key !== 'Enter' || !last || !isLikeBarcode(last.digits) || last.digits === '10000000' || (isDay && last.digits.length === 8)) return undefined
      event.preventDefault()
      last.undo()
      return last.digits
    },
  }
}
