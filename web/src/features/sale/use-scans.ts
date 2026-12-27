import { useEffect, useRef, type RefObject } from 'react'
import { readEntry } from '@/local/entry'
import { quickestPerson } from '@/ui/dialog'
import { keysWith, noKeys, type Keys } from '@/ui/scan'

/** target and before: the field in which the first key came, and what stood there. */
type Run = Keys & { target: EventTarget | null; before: string }

/** As if somebody had typed it, so that React knows. */
function put(field: HTMLInputElement, text: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, text)
  field.dispatchEvent(new Event('input', { bubbles: true }))
}

/**
 * Every scan on the page, wherever the focus is. onScan gets its keys, and what somebody had typed in the search before, which is empty now.
 * onMissed: a dialog was open, so nothing took it. In a field of the dialog it stands where everybody sees it.
 */
export function useScans(search: RefObject<HTMLInputElement | null>, onScan: (keys: string, before: string) => void, onMissed: (keys: string) => void) {
  const run = useRef<Run>(undefined)
  useEffect(() => {
    // On the document, before any field or button gets the key.
    function onKeyDown(event: KeyboardEvent) {
      const { key, target, timeStamp } = event
      const field = target instanceof HTMLInputElement ? target : null
      const last = run.current && timeStamp - run.current.at < quickestPerson ? run.current : undefined
      const keys = keysWith(last ?? noKeys, event)
      run.current = event.repeat || !keys.text ? undefined : { ...keys, target: last?.target ?? target, before: last?.before ?? field?.value ?? '' }
      if (key !== 'Enter' || !last) return
      // A scanner must not press a button, whatever it read. For the fields of the page: useScanGuard.
      if (!field) event.preventDefault()
      const isCode = readEntry(last.text, true).is !== 'words'
      const dialog = document.querySelector('[role=dialog]')
      if (dialog) {
        if (!isCode || (field && dialog.contains(field))) return
        // The focus may still be behind the dialog.
        if (field) { event.preventDefault(); event.stopPropagation(); put(field, last.before) }
        return onMissed(last.text)
      }
      const isInSearch = last.target === search.current
      // Words that came this fast stay in the search. Anywhere else they are what is left of a code.
      if (!isCode && (isInSearch || last.text.length < 4)) return
      event.preventDefault()
      event.stopPropagation()
      const before = isInSearch ? last.before : (search.current?.value ?? '')
      if (field && !isInSearch) put(field, last.before)
      if (search.current) put(search.current, '')
      // What somebody typed there counts first. The field reads it when it loses the focus.
      if (field && !isInSearch) search.current?.focus()
      onScan(last.text, before)
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  })
}
