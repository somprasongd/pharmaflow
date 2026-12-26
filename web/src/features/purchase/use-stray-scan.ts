import { useEffect, useRef } from 'react'
import { isLikeBarcode } from '@/ui/answers'
import { quickestPerson } from '@/ui/dialog'

/** A text may be all digits. Nobody can tell a lot number from a barcode. */
const isText = (target: EventTarget | null) => target instanceof HTMLInputElement && target.type !== 'date' && !target.getAttribute('inputmode')
const nothing = () => { /* The digits went nowhere. */ }

type Run = { digits: string; at: number; undo: () => void }

/**
 * A box that is scanned while the focus is not in the field to scan in: in another field, on a button, or nowhere. In a
 * field the code stands there by the time its Enter says what it was, so begin is asked with every first digit how to put
 * back what was there. The time only says which digits came together: no person types eight in a row that fast.
 */
export function useStrayScan(begin: () => () => void, onCode: (code: string) => void) {
  const run = useRef<Run>(undefined)
  const lastKey = useRef(-Infinity)
  // On the whole page: after a button is gone the focus is nowhere.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const { key, target, timeStamp: at } = event
      const last = run.current && at - run.current.at < quickestPerson ? run.current : undefined
      const isQuick = at - lastKey.current < quickestPerson
      run.current = undefined
      lastKey.current = at
      // A dialog has its own guard against a scanner.
      if (event.repeat || isText(target) || document.querySelector('[role=dialog]')) return
      const isField = target instanceof HTMLInputElement || target instanceof HTMLSelectElement
      if (/^\d$/.test(key)) run.current = { digits: (last?.digits ?? '') + key, at, undo: last?.undo ?? (isField ? begin() : nothing) }
      if (key !== 'Enter') return
      // A scanner must not press a button, whatever it read.
      if (isQuick && !isField) event.preventDefault()
      // A day has eight digits, and 10000000 is the most that a bill can come to.
      const isDate = target instanceof HTMLInputElement && target.type === 'date'
      if (!last || !isLikeBarcode(last.digits) || last.digits === '10000000' || (isDate && last.digits.length === 8)) return
      event.preventDefault()
      // A part of a day is not in the draft, so putting that back does not take it away.
      if (isDate && target.validity.badInput) target.value = ''
      last.undo()
      onCode(last.digits)
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  })
  return { isRunning: () => !!run.current && performance.now() - run.current.at < quickestPerson }
}
