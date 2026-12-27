// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, useState } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ExpiringLot, ExpiringLotPage } from '@/api/api.gen.schemas'
import { click, mount } from '@/ui/testing'
import { LotsPage } from './lots-page'

// Every product and number here is made up.
const lot: ExpiringLot = { id: 1, tradeName: 'Made-up A', strengthText: '1 สมมติ', baseUnit: 'เม็ด', storagePlace: 'A-2', lotNo: 'MADE-UP-1', expiresOn: '2027-01-03', isExpired: false, daysLeft: 3, sellable: 1200, quarantined: 2, toDestroy: 1 }
const unknown: ExpiringLot = { ...lot, id: 9, tradeName: 'Made-up Z', strengthText: null, storagePlace: null, lotNo: null, expiresOn: null, daysLeft: null, quarantined: 0, toDestroy: 0 }
const counts = { expired: 1, within30: 2, within60: 2, within90: 3, unknown: 4 }
const asOf = '2026-12-31T17:30:00Z' // 1 January in Thailand
let answers: Record<string, ExpiringLotPage | undefined>
let me: number
let held: (() => void)[] | undefined
let asked: string[]
// As a browser: the page is told before whatever is printed.
const print = vi.fn(() => { dispatchEvent(new Event('beforeprint')) })

beforeEach(() => {
  asked = []
  me = 200
  held = undefined
  answers = {
    'group=within30': { asOf, version: 'a', counts, lots: [{ ...lot, daysLeft: 0 }], next: 'made-up.1' },
    'group=within30&page=made-up.1': { asOf, version: 'a', counts, lots: [{ ...lot, id: 2, tradeName: 'Made-up B', lotNo: 'MADE-UP-2' }] },
    'group=expired': { asOf, version: 'b', counts, lots: [{ ...lot, isExpired: true, daysLeft: -4 }] },
    'group=unknown': { asOf, version: 'c', counts: { ...counts, unknown: 1 }, lots: [unknown] },
  }
  vi.stubGlobal('print', print.mockClear())
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    init?.signal?.throwIfAborted()
    if (path === '/api/me' && held) await new Promise<void>((done) => held?.push(done))
    if (path === '/api/me') return new Response(JSON.stringify({ shop: 'สาขาสมมติ' }), { status: me })
    asked.push(path.replace('/api/expiring-lots?', ''))
    const answer = answers[path.replace('/api/expiring-lots?', '')]
    if (!answer) throw new TypeError('Failed to fetch')
    return new Response(JSON.stringify(answer), { status: 200 })
  })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 20)) })
/** What is on the screen and what would be on paper: the one is never the other. */
const screen = () => document.querySelector('[data-screen]')?.textContent ?? ''
const paper = () => document.querySelector('.paper')?.textContent ?? ''
const cards = () => [...document.querySelectorAll('[role=radio]')].map((each) => each.textContent)
const wait = async (hours: number) => { await act(async () => { vi.setSystemTime(Date.now() + hours * 3_600_000); vi.advanceTimersByTime(60_000) }); await settle() }
const press = async (name: string) => { await click([...document.querySelectorAll('button')].find((each) => each.textContent === name)!); await settle() }
let address: string
function Address() {
  const [search, setSearch] = useState(address)
  return <div data-screen><LotsPage title="Lot" search={search} onSearch={(next) => { address = next; setSearch(next) }} /></div>
}
async function open(search = '') {
  address = search
  await mount(<QueryClientProvider client={new QueryClient()}><Address /></QueryClientProvider>)
  await settle()
}

test('STK-04/S8 the page begins with 30 days, and always says how many lots have no known day', async () => {
  await open()
  expect(asked).toEqual(['group=within30'])
  const all = ['หมดอายุแล้ว1 Lot', 'ภายใน 30 วัน2 Lot', 'ภายใน 60 วัน2 Lot', 'ภายใน 90 วัน3 Lot', 'ไม่ทราบวันหมดอายุ4 Lot']
  expect(cards()).toEqual(all)
  const soon = document.querySelector('tbody .inline-flex.border')?.className
  for (const said of ['3 ม.ค. 2570', 'ใช้ได้ถึงวันนี้', 'ความแรง 1 สมมติ', 'ขายได้ 1,200 เม็ด', 'กัก 2 เม็ด', 'รอทำลาย 1 เม็ด', 'A-2', 'แสดง 1 Lot ยังมีอีก · ข้อมูลเมื่อ 1 ม.ค. 2570 00:30']) expect(screen()).toContain(said)
  await click(document.querySelector<HTMLElement>('[role=radio]')!)
  await settle()
  expect(address).toBe('?group=expired')
  expect(cards()).toEqual(all)
  expect(screen()).toContain('หมดอายุแล้ว 4 วัน')
  expect(screen()).not.toContain('ขายได้')
  expect(document.querySelector('tbody .inline-flex.border')?.className).not.toBe(soon)
})

test('STK-04/S5 what is not known says so', async () => {
  await open('?group=unknown')
  expect([...document.querySelectorAll('tbody tr > *')].map((each) => each.textContent)).toEqual(['Made-up Zความแรง ไม่ทราบ', 'Lotไม่ทราบ', 'หมดอายุไม่ทราบ', 'จำนวนขายได้ 1,200 เม็ด', 'ที่เก็บไม่ทราบ'])
  expect(screen()).toContain('อาจหมดอายุแล้ว')
})

test('STK-04/S8 a group without lots still tells of those without a known day', async () => {
  answers['group=within60'] = { asOf, version: 'd', counts: { ...counts, within60: 0 }, lots: [] }
  await open('?group=within60')
  expect(screen()).toContain('ไม่มี Lot ในกลุ่ม “ภายใน 60 วัน”แต่มี 4 Lot ที่ไม่ทราบวันหมดอายุ')
})

test('STK-04/S9 without an answer the page never says that there is nothing', async () => {
  const first = answers['group=within30']
  answers['group=within30'] = undefined
  await open()
  expect(screen()).toContain('ติดต่อเซิร์ฟเวอร์ไม่ได้')
  expect(screen()).toContain('ยังไม่รู้ว่ามี Lot ใกล้หมดอายุหรือไม่')
  expect(screen()).not.toContain('ไม่มี Lot')
  expect(cards()[4]).toBe('ไม่ทราบวันหมดอายุไม่ทราบจำนวน')
  answers['group=within30'] = first
  answers['group=within30&page=made-up.1'] = undefined
  await press('ลองใหม่')
  await press('ดูเพิ่ม')
  expect(document.querySelectorAll('tbody tr')).toHaveLength(1)
  expect(screen()).toContain('ที่เห็นอาจไม่ครบ')
})

test('STK-04/S10 STK-04/S13 the paper has every lot of the group, with room for what somebody counts', async () => {
  await open()
  expect(paper()).toContain('ยังไม่ใช่ใบเดินเก็บ') // STK-04/S11: printed from the menu of the browser
  await press('พิมพ์ไปเดินเก็บ')
  expect(asked).toEqual(['group=within30', 'group=within30', 'group=within30&page=made-up.1'])
  expect(print).toHaveBeenCalledOnce()
  for (const said of ['ใบเดินเก็บ · ภายใน 30 วัน', 'สาขา: สาขาสมมติ', 'ทั้งหมด 2 Lot', '1 ม.ค. 2570 00:30', 'มีอีก 4 Lot ที่ไม่ทราบวันหมดอายุ', 'มีอีก 1 Lot ที่หมดอายุแล้ว']) expect(paper()).toContain(said)
  const rows = [...document.querySelectorAll('.paper tbody tr')].map((row) => [...row.children].map((each) => each.textContent))
  expect(rows.map((row) => [row[0], row[2], row.at(-1)])).toEqual([['1', 'MADE-UP-1', ''], ['2', 'MADE-UP-2', '']])
  await act(async () => { dispatchEvent(new Event('beforeprint')) })
  expect(paper()).toContain('ยังไม่ใช่ใบเดินเก็บ') // STK-04/S11: the menu of the browser, after that
  await press('พิมพ์ไปเดินเก็บ')
  expect(paper()).toContain('ทั้งหมด 2 Lot')
})

test('STK-04/S12 the list is not said to be whole when its lots changed between two pages', async () => {
  await open()
  const second = answers['group=within30&page=made-up.1']!
  answers['group=within30&page=made-up.1'] = { ...second, version: 'one went, one came' }
  await press('ดูเพิ่ม')
  expect(screen()).toContain('แสดง 2 Lot อาจไม่ครบ')
  expect(screen()).not.toContain('ครบแล้ว')
  answers['group=within30&page=made-up.1'] = second
  await press('โหลดใหม่')
  expect(screen()).toContain('แสดง 2 Lot ครบแล้ว')
})

test('STK-04/S14 what was so yesterday is not shown as today', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  await open()
  await wait(23.4) // 23:55 in Thailand
  expect(asked).toHaveLength(1)
  answers = {}
  await wait(0.2)
  expect(asked).toHaveLength(2)
  expect(screen()).not.toContain('Made-up A')
  expect(screen()).toContain('ยังไม่รู้ว่ามี Lot ใกล้หมดอายุหรือไม่')
})

test('STK-04/S15 nothing more is asked for a sheet when its page is gone', async () => {
  await open()
  held = []
  await press('พิมพ์ไปเดินเก็บ')
  await click(document.querySelector<HTMLElement>('[role=radio]')!) // as a lock does, this takes the sheet away
  held[0]?.()
  await settle()
  expect(asked).toEqual(['group=within30', 'group=expired'])
  expect(print).not.toHaveBeenCalled()
})

test.each([
  ['a page does not come', () => { answers['group=within30&page=made-up.1'] = undefined }, 'ติดต่อเซิร์ฟเวอร์ไม่ได้'],
  ['the name of the shop does not come', () => { me = 500 }, 'ติดต่อเซิร์ฟเวอร์ไม่ได้'],
  ['there are more lots than came', () => { answers['group=within30&page=made-up.1'] = { asOf, version: 'a', counts: { ...counts, within30: 3 }, lots: [{ ...lot, id: 2 }] } }, 'ของในสต็อกเปลี่ยนระหว่างโหลด'],
  ['one goes and one comes', () => { answers['group=within30&page=made-up.1'] = { asOf, version: 'another', counts, lots: [{ ...lot, id: 2 }] } }, 'ของในสต็อกเปลี่ยนระหว่างโหลด'],
  ['midnight comes between two pages', () => { answers['group=within30&page=made-up.1'] = { asOf: '2027-01-01T17:00:00Z', version: 'a', counts, lots: [{ ...lot, id: 2 }] } }, 'ของในสต็อกเปลี่ยนระหว่างโหลด'],
])('STK-04/S11 nothing is printed when %s', async (_, happens, why) => {
  await open()
  happens()
  await press('พิมพ์ไปเดินเก็บ')
  expect(print).not.toHaveBeenCalled()
  expect(screen()).toContain(why)
  expect(screen()).toContain('ยังไม่ได้พิมพ์')
  expect(paper()).toContain('ยังไม่ใช่ใบเดินเก็บ')
})
