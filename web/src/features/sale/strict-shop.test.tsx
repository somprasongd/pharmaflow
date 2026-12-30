// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { readFileSync } from 'node:fs'
import { act } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { every } from '@/local/sale-pull'
import { drugSet } from '@/local/drug-sample'
import { pharmacy, rightPin, staffName } from '@/samples/sale'
import { choose, click, find, mount, pass, press, scan, settled, until } from '@/ui/testing'
import { TillPage } from './till-page'

// All from what the server sends (test/cases/sale-set.json), so that a setting that gets lost on its way to the page is seen here. Everything in it is made up.
// Sommut C is a dangerous drug that costs 10.00. The pharmacist 3 sells it, is on duty, and may give up to 10% off.
const file = JSON.parse(readFileSync(`${import.meta.dirname}/../../../../test/cases/sale-set.json`, 'utf8')) as { set: { deviceId: number; position: number; settings: object; products: { id: number; product: object }[] } }
const [start, minute, code] = [Date.UTC(2026, 11, 24, 7, 5), 60_000, '2000000000022']
let settings: object
/** In place of what Sommut C is. */
let kind: object
let isUp: boolean
let position: number
const now = () => start + performance.now()
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
beforeEach(() => {
  localStorage.clear()
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] })
  ;[settings, kind, isUp, position] = [{}, {}, true, file.set.position]
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.spyOn(Date, 'now').mockImplementation(now)
  vi.stubGlobal('fetch', (async (url: string) => {
    if (!isUp) throw new TypeError('net')
    if (url === '/api/sale-set') return answer({ ...file.set, serverTime: new Date(now()).toISOString(), position: ++position, settings: { ...file.set.settings, drugItemDiscount: true, ...settings }, products: file.set.products.map((each) => (each.id === 3 ? { ...each, product: { ...each.product, ...kind } } : each)) })
    if (url === '/api/bill-series') return answer({ shopId: 1, deviceId: file.set.deviceId, series: 'A', isLast: true })
    return url.startsWith('/api/sale-set/drugs') ? answer(drugSet({ deviceId: file.set.deviceId })) : answer({}, url.endsWith('changes') ? 422 : 503)
  }) as typeof fetch)
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const button = (label: string) => [...document.querySelectorAll('button')].find((each) => (each.getAttribute('aria-label') ?? each.textContent).startsWith(label))
const text = () => document.body.textContent
const shows = (check: () => void) => until(async () => { await pass(1); check() })
const duty = { posts: [...pharmacy.posts!], on: [{ staffId: 3, since: start, seen: start }], pharmacists: [], goOn: async () => null, goOff: async () => null }
/** pinAt: when the pharmacist gave a PIN last. */
async function open(pinAt: number | null = null, more: object = {}) {
  const show = await mount(<TillPage shopId={1} deviceCode="A" person={{ id: 3, seesCost: false, ceiling: 1_000, sellerPinAt: pinAt }} staff={pharmacy.staff} duty={duty} staffName={staffName} checkPin={rightPin} {...more} />)
  await shows(() => expect(button('ใช่ เปิดหน้าขาย') ?? document.querySelector('[role=combobox]')).toBeTruthy())
  if (!document.querySelector('[role=combobox]')) await click(button('ใช่ เปิดหน้าขาย')!)
  await shows(() => { expect(document.querySelector('[role=combobox]')).toBeTruthy(); expect(text()).not.toContain('ชุดเลขบิล') })
  await scan(code)
  return () => show(null)
}
async function halfPrice() {
  await click(button('แก้ราคาหรือส่วนลด Sommut C')!)
  await choose(find<HTMLInputElement>('[role=dialog] input'), '5')
  await click(button('ใช้ราคานี้')!)
}
const dialog = () => document.querySelector('[role=dialog]')?.textContent ?? ''
/** What is said on the way to the payment. */
async function atPay() {
  await click(button('ไปรับเงิน')!)
  await pass(750)
  return dialog()
}
/** What stops the bill there, and then goes back to it. */
async function stops() {
  const its = await atPay()
  await press('Escape')
  await shows(() => expect(dialog()).toBe(''))
  return [its.includes('กั้น: ส่วนลดเกินเพดาน') && 'discount', its.includes('กั้น: ยังไม่ได้ใส่ PIN') && 'pin', its.includes('ยังรับเงินไม่ได้') && 'no payment'].filter(Boolean)
}
const [discount, askedPin] = [['discount', 'no payment'], ['pin', 'no payment']]
const isListed = () => text().includes('ส่วนลดจะลงรายการให้เจ้าของดู')

test('POS-02/S168 with a set that says so, a discount over the ceiling is not paid before somebody gives a PIN', async () => {
  settings = { blocksOverCeiling: true, asksPinAgain: false }
  await open()
  expect(await stops()).toEqual([])
  await halfPrice()
  expect([await stops(), isListed()]).toEqual([discount, false])
  await atPay()
  await click(button('ใส่ PIN ของ เจ้าของสมมติ')!)
  for (const key of '246810') await press(key)
  await pass(750)
  await press('Escape')
  expect([await stops(), isListed()]).toEqual([[], false])
})
test.each<[string, object]>([
  ['says no', { blocksOverCeiling: false, asksPinAgain: false }], ['says nothing', { blocksOverCeiling: undefined, asksPinAgain: undefined }],
  ['cannot be read', { blocksOverCeiling: 'on', asksPinAgain: 1 }], ['wants only the PIN', { blocksOverCeiling: false, asksPinAgain: true }],
])('POS-02/S168 POS-02/S169 a set that %s stops no discount, and only one that wants the PIN asks for it', async (says, its) => {
  settings = its
  await open()
  await halfPrice()
  expect([await stops(), isListed()]).toEqual([says === 'wants only the PIN' ? askedPin : [], true])
})
test('POS-02/S169 with a set that says so, a pharmacist who sells is asked once half an hour went by since the PIN, and never by another set', async () => {
  for (const asksPinAgain of [true, false]) {
    vi.stubGlobal('indexedDB', new IDBFactory())
    settings = { blocksOverCeiling: true, asksPinAgain }
    const pinAt = now()
    const close = await open(pinAt)
    // To 29 minutes and 59 seconds after the PIN, less what the presses take.
    await pass(29 * minute + 57_000 - (now() - pinAt))
    expect([await stops(), now() - pinAt < 30 * minute], `${asksPinAgain}`).toEqual([[], true])
    await pass(30 * minute + 1 - (now() - pinAt))
    expect(await stops(), `${asksPinAgain}, later`).toEqual(asksPinAgain ? askedPin : [])
    await close()
  }
})
test('POS-02/S170 what the shop changes during a sale counts from the next time that the data comes, and the cart stays', async () => {
  await open()
  await halfPrice()
  for (const [its, stopped] of [[{ blocksOverCeiling: true }, discount], [{ asksPinAgain: true }, askedPin], [{ blocksOverCeiling: true, asksPinAgain: true }, ['discount', ...askedPin]], [{}, []]] as const) {
    const before = position
    settings = { blocksOverCeiling: false, asksPinAgain: false, ...its }
    await pass(every)
    await until(() => expect(position).toBeGreaterThan(before))
    await act(settled)
    expect([await stops(), find('[aria-label=ต้องชำระ]').lastChild!.textContent], JSON.stringify(its)).toEqual([stopped, '5.00'])
  }
})
test('POS-02/S171 a page that is opened again without the server still has what the shop wanted', async () => {
  settings = { blocksOverCeiling: true, asksPinAgain: true }
  await (await open())()
  isUp = false
  await open()
  await halfPrice()
  await shows(() => expect(text()).toContain('เน็ตหลุด'))
  expect(await stops()).toEqual(['discount', ...askedPin])
})
test.each([[true, true], [true, false], [false, true], [false, false]])('POS-02/S172 a drug that the shop does not open for discounts, infant formula, and a drug without a pharmacist on duty stay as they were (%s, %s)', async (blocksOverCeiling, asksPinAgain) => {
  const formula = { kind: 'food', isInfantFormula: true, legalClass: null, hasIngredient: false }
  const said = []
  for (const its of [{}, formula]) {
    vi.stubGlobal('indexedDB', new IDBFactory())
    ;[settings, kind] = [{ blocksOverCeiling, asksPinAgain, drugItemDiscount: false }, its]
    const close = await open(now())
    await click(button('แก้ราคาหรือส่วนลด Sommut C')!)
    said.push(dialog())
    await press('Escape')
    await close()
  }
  expect(said).toEqual([expect.stringContaining('ลดราคาไม่ได้ เพราะร้านปิดการลดราคายาไว้'), expect.stringContaining('นมผงทารกลดราคาไม่ได้')])
  vi.stubGlobal('indexedDB', new IDBFactory())
  kind = {}
  await open(now(), { duty: { ...duty, on: [] } })
  expect(await atPay()).toContain('กั้น: ไม่มีเภสัชกรลงเวร')
})
