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

/** Puts something else in a field, the way a person does. */
export async function choose(field: HTMLInputElement | HTMLSelectElement, value: string) {
  // React looks at the property of the element itself, and would say that nothing changed.
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')?.set?.call(field, value)
  await act(async () => field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true })))
}

let clock = 0
type Key = {
  /** Milliseconds since the key before. The default is a person who types. */
  after?: number
  /** The time itself. */
  at?: number
  repeat?: boolean
  shift?: boolean
}

function send(type: 'keydown' | 'keyup', key: string, time: number, { repeat = false, shift = false }: Key) {
  const event = new KeyboardEvent(type, { key, repeat, shiftKey: shift, bubbles: true, cancelable: true })
  Object.defineProperty(event, 'timeStamp', { value: time })
  return (document.activeElement ?? document.body).dispatchEvent(event)
}

/** Presses a key and lets it go. */
export async function press(key: string, options: Key = {}) {
  const { after = 300, at, shift } = options
  clock = at ?? Math.max(clock, performance.now()) + after
  const target = document.activeElement
  await act(async () => {
    const down = send('keydown', key, clock, options)
    // A letter goes to where the focus is after the page saw the key.
    if (down) whatTheBrowserDoes(key, key.length === 1 ? document.activeElement : target, shift)
    // A button acts when Space comes up again.
    const up = send('keyup', key, clock, options)
    if (down && up && key === ' ' && target instanceof HTMLButtonElement) target.click()
  })
  // Base UI moves the focus on from the edge of a dialog a moment later.
  if (key === 'Tab') await act(async () => { await new Promise((done) => setTimeout(done, 20)) })
}

/** With a key that nobody stopped. */
function whatTheBrowserDoes(key: string, target: Element | null, shift = false) {
  if (key === 'Tab') nextStop(target, shift)?.focus()
  else if (target instanceof HTMLButtonElement && key === 'Enter') target.click()
  else if (target instanceof HTMLInputElement && key.length === 1) target.value += target.readOnly ? '' : key
  else if (target instanceof HTMLSelectElement && key.length === 1) {
    // Typing in a list takes the first choice that starts with it.
    const choice = [...target.options].find((option) => !option.disabled && option.text.startsWith(key))
    if (!choice) return
    target.value = choice.value
    target.dispatchEvent(new Event('change', { bubbles: true }))
  } else if ((target instanceof HTMLInputElement || target instanceof HTMLSelectElement) && key === 'Enter') target.form?.requestSubmit()
}

function nextStop(from: Element | null, back: boolean) {
  const stops = [...document.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, [tabindex]')]
    .filter((each) => each === from || (each.getAttribute('tabindex') !== '-1' && !each.matches(':disabled') && !each.closest('[inert]')))
  return stops[stops.findIndex((each) => each === from) + (back ? -1 : 1)]
}

/** A barcode scanner that works as a keyboard: a code of digits at once, then Enter. The first key
 *  comes as long after the one before as a person's does. */
export async function scan(code = '0000000') {
  for (const [index, digit] of [...code].entries()) await press(digit, { after: index ? 5 : 300 })
  await press('Enter', { after: 5 })
}
