// @vitest-environment happy-dom
import { useQuery, type QueryClient } from '@tanstack/react-query'
import { act, StrictMode, useState } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Me } from '@/api/api.gen.schemas'
import { choose, click, find, mount, press, until } from '@/ui/testing'
import { Devices } from '@/features/org/devices'
import { Gate } from './gate'
import { Program } from './program'

/** Whether the page asks by itself what became of the returns that got no answer. */
let isAsking = false
vi.mock('@/local/event-send', async (original) => ({ ...(await original<object>()), keepAskingForReturns: () => { isAsking = true; return () => { isAsking = false } } }))

// Everybody here is made up.
const me = (rest: Partial<Me> = {}): Me => ({ id: 1, name: 'สมมติ หนึ่ง', roles: ['assistant'], rights: ['sell'], shopId: 1, shop: 'ร้านสมมติ', device: 'หน้าร้าน', deviceCode: 'A', idleSeconds: 600, theme: 'mangosteen', colorMode: 'light', ...rest })
type Reply = { status: number; body?: unknown } | 'no answer'
const locked: Reply = { status: 401, body: { code: 'locked', message: 'จอล็อกอยู่' } }
const signedOut: Reply = { status: 401, body: { code: 'signed_out', message: 'ยังไม่ได้เข้าใช้' } }
const is = (person: Me): Reply => ({ status: 200, body: person })

let replies: Record<string, Reply>
let holds: Record<string, Promise<void>>
let sent: string[]
beforeEach(() => {
  history.replaceState(null, '', '/dashboard')
  replies = { '/api/device': { status: 200, body: { shop: 'ร้านสมมติ', device: 'หน้าร้าน', theme: 'mangosteen', colorMode: 'light', people: [{ id: 1, name: 'สมมติ หนึ่ง' }] } } }
  holds = {}
  localStorage.clear()
  sessionStorage.clear()
  sent = []
  vi.stubGlobal('fetch', async (path: string) => {
    sent.push(path)
    const reply = replies[path] ?? { status: 204 }
    await holds[path]
    if (reply === 'no answer') throw new TypeError('Failed to fetch')
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), { status: reply.status })
  })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

/** A full pad that does not say that it checks has not sent the PIN yet: it waits to see whether a scanner typed it. */
const isUnsent = () => !!document.querySelector('[aria-label="ใส่แล้ว 6 หลัก"]') && !document.body.textContent?.includes('กำลังตรวจ…')
const settle = async () => {
  do await act(async () => { await new Promise((ready) => setTimeout(ready, 20)) })
  while (isUnsent())
}
const title = () => document.querySelector('h1')?.textContent
/** An answer that comes when the test says so. */
function later() {
  let answer!: () => void
  const promise = new Promise<void>((ready) => { answer = ready })
  return { promise, answer }
}
/** Without the letter in the avatar, which nobody hears. */
const nameOf = (each: Element) => each.getAttribute('aria-label') ?? [...each.childNodes].map((node) => (node instanceof Element && node.getAttribute('aria-hidden') ? '' : node.textContent)).join('')
const button = (name: string) => {
  const found = [...document.querySelectorAll('button')].find((each) => nameOf(each) === name)
  if (!found) throw new Error(`no button ${name} in ${document.body.textContent}`)
  return found
}
const push = async (name: string) => { await click(button(name)); await settle() }
const comesBack = async () => { await act(async () => document.dispatchEvent(new Event('visibilitychange'))); await settle() }
const pass = async (seconds: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(seconds * 1000) }); await settle() }
const count = (path: string) => sent.filter((each) => each === path).length

let client: QueryClient
/** Something that loads data, and a form that somebody is filling in. */
function Work({ who, lock }: { who: Me; lock: () => void }) {
  const [text, setText] = useState('')
  const { data } = useQuery({ queryKey: ['secret'], queryFn: async (asked) => { client = asked.client; return (await fetch('/api/secret')).status }, retry: false, staleTime: Infinity })
  return <><h1>งานของ {who.name}</h1><p>{data}</p><input value={text} onChange={(event) => setText(event.target.value)} /><button onClick={lock}>ล็อก</button></>
}
async function open(first: Reply) {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date', 'performance'] })
  replies['/api/me'] = first
  const show = await mount(<Gate>{(who, lock) => <Work who={who} lock={lock} />}</Gate>)
  await settle()
  return show
}

test('OFF-01/S6 without the server the page says so, and shows neither the sign-in page nor the program', async () => {
  await open('no answer')
  expect(title()).toBe('ติดต่อเซิร์ฟเวอร์ไม่ได้')
  expect(document.body.textContent).toContain('ยังขายหรือดูข้อมูลไม่ได้')
  expect(document.body.textContent).toContain('ไม่ได้แปลว่าถูกออกจากระบบ')
  expect(document.querySelectorAll('input, nav, a')).toHaveLength(0)
})

test('BIL-03/S31 the page asks for returns without an answer only while somebody is there whom the server knows', async () => {
  await open(locked)
  expect(isAsking).toBe(false)
  replies['/api/me'] = is(me())
  await comesBack()
  expect([title(), isAsking]).toEqual(['งานของ สมมติ หนึ่ง', true])
  await push('ล็อก')
  expect(isAsking).toBe(false)
})

test.each([[signedOut, 'เข้าใช้ร้าน'], [locked, 'ใครใช้เครื่องนี้'], [is(me()), 'งานของ สมมติ หนึ่ง'], ['no answer', 'ติดต่อเซิร์ฟเวอร์ไม่ได้'], [{ status: 503, body: { code: 'busy', message: 'ไม่ว่าง' } }, 'ติดต่อเซิร์ฟเวอร์ไม่ได้']] as [Reply, string][])('SYS-03/S48 the server says what to show (%#)', async (reply, expected) => {
  await open(reply)
  expect(title()).toBe(expected)
})

test('SYS-03/S48 nothing of the program shows before the server has answered, and trying again asks once more', async () => {
  const { promise, answer } = later()
  holds['/api/me'] = promise
  await open('no answer')
  expect(document.body.textContent).not.toContain('งานของ')
  answer()
  await settle()
  replies['/api/me'] = is(me())
  await push('ลองใหม่')
  expect(title()).toBe('งานของ สมมติ หนึ่ง')
})

test.each([[locked, 'ใครใช้เครื่องนี้'], [signedOut, 'เข้าใช้ร้าน']] as [Reply, string][])('SYS-03/S48 a request that is refused with 401 leads to the right screen (%#)', async (reply, expected) => {
  await open(is(me()))
  replies['/api/me'] = replies['/api/anything'] = reply
  await act(async () => { await fetch('/api/anything') })
  await settle()
  expect(title()).toBe(expected)
})

test('SYS-03/S48 the menu has only the pages of this person', async () => {
  replies['/api/health'] = { status: 200, body: { version: 'x', databaseVersion: 'y' } }
  replies['/api/me'] = is(me({ rights: ['view-customers', 'a-right-of-a-newer-server'] }))
  await mount(<Program />)
  await expect.poll(() => [...document.querySelectorAll('nav[aria-label="Menu หลัก"] a')].map((each) => each.textContent)).toEqual(['Dashboard', 'งานค้าง', 'ลูกค้าและสมาชิก'])
})

test.each([[['price-on-receipt'], 'ราคาขายใหม่ เม็ด'], [['edit-prices', 'view-cost'], 'เสนอราคาขาย เม็ด']])('BUY-01/S103 who signs in with %s reads what becomes of a new price: %s', async (rights, label) => {
  history.replaceState(null, '', '/stock/receive?draft=1')
  const unit = { unitId: 1, unitName: 'เม็ด', unitFactor: 1, baseUnit: 'เม็ด' }
  const none = { seen: '', unusual: [], unchecked: [], atConfirm: [] }
  const line = { productId: 1, ...unit, qty: 1, freeQty: 0, unitPrice: null, lineTotal: 100, lineDiscount: 0, lotNo: null, madeOn: null, expiresOn: null }
  replies['/api/goods-receipts/1'] = { status: 200, body: { id: 1, version: 1, status: 'draft', receiptNo: null, isMoneyHidden: false, warnings: { license: 'valid', isSupplierRetired: false, sameBills: [] }, unitChanges: [], checks: { bill: none, lines: [none] }, unitPrices: [{ productId: 1, unit, priceSatang: null }],
    details: { supplierId: null, billNo: null, receivedOn: '2026-12-01', dueOn: null, taxMode: 'none', vatRate: null, billDiscount: 0, billTotal: null, lines: [line] } } }
  replies['/api/me'] = is(me({ rights: ['receive-goods', ...rights] }))
  await mount(<Program />)
  await expect.poll(() => [...document.querySelectorAll('label')].map((each) => each.textContent).filter((each) => each?.includes('ราคาขาย'))).toEqual([label])
})

test('SYS-03/S49 another person finds nothing of the one before, and the same person keeps the work', async () => {
  replies['/api/secret'] = { status: 204 }
  await open(is(me()))
  await choose(find<HTMLInputElement>('input'), 'พิมพ์ค้าง')
  await comesBack()
  replies['/api/me'] = 'no answer'
  await comesBack()
  expect(find<HTMLInputElement>('input').value).toBe('พิมพ์ค้าง')
  expect(count('/api/secret')).toBe(1)
  replies['/api/me'] = is(me({ id: 2, name: 'สมมติ สอง' }))
  await comesBack()
  expect([title(), find<HTMLInputElement>('input').value, count('/api/secret')]).toEqual(['งานของ สมมติ สอง', '', 2])
  await choose(find<HTMLInputElement>('input'), 'พิมพ์ค้าง')
  replies['/api/me'] = is(me({ id: 2, name: 'สมมติ สอง', shopId: 2, shop: 'ร้านสมมติอีกสาขา' }))
  await comesBack()
  expect([find<HTMLInputElement>('input').value, count('/api/secret')]).toEqual(['', 3])
})

test('SYS-01/S21 another name of the same shop keeps the work and shows at once', async () => {
  replies['/api/me'] = is(me())
  await mount(<Gate>{(who, lock) => <><p id="shop">{who.shop}</p><button onClick={() => void fetch('/api/shop/change', { method: 'POST' })}>บันทึก</button><Work who={who} lock={lock} /></>}</Gate>)
  await settle()
  await choose(find<HTMLInputElement>('input'), 'พิมพ์ค้าง')
  replies['/api/me'] = is(me({ shop: 'ร้านสมมติ ชื่อใหม่' }))
  await push('บันทึก')
  expect([find('#shop').textContent, find<HTMLInputElement>('input').value]).toEqual(['ร้านสมมติ ชื่อใหม่', 'พิมพ์ค้าง'])
  // As in another window, which only asks when somebody comes back to it.
  replies['/api/me'] = is(me({ shop: 'ร้านสมมติ ชื่อที่สาม' }))
  await comesBack()
  expect([find('#shop').textContent, find<HTMLInputElement>('input').value]).toEqual(['ร้านสมมติ ชื่อที่สาม', 'พิมพ์ค้าง'])
})

test('SYS-03/S49 after a lock the same person starts again without the old data and forms', async () => {
  await open(is(me()))
  await choose(find<HTMLInputElement>('input'), 'พิมพ์ค้าง')
  replies['/api/me'] = locked
  await push('ล็อก')
  expect(title()).toBe('ใครใช้เครื่องนี้')
  replies['/api/me'] = is(me())
  await comesBack()
  expect([title(), find<HTMLInputElement>('input').value, count('/api/secret')]).toEqual(['งานของ สมมติ หนึ่ง', '', 2])
})

test('SYS-03/S71 what one person loaded is dropped after a lock and when somebody else is there', async () => {
  await open(is(me()))
  const first = client
  expect(first.getQueryCache().getAll().length).toBe(1)
  replies['/api/me'] = is(me({ id: 2, name: 'สมมติ สอง' }))
  await comesBack()
  expect([title(), first.getQueryCache().getAll().length, client.getQueryCache().getAll().length]).toEqual(['งานของ สมมติ สอง', 0, 1])
  replies['/api/me'] = locked
  await push('ล็อก')
  expect([title(), client.getQueryCache().getAll().length]).toEqual(['ใครใช้เครื่องนี้', 0])
})

test('SYS-03/S71 what is loaded stays while the person works, also when React starts everything twice', async () => {
  replies['/api/me'] = is(me())
  await mount(<StrictMode><Gate>{(who, lock) => <Work who={who} lock={lock} />}</Gate></StrictMode>)
  await settle()
  expect([title(), client.getQueryCache().getAll().length]).toEqual(['งานของ สมมติ หนึ่ง', 1])
})

test('SYS-03/S55 the screen is covered before the server has answered', async () => {
  await open(is(me()))
  const { promise, answer } = later()
  holds['/api/device/lock'] = promise
  await push('ล็อก')
  expect(document.body.textContent).not.toContain('งานของ')
  // The server has not locked yet, so it still says that this person is there.
  await comesBack()
  expect(document.body.textContent).not.toContain('งานของ')
  replies['/api/me'] = locked
  answer()
  await settle()
  expect([title(), count('/api/device/lock')]).toEqual(['ใครใช้เครื่องนี้', 1])
})

const online = async () => { await act(async () => window.dispatchEvent(new Event('online'))); await settle() }
test.each([['no answer', online], [{ status: 503, body: { code: 'busy', message: 'ไม่ว่าง' } }, () => pass(11)]] as [Reply, () => Promise<void>][])('SYS-03/S55 a lock that fails keeps the screen covered, says so, and is sent again until it works (%#)', async (reply, wake) => {
  await open(is(me()))
  replies['/api/device/lock'] = reply
  await push('ล็อก')
  await comesBack()
  await pass(25)
  expect(title()).toBe('ยังล็อกไม่สำเร็จ')
  expect(document.body.textContent).not.toContain('งานของ')
  replies['/api/device/lock'] = { status: 204 }
  const before = count('/api/device/lock')
  await wake()
  expect([title(), count('/api/device/lock') - before]).toEqual(['ใครใช้เครื่องนี้', 1])
  await pass(60)
  expect(count('/api/device/lock') - before).toBe(1)
})

test('SYS-03/S55 a page that is loaded again locks first when the server does not know of the lock yet', async () => {
  const show = await open(is(me()))
  replies['/api/device/lock'] = 'no answer'
  await push('ล็อก')
  await show(null)
  replies['/api/device/lock'] = { status: 204 }
  await show(<Gate key="again">{(who) => <h1>เปิดให้ {who.name}</h1>}</Gate>)
  await settle()
  expect([title(), count('/api/device/lock'), localStorage.length]).toEqual(['ใครใช้เครื่องนี้', 2, 0])
})

test('SYS-03/S55 an answer from before the lock does not open the screen', async () => {
  await open(is(me()))
  const { promise, answer } = later()
  holds['/api/me'] = promise
  await comesBack()
  await push('ล็อก')
  answer()
  await settle()
  expect(title()).toBe('ใครใช้เครื่องนี้')
})

/** What another tab does to the place that all tabs share. */
const otherTab = async (key: string, newValue: string | null) => {
  if (newValue === null) localStorage.removeItem(key)
  else localStorage.setItem(key, newValue)
  await act(async () => window.dispatchEvent(Object.assign(new Event('storage'), { key, newValue })))
}
const owed = 'pharmaflow-lock-owed'
const used = 'pharmaflow-last-use'

test('SYS-03/S55 a lock in another tab covers this one, which starts anew when somebody is there again', async () => {
  await open(is(me()))
  await choose(find<HTMLInputElement>('input'), 'พิมพ์ค้าง')
  await otherTab(owed, '1')
  await comesBack()
  expect(document.body.textContent).not.toContain('งานของ')
  replies['/api/me'] = locked
  await otherTab(owed, null)
  await settle()
  expect(title()).toBe('ใครใช้เครื่องนี้')
  replies['/api/me'] = is(me())
  await comesBack()
  expect(find<HTMLInputElement>('input').value).toBe('')
})

test.each([[locked, 'ใครใช้เครื่องนี้'], ['no answer', 'ติดต่อเซิร์ฟเวอร์ไม่ได้']] as [Reply, string][])('SYS-03/S55 a lock in another tab that is over at once still covers this one (%#)', async (reply, expected) => {
  await open(is(me()))
  replies['/api/me'] = reply
  // Only the end of it arrives.
  await otherTab(owed, null)
  await settle()
  expect(title()).toBe(expected)
})

test.each([['is shown again', comesBack], ['waits', () => pass(11)]] as const)('SYS-03/S55 a tab that %s sends the lock when the tab that owes it is gone', async (_, wake) => {
  await open(is(me()))
  await otherTab(owed, '1')
  expect(count('/api/device/lock')).toBe(0)
  await wake()
  expect([title(), count('/api/device/lock'), localStorage.getItem(owed)]).toEqual(['ใครใช้เครื่องนี้', 1, null])
})

test('SYS-03/S55 a browser that keeps nothing still covers the screen and sends the lock', async () => {
  await open(is(me()))
  const refuse = vi.fn(() => { throw new Error('not allowed') })
  vi.stubGlobal('localStorage', { getItem: refuse, setItem: refuse, removeItem: refuse })
  replies['/api/device/lock'] = 'no answer'
  await push('ล็อก')
  expect(title()).toBe('ยังล็อกไม่สำเร็จ')
  expect(refuse).toHaveBeenCalled()
  replies['/api/device/lock'] = { status: 204 }
  await pass(11)
  expect(title()).toBe('ใครใช้เครื่องนี้')
})

test.each(['no answer', { status: 502 }] as Reply[])('SYS-03/S52 a PIN without an answer is followed by a lock, and the screen says to choose again (%#)', async (reply) => {
  await open(locked)
  replies['/api/device/unlock'] = reply
  replies['/api/device/lock'] = 'no answer'
  // The server did unlock.
  replies['/api/me'] = is(me())
  await push('สมมติ หนึ่ง')
  for (const digit of '804026') await press(digit)
  await settle()
  await comesBack()
  expect(title()).toBe('ยังล็อกไม่สำเร็จ')
  replies['/api/device/lock'] = { status: 204 }
  await pass(11)
  expect(title()).toBe('ใครใช้เครื่องนี้')
  expect(document.body.textContent).toContain('ใส่ PIN เมื่อครู่ไม่สำเร็จ')
  // It is over for whoever gets in now.
  replies['/api/device/unlock'] = { status: 204 }
  await push('สมมติ หนึ่ง')
  for (const digit of '804026') await press(digit)
  await settle()
  expect([title(), document.querySelector('[role=dialog]')]).toEqual(['งานของ สมมติ หนึ่ง', null])
})

test('SYS-03/S52 a PIN without an answer does not lock somebody else who unlocked in another window', async () => {
  await open(locked)
  replies['/api/device/unlock'] = 'no answer'
  replies['/api/me'] = is(me({ id: 2, name: 'สมมติ สอง' }))
  await push('สมมติ หนึ่ง')
  for (const digit of '804026') await press(digit)
  await settle()
  expect([title(), count('/api/device/lock')]).toEqual(['งานของ สมมติ สอง', 0])
  expect(find('[role=dialog]').textContent).toContain('สมมติ สอง ใช้เครื่องนี้อยู่')
  await push('ใช้ต่อในชื่อ สมมติ สอง')
  expect(document.querySelector('[role=dialog]')).toBeNull()
  // Later the server locks by itself. That has nothing to do with the PIN of before.
  replies['/api/me'] = locked
  await comesBack()
  expect([title(), document.body.textContent?.includes('ไม่สำเร็จ')]).toEqual(['ใครใช้เครื่องนี้', false])
})

const losePin = async () => {
  replies['/api/device/unlock'] = 'no answer'
  await push('สมมติ หนึ่ง')
  for (const digit of '804026') await press(digit)
  await settle()
}

test('SYS-03/S52 an old question does not lock the person whom a newer answer named', async () => {
  await open(locked)
  const { promise, answer } = later()
  holds['/api/me'] = promise
  replies['/api/me'] = 'no answer'
  await losePin()
  delete holds['/api/me']
  replies['/api/me'] = is(me({ id: 2, name: 'สมมติ สอง' }))
  await comesBack()
  replies['/api/me'] = 'no answer'
  answer()
  await settle()
  expect([title(), count('/api/device/lock')]).toEqual(['งานของ สมมติ สอง', 0])
})

test('SYS-03/S65 a page that is loaded again while it asks who is there locks the person of that PIN', async () => {
  const show = await open(locked)
  holds['/api/me'] = later().promise
  await losePin()
  await show(null)
  delete holds['/api/me']
  await open(is(me()))
  await settle()
  expect([title(), count('/api/device/lock')]).toEqual(['ใครใช้เครื่องนี้', 1])
})

test('SYS-03/S70 an unlock ends the doubt about an earlier PIN, so a page that is loaded again locks nobody', async () => {
  await open(locked)
  sessionStorage.setItem('pharmaflow-pin-unsure', '1')
  await push('สมมติ หนึ่ง')
  replies['/api/me'] = is(me())
  for (const digit of '804026') await press(digit)
  await settle()
  expect([title(), sessionStorage.getItem('pharmaflow-pin-unsure')]).toEqual(['งานของ สมมติ หนึ่ง', null])
})

test('SYS-03/S70 a lock that another tab sent ends the doubt too', async () => {
  const show = await open(locked)
  replies['/api/me'] = is(me())
  replies['/api/device/lock'] = 'no answer'
  await losePin()
  expect(title()).toBe('ยังล็อกไม่สำเร็จ')
  replies['/api/me'] = locked
  await otherTab(owed, null)
  await settle()
  expect(title()).toBe('ใครใช้เครื่องนี้')
  // The person unlocks in the other tab, and this page is loaded again.
  const locks = count('/api/device/lock')
  await show(null)
  await open(is(me()))
  expect([title(), count('/api/device/lock') - locks]).toEqual(['งานของ สมมติ หนึ่ง', 0])
})

test('SYS-03/S64 an unlock is told to the other windows, and one that hears of it starts anew', async () => {
  await open(locked)
  await push('สมมติ หนึ่ง')
  replies['/api/me'] = is(me())
  for (const digit of '804026') await press(digit)
  await settle()
  expect(localStorage.getItem('pharmaflow-who-changed')).not.toBeNull()
  await choose(find<HTMLInputElement>('input'), 'พิมพ์ค้าง')
  replies['/api/me'] = is(me({ id: 2, name: 'สมมติ สอง' }))
  await otherTab('pharmaflow-who-changed', '1')
  await settle()
  expect([title(), find<HTMLInputElement>('input').value]).toEqual(['งานของ สมมติ สอง', ''])
})

test('SYS-03/S52 a PIN without an answer locks when nobody can say who is there', async () => {
  await open(locked)
  replies['/api/device/unlock'] = replies['/api/me'] = 'no answer'
  await push('สมมติ หนึ่ง')
  for (const digit of '804026') await press(digit)
  await settle()
  expect([title(), count('/api/device/lock')]).toEqual(['ใครใช้เครื่องนี้', 1])
})

test('SYS-03/S79 a lock just after the last digit comes before the PIN is sent, so it is never sent', async () => {
  await open(locked)
  await push('สมมติ หนึ่ง')
  for (const digit of '804026') await press(digit)
  expect(isUnsent()).toBe(true)
  await otherTab(owed, '1')
  expect(title()).not.toBe('สมมติ หนึ่ง')
  await act(async () => { await new Promise((ready) => setTimeout(ready, 150)) })
  expect(count('/api/device/unlock')).toBe(0)
})

test('SYS-03/S60 the PIN is changed from the menu of the person, who goes on working', async () => {
  replies['/api/me'] = is(me())
  await mount(<Program />)
  await expect.poll(() => document.querySelector('[aria-label="บัญชีของ สมมติ หนึ่ง"]')).not.toBeNull()
  await push('บัญชีของ สมมติ หนึ่ง')
  await push('เปลี่ยน PIN')
  for (const digit of '804026913057913057') await press(digit)
  await settle()
  expect(count('/api/me/pin')).toBe(1)
  expect(find('[role=dialog]').textContent).toContain('เปลี่ยน PIN แล้ว')
  expect(count('/api/device/lock')).toBe(0)
})

test('SYS-03/S55 the menu of the person switches and locks', async () => {
  replies['/api/me'] = is(me({ roles: ['owner', 'pharmacist'] }))
  for (const name of ['สลับคน', 'Lock จอ']) {
    replies['/api/me'] = is(me({ roles: ['owner', 'pharmacist'] }))
    const show = await mount(<Program />)
    await expect.poll(() => document.querySelector('[aria-label="บัญชีของ สมมติ หนึ่ง"]')).not.toBeNull()
    await click(button('บัญชีของ สมมติ หนึ่ง'))
    expect(find('[role=dialog]').textContent).toContain('เจ้าของ, เภสัชกร')
    replies['/api/me'] = locked
    await click(button(name))
    await expect.poll(title).toBe('ใครใช้เครื่องนี้')
    expect(document.querySelector('[role=dialog]')).toBeNull()
    await show(null)
  }
  expect(count('/api/device/lock')).toBe(2)
})

test('SYS-03/S56 use is told at most every 30 seconds, and a key that is held down is no use', async () => {
  await open(is(me()))
  await press('a')
  await press('a')
  await act(async () => window.dispatchEvent(new Event('pointerdown')))
  expect(count('/api/device/active')).toBe(1)
  await pass(31)
  await press('a', { repeat: true })
  expect(count('/api/device/active')).toBe(1)
  await act(async () => window.dispatchEvent(new Event('pointerdown')))
  expect(count('/api/device/active')).toBe(2)
})

test('SYS-03/S56 a screen that nobody uses locks itself and tells the server', async () => {
  await open(is(me({ idleSeconds: 120 })))
  await pass(100)
  await press('a')
  await pass(118)
  expect([title(), count('/api/device/lock')]).toEqual(['งานของ สมมติ หนึ่ง', 0])
  replies['/api/device/lock'] = 'no answer'
  await pass(4)
  expect([title(), count('/api/device/lock')]).toEqual(['ยังล็อกไม่สำเร็จ', 1])
})

test('SYS-03/S56 a tab that nobody touches does not lock a person who works in another tab', async () => {
  await open(is(me({ idleSeconds: 120 })))
  await pass(100)
  await otherTab(used, `${Date.now()}`)
  await pass(118)
  await comesBack()
  expect([title(), count('/api/device/lock')]).toEqual(['งานของ สมมติ หนึ่ง', 0])
  await pass(4)
  expect([title(), count('/api/device/lock')]).toEqual(['ใครใช้เครื่องนี้', 1])
})

test('SYS-03/S56 a use is written down for the other tabs, and one in the future does not count', async () => {
  await open(is(me({ idleSeconds: 120 })))
  await press('a')
  expect(Number(localStorage.getItem(used))).toBe(Date.now())
  await otherTab(used, `${Date.now() + 3_600_000}`)
  await pass(122)
  expect(title()).toBe('ใครใช้เครื่องนี้')
})

test.each([['the tab', () => document.dispatchEvent(new Event('visibilitychange'))], ['a key', () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))]] as const)('SYS-03/S56 after a long sleep %s does not go on with the work', async (_, wake) => {
  await open(is(me({ idleSeconds: 120 })))
  // The steady clock stood still, and no timer has run yet.
  vi.setSystemTime(Date.now() + 3_600_000)
  await act(async () => { wake() })
  await settle()
  expect([title(), count('/api/device/lock'), count('/api/device/active')]).toEqual(['ใครใช้เครื่องนี้', 1, 0])
})

const worn = () => { const { theme, mode } = document.documentElement.dataset; return `${theme} ${mode}` }

test('SYS-09/S16 the colours are those of the server, on the locked screen and for who unlocked, and follow a change', async () => {
  replies['/api/device'] = { status: 200, body: { shop: 'ร้านสมมติ', device: 'หน้าร้าน', theme: 'sea', colorMode: 'dark', people: [] } }
  await open(locked)
  expect([title(), worn()]).toEqual(['ใครใช้เครื่องนี้', 'sea dark'])
  replies['/api/me'] = is(me({ theme: 'pandan', colorMode: 'light' }))
  await comesBack()
  expect([title(), worn()]).toEqual(['งานของ สมมติ หนึ่ง', 'pandan light'])
  // Saved here: at once.
  for (const [path, theme] of [['/api/settings/change', 'ruby'], ['/api/device/color-mode', 'navy']] as const) {
    replies['/api/me'] = is(me({ theme }))
    await act(async () => { await fetch(path) })
    await settle()
    expect(worn()).toBe(`${theme} light`)
  }
  // Saved on another device: with the next question.
  replies['/api/me'] = is(me({ theme: 'lotus' }))
  await pass(31)
  expect(worn()).toBe('lotus light')
})

test('SYS-09/S20 a shorter lock time counts from the last use, and what is typed stays until then', async () => {
  await open(is(me({ idleSeconds: 600 })))
  await choose(find<HTMLInputElement>('input'), 'พิมพ์ค้าง')
  await pass(100)
  replies['/api/me'] = is(me({ idleSeconds: 180 }))
  await pass(31)
  expect([title(), find<HTMLInputElement>('input').value]).toEqual(['งานของ สมมติ หนึ่ง', 'พิมพ์ค้าง'])
  await pass(55)
  expect([title(), count('/api/device/lock')]).toEqual(['ใครใช้เครื่องนี้', 1])
})

test('SYS-09/S20 a longer lock time holds too', async () => {
  await open(is(me({ idleSeconds: 120 })))
  await pass(80)
  replies['/api/me'] = is(me({ idleSeconds: 300 }))
  await pass(31)
  await pass(100)
  expect([title(), count('/api/device/lock')]).toEqual(['งานของ สมมติ หนึ่ง', 0])
  await pass(100)
  expect(title()).toBe('ใครใช้เครื่องนี้')
})

test('SYS-09/S20 a window that nobody sees asks nothing until it is seen', async () => {
  await open(is(me()))
  const asked = count('/api/me')
  const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  await pass(65)
  expect(count('/api/me')).toBe(asked)
  hidden.mockRestore()
  await comesBack()
  expect(count('/api/me')).toBe(asked + 1)
})

test('SYS-09/S20 a lock time that was saved here, and is over already, locks at once', async () => {
  await open(is(me({ idleSeconds: 600 })))
  await pass(130)
  replies['/api/me'] = is(me({ idleSeconds: 120 }))
  await act(async () => { await fetch('/api/settings/change') })
  await pass(2)
  expect([title(), count('/api/device/lock')]).toEqual(['ใครใช้เครื่องนี้', 1])
})

test('SYS-09/S20 a page that nobody touches hears that the server has locked, and no answer changes nothing', async () => {
  await open(is(me()))
  replies['/api/me'] = 'no answer'
  await pass(31)
  expect(title()).toBe('งานของ สมมติ หนึ่ง')
  replies['/api/me'] = locked
  await pass(31)
  expect([title(), count('/api/device/active')]).toEqual(['ใครใช้เครื่องนี้', 0])
})

test('SYS-09/S19 whoever may not manage the shop finds the colour mode in their menu, and nothing of the shop', async () => {
  replies['/api/me'] = is(me())
  replies['/api/settings'] = { status: 200, body: { theme: 'mangosteen', colorMode: { value: 'light', isSet: false, version: 0 } } }
  await mount(<Program />)
  await expect.poll(() => document.querySelector('[aria-label="บัญชีของ สมมติ หนึ่ง"]')).not.toBeNull()
  await push('บัญชีของ สมมติ หนึ่ง')
  expect(find('[role=dialog] [role=radiogroup]').textContent).toBe('สว่างมืดตามเครื่อง')
  expect(find('[role=dialog]').textContent).not.toContain('สีของร้าน')
  await click(find('[role=dialog] [role=radio]:nth-of-type(2)'))
  await push('บันทึก โหมดสีของเครื่องนี้')
  expect(count('/api/device/color-mode')).toBe(1)
  // The second time it begins at its start too, though the choices are there already.
  await push('ปิด')
  await push('บัญชีของ สมมติ หนึ่ง')
  expect(document.activeElement).toBe(find('[role=dialog]'))
})

/** Revokes the device that asks. In the server from then on: nobody knows it. */
async function revokeThis(reply: Reply, isOut = true, then = signedOut) {
  replies['/api/me'] = is(me({ rights: ['manage-shop'] }))
  replies['/api/devices'] = { status: 200, body: [{ id: 1, code: 'A', name: 'หน้าร้าน', version: 1, isThis: true, signedIn: true, lastSeenAt: null, revoked: null }] }
  await mount(<Gate>{() => <Devices />}</Gate>)
  await settle()
  await push('เพิกถอน เครื่อง A · หน้าร้าน')
  replies['/api/devices/1/revoke'] = reply
  const { promise, answer } = later()
  holds['/api/devices/1/revoke'] = promise
  await push('เพิกถอนเครื่อง A')
  if (isOut) replies['/api/me'] = replies['/api/devices'] = then
  // A question on its way hears of it before the page has its answer.
  await comesBack()
  answer()
  await settle()
}
const dialog = () => document.querySelector('[role=dialog]')?.textContent

test('SYS-05/S21 a device that revokes itself: the names stay whatever the server says, and then comes the sign-in screen', async () => {
  await revokeThis({ status: 200, body: { changePin: [{ id: 2, name: 'สมมติ สอง' }] } })
  await comesBack()
  expect(dialog()).toContain('สมมติ สอง')
  // The only device of the shop (SYS-05/S20).
  expect(dialog()).toMatch(/เข้าใช้ร้านที่เครื่องนี้ใหม่ก่อน แล้วให้แต่ละคนปลดล็อก กดชื่อ/)
  expect(dialog()).not.toContain('เครื่องอื่นของร้าน')
  expect(dialog()).toMatch(/เปลี่ยนรหัสผ่าน โดยเข้าใช้ร้านที่เครื่องนี้ใหม่ แล้วไปที่หน้า “ร้าน เครื่อง และระบบ”/)
  expect([document.querySelector('[role=dialog] a'), JSON.stringify({ ...localStorage, ...sessionStorage }).includes('สมมติ')]).toEqual([null, false])
  // Closed while the server does not answer: what it said before counts.
  replies['/api/me'] = 'no answer'
  await push('จดแล้ว ปิดรายชื่อ')
  expect([title(), dialog()]).toEqual(['เข้าใช้ร้าน', undefined])
})

test('SYS-05/S21 a refusal holds nothing back: a device that is put out later goes to the sign-in screen', async () => {
  await revokeThis({ status: 403, body: { code: 'wrong_login', message: 'รหัสผ่านไม่ถูกต้อง' } }, false)
  expect(dialog()).toContain('รหัสผ่านไม่ถูกต้อง')
  replies['/api/me'] = signedOut
  await comesBack()
  expect([title(), dialog()]).toEqual(['เข้าใช้ร้าน', undefined])
})

test('SYS-05/S19 a device that revokes itself and gets no answer: it is out, and where to look is said first', async () => {
  await revokeThis('no answer')
  expect(dialog()).toMatch(/เครื่องนี้ออกจากร้านแล้ว แต่ไม่ได้คำตอบว่าเพิกถอนสำเร็จหรือไม่.*เข้าใช้ร้านอีกครั้ง/)
  await push('ไปหน้าเข้าใช้ร้าน')
  expect(title()).toBe('เข้าใช้ร้าน')
})

test('SYS-05/S19 a device that revokes itself, and the list does not load either: the sign-in screen says where to look', async () => {
  await revokeThis('no answer', true, 'no answer')
  expect(dialog()).toContain('จึงไม่ทราบว่าเพิกถอนแล้วหรือยัง')
  replies['/api/me'] = signedOut
  await comesBack()
  expect([title(), dialog()]).toEqual(['เข้าใช้ร้าน', undefined])
  expect(document.body.textContent).toMatch(/ไม่ทราบว่าสำเร็จหรือไม่.*หมวดเครื่องขาย/)
})

test.each([[['sell'], '/sale'], [[], '/']])('SYS-03/S106 with the rights %s, begun at %s, the menu of the person opens the state of the system', async (rights, begun) => {
  history.replaceState(null, '', '/')
  replies['/api/me'] = is(me({ rights }))
  await mount(<Program />)
  await expect.poll(() => document.querySelector('[aria-label="บัญชีของ สมมติ หนึ่ง"]')).not.toBeNull()
  expect(location.pathname).toBe(begun)
  await push('บัญชีของ สมมติ หนึ่ง')
  await push('สถานะระบบ')
  await settle()
  expect([location.pathname, find('main h1').textContent, document.querySelector('[role=dialog]')]).toEqual(['/settings/system', 'สถานะระบบ', null])
  await expect.poll(() => document.activeElement).toBe(find('main'))
  history.replaceState(null, '', '/')
})

const isNeeded = (says: unknown): Reply => ({ status: 200, body: { isNeeded: says } })
test('SYS-03/S110 SYS-03/S112 without a shop the page says how to make one, and has the form as soon as there is one', async () => {
  replies['/api/first-shop'] = isNeeded(true)
  await open(signedOut)
  expect([title(), document.querySelectorAll('input, form').length, document.querySelectorAll('main button, section button').length]).toEqual(['ยังไม่มีร้านในเซิร์ฟเวอร์นี้', 0, 0])
  expect(find('code').textContent).toBe('pharmaflow create-shop')
  expect(document.body.textContent).toMatch(/เคยมีร้านแล้ว อย่าสร้างใหม่.*กู้จากไฟล์สำรองก่อน/)
  expect(document.body.textContent).toMatch(/ที่เครื่องเซิร์ฟเวอร์.*กลับมาที่หน้านี้ แล้วเข้าใช้ด้วยชื่อกับรหัสผ่านนั้น/)
  replies['/api/first-shop'] = isNeeded(false)
  await pass(5)
  expect([title(), !!document.querySelector('input[type=password]')]).toEqual(['เข้าใช้ร้าน', true])
  const asked = count('/api/first-shop')
  await pass(60)
  expect(count('/api/first-shop')).toBe(asked)
})
test.each<[string, Reply]>([['a shop', isNeeded(false)], ['no answer', 'no answer'], ['an error', { status: 500, body: { code: 'internal', message: 'ผิดพลาด' } }], ['another program', { status: 200, body: { isNeeded: 'true' } }], ['nothing in it', { status: 200, body: null }]])('SYS-03/S111 with %s it is the form and nothing more', async (_, reply) => {
  replies['/api/first-shop'] = reply
  await open(signedOut)
  expect([title(), !!document.querySelector('input[type=password]'), document.body.textContent.includes('ยังไม่มีร้าน')]).toEqual(['เข้าใช้ร้าน', true, false])
})
test('SYS-03/S111 while nobody knows yet the form is there', async () => {
  const { promise, answer } = later()
  holds['/api/first-shop'] = promise
  replies['/api/first-shop'] = isNeeded(true)
  await open(signedOut)
  expect(title()).toBe('เข้าใช้ร้าน')
  answer()
  await until(() => expect(title()).toBe('ยังไม่มีร้านในเซิร์ฟเวอร์นี้'))
})
