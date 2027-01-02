// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { act, StrictMode } from 'react'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import type { Me } from '@/api/api.gen.schemas'
import type { KeptBill } from '@/local/bill'
import type { billStore } from '@/local/bill-store'
import { every } from '@/local/sale-pull'
import { openStore } from '@/local/store'
import { codeOf, drug, lot, setOf, thing } from '@/samples/sale'
import { choose, click, find, mount, pass, press, scan, settled, until } from '@/ui/testing'
import { navigate } from './location'
import { Program } from './program'
import { askCosts, hasPost, sellerOf } from './selling'

/** isLost: the store keeps the next bill, and the page never hears of it. until: or not before this. */
const answer = vi.hoisted((): { isLost: boolean; until?: Promise<void> | undefined } => ({ isLost: false }))
vi.mock('@/local/bill-store', async (original) => {
  const real = await original<{ billStore: typeof billStore }>()
  return { ...real, billStore: (opened: Parameters<typeof billStore>[0]) => {
    const its = real.billStore(opened)
    return { ...its, sell: async (sale: Parameters<typeof its.sell>[0]) => {
      const sold = await its.sell(sale)
      await answer.until
      if (!answer.isLost) return sold
      answer.isLost = false
      throw new Error('no answer')
    } }
  } }
})

// The whole program, as make dev shows it, with a server that is made up. Every name, price and number is too (samples/sale.tsx).
const code = codeOf(1)
type Reply = { status: number; body?: unknown }
const refuse = (its: string): Reply => ({ status: 401, body: { code: its, message: 'สมมติ' } })
const me = (more: Partial<Me> = {}): Me => ({ id: 1, name: 'สมมติ หนึ่ง', roles: ['assistant'], rights: ['sell'], shopId: 1, shop: 'ร้านสมมติ', device: 'หน้าร้าน', deviceCode: 'A', idleSeconds: 36_000, theme: 'mangosteen', colorMode: 'light', ...more })
const is = (person: Me): Reply => ({ status: 200, body: person })
/** What this browser is for the server. */
let [till, letter] = [{ shopId: 1, deviceId: 1 }, 'A']
let replies: Record<string, Reply>
const set = () => ({ ...setOf([thing(1, 'Demo Alpha (สมมติ)'), drug], [lot(1, 1), lot(10, 10)]), ...till, serverTime: Date.now(), productCount: 2, lotCount: 2 })
beforeEach(() => {
  history.replaceState(null, '', '/dashboard')
  localStorage.clear()
  sessionStorage.clear()
  answer.isLost = false
  answer.until = undefined
  ;[till, letter] = [{ shopId: 1, deviceId: 1 }, 'A']
  replies = { '/api/me': is(me()), '/api/device/lock': { status: 204 }, '/api/device': { status: 200, body: { shop: 'ร้านสมมติ', device: 'หน้าร้าน', theme: 'mangosteen', colorMode: 'light', people: [] } } }
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('fetch', async (path: string) => {
    const { status, body } = replies[path] ?? (path === '/api/sale-set' ? { status: 200, body: set() } : path === '/api/bill-series' ? { status: 200, body: { ...till, series: letter, isLast: true } } : { status: path.endsWith('changes') ? 422 : 503, body: {} })
    return new Response(body === undefined ? null : JSON.stringify(body), { status })
  })
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const text = () => document.body.textContent
const dialog = () => document.querySelector('[role=dialog]')?.textContent ?? ''
const shows = (check: () => void | Promise<void>) => until(async () => { await act(async () => {}); await check() })
const see = (words: string) => shows(() => expect(text()).toContain(words))
const button = (name: string) => [...document.querySelectorAll('button')].find((each) => each.textContent.startsWith(name) || each.getAttribute('aria-label') === name)!
const total = () => find('[aria-label=ต้องชำระ]').lastChild!.textContent
const goTo = (path: string) => act(async () => navigate(path))
const opened = () => { const its = openStore(); onTestFinished(() => its.db.close()); return its.db }
const kept = () => opened().table<KeptBill>('bills').toArray()
/** The server says something else from now on, and the page asks. */
async function says(next: Reply) { replies['/api/me'] = next; await act(async () => { document.dispatchEvent(new Event('visibilitychange')) }) }
/** Another tab of this browser wrote that. */
const hears = (key: string, newValue: string) => act(async () => { dispatchEvent(new StorageEvent('storage', { key, newValue })) })
const leftElsewhere = (but: unknown = null) => hears('pharmaflow-sale-forget', JSON.stringify({ gone: null, but }))
const signsInAgain = async (person = me()) => { replies['/api/me'] = is(person); await hears('pharmaflow-who-changed', '1') }
const ready = () => shows(() => { expect(document.querySelector('[role=combobox]')).toBeTruthy(); expect(text()).not.toContain('ชุดเลขบิล') })
async function selling() {
  await mount(<StrictMode><Program /></StrictMode>)
  await until(async () => { await act(async () => {}); return find('nav a[href="/sale"]') })
  await click(find('nav a[href="/sale"]'))
  await ready()
}
async function paying() { await scan(code); await press('F4'); expect(dialog()).toContain('รับเงินสด') }
const isSold = () => shows(() => expect(dialog()).toContain('เริ่มบิลใหม่'))
/** Whether the browser loads or closes the page without asking. */
const leaves = () => dispatchEvent(new Event('beforeunload', { cancelable: true }))

test('PAY-01/S14 whoever may sell opens the page from the menu, and the bill is of the person, shop and device of the server', async () => {
  await selling()
  await paying()
  await press('Enter')
  await isSold()
  const [bill] = await kept()
  expect(bill).toMatchObject({ ...till, series: 'A', content: { total: 4_500, seller: 1 } })
  expect(dialog()).toContain(bill!.no)
})
test.each([[['sell'], false], [['sell', 'manage-shop'], true]])('PAY-02/S24 with %j the page to pay on says where to set the number of PromptPay: %s', async (rights, isTold) => {
  replies['/api/me'] = is(me({ rights }))
  await selling()
  await paying()
  await press('1', { alt: true, code: 'Digit1' })
  expect([dialog().includes('พร้อมเพย์ (บาท)'), dialog().includes('ยังไม่มีเลขพร้อมเพย์ที่ใช้ได้')]).toEqual([true, isTold])
})
test.each([[['sell'], false], [['sell', 'refund'], true]])('BIL-03/S114 BIL-03/S115 with %j the bills of this device lead to the page of bills to give money back: %s', async (rights, mayGive) => {
  replies['/api/me'] = is(me({ rights }))
  const its = set()
  replies['/api/sale-set'] = { status: 200, body: { ...its, settings: { ...its.settings, cashRounding: 25 } } }
  await selling()
  await paying()
  await press('Enter')
  await isSold()
  await pass(300)
  await click(button('เริ่มบิลใหม่'))
  await opened().table('bills').toCollection().modify({ state: 'sent', serverId: 77 })
  await click(button('บิลของเครื่องนี้'))
  await shows(() => expect(button('RX-')).toBeDefined())
  await click(button('RX-'))
  await shows(() => expect(dialog()).toContain(mayGive ? 'ต่อเซิร์ฟเวอร์ได้ คืนที่หน้าบิล' : 'ให้คนที่มีสิทธิ์คืนเงินทำ'))
  if (mayGive) await click(button('ไปหน้าบิล'))
  expect(location.pathname + location.search).toBe(mayGive ? '/sale/bills?bill=77' : '/sale')
})
test.each([['all', 'เฉพาะบิลที่ขายจากเครื่องนี้'], ['own', 'เฉพาะบิลที่คุณขายจากเครื่องนี้']] as const)('BIL-03/S126 BIL-03/S129 the page goes by what the server says of whose bills they see: %s', async (salesScope, words) => {
  replies['/api/me'] = is(me({ salesScope }))
  await selling()
  await click(button('บิลของเครื่องนี้'))
  await shows(() => expect(dialog()).toContain(words))
})
test('PAY-01/S14 who may not sell has no such page in the menu, and does not get it by its address', async () => {
  replies['/api/me'] = is(me({ rights: ['receive-goods'] }))
  history.replaceState(null, '', '/sale')
  await mount(<StrictMode><Program /></StrictMode>)
  await see('ไม่มีสิทธิ์เปิดหน้านี้')
  await act(settled)
  expect([document.querySelector('a[href="/sale"]'), document.querySelector('[role=combobox]'), text().includes('มีบิล')]).toEqual([null, null, false])
})

test.each([[['sell'], '/settings/shop', 'ไปหน้าขาย', '/sale'], [['receive-goods'], '/sale', 'ไปงานค้าง', '/tasks']])('POS-02/S142 with %j a page that is not for them has a button to one that is', async (rights, at, name, to) => {
  replies['/api/me'] = is(me({ rights }))
  history.replaceState(null, '', at)
  await mount(<StrictMode><Program /></StrictMode>)
  await see('ไม่มีสิทธิ์เปิดหน้านี้')
  await click([...document.querySelectorAll('button')].find((each) => each.textContent === name)!)
  expect([location.pathname, text().includes('ไม่มีสิทธิ์เปิดหน้านี้')]).toEqual([to, false])
})

const over = 'exceed-discount-limit'
test.each([
  [['owner'], [over], 'unlimited'], [['owner', 'pharmacist'], [over], 'unlimited'], [['pharmacist'], [over], 1000], [['pharmacist'], [], 1000], [['owner', 'pharmacist'], [], 1000],
  [['owner'], [], 0], [['assistant'], [over], 0], [['assistant'], [], 0], [['accountant'], [], 0],
] as const)('PAY-01/S15 %j with %j has the ceiling that limitOf of the server gives', (roles, rights, ceiling) => {
  const { person, staff } = sellerOf(me({ id: 7, roles: [...roles], rights: ['sell', ...rights] }))
  expect(person).toEqual({ id: 7, seesCost: false, ceiling, sellerPinAt: null })
  expect(staff).toEqual([{ id: 7, mayDispense: false, mayOverrideSafety: false, mayExceedDiscount: rights.length > 0 }])
})

test('POS-02/S181 POS-02/S183 POS-02/S184 only who may see costs asks the server, as they look, and this device keeps nothing of it', async () => {
  const secret = '7654321'
  const real = fetch
  const paths: string[] = []
  vi.stubGlobal('fetch', (path: string) => { paths.push(path); return real(path) })
  const asked = () => paths.filter((path) => path.includes('lot-costs'))
  replies['/api/lot-costs?ids=1'] = { status: 200, body: { lots: [{ id: 1, cost: { perUnit: secret } }] } }
  await selling()
  await scan(code)
  expect(button('ทุนและกำไร')).toBeUndefined()
  await says(is(me({ rights: ['sell', 'view-cost'] })))
  await shows(() => expect(button('ทุนและกำไร')).toBeDefined())
  expect(asked()).toEqual([])
  await click(button('ทุนและกำไร'))
  await shows(() => expect(dialog()).toContain('ทุน 76,543.21'))
  const db = opened()
  await db.open()
  expect(JSON.stringify([await Promise.all(db.tables.map((t) => t.toArray())), { ...localStorage }, { ...sessionStorage }])).not.toContain(secret)
  const before = asked().length
  await says(is(me()))
  await shows(() => expect([dialog(), button('ทุนและกำไร')]).toEqual(['', undefined]))
  expect([new Set(asked()), asked().length]).toEqual([new Set(['/api/lot-costs?ids=1']), before]) // StrictMode asks twice
  expect(text()).not.toContain('76,543')
})
test('POS-02/S181 POS-02/S183 more lots than one request takes are asked for in more, and one that is refused gives nothing of the others', async () => {
  const ids = Array.from({ length: 51 }, (_, i) => i + 1)
  const first = `/api/lot-costs?ids=${encodeURIComponent(ids.slice(0, 50).join(','))}`
  replies[first] = { status: 200, body: { lots: [{ id: 2, cost: { perUnit: '12.5' } }, { id: 3, cost: { perUnit: null } }] } }
  replies['/api/lot-costs?ids=51'] = { status: 200, body: { lots: [{ id: 51, cost: { perUnit: '0' } }] } }
  const ask = () => askCosts(ids, new AbortController().signal)
  expect([...await ask()]).toEqual([[2, '12.5'], [3, null], [51, '0']])
  replies['/api/lot-costs?ids=51'] = { status: 403, body: { code: 'forbidden', message: 'สมมติ' } }
  await expect(ask()).rejects.toThrow('สมมติ')
})
test('POS-04/S2 POS-04/S18 POS-04/S19 only who may see customers finds them here and at the server, and a right that goes takes those found with it', async () => {
  history.replaceState(null, '', '/sale')
  const found = { key: '00000000-0000-4000-8000-000000000001', name: 'ลูกค้าสมมติ', phoneEnd: '0001' }
  replies['/api/customers/search'] = { status: 200, body: { customers: [found], isMore: false } }
  await mount(<Program />)
  await ready()
  await press('F8')
  expect([dialog(), button('ลูกค้า')]).toEqual(['', undefined])
  await says(is(me({ rights: ['sell', 'view-customers'] })))
  await shows(() => expect(button('ลูกค้า')).toBeTruthy())
  await press('F8')
  await choose(find<HTMLInputElement>('[role=dialog] input[autocomplete=off]'), 'สมมติ')
  await pass(300)
  await shows(() => expect(dialog()).toContain('พบ 1 ราย'))
  await says(is(me()))
  await shows(() => expect(dialog()).toBe(''))
  expect(text()).not.toContain(found.name)
})

test('PAY-01/S16 the right to sell goes during a sale: the page says that a bill is left, and it is all there when the right is back', async () => {
  await selling()
  await scan(code)
  await says(is(me({ rights: [] })))
  await see('ไม่มีสิทธิ์เปิดหน้านี้')
  await see('มีบิลที่ยังไม่ได้ขายค้างอยู่ที่เครื่องนี้')
  await says(is(me()))
  await ready()
  expect([total(), text().includes('บิลที่ขายค้างอยู่เริ่มใหม่')]).toEqual(['45.00', false])
  await press('F4')
  await press('Enter')
  await isSold()
  await says(is(me({ rights: [] })))
  await see('บิลที่รับเงินล่าสุดเก็บแล้ว')
  expect(dialog()).toBe('')
})

test('PAY-01/S16 a bill that may have been sold is not said to be unsold when the right to sell goes', async () => {
  await selling()
  await paying()
  answer.isLost = true
  await press('Enter')
  await shows(() => expect(dialog()).toContain('ไม่รู้ว่าบิลนี้ขายแล้วหรือยัง'))
  await press('Escape')
  await says(is(me({ rights: [] })))
  await see('มีบิลที่ไม่รู้ว่าขายแล้วหรือยังค้างอยู่ที่เครื่องนี้')
  expect(text()).not.toContain('ยังไม่ได้ขาย')
})

test('PAY-01/S17 a session that is over keeps the bill for the same device, and whoever leaves the shop in any tab clears it', async () => {
  await selling()
  await scan(code)
  await says(refuse('signed_out'))
  await see('ทำครั้งเดียวต่อเครื่อง')
  await leftElsewhere(till)
  await signsInAgain()
  await ready()
  expect(total()).toBe('45.00')
  await says(refuse('locked'))
  await see('ใครใช้เครื่องนี้')
  await leftElsewhere()
  expect(leaves()).toBe(true)
  await signsInAgain(me({ id: 2, name: 'สมมติ สอง' }))
  await ready()
  expect([total(), text().includes('ในบิลเดิม')]).toEqual(['0.00', false])
})
test('PAY-01/S17 a revoked device has neither the bill nor what was sold', async () => {
  await selling()
  await paying()
  await press('Enter')
  await isSold()
  replies['/api/sale-set/drugs'] = refuse('device_revoked')
  await says(refuse('device_revoked'))
  await see('ทำครั้งเดียวต่อเครื่อง')
  await shows(async () => expect([leaves(), await opened().table('products').count(), await opened().table('carts').count()]).toEqual([true, 0, 0]))
  delete replies['/api/sale-set/drugs']
  await signsInAgain()
  await ready()
  expect([dialog(), total()]).toEqual(['', '0.00'])
})
test('PAY-01/S17 PAY-01/S18 another shop sees no bill and no change of the one before, and is told how many lines were not sold', async () => {
  await selling()
  await paying()
  await press('Enter')
  await isSold()
  const no = (await kept())[0]!.no
  // The same shop and device still have it.
  await says(refuse('locked'))
  await see('ใครใช้เครื่องนี้')
  await signsInAgain()
  await isSold()
  await press('Enter')
  expect(dialog()).toBe('')
  await ready()
  await scan(code)
  expect(total()).toBe('45.00')
  await says(refuse('signed_out'))
  await see('ทำครั้งเดียวต่อเครื่อง')
  ;[till, letter] = [{ shopId: 2, deviceId: 5 }, 'B']
  await leftElsewhere(till)
  await signsInAgain(me({ shopId: 2, deviceCode: 'B' }))
  await see('ของ 1 รายการในบิลเดิมยังไม่ได้ขาย')
  await ready()
  expect([total(), text().includes(no), leaves()]).toEqual(['0.00', false, true])
})

const [closeGone, notSold, notKnown] = ['ปิดข้อความ บิลที่ขายค้างอยู่เริ่มใหม่', 'ของ 1 รายการในบิลเดิมยังไม่ได้ขาย', 'ไม่รู้ว่าของ 1 รายการในบิลเดิมขายแล้วหรือยัง']
test.each([[false, notSold, notKnown], [true, notKnown, notSold]])('PAY-01/S17 another tab signs in as another shop while the page is open: whoever sells is told what came of the old bill until they close it, once. Nobody knows whether it was sold: %s', async (isUnsure, words, others) => {
  await selling()
  if (isUnsure) {
    await paying()
    answer.isLost = true
    await press('Enter')
    await shows(() => expect(dialog()).toContain('ไม่รู้ว่าบิลนี้ขายแล้วหรือยัง'))
    await press('Escape')
    expect([dialog(), (await kept()).length]).toEqual(['', 1])
  } else await scan(code)
  expect(total()).toBe('45.00')
  ;[till, letter] = [{ shopId: 2, deviceId: 5 }, 'B']
  // As that tab leaves it, so what is here is not sold from any more, and the page says so before the server is asked who is there.
  localStorage.setItem('pharmaflow-sale-forget', JSON.stringify({ gone: null, but: till }))
  await leftElsewhere(till)
  await see(words)
  await signsInAgain(me({ shopId: 2, deviceCode: 'B' }))
  await ready()
  await act(settled)
  expect([total(), text().includes(words), text().includes(others)]).toEqual(['0.00', true, false])
  // Nobody closed it, so a lock and a new bill leave it there.
  await scan(code)
  await says(refuse('locked'))
  await see('ใครใช้เครื่องนี้')
  await signsInAgain(me({ shopId: 2, deviceCode: 'B' }))
  await ready()
  expect([total(), text().includes(words)]).toEqual(['45.00', true])
  await click(button(closeGone))
  await goTo('/dashboard')
  await goTo('/sale')
  await ready()
  expect([total(), text().includes('ในบิลเดิม')]).toEqual(['45.00', false])
})

test('PAY-01/S19 a device that is revoked closes the page to pay on and keeps no bill, also when its data cannot be cleared', async () => {
  await selling()
  await paying()
  vi.spyOn(IDBObjectStore.prototype, 'clear').mockImplementation(() => { throw new DOMException('', 'UnknownError') })
  replies['/api/sale-set/changes'] = replies['/api/sale-set'] = refuse('device_revoked')
  await act(async () => { await vi.advanceTimersByTimeAsync(every) })
  await see('เครื่องนี้ถูกเพิกถอนแล้ว')
  await press('Enter')
  await act(settled)
  expect([dialog(), await kept(), (await opened().table('products').count()) > 0]).toEqual(['', [], true])
})

test('PAY-01/S19 a bill that is being kept while the server says that the device is revoked is kept, and the sign-in screen says so without its number', async () => {
  await selling()
  await paying()
  let go: (() => void) | undefined
  answer.until = new Promise((done) => { go = done })
  await press('Enter')
  await until(async () => expect(await kept()).toHaveLength(1))
  replies['/api/sale-set/drugs'] = refuse('device_revoked')
  await says(refuse('device_revoked'))
  await see('ทำครั้งเดียวต่อเครื่อง')
  await act(async () => { go?.(); await settled() })
  await see('บิล 1 ใบ')
  const [bill] = await kept()
  expect([text().includes(bill!.no), text().includes('ยังไม่ได้ขาย'), dialog()]).toEqual([false, false, ''])
})

test('PAY-01/S20 the bill and what was sold are there when somebody comes back from another page, and the browser asks before it goes', async () => {
  await selling()
  expect(leaves()).toBe(true)
  // Nothing keeps it on this device, so it is lost with the page.
  const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => { throw new DOMException('', 'QuotaExceededError') })
  await scan(code)
  await goTo('/dashboard')
  await act(settled)
  expect(leaves()).toBe(false)
  put.mockRestore()
  await goTo('/sale')
  await ready()
  expect([total(), text().includes('บิลที่ขายค้างอยู่เริ่มใหม่')]).toEqual(['45.00', false])
  await press('F4')
  await pass(300)
  await act(async () => { find<HTMLInputElement>('[role=dialog] input').form!.requestSubmit() })
  await goTo('/dashboard')
  await until(async () => expect(await kept()).toHaveLength(1))
  await act(settled)
  expect([dialog(), leaves()]).toEqual(['', true]) // it is told when the page is opened again
  await goTo('/sale')
  await isSold()
  expect(dialog()).toContain('เงินทอน0.00')
  await pass(300)
  await press('Enter')
  expect([dialog(), leaves(), (await kept()).length]).toEqual(['', true, 1])
})

test('PAY-01/S22 POS-07/S24 a bill with a dangerous drug waits for a pharmacist and says so at the press, not that no drug can be sold, and what is left without it can', async () => {
  await selling()
  await scan(code)
  await scan(codeOf(10))
  await shows(() => expect(text()).toContain('Demo Drug A (สมมติ) 500 mg'))
  await press('F4')
  expect([dialog().includes('รับเงินสด'), dialog().includes('ต้องให้เภสัชกรยืนยัน'), text().includes('ยังขายไม่ได้'), text().includes('ยังไม่เปิดให้ขาย')]).toEqual([false, true, false, false])
  await press('Escape')
  await click(button('เอา Demo Drug A (สมมติ) 500 mg ออก'))
  await press('F4')
  expect(dialog()).toContain('รับเงินสด')
})
test.each([[['over', 'replaced', 'cancelled'], false], [['cancelled', 'later'], true], [['now'], true]])('SYS-03/S114 of posts that are %s, one is in charge or will be: %s', async (states, expected) => {
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ posts: states.map((state) => ({ state })), pharmacists: [] })))
  expect(await hasPost()).toBe(expected)
})
