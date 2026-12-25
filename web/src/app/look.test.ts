// @vitest-environment happy-dom
import { beforeEach, expect, test, vi } from 'vitest'

const machine = Object.assign(new EventTarget(), { matches: false })
const { dataset } = document.documentElement
const worn = () => `${dataset.theme} ${dataset.mode}`
/** What a page does that is loaded now. */
async function load() {
  vi.resetModules()
  delete dataset.theme
  delete dataset.mode
  const look = await import('./look')
  look.startLook()
  return look
}
beforeEach(() => {
  vi.unstubAllGlobals()
  vi.stubGlobal('matchMedia', () => machine)
  machine.matches = false
  localStorage.clear()
})

test('SYS-09/S18 a page has the last colours of this device before the server is asked', async () => {
  const { wear } = await load()
  expect(worn()).toBe('mangosteen light')
  wear({ theme: 'sea', colorMode: 'dark' })
  expect(worn()).toBe('sea dark')
  await load()
  expect(worn()).toBe('sea dark')
})

test('SYS-09/S18 a browser that keeps nothing still wears what the server says', async () => {
  vi.stubGlobal('localStorage', { getItem() { throw new Error('no') }, setItem() { throw new Error('no') } })
  const { wear } = await load()
  expect(worn()).toBe('mangosteen light')
  wear({ theme: 'sea', colorMode: 'dark' })
  expect(worn()).toBe('sea dark')
})

test('SYS-09/S17 auto follows the machine, and light and dark do not', async () => {
  const { wear } = await load()
  wear({ theme: 'sky', colorMode: 'auto' })
  expect(worn()).toBe('sky light')
  machine.matches = true
  machine.dispatchEvent(new Event('change'))
  expect(worn()).toBe('sky dark')
  wear({ theme: 'sky', colorMode: 'light' })
  machine.dispatchEvent(new Event('change'))
  expect(worn()).toBe('sky light')
})

test('SYS-09/S16 another window of this browser changed the colours', async () => {
  await load()
  dispatchEvent(new StorageEvent('storage', { key: 'pharmaflow-look', newValue: 'ruby dark' }))
  expect(worn()).toBe('ruby dark')
  dispatchEvent(new StorageEvent('storage', { key: 'another', newValue: 'navy light' }))
  expect(worn()).toBe('ruby dark')
})

test('SYS-09/S18 the program itself begins with the last colours of this device', async () => {
  localStorage.setItem('pharmaflow-look', 'sea dark')
  vi.stubGlobal('fetch', () => new Promise(() => {}))
  document.body.innerHTML = '<div id="root"></div>'
  vi.resetModules()
  delete dataset.theme
  delete dataset.mode
  await import('./main')
  expect(worn()).toBe('sea dark')
})
