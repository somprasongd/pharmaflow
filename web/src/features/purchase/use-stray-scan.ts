import { useEffect, useRef } from 'react'
import { isLikeBarcode } from '@/ui/answers'
import { quickestPerson } from '@/ui/dialog'
import { codeOf, isLetterCode, keysWith, noKeys, type Keys } from '@/ui/scan'

/** A text may be all digits. Nobody can tell a lot number from a barcode. */
const isText = (target: EventTarget | null) => target instanceof HTMLInputElement && target.type !== 'date' && !target.getAttribute('inputmode')
const nothing = () => { /* The code went nowhere. */ }

type Run = Keys & { undo: () => void }

/**
 * A box that is scanned while the focus is not in the field to scan in: in another field, on a button, or nowhere. In a
 * field the code stands there by the time its Enter says what it was, so begin is asked with every first key how to put
 * back what was there. The time only says which keys came together: no person types eight in a row that fast.
 */
export function useStrayScan(begin: () => () => void, onCode: (code: string) => void) {
  const run = useRef<Run>(undefined)
  const lastKey = useRef(-Infinity)
  // On the whole page: after a button is gone the focus is nowhere.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const { key, target, timeStamp: at } = event
      if (key === 'Shift') return // it belongs to the capital letter after it
      const last = run.current && at - run.current.at < quickestPerson ? run.current : undefined
      const isQuick = at - lastKey.current < quickestPerson
      run.current = undefined
      lastKey.current = at
      // A dialog has its own guard against a scanner.
      if (event.repeat || isText(target) || document.querySelector('[role=dialog]')) return
      const isField = target instanceof HTMLInputElement || target instanceof HTMLSelectElement
      const keys = keysWith(last ?? noKeys, event)
      if (keys.text) run.current = { ...keys, undo: last?.undo ?? (isField ? begin() : nothing) }
      if (key !== 'Enter') return
      // A scanner must not press a button, whatever it read.
      if (isQuick && !isField) event.preventDefault()
      // A day has eight digits, and 10000000 is the most that a bill can come to.
      const isDate = target instanceof HTMLInputElement && target.type === 'date'
      const code = last ? codeOf(last.text, true) : ''
      if (!last || !(isLikeBarcode(code) || isLetterCode(code)) || code === '10000000' || (isDate && code.length === 8)) return
      event.preventDefault()
      // A part of a day is not in the draft, so putting that back does not take it away.
      if (isDate && target.validity.badInput) target.value = ''
      last.undo()
      onCode(code)
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  })
  /** Says later whether the person did nothing since: no key, and not in another place. */
  return function watch() {
    const [key, place] = [lastKey.current, document.activeElement]
    return () => lastKey.current === key && (document.activeElement === place || document.activeElement === document.body)
  }
}
