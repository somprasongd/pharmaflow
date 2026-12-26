// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, test, vi } from 'vitest'
import { AppView } from '@/app/app'
import { allRights } from '@/app/menu'
import css from '@/app/styles.css?inline'
import { Button } from '@/ui/button'
import { mount } from '@/ui/testing'
import { Samples } from './samples'

// The real style sheet, with an attribute that counts as much as :hover in its place, because there
// is no mouse here. happy-dom reads no layers and no :host. The rules are already in the right order.
const style = document.head.appendChild(document.createElement('style'))
style.textContent = css
  .replace(/@layer [^{;]+;/g, '')
  .replace(/@layer [\w-]+ \{/g, '@media all {')
  .replaceAll(', :host', '')
  .replace(/(?<!\\):hover/g, '[data-mouse]')

const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
const mouse = (on: boolean) => all('body *').forEach((each) => each.toggleAttribute('data-mouse', on))
const look = (element: Element) => {
  const { backgroundColor, color } = getComputedStyle(element)
  return `${color} on ${backgroundColor || 'nothing'}`
}
const looks = (elements: Element[]) => [...new Set(elements.map(look))]

// Each component with a look of its own while it is chosen, current or off. A box has no look for the
// mouse, and happy-dom does not see how the bar at the bottom fades a name.
const off = (['default', 'action', 'secondary', 'outline', 'ghost', 'bar'] as const).map((variant) => <Button key={variant} variant={variant} disabledReason="ยังมีบิลพักอยู่">ปิดรอบขาย</Button>)
// The page asks for its list. There is no server here.
vi.stubGlobal('fetch', () => new Promise(() => {}))
const page = <QueryClientProvider client={new QueryClient()}><Samples />{off}<AppView path="/catalog/products" rights={allRights} /></QueryClientProvider>
const kinds: [name: string, element: string, state: string, mouseChangesOthers: boolean][] = [
  ['the choice that is made', '[role=radio]', '[data-checked]', true],
  ['a box with a mark', '[role=checkbox]', '[data-checked]', false],
  ['the row that is chosen', '[aria-label="Lot ตัวอย่าง"] tbody tr', '[data-selected]', true],
  ['the current page in the menu', 'nav[aria-label="Menu หลัก"] a', '[aria-current]', true],
  ['the current page in the bar at the bottom', 'nav[aria-label="Menu ล่าง"] a', '[aria-current]', false],
  ['a button that is off', '[data-slot=button]', '[data-disabled]', true],
]

test.each(kinds)('ui/S16 the mouse does not change how %s looks', async (_, element, state, mouseChangesOthers) => {
  await mount(page)
  const marked = all(`${element}${state}`)
  const others = all(`${element}:not(${state})`)
  expect(marked.length).toBeGreaterThan(0)
  for (const mode of ['light', 'dark']) {
    document.documentElement.dataset.mode = mode
    mouse(false)
    const [atRest, othersAtRest] = [looks(marked), looks(others)]
    mouse(true)
    const [pointedAt, othersPointedAt] = [looks(marked), looks(others)]
    expect(pointedAt).toEqual(atRest)
    expect([...othersAtRest, ...othersPointedAt].filter((other) => atRest.includes(other))).toEqual([])
    // Otherwise this test does not see the mouse at all.
    if (mouseChangesOthers) expect(othersPointedAt).not.toEqual(othersAtRest)
  }
})
