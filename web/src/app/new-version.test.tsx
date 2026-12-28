// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { KeptBill } from '@/local/bill'
import { openBills, type OpenBill } from '@/local/open-bill'
import { click, mount } from '@/ui/testing'
import { NewVersion } from './new-version'
import { tellVersion } from './page-version'
import { Program } from './program'

class Worker extends EventTarget {
  state = 'installing'
  said: unknown[] = []
  postMessage(what: unknown) { this.said.push(what) }
  becomes(state: string) { this.state = state; this.dispatchEvent(new Event('statechange')) }
}
class Registration extends EventTarget {
  installing: Worker | null = null
  waiting: Worker | null = null
  active: Worker | null = null
  update = vi.fn(async () => {})
  /** A version that the browser found on the server and kept, or could not keep. */
  async finds(state = 'installed') {
    const worker = this.installing = new Worker()
    await act(async () => {
      this.dispatchEvent(new Event('updatefound'))
      this.installing = null
      this.waiting = state === 'installed' ? worker : null
      worker.becomes(state)
    })
    return worker
  }
}

let here: Registration
let workers: EventTarget & { register: ReturnType<typeof vi.fn>; controller: Worker | null }
const reload = vi.fn()
beforeEach(() => {
  reload.mockClear()
  here = new Registration()
  here.active = new Worker()
  workers = Object.assign(new EventTarget(), { register: vi.fn(async () => here), controller: here.active })
  vi.stubEnv('PROD', true)
  vi.stubGlobal('navigator', { serviceWorker: workers })
  vi.stubGlobal('location', { reload })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals() })

const text = () => document.body.textContent
const push = (name: string) => click([...document.querySelectorAll('button')].find((each) => each.textContent === name)!)
const takesOver = () => act(async () => { workers.dispatchEvent(new Event('controllerchange')) })

test('OFF-01/S7 a new version is told, and the tab where somebody presses loads it', async () => {
  await mount(<NewVersion />)
  expect(workers.register).toHaveBeenCalledWith('/sw.js')
  expect(text()).toBe('')
  const next = await here.finds()
  expect(text()).toContain('มีโปรแกรมรุ่นใหม่')
  expect([next.said, reload.mock.calls.length]).toEqual([[], 0])
  await push('เปลี่ยนรุ่น')
  expect([next.said, reload.mock.calls.length]).toEqual([['take over'], 0])
  await takesOver()
  expect(reload).toHaveBeenCalledTimes(1)
})

test('OFF-01/S7 a version that was already waiting is told', async () => {
  here.waiting = new Worker()
  await mount(<NewVersion />)
  expect(text()).toContain('มีโปรแกรมรุ่นใหม่')
})

test('OFF-01/S7 a tab where nobody pressed keeps its version, says so, and loads when somebody presses there', async () => {
  await mount(<NewVersion />)
  await takesOver()
  expect(reload).not.toHaveBeenCalled()
  expect(text()).toContain('มีโปรแกรมรุ่นใหม่')
  await push('เปลี่ยนรุ่น')
  expect(reload).toHaveBeenCalledTimes(1)
})

test('OFF-01/S7 the first visit has no new version', async () => {
  here.active = workers.controller = null
  await mount(<NewVersion />)
  await here.finds()
  await takesOver()
  expect([text(), reload.mock.calls.length]).toEqual(['', 0])
  // From now on it is one as any other.
  await takesOver()
  expect(text()).toContain('มีโปรแกรมรุ่นใหม่')
})

test('OFF-01/S7 later means that nothing changes', async () => {
  await mount(<NewVersion />)
  const next = await here.finds()
  await push('ไว้ก่อน')
  expect([text(), next.said, reload.mock.calls.length]).toEqual(['', [], 0])
})

test('OFF-01/S9 an open page asks for a new version every hour, also after the server did not answer', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  await mount(<NewVersion />)
  here.update.mockRejectedValueOnce(new TypeError('Failed to fetch'))
  await act(async () => { await vi.advanceTimersByTimeAsync(2 * 3600_000) })
  expect(here.update).toHaveBeenCalledTimes(2)
})

test('OFF-01/S11 without a service worker, or when the browser refuses it, nothing is said and nothing fails', async () => {
  vi.stubGlobal('navigator', {})
  await mount(<NewVersion />)
  vi.stubGlobal('navigator', { serviceWorker: workers })
  workers.register.mockRejectedValueOnce(new DOMException('no', 'SecurityError'))
  await mount(<NewVersion />)
  expect(text()).toBe('')
})

test('OFF-01/S11 make dev starts none', async () => {
  vi.stubEnv('PROD', false)
  await mount(<NewVersion />)
  expect(workers.register).not.toHaveBeenCalled()
})

const minutes = (count: number) => act(async () => { await vi.advanceTimersByTimeAsync(count * 60_000) })
const slowly = () => { vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] }) }

test('OFF-01/S15 the first version could not be kept: it is tried again without loading the page, twice soon and then every hour', async () => {
  slowly()
  here.active = workers.controller = null
  const tried = () => workers.register.mock.calls.length
  const fails = async () => { const next = here.installing!; here.installing = null; await act(async () => next.becomes('redundant')) }
  // As a browser: it is being loaded when register answers, and updatefound tells of the same one.
  workers.register.mockImplementation(async () => {
    const it = Object.assign(new Registration(), { installing: new Worker() })
    queueMicrotask(() => { queueMicrotask(() => it.dispatchEvent(new Event('updatefound'))) })
    return here = it
  })
  await mount(<NewVersion />)
  for (const [after, times] of [[1, 2], [1, 3], [59, 3], [1, 4], [59, 4]] as const) {
    if (here.installing) await fails()
    await minutes(after)
    expect(tried()).toBe(times)
  }
  await minutes(1)
  here.active = here.installing
  await act(async () => here.active!.becomes('installed'))
  here.installing = null
  await minutes(59)
  expect([tried(), here.update.mock.calls.length, text()]).toEqual([5, 0, ''])
})

test.each([['finds nothing new', async () => {}], ['gets no answer', async () => { throw new TypeError('Failed to fetch') }]])('OFF-01/S9 a new version could not be kept once, and then the browser %s: it asks twice soon, and then every hour', async (_what, update) => {
  slowly()
  here.update.mockImplementation(update)
  await mount(<NewVersion />)
  await here.finds('redundant')
  for (const [after, times] of [[1, 1], [1, 2], [59, 2], [1, 3], [59, 3]] as const) {
    await minutes(after)
    expect(here.update).toHaveBeenCalledTimes(times)
  }
})

test('OFF-01/S18 later is one hour', async () => {
  slowly()
  await mount(<NewVersion />)
  await here.finds()
  await push('ไว้ก่อน')
  await minutes(59)
  expect(text()).toBe('')
  await minutes(1)
  expect(text()).toContain('มีโปรแกรมรุ่นใหม่')
})

test('OFF-01/S18 a new version that could not be kept twice is told, until it is kept', async () => {
  slowly()
  await mount(<NewVersion />)
  await here.finds('redundant')
  expect(text()).toBe('')
  await minutes(1)
  expect(here.update).toHaveBeenCalledTimes(1)
  await here.finds('redundant')
  expect(text()).toContain('เก็บโปรแกรมรุ่นใหม่ลงเครื่องนี้ไม่สำเร็จ')
  await push('ลองใหม่')
  expect(here.update).toHaveBeenCalledTimes(2)
  await here.finds()
  expect(text()).toContain('มีโปรแกรมรุ่นใหม่')
})

test('OFF-01/S20 a second tab of the first visit, whose worker started just before, is told nothing', async () => {
  workers.controller = null
  await mount(<NewVersion />)
  await takesOver()
  expect(text()).toBe('')
})

/** A page of version one, and a server that has theirs. */
async function talksTo(theirs: string) {
  const sent: Headers[] = []
  vi.stubGlobal('fetch', async (_: string, init?: RequestInit) => { sent.push(new Headers(init?.headers)); return new Response(null, { headers: { 'X-Page-Version': theirs } }) })
  document.head.innerHTML = '<meta name="version" content="one">'
  tellVersion()
  await fetch('/api/me', { headers: { 'Content-Type': 'application/json' } })
  await fetch('/assets/x.svg')
  expect(sent.map((each) => [each.get('X-Page-Version'), each.get('Content-Type')])).toEqual([['one', 'application/json'], [null, null]])
}

const buttons = () => [...document.querySelectorAll('button')].map((each) => each.textContent)

test('OFF-01/S19 the server has another version: it is asked for within a minute, and told when it does not come', async () => {
  slowly()
  await mount(<NewVersion />)
  await talksTo('zero')
  await minutes(1)
  expect([here.update.mock.calls.length, text()]).toEqual([1, ''])
  await minutes(1)
  expect(here.update).toHaveBeenCalledTimes(1)
  expect(text()).toContain('หน้าเว็บนี้คนละรุ่นกับเซิร์ฟเวอร์')
  // This page is the kept one, and loading would give it once more.
  expect(buttons()).toEqual(['ลองใหม่', 'ไว้ก่อน'])
  await push('ลองใหม่')
  expect([here.update.mock.calls.length, reload.mock.calls.length]).toEqual([2, 0])
  await talksTo('one')
  await minutes(1)
  expect(text()).toBe('')
})

test.each([['the browser keeps nothing', () => { vi.stubGlobal('navigator', {}) }], ['this page came from the server', () => { workers.controller = null }]])('OFF-01/S19 %s: loading gives the version of the server', async (_what, change) => {
  slowly()
  change()
  await mount(<NewVersion />)
  await talksTo('two')
  await minutes(2)
  expect(text()).toContain('หน้าเว็บนี้คนละรุ่นกับเซิร์ฟเวอร์')
  await push('เปลี่ยนรุ่น')
  expect(reload).toHaveBeenCalledTimes(1)
  await talksTo('one')
})

test.each(['first', 'last'])('OFF-01/S18 the version of the server cannot be kept, and that it is another one is known %s: the disk is named and no button loads the same page', async (known) => {
  slowly()
  await mount(<NewVersion />)
  const fails = async () => { await here.finds('redundant'); await minutes(1) }
  if (known === 'first') { await talksTo('two'); await minutes(2) }
  for (let i = 0; i < 2; i++) await fails()
  if (known === 'last') await talksTo('two')
  for (let i = 0; i < 3; i++) {
    await minutes(1)
    expect([text(), buttons()]).toEqual([expect.stringContaining('ดิสก์'), ['ลองใหม่', 'ไว้ก่อน']])
  }
  const asked = here.update.mock.calls.length
  await push('ลองใหม่')
  expect([here.update.mock.calls.length, reload.mock.calls.length]).toEqual([asked + 1, 0])
  await here.finds()
  await push('เปลี่ยนรุ่น')
  await takesOver()
  expect(reload).toHaveBeenCalledTimes(1)
  await talksTo('one')
})

test('OFF-01/S18 the server goes back to the version that is here: nothing is left to keep, and nothing is told', async () => {
  slowly()
  await mount(<NewVersion />)
  await talksTo('two')
  await minutes(1)
  await here.finds('redundant')
  await here.finds('redundant')
  expect(text()).toContain('ดิสก์')
  await talksTo('one')
  await minutes(1)
  expect(text()).toBe('')
})

test('OFF-01/S25 a browser that keeps nothing for a tab still opens the program', async () => {
  vi.stubGlobal('sessionStorage', { removeItem: () => { throw new DOMException('no', 'SecurityError') } })
  await mount(<NewVersion>the program</NewVersion>)
  expect(text()).toBe('the program')
})

test('OFF-01/S22 the program has the message, also before anybody signed in, and later leaves the focus in the page', async () => {
  history.replaceState(null, '', '/dashboard')
  vi.stubGlobal('fetch', async () => new Response('{"code":"signed_out"}', { status: 401 }))
  here.waiting = new Worker()
  await mount(<Program />)
  expect(text()).toContain('มีโปรแกรมรุ่นใหม่')
  const later = [...document.querySelectorAll('button')].find((each) => each.textContent === 'ไว้ก่อน')!
  later.focus()
  await click(later)
  expect(text()).not.toContain('มีโปรแกรมรุ่นใหม่')
  expect(document.activeElement?.contains(document.querySelector('main'))).toBe(true)
  expect(document.activeElement).not.toBe(document.body)
})

test('OFF-01/S25 a tab where the program runs may be loaded again another time', async () => {
  sessionStorage.setItem('pharmaflow-again', 'yes')
  await mount(<NewVersion />)
  expect(sessionStorage.getItem('pharmaflow-again')).toBeNull()
})

test('OFF-01/S26 the browser does not change the version: the tab says so at once and what to do, and does not load by itself later', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
  await mount(<NewVersion />)
  const next = await here.finds()
  await push('เปลี่ยนรุ่น')
  expect(text()).toContain('กำลังเปลี่ยนรุ่น')
  await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
  expect(text()).toContain('ปิดโปรแกรมทุกแท็บแล้วเปิดใหม่')
  await push('เปลี่ยนรุ่น')
  expect([next.said.length, text().includes('กำลังเปลี่ยนรุ่น')]).toEqual([2, true])
  await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
  // The browser does it after all, when somebody may work here again.
  here.waiting = null
  await takesOver()
  expect([reload.mock.calls.length, text().includes('มีโปรแกรมรุ่นใหม่')]).toEqual([0, true])
  await push('เปลี่ยนรุ่น')
  expect(reload).toHaveBeenCalledTimes(1)
})

test('OFF-01/S26 later, pressed while the version is changed, leaves the tab as it is', async () => {
  await mount(<NewVersion />)
  await here.finds()
  await push('เปลี่ยนรุ่น')
  await push('ไว้ก่อน')
  await takesOver()
  expect(reload).not.toHaveBeenCalled()
})

const till = { shopId: 1, deviceId: 1 }
const cart = (...lines: object[]) => ({ cart: { id: 'bill-1', lines }, names: new Map() }) as unknown as OpenBill
const isOff = () => [...document.querySelectorAll('button')].find((each) => each.textContent === 'เปลี่ยนรุ่น')!.disabled
test('PAY-01/S21 a bill that is not over keeps the version, whether it is open, being paid or not seen yet, and then it can be changed', async () => {
  const bills = openBills()
  await mount(<NewVersion bills={bills} />)
  const next = await here.finds()
  expect(isOff()).toBe(false)
  let end!: (how: 'sold') => void
  const steps = [
    () => { bills.keep(till, cart({})) },
    () => { void bills.pay('bill-1', () => new Promise((done) => { end = done })) },
    () => { bills.tellSold({ ...till, id: 'bill-1', content: { lines: [{}] } } as unknown as KeptBill, 'sold'); end('sold') },
  ]
  for (const step of steps) {
    await act(async () => step())
    expect([isOff(), text().includes('มีบิลที่ยังไม่จบ')]).toEqual([true, true])
    await push('เปลี่ยนรุ่น')
  }
  expect([next.said, reload.mock.calls.length]).toEqual([[], 0])
  await act(async () => bills.see())
  await push('เปลี่ยนรุ่น')
  await takesOver()
  expect([next.said, reload.mock.calls.length]).toEqual([['take over'], 1])
})
test('PAY-01/S21 a bill that begins after somebody pressed is not lost to the change', async () => {
  const bills = openBills()
  await mount(<NewVersion bills={bills} />)
  await here.finds()
  await push('เปลี่ยนรุ่น')
  await act(async () => { bills.keep(till, cart({})) })
  here.waiting = null
  await takesOver()
  expect([reload.mock.calls.length, isOff()]).toEqual([0, true])
  await act(async () => { bills.keep(till, cart()) })
  await push('เปลี่ยนรุ่น')
  expect(reload).toHaveBeenCalledTimes(1)
})
