// For tests only: shows a component in a page, and presses keys the way a browser does.
import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { onTestFinished } from 'vitest'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

/** Returns how to show something else in the same place. */
export async function mount(element: ReactNode) {
  const place = document.body.appendChild(document.createElement('div'))
  const root = createRoot(place)
  const show = async (next: ReactNode) => {
    await act(async () => root.render(next))
    // A dialog moves the focus just after it opens or closes.
    await act(async () => { await new Promise((done) => setTimeout(done, 20)) })
  }
  onTestFinished(async () => {
    await act(async () => root.unmount())
    place.remove()
  })
  await show(element)
  return show
}

export function find<E extends HTMLElement = HTMLElement>(selector: string): E {
  const found = document.querySelector<E>(selector)
  if (!found) throw new Error(`no ${selector} in ${document.body.innerHTML}`)
  return found
}

/** What a person hears about this element besides its name. */
export const described = (element: Element) =>
  (element.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean).map((id) => document.getElementById(id)?.textContent)

export const click = (element: HTMLElement, init: MouseEventInit = {}) =>
  act(async () => element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init })))

let clock = 0
/** `after`: milliseconds since the key before. The default is a person who types. `at`: the time itself. */
export async function press(key: string, { after = 300, at, repeat = false }: { after?: number; at?: number; repeat?: boolean } = {}) {
  clock = at ?? Math.max(clock, performance.now()) + after
  const target = document.activeElement ?? document.body
  const event = new KeyboardEvent('keydown', { key, repeat, bubbles: true, cancelable: true })
  Object.defineProperty(event, 'timeStamp', { value: clock })
  await act(async () => {
    if (!target.dispatchEvent(event)) return
    // What the browser does with a key that nobody stopped.
    if (target instanceof HTMLButtonElement && (key === 'Enter' || key === ' ')) target.click()
    else if (target instanceof HTMLInputElement && key === 'Enter') target.form?.requestSubmit()
    else if (target instanceof HTMLInputElement && key.length === 1) target.value += key
  })
}

/** A barcode scanner that works as a keyboard: a code of digits at once, then Enter. */
export async function scan(code = '0000000') {
  for (const digit of code) await press(digit, { after: 5 })
  await press('Enter', { after: 5 })
}
