import { useEffect, useRef } from 'react'
import { quickestPerson } from '@/ui/dialog'
import { codeIn, keysWith, noKeys, type Keys } from '@/ui/scan'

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
  /** The last space, and whether another key came after it. */
  const space = useRef<{ at: number; isScanned: boolean; isAlone: boolean }>(undefined)
  // On the whole page: after a button is gone the focus is nowhere.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const { key, target, timeStamp: at } = event
      const last = run.current && at - run.current.at < quickestPerson ? run.current : undefined
      const isQuick = at - lastKey.current < quickestPerson
      run.current = undefined
      lastKey.current = at
      if (!event.repeat) {
        if (space.current) space.current.isAlone = false
        space.current = key === ' ' ? { at, isScanned: isQuick, isAlone: true } : undefined
      }
      // A dialog has its own guard against a scanner.
      if (event.repeat || isText(target) || document.querySelector('[role=dialog]')) return
      const isField = target instanceof HTMLInputElement || target instanceof HTMLSelectElement
      const keys = keysWith(last ?? noKeys, event)
      if (keys.text) run.current = { ...keys, undo: last?.undo ?? (isField ? begin() : nothing) }
      const isDate = target instanceof HTMLInputElement && target.type === 'date'
      // A scanner must not press a button, whatever it read.
      if (isQuick && (key === 'Enter' ? !isField : key === ' ' && (isDate || !(target instanceof HTMLInputElement)))) event.preventDefault()
      if (key !== 'Enter' || !last) return
      const code = codeIn(last.text)
      // A day has eight digits, and 10000000 is the most that a bill can come to. Neither is typed in Thai letters.
      if (!code || (last.text === code && (code === '10000000' || (isDate && code.length === 8)))) return
      event.preventDefault()
      // A part of a day is not in the draft, so putting that back does not take it away.
      if (isDate && target.validity.badInput) target.value = ''
      last.undo()
      onCode(code)
    }
    // A button acts when Space comes up. The first key of a code looks like that of a person, so after a short press the
    // button waits until no other key can come from a scanner.
    function onKeyUp(event: KeyboardEvent) {
      const { key, target, timeStamp: at } = event
      const pressed = space.current
      if (key !== ' ' || !(target instanceof HTMLButtonElement) || document.querySelector('[role=dialog]')) return
      const left = pressed ? quickestPerson - (at - pressed.at) : 0
      if (pressed?.isAlone && !pressed.isScanned && left <= 0) return
      event.preventDefault()
      if (pressed?.isAlone && !pressed.isScanned) setTimeout(() => { if (pressed.isAlone && document.activeElement === target) target.click() }, left)
    }
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('keyup', onKeyUp, true)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('keyup', onKeyUp, true)
    }
  })
  /** Says later whether the person did nothing since: no key, and not in another place. moved: where the page itself puts the focus meanwhile. */
  return function watch(moved?: () => Element | null | undefined) {
    const [key, place] = [lastKey.current, document.activeElement]
    return () => lastKey.current === key && [place, document.body, moved?.()].includes(document.activeElement)
  }
}
