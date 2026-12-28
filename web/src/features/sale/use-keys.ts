import { useEffect, useEffectEvent } from 'react'
import { actions, nameOfKey, saleKeys, type SaleAction } from '@/local/sale-keys'
import { quickestPerson } from '@/ui/dialog'

const held = ['Shift', 'Alt', 'AltGraph', 'Control', 'Meta']
/** Says of each key, in the order they come, whether a person pressed it just now: not a scanner, and not one that is held down. */
export function personKeys() {
  let last = -Infinity
  return ({ key, repeat, timeStamp }: KeyboardEvent) => {
    // It belongs to the key after it, which a person presses soon.
    if (held.includes(key)) return false
    const isFast = timeStamp - last < quickestPerson
    last = timeStamp
    return !isFast && !repeat
  }
}

/** Hears the keys of the page to sell on, wherever the focus is. at: when it was pressed. */
export function useKeys(onKey: (does: SaleAction, at: number) => void) {
  const press = useEffectEvent(onKey)
  useEffect(() => {
    const isOfPerson = personKeys()
    // Before anything on the page may keep a key for itself, or one of a scanner would not be counted.
    const hear = (event: KeyboardEvent) => {
      const isPerson = isOfPerson(event)
      const [name, keys] = [nameOfKey(event), saleKeys()]
      const does = actions.find((each) => keys[each] === name)
      if (!does) return
      // Also when it does nothing now: the browser may have something else for it.
      event.preventDefault()
      if (isPerson) press(does, event.timeStamp)
    }
    addEventListener('keydown', hear, true)
    return () => removeEventListener('keydown', hear, true)
  }, [])
}
