import { useEffect, useRef, type RefObject } from 'react'
import { readEntry } from '@/local/entry'
import { quickestPerson } from '@/ui/dialog'
import { keysWith, noKeys, type Keys } from '@/ui/scan'

/** target and before: the field in which the first key came, and what stood there. */
type Run = Keys & { target: EventTarget | null; before: string }

/** In milliseconds. Nobody types a code on a button and then presses it at once. */
export const afterStray = 500
/** For the keys of a dialog that may be open without the page to sell on, which keeps slow scanners away: whether this one comes too soon after a letter or a digit. */
export function useStray() {
  const last = useRef(-Infinity)
  return ({ key, timeStamp }: { key: string; timeStamp: number }) => {
    if (key.length === 1 && key !== ' ') last.current = timeStamp
    return timeStamp - last.current < afterStray
  }
}

/** A code may begin with a space, and that one looks like a person's. What it pressed beside the search waits until no other key can come from a scanner, as it does everywhere after Enter (held-enter.ts). */
function useHeldSpace(search: RefObject<HTMLInputElement | null>) {
  useEffect(() => {
    const over = new AbortController()
    let isDown = false
    let waiting: ReturnType<typeof setTimeout> | undefined
    document.addEventListener('keydown', ({ key, repeat, target }) => {
      if (key === ' ' && repeat) return
      clearTimeout(waiting)
      isDown = key === ' ' && target instanceof HTMLButtonElement && !!search.current?.closest('section')?.contains(target)
    }, { capture: true, signal: over.signal })
    document.addEventListener('click', (event) => {
      const button = event.target
      if (!isDown || event.detail > 0 || !(button instanceof HTMLButtonElement)) return
      isDown = false
      event.preventDefault()
      event.stopPropagation()
      waiting = setTimeout(() => { if (document.activeElement === button) button.click() }, quickestPerson)
    }, { capture: true, signal: over.signal })
    return () => { clearTimeout(waiting); over.abort() }
  }, [search])
}

/** As if somebody had typed it, so that React knows. */
export function put(field: HTMLInputElement, text: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, text)
  field.dispatchEvent(new Event('input', { bubbles: true }))
}

/**
 * Every scan on the page, wherever the focus is. onScan gets its keys, and what somebody had typed in the search before, which is empty now.
 * isCovered: something is open over the page. Asked at the scan, and then the focus stays where it is.
 */
export function useScans(search: RefObject<HTMLInputElement | null>, isCovered: () => boolean, onScan: (keys: string, before: string) => void) {
  const run = useRef<Run>(undefined)
  /** When a letter or a digit last came where nobody can type. */
  const stray = useRef(-Infinity)
  useHeldSpace(search)
  useEffect(() => {
    // On the document, before any field or button gets the key.
    function onKeyDown(event: KeyboardEvent) {
      const { key, target, timeStamp } = event
      const field = target instanceof HTMLInputElement ? target : null
      const isWriting = field || target instanceof HTMLTextAreaElement
      const last = run.current && timeStamp - run.current.at < quickestPerson ? run.current : undefined
      const keys = keysWith(last ?? noKeys, event)
      run.current = event.repeat || !keys.text ? undefined : { ...keys, target: last?.target ?? target, before: last?.before ?? field?.value ?? '' }
      // Nor may a space in it.
      if (key === ' ' && last && !field) event.preventDefault()
      if (!field && key.length === 1 && key !== ' ' && keys.text) stray.current = timeStamp
      // Of a scanner that is as slow as a person, or that sends a second Enter. One press is all that it takes to pay.
      // When Space comes up: useScanGuard.
      if ((key === 'Enter' || key === ' ') && !isWriting && timeStamp - stray.current < afterStray) event.preventDefault()
      if (key !== 'Enter' || !last) return
      // A field that is for a barcode keeps the last one, and nothing else hears of it.
      if (field && field === last.target && field.matches('[data-takes-code]')) {
        event.preventDefault()
        event.stopPropagation()
        const entry = readEntry(last.text, true)
        // What nobody can read stays as it came, and the dialog says so.
        return entry.is === 'words' ? undefined : put(field, entry.is === 'code' ? entry.code : last.text)
      }
      // A scanner must not press a button, whatever it read. For the fields of the page: useScanGuard.
      if (!field) event.preventDefault()
      const isCode = readEntry(last.text, true).is !== 'words'
      const isInSearch = last.target === search.current
      // Words that came this fast stay in the search. Anywhere else they are what is left of a code.
      if (!isCode && (isInSearch || last.text.length < 4)) return
      event.preventDefault()
      event.stopPropagation()
      const before = isInSearch ? last.before : (search.current?.value ?? '')
      if (field && !isInSearch) put(field, last.before)
      if (search.current) put(search.current, '')
      // What somebody typed there counts first. The field reads it when it loses the focus.
      // Out of a list too: the next arrow is for the lines of the bill, and would change it.
      if ((field || target instanceof HTMLSelectElement) && !isInSearch && !isCovered()) search.current?.focus()
      onScan(last.text, before)
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  })
}
