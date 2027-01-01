// For tests only: shows a component in a page, and presses keys the way a browser does.
import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { onTestFinished, vi } from 'vitest'
import { quickestPerson } from './dialog'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

// As they are before a test puts a made-up clock in their place.
const { setTimeout: later, setImmediate: soon } = globalThis
const now = performance.now.bind(performance)

/** Waits until check does not throw, however slow the machine is. A made-up clock stands still meanwhile, and does not under vi.waitFor. */
export async function until<T>(check: () => T | Promise<T>): Promise<T> {
  for (const end = now() + 20_000; ;) {
    try { return await check() } catch (e) { if (now() > end) throw e }
    await new Promise((done) => later(done, 5))
  }
}
/**
 * For what must not happen: comes back after everything that the code had begun, and all that this led to. It counts turns of the event
 * loop and not milliseconds: a slow machine makes each of them longer, and no more of them are needed. These are 1000, and the most that a
 * test needed was 64 (28 Dec 2026). Not for what waits for the clock: let that go on first.
 */
export async function settled() {
  for (let i = 0; i < 20; i++) {
    await new Promise((done) => later(done, 0))
    for (let j = 0; j < 50; j++) await new Promise((done) => soon(done))
  }
}
/** Lets time go on for the page, on the clock that the test made up when it did (vi.useFakeTimers with setTimeout). */
export const pass = (ms: number) => act(async () => { await (globalThis.setTimeout === later ? new Promise((done) => later(done, ms)) : vi.advanceTimersByTimeAsync(ms)) })

/** Returns how to show something else in the same place. */
export async function mount(element: ReactNode) {
  const place = document.body.appendChild(document.createElement('div'))
  const root = createRoot(place)
  const show = async (next: ReactNode) => {
    await act(async () => root.render(next))
    // A dialog moves the focus just after it opens or closes.
    await pass(20)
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

/** React looks at the property of the element itself, and would say that nothing changed. */
function put(field: HTMLInputElement | HTMLSelectElement, value: string) {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')?.set?.call(field, value)
  field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
}

/** Puts something else in a field, the way a person does. */
export async function choose(field: HTMLInputElement | HTMLSelectElement, value: string) {
  await act(async () => put(field, value))
}

let clock = 0
type Key = {
  /** Milliseconds since the key before. The default is a person who types. */
  after?: number
  /** The time itself. */
  at?: number
  repeat?: boolean
  shift?: boolean
  alt?: boolean
  ctrl?: boolean
  /** The key itself, whatever letter comes of it. */
  code?: string
  /** Milliseconds until the key after it, for an Enter. The default is a person: a button has done its work by then. */
  before?: number
}

function send(type: 'keydown' | 'keyup', key: string, time: number, { repeat = false, shift = false, alt = false, ctrl = false, code = '' }: Key) {
  const event = new KeyboardEvent(type, { key, code, repeat, shiftKey: shift, altKey: alt, ctrlKey: ctrl, bubbles: true, cancelable: true })
  Object.defineProperty(event, 'timeStamp', { value: time })
  return (document.activeElement ?? document.body).dispatchEvent(event)
}

/** Presses a key and lets it go. */
export async function press(key: string, options: Key = {}) {
  const { after = 300, at, shift, before = quickestPerson } = options
  // A made-up clock goes on with the keys, or nothing that waits for the next key would ever be too early.
  if (globalThis.setTimeout !== later) await pass(after)
  // The keys of a scanner are as far apart as they say, however long the page took for the one before.
  clock = at ?? (after < quickestPerson ? clock : Math.max(clock, performance.now())) + after
  const target = document.activeElement
  await act(async () => {
    const down = send('keydown', key, clock, options)
    // A letter goes to where the focus is after the page saw the key.
    if (down && !options.alt) whatTheBrowserDoes(key, key.length === 1 ? document.activeElement : target, shift)
    // What the page put off until after the key comes before the finger is up.
    await Promise.resolve()
    // A button acts when Space comes up again.
    const up = send('keyup', key, clock, options)
    if (down && up && key === ' ' && target instanceof HTMLButtonElement) target.click()
  })
  // Also after a scan: whatever its Enter pressed would show only now.
  if (key === 'Enter' && !options.repeat && before >= quickestPerson) await pass(before)
  // Base UI moves the focus on from the edge of a dialog a moment later.
  if (key === 'Tab') await pass(20)
}

/** With a key that nobody stopped. */
function whatTheBrowserDoes(key: string, target: Element | null, shift = false) {
  if (key === 'Tab') nextStop(target, shift)?.focus()
  else if (target instanceof HTMLButtonElement && key === 'Enter') target.click()
  // The page hears of each letter. Without that it puts back what it knows as soon as it draws the field again, which on a slow machine is in the middle of a code.
  else if (target instanceof HTMLInputElement && key.length === 1) { if (!target.readOnly) put(target, target.value + key) }
  else if (target instanceof HTMLSelectElement && (key === 'ArrowDown' || key === 'ArrowUp')) {
    // As Chrome and Edge do in Windows while the list is closed. On a Mac it opens the list, and nothing changes yet.
    const next = target.options[target.selectedIndex + (key === 'ArrowDown' ? 1 : -1)]
    if (!next) return
    target.value = next.value
    target.dispatchEvent(new Event('change', { bubbles: true }))
  } else if (target instanceof HTMLSelectElement && key.length === 1) {
    // Typing in a list takes the first choice that starts with it.
    const choice = [...target.options].find((option) => !option.disabled && option.text.startsWith(key))
    if (!choice) return
    target.value = choice.value
    target.dispatchEvent(new Event('change', { bubbles: true }))
  } else if ((target instanceof HTMLInputElement || target instanceof HTMLSelectElement) && key === 'Enter') {
    // A browser clicks the button that sends the form.
    const button = target.form?.querySelector<HTMLButtonElement>('button[type=submit]')
    if (button) button.click()
    else target.form?.requestSubmit()
  }
}

function nextStop(from: Element | null, back: boolean) {
  const stops = [...document.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, [tabindex]')]
    .filter((each) => each === from || (each.getAttribute('tabindex') !== '-1' && !each.matches(':disabled') && !each.closest('[inert]')))
  return stops[stops.findIndex((each) => each === from) + (back ? -1 : 1)]
}

/** A barcode scanner that works as a keyboard: a code of digits at once, then Enter. The first key
 *  comes as long after the one before as a person's does. start: what this one sends before the code. */
export async function scan(code = '0000000', start: string[] = []) {
  for (const [index, key] of [...start, ...code].entries()) await press(key, { after: index ? 5 : 300, before: 5 })
  await press('Enter', { after: 5 })
}
