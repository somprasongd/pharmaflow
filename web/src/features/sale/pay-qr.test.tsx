// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { act } from 'react'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import type { KeptBill } from '@/local/bill'
import type { billStore } from '@/local/bill-store'
import type { PayChannel } from '@/local/sale-data'
import { every } from '@/local/sale-pull'
import { openStore } from '@/local/store'
import { codeOf, people, price, setOf, staffName, thing } from '@/samples/sale'
import { choose, click, find, mount, pass, press, scan, settled, until } from '@/ui/testing'
import { doneTyping } from './pay-qr'
import { TillPage } from './till-page'

/** What the answer to the next sale waits for. When that fails, no answer comes. isRefused: nothing is sold. */
const slow = vi.hoisted((): { after?: (() => Promise<void>) | undefined; isRefused?: boolean } => ({}))
vi.mock('@/local/bill-store', async (original) => {
  const real = await original<{ billStore: typeof billStore }>()
  return { ...real, billStore: (opened: Parameters<typeof billStore>[0]) => {
    const its = real.billStore(opened)
    return { ...its, sell: async (sale: Parameters<typeof its.sell>[0]) => { if (slow.isRefused) return { is: 'refused', because: 'number_unknown' }; const sold = await its.sell(sale); await slow.after?.(); return sold } }
  } }
})

// The page to pay on in the page to sell on, with a server that is made up. Every name, price and number is too.
const till = { shopId: 1, deviceId: 1 }
const way = (promptpayId?: string | null, name = 'พร้อมเพย์หนึ่ง'): PayChannel => ({ name, method: 'promptpay', needsReference: false, promptpayId })
const [first, second] = ['0800000000', '0800001234']
const other = way(second, 'พร้อมเพย์สอง')
let sent: ReturnType<typeof setOf>
let isAway = false
/** What the server says from now on. */
function says(payChannels: PayChannel[], name = 'Demo Alpha (สมมติ)') {
  const its = setOf([thing(1, name, {}, [price(4_500)])], setOf().lots.slice(0, 1))
  sent = { ...its, serverTime: Date.now(), settings: { ...its.settings, cashRounding: 0, payChannels } }
}
const fetched = vi.fn(async (url: string) => {
  if (isAway) throw new TypeError('made up')
  return url === '/api/sale-set' ? new Response(JSON.stringify({ ...sent, productCount: 1, lotCount: 1 })) : url === '/api/bill-series' ? new Response(JSON.stringify({ ...till, series: 'A', isLast: true })) : new Response('{}', { status: url.endsWith('changes') ? 422 : 503 })
})
beforeEach(() => {
  localStorage.clear()
  slow.after = undefined
  slow.isRefused = false
  isAway = false
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('fetch', fetched)
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const dialog = () => document.querySelector('[role=dialog]')?.textContent ?? ''
const shows = (check: () => void | Promise<void>) => until(async () => { await act(async () => {}); await check() })
const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('[role=dialog] button')].find((each) => each.textContent.startsWith(name))
const amount = (name = 'พร้อมเพย์หนึ่ง') => find<HTMLInputElement>(`[data-paid][aria-label="${name}"] input`)
const alt = (n: number, after = 300) => press(`${n}`, { alt: true, code: `Digit${n}`, after })
const codes = () => [...document.querySelectorAll('svg[role=img]')]
/** Of each code that is shown: what a screen reader says, and what an app of a bank reads. */
const shown = () => codes().map((svg) => [svg.getAttribute('aria-label'), read(svg)])
const said = (baht: string, name = 'พร้อมเพย์หนึ่ง') => `QR พร้อมเพย์ ${name} ${baht} บาท`
const amountIn = (text: unknown) => /5802TH530376454\d\d(\d+\.\d\d)6304/.exec(`${text}`)?.[1]

/** Reads a code from its dots as they are drawn, without repairing any. Of version 5 with correction M, which all here are: two blocks of 43 letters. */
function read(svg: Element) {
  const drawn = [...svg.querySelector('path')!.getAttribute('d')!.matchAll(/M(\d+) (\d+)h1v1h-1z/g)].map(([, x, y]) => [Number(x) - 4, Number(y) - 4] as const)
  const size = Number(svg.getAttribute('viewBox')!.split(' ')[2]) - 8
  expect([size, drawn.every((at) => at.every((n) => n >= 0 && n < size)), svg.querySelector('rect')!.getAttribute('class'), svg.querySelector('path')!.getAttribute('class')]).toEqual([37, true, 'fill-qr-surface', 'fill-qr'])
  const dots = new Set(drawn.map(([x, y]) => y * size + x))
  const bit = (x: number, y: number) => (dots.has(y * size + x) ? 1 : 0)
  // Next to the first corner: two bits of the correction, then three of the mask, mixed with 10101.
  const format = [0, 1, 2, 3, 4].reduce((n, x) => n * 2 + bit(x, 8), 0) ^ 0b10101
  expect(format >> 3).toBe(0) // M
  const masks = [(x: number, y: number) => (x + y) % 2, (_: number, y: number) => y % 2, (x: number) => x % 3, (x: number, y: number) => (x + y) % 3, (x: number, y: number) => (Math.floor(y / 2) + Math.floor(x / 3)) % 2, (x: number, y: number) => ((x * y) % 2) + ((x * y) % 3), (x: number, y: number) => (((x * y) % 2) + ((x * y) % 3)) % 2, (x: number, y: number) => (((x + y) % 2) + ((x * y) % 3)) % 2]
  const isFixed = (x: number, y: number) => x === 6 || y === 6 || (x < 9 && y < 9) || (x >= size - 8 && y < 9) || (x < 9 && y >= size - 8) || (Math.abs(x - size + 7) < 3 && Math.abs(y - size + 7) < 3)
  const bits: number[] = []
  for (let right = size - 1, isUp = true; right > 0; right -= right === 8 ? 3 : 2, isUp = !isUp) {
    for (let i = 0; i < size; i++) for (const x of [right, right - 1]) { const y = isUp ? size - 1 - i : i; if (!isFixed(x, y)) bits.push(bit(x, y) ^ (masks[format & 7]!(x, y) ? 0 : 1)) }
  }
  const letters = Array.from({ length: 86 }, (_, i) => Number.parseInt(bits.slice(i * 8, i * 8 + 8).join(''), 2))
  const all = [0, 1].flatMap((block) => letters.filter((_, i) => i % 2 === block)).map((each) => each.toString(2).padStart(8, '0')).join('')
  expect(all.slice(0, 4)).toBe('0100') // in bytes
  return Array.from({ length: Number.parseInt(all.slice(4, 12), 2) }, (_, i) => String.fromCharCode(Number.parseInt(all.slice(12 + i * 8, 20 + i * 8), 2))).join('')
}

/** Scans one for 45.00 and presses F4. */
async function paying(channels: PayChannel[], mayManageShop = false) {
  says(channels)
  await mount(<TillPage {...till} deviceCode="A" person={people[1]!} staffName={staffName} mayManageShop={mayManageShop} />)
  const { db } = openStore()
  onTestFinished(() => db.close())
  await shows(async () => { expect(await db.table('numbers').count()).toBe(1); expect(document.body.textContent).toContain('ค้นหาหรือยิง Barcode'); expect(document.body.textContent).not.toContain('ชุดเลขบิล') })
  await scan(codeOf(1))
  await press('F4')
  expect(dialog()).toContain('รับเงินสด')
  /** The server says something else, and this device has it. */
  async function hear(next: PayChannel[], name?: string) {
    says(next, name)
    const { serverTime } = sent
    await pass(every)
    await shows(async () => expect((await db.table('sale').toArray()).some((row) => (row as { serverTime?: number }).serverTime === serverTime)).toBe(true))
    await act(settled)
  }
  return { db, hear, bills: async () => (await db.table<KeptBill>('bills').toArray()).map(({ content }) => content.payments) }
}
/** What is there after the press to take the money: codes, not to scan again, and to go back for a new one. */
const pressed = () => [codes(), dialog().includes('อย่าให้ลูกค้าสแกนซ้ำ'), dialog().includes('กลับไปที่บิลแล้วรับเงินใหม่')]
const mayBePaid = 'ลูกค้าอาจจ่ายบิลนี้แล้ว'
/** The first way takes the bill, which is kept, and the page never hears of it. */
async function loseAnswer() {
  await alt(1)
  slow.after = async () => { slow.after = undefined; throw new Error('made up') }
  await press('Enter')
  await shows(() => expect(dialog()).toContain('ไม่รู้ว่าบิลนี้ขายแล้วหรือยัง'))
}
/** Back to the bill, and to the page to pay on once more. */
async function again() {
  await press('Escape')
  await shows(() => expect(dialog()).toBe(''))
  await press('F4')
  expect(dialog()).toContain('รับเงินสด')
}
const isSold = () => shows(() => expect(dialog()).toContain('เริ่มบิลใหม่'))

test('PAY-02/S21 PAY-02/S28 PAY-02/S29 PAY-02/S30 without the server, choosing the way shows a code that reads as the text for all of the bill, and neither text nor number is kept or logged', async () => {
  const told = (['log', 'info', 'warn', 'error', 'debug'] as const).map((how) => vi.spyOn(console, how))
  const { db, bills } = await paying([way(first)])
  isAway = true
  fetched.mockClear()
  expect([codes(), dialog().includes('ดูว่าเงินเข้าจริง')]).toEqual([[], false])
  await alt(1)
  const text = '00020101021229370016A000000677010111011300668000000005802TH5303764540545.00630425EC'
  expect(shown()).toEqual([[said('45.00'), text]])
  expect(find('[aria-label="QR ของ พร้อมเพย์หนึ่ง"]').textContent).toBe('พร้อมเพย์หนึ่ง45.00พร้อมเพย์ลงท้าย 0000')
  expect(find('[data-slot=dialog-footer]').textContent).toContain('ดูว่าเงินเข้าจริงแล้วก่อนกดรับเงิน')
  expect([document.body.innerHTML.includes(first), document.body.innerHTML.includes(text), fetched.mock.calls]).toEqual([false, false, []])
  await press('Enter')
  await isSold()
  expect(await bills()).toMatchObject([[{ method: 'promptpay', channel: 'พร้อมเพย์หนึ่ง', amount: 4_500, confirmedBy: 2 }]])
  const kept = await Promise.all(db.tables.filter(({ name }) => name !== 'sale').map((each) => each.toArray()))
  expect(JSON.stringify([kept, { ...localStorage }, told.map(({ mock }) => mock.calls.map(String))])).not.toMatch(/0800000000|66800000000|A000000677/)
})
test('PAY-02/S22 the code is for the part of its way and follows what is typed, and with an amount that cannot be there is none', async () => {
  await paying([way(first)])
  await alt(1)
  for (const [typed, baht] of [['20', '20.00'], ['', null], ['20.5', '20.50'], ['0', null], ['7', '7.00'], ['450', null], ['45', '45.00'], ['x', null], ['0.05', '0.05']] as const) {
    await choose(amount(), typed)
    await pass(doneTyping)
    expect([typed, shown().map(([label, text]) => [label, amountIn(text)]), dialog().includes('ใส่ยอดของช่องทางนี้ให้ถูกก่อน'), dialog().includes('ยอดรวมเกินยอดบิล')]).toEqual([typed, baht ? [[said(baht), baht]] : [], !baht && typed !== '450', typed === '450'])
  }
})
test('PAY-02/S22 PAY-02/S33 while an amount is typed there is no code of a part of it, and it comes when nobody types any more or leaves the field', async () => {
  await paying([way(first), other])
  await alt(1)
  expect(shown().map(([label]) => label)).toEqual([said('45.00')])
  const place = codes()[0]!.parentElement!
  for (const typed of ['4', '40', '40.5']) {
    await choose(amount(), typed)
    expect([codes(), place.isConnected, place.textContent]).toEqual([[], true, 'QR ขึ้นเมื่อพิมพ์ยอดเสร็จ'])
    await pass(doneTyping - 1)
    expect(codes()).toEqual([])
  }
  await pass(1)
  expect(shown().map(([label, text]) => [label, amountIn(text)])).toEqual([[said('40.50'), '40.50']])
  await choose(amount(), '20')
  expect(codes()).toEqual([])
  await act(async () => find('[data-cash]').focus())
  expect(shown().map(([label, text]) => [label, amountIn(text)])).toEqual([[said('20.00'), '20.00']])
  // The rest comes by itself with the second way, and so does its code. Of the first one nobody sees a part either.
  await act(async () => amount().focus())
  await choose(amount(), '5')
  await alt(2)
  expect(shown().map(([label]) => label)).toEqual([said('40.00', other.name)])
})
test('PAY-02/S23 of two ways only one code is shown: of the one that was chosen last, or that somebody asks for, and a way that is no PromptPay changes nothing', async () => {
  await paying([way(first), other, { name: 'บัตรสมมติ', method: 'card', needsReference: false }])
  await alt(1)
  await choose(amount(), '20')
  await alt(2)
  expect(shown().map(([label, text]) => [label, amountIn(text)])).toEqual([[said('25.00', other.name), '25.00']])
  await click(button('แสดง QR ช่องทางนี้')!)
  expect([shown().map(([label]) => label), document.activeElement === amount()]).toEqual([[said('20.00')], true])
  await choose(amount(other.name), '5')
  await alt(3)
  expect(shown().map(([label]) => label)).toEqual([said('20.00')])
})
test.each([['no number', null, true], ['no number', null, false], ['what was kept before there was one', undefined, true], ['no such number', '12345', true]])('PAY-02/S24 with %s (%s) the way works as before without a code, and who may set it hears where: %s', async (_what, promptpayId, mayManageShop) => {
  const { bills } = await paying([way(promptpayId)], mayManageShop)
  await alt(1)
  expect([codes(), dialog().includes('ตั้งได้ที่ “ร้าน เครื่อง และระบบ” หมวดการขาย'), dialog().includes('QR')]).toEqual([[], mayManageShop, mayManageShop])
  await press('Enter')
  await isSold()
  expect(await bills()).toMatchObject([[{ method: 'promptpay', amount: 4_500 }]])
})
test('PAY-02/S25 PAY-02/S27 the number changes while the code is shown: the old code goes, and the new one comes when whoever sells asks for it. Other news changes nothing', async () => {
  const { hear } = await paying([way(first)])
  await alt(1)
  const [before] = codes()
  await hear([way(first), other], 'Demo Beta (สมมติ)')
  expect([codes()[0] === before, dialog().includes('เพิ่งเปลี่ยน')]).toEqual([true, false])
  await hear([way(second)])
  expect([codes(), dialog().includes('เลขพร้อมเพย์เพิ่งเปลี่ยน'), dialog().includes('ดูว่าเงินเข้าบัญชีใด')]).toEqual([[], true, true])
  await click(button('แสดง QR ของเลขใหม่')!)
  expect([shown().map(([, text]) => `${text}`.includes('0066800001234')), dialog().includes('ลงท้าย 1234'), dialog().includes('เพิ่งเปลี่ยน'), document.activeElement === amount()]).toEqual([[true], true, false, true])
  await hear([way(null)])
  expect([codes(), dialog().includes('ร้านแก้ช่องทางนี้ จึงไม่มี QR แล้ว'), button('แสดง QR ของเลขใหม่')]).toEqual([[], true, undefined])
})
test('PAY-02/S25 the number changes before the way is chosen: nobody saw the old code, so the new one is there at once', async () => {
  const { hear } = await paying([way(first)])
  await hear([way(second)])
  await alt(1)
  expect([shown().map(([, text]) => `${text}`.includes('0066800001234')), dialog().includes('เพิ่งเปลี่ยน')]).toEqual([[true], false])
})
test.each([['ended', [other], false], ['ended, and it was the last one', [], false], ['is of another method', [{ ...way(null), method: 'transfer' }], false], ['got another name', [way(first, 'ชื่อใหม่สมมติ')], false], ['ended before it was chosen', [other], true]])('PAY-02/S26 the way %s: no code, whoever sells hears it, and money that came can still be taken', async (_what, next, isBefore) => {
  const { hear, bills } = await paying([way(first)])
  if (!isBefore) await alt(1)
  await hear(next)
  if (isBefore) await alt(1)
  expect([codes(), dialog().includes('ร้านแก้ช่องทางนี้ จึงไม่มี QR แล้ว')]).toEqual([[], true])
  await press('Enter')
  await isSold()
  expect(await bills()).toMatchObject([[{ channel: 'พร้อมเพย์หนึ่ง', amount: 4_500 }]])
})
test('PAY-02/S28 after the press to take the money nobody can scan again, while it is being kept and when no answer came', async () => {
  await paying([way(first)])
  await alt(1)
  let fail: ((why: Error) => void) | undefined
  slow.after = () => new Promise((_, no) => { fail = no })
  await press('Enter')
  // Not to go back to the bill either: that cannot be done now, and later nobody knows whether it was sold.
  const hidden = [[], true, false]
  expect(pressed()).toEqual(hidden)
  await act(settled)
  await act(async () => fail!(new Error('made up')))
  await shows(() => expect(dialog()).toContain('ไม่รู้ว่าบิลนี้ขายแล้วหรือยัง'))
  expect(pressed()).toEqual(hidden)
})
test('PAY-02/S28 PAY-02/S34 when it is known that nothing was sold, whoever sells hears how to get a code again, and it is there at once', async () => {
  await paying([way(first)])
  await alt(1)
  slow.isRefused = true
  await press('Enter')
  await shows(() => expect(dialog()).toContain('ยังไม่ได้ขาย'))
  expect([codes(), dialog().includes('ถ้ายังไม่ได้จ่าย กลับไปที่บิลแล้วรับเงินใหม่')]).toEqual([[], true])
  await again()
  await alt(1)
  expect([shown().map(([label]) => label), dialog().includes(mayBePaid)]).toEqual([[said('45.00')], false])
})
test('PAY-02/S34 a bill that may have been sold is opened again: it says that the buyer may have paid, and no code comes until whoever sells says that they did not', async () => {
  const { bills } = await paying([way(first), other])
  expect(dialog()).not.toContain(mayBePaid)
  await loseAnswer()
  await again()
  expect(dialog()).toContain(mayBePaid)
  await alt(1)
  expect([codes(), find('[aria-label="QR ของ พร้อมเพย์หนึ่ง"]').textContent]).toEqual([[], 'ดูเงินเข้าก่อน ถ้าจ่ายแล้วไม่ต้องสแกนอีกยังไม่ได้จ่าย แสดง QRพร้อมเพย์หนึ่ง–พร้อมเพย์ลงท้าย 0000'])
  await click(button('ยังไม่ได้จ่าย แสดง QR')!)
  expect([shown().map(([label]) => label), document.activeElement === amount(), dialog().includes(mayBePaid)]).toEqual([[said('45.00')], true, true])
  await choose(amount(), '20')
  await alt(2)
  expect(shown().map(([label]) => label)).toEqual([said('25.00', other.name)])
  // Asked again each time, and not needed to take what came: it is the same bill.
  await again()
  await alt(1)
  expect(codes()).toEqual([])
  await press('Enter')
  await isSold()
  expect([dialog().includes('บิลนี้ขายไปแล้วก่อนหน้านี้'), (await bills()).length]).toEqual([true, 1])
  await press('Enter')
  await scan(codeOf(1))
  await press('F4')
  await alt(1)
  expect([shown().map(([label]) => label), dialog().includes(mayBePaid)]).toEqual([[said('45.00')], false])
})
test('PAY-02/S34 cash for a bill that may have been sold has the same warning and needs no press more', async () => {
  const { bills } = await paying([way(first)])
  await loseAnswer()
  await again()
  expect(dialog()).toContain(mayBePaid)
  await press('Enter')
  await isSold()
  expect(await bills()).toHaveLength(1)
})
test('PAY-02/S35 a way that is chosen too soon after another: no code of any way while the page says that none was chosen', async () => {
  await paying([way(first), other])
  await alt(1)
  await choose(amount(), '20')
  await alt(2)
  await alt(1, 150)
  expect([dialog().includes('กดเร็วไป ยังไม่ได้เลือก พร้อมเพย์หนึ่ง'), codes()]).toEqual([true, []])
  await click(button('แสดง QR ช่องทางนี้')!)
  expect([dialog().includes('เลือกช่องทางอีกครั้ง จึงมี QR'), codes()]).toEqual([true, []])
  await alt(2)
  expect([dialog().includes('กดเร็วไป'), shown().map(([label]) => label)]).toEqual([false, [said('25.00', other.name)]])
})
test('PAY-02/S25 the number of a way changes while the code of another one is shown: whoever sells hears it there, and what is shown stays', async () => {
  const { hear } = await paying([way(first), other])
  await alt(1)
  await choose(amount(), '20')
  await alt(2)
  await hear([way('0800005678'), other])
  const its = find('[data-paid][aria-label="พร้อมเพย์หนึ่ง"]')
  expect([its.textContent.includes('เลขพร้อมเพย์เพิ่งเปลี่ยน'), shown().map(([label]) => label)]).toEqual([true, [said('25.00', other.name)]])
})
