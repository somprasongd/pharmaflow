import { useSyncExternalStore } from 'react'

const subscribe = (changed: () => void) => {
  addEventListener('popstate', changed)
  return () => removeEventListener('popstate', changed)
}

/** The path in the address bar. */
export const usePath = () => useSyncExternalStore(subscribe, () => location.pathname)

/** Shows another page without loading the app again. */
export function navigate(path: string) {
  if (path === location.pathname) return
  history.pushState(null, '', path)
  dispatchEvent(new PopStateEvent('popstate'))
}

type Click = { button: number; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }

/** False when the person asks the browser for a new tab, a new window or a download. */
export const opensHere = (click: Click) => click.button === 0 && !click.ctrlKey && !click.metaKey && !click.shiftKey && !click.altKey
