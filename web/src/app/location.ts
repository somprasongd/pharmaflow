import { useSyncExternalStore } from 'react'

const subscribe = (changed: () => void) => {
  addEventListener('popstate', changed)
  return () => removeEventListener('popstate', changed)
}

/** The path in the address bar. */
export const usePath = () => useSyncExternalStore(subscribe, () => location.pathname)

/** What stands after the path from the question mark on, or nothing. */
export const useSearch = () => useSyncExternalStore(subscribe, () => location.search)

/** Shows another page, or the same one with other filters, without loading the app again. inPlace: going back does not find what is shown now. */
export function navigate(address: string, inPlace = false) {
  if (address === location.pathname + location.search + location.hash) return
  history[inPlace ? 'replaceState' : 'pushState'](null, '', address)
  dispatchEvent(new PopStateEvent('popstate'))
}

type Click = { button: number; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }

/** False when the person asks the browser for a new tab, a new window or a download. */
export const opensHere = (click: Click) => click.button === 0 && !click.ctrlKey && !click.metaKey && !click.shiftKey && !click.altKey

/** For a link in the program: a plain click stays in the app. False when the browser does what was asked. */
export function follow(event: Click & { preventDefault: () => void }, address: string) {
  if (!opensHere(event)) return false
  event.preventDefault()
  navigate(address)
  return true
}
