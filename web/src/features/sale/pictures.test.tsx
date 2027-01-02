// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { Blob as RealBlob } from 'node:buffer'
import { act } from 'react'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { noBuckets, sampleBuckets } from '@/local/bucket-sample'
import { openBills } from '@/local/open-bill'
import { pictureStore } from '@/local/picture-store'
import type { ProductInShop } from '@/local/sale-data'
import { every } from '@/local/sale-pull'
import { openStore } from '@/local/store'
import { codeOf, lot, people, setOf, staffName, thing } from '@/samples/sale'
import { tellOver } from '@/ui/dialog'
import { Round } from '@/ui/round'
import { choose, click, find, mount, pass, scan, settled, until } from '@/ui/testing'
import { TillPage } from './till-page'

// Every product and picture is made up. The picture 90 is of product 1, 70 of 2, and 3 has none: a number of one is never that of the other. 4 is as 1 but stronger.
const till = { shopId: 1, deviceId: 1 }
const products = [thing(1, 'Demo Alpha (สมมติ)', { pictureId: 90 }), thing(2, 'Demo Beta (สมมติ)', { pictureId: 70 }), thing(3, 'Demo Gamma (สมมติ)'), thing(4, 'Demo Alpha (สมมติ)', { pictureId: 60, strengthText: '250 mg' })]
const [name, ofFour] = [(id: number) => `${products[id - 1]!.tradeName} 500 mg`, 'Demo Alpha (สมมติ) 250 mg']
let position = 1
const set = (more: object = {}, its: ProductInShop[] = products) => ({ ...setOf(its, its.map(({ id }) => lot(id, id))), serverTime: Date.now(), position: ++position, productCount: its.length, lotCount: its.length, ...more })
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const picture = (id: number, epoch: string | null = 'demo') => new Response(new Blob([`picture ${id}`], { type: 'image/png' }), { headers: epoch === null ? {} : { 'PharmaFlow-Epoch': epoch } })
const server = { set: vi.fn<() => Promise<Response>>(), picture: vi.fn<(id: number) => Promise<Response>>() }
const down = async () => { throw new TypeError('net') }

beforeEach(() => {
  localStorage.clear()
  sampleBuckets()
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('fetch', (async (url: string) => {
    if (url.startsWith('/api/files/product_picture/')) return server.picture(Number(url.split('/').at(-1)))
    return url === '/api/sale-set' ? server.set() : url === '/api/bill-series' ? answer({ ...till, series: 'A', isLast: true }) : answer({}, url.endsWith('changes') ? 422 : 503)
  }) as typeof fetch)
  server.set.mockReset().mockImplementation(async () => answer(set()))
  server.picture.mockReset().mockImplementation(async (id) => picture(id))
  vi.stubGlobal('IntersectionObserver', class {
    seen: (entries: { isIntersecting: boolean }[]) => void
    constructor(seen: (entries: { isIntersecting: boolean }[]) => void) { this.seen = seen }
    observe() { this.seen([{ isIntersecting: true }]) }
    disconnect() { /* nothing to end */ }
  })
  // What is drawn is written on the canvas, so that a test sees which picture is where.
  vi.stubGlobal('createImageBitmap', async (blob: Blob) => {
    const of = await blob.text()
    if (!of.startsWith('picture')) throw new Error('not a picture')
    return { width: 40, height: 30, of, close: () => {} }
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) { return { fillRect: () => {}, drawImage: ({ of }: { of: string }) => { this.dataset.of = of } } as unknown as GPUCanvasContext })
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); noBuckets() })

const text = () => document.body.textContent
/** What was loaded is told a moment later, by the clock. */
const shows = (check: () => void) => until(async () => { await pass(1); check() })
const button = (label: string) => [...document.querySelectorAll('button')].find((each) => (each.getAttribute('aria-label') ?? each.textContent).startsWith(label))
const search = () => find<HTMLInputElement>('[role=combobox]')
const dialog = () => document.querySelector('[role=dialog]')
/** The name in each row, and what is in the room before it: a picture, nothing, or no room at all. */
const seen = (rows: string) => [...document.querySelectorAll(rows)].map((row) => {
  const room = row.querySelector('.size-9')
  return [row.querySelector('.font-semibold')!.textContent, room ? (room.querySelector('canvas')?.dataset.of ?? 'empty') : 'no room']
})
const rooms = () => [...document.querySelectorAll('[data-line] .size-9')].map((each) => each.className)
const [cart, hits] = [() => seen('[data-line]'), () => seen('[role=option]')]
async function open() {
  const bills = openBills()
  const show = await mount(<Round key="1"><TillPage {...till} deviceCode="A" bills={bills} person={people[1]!} staffName={staffName} /></Round>)
  await shows(() => expect(button('ใช่ เปิดหน้าขาย') ?? document.querySelector('[role=combobox]')).toBeTruthy())
  // Without the server somebody says which day it is.
  if (!document.querySelector('[role=combobox]')) await click(button('ใช่ เปิดหน้าขาย')!)
  await shows(() => { expect(search()).toBeTruthy(); expect(text()).not.toContain('ชุดเลขบิล') })
  return () => show(null)
}
async function selling(...ids: number[]) { const close = await open(); for (const id of ids) await scan(codeOf(id)); return close }
/** As the program does before, for a set that came since (picture-pull.ts). The store of the test cannot copy a Blob of happy-dom. */
async function keep(...ids: number[]) {
  const main = openStore()
  const store = pictureStore(main)
  onTestFinished(() => { store.close(); main.db.close() })
  const wanted = await store.wanted()
  if ('is' in wanted) throw new Error('no set')
  const kept = await store.tidy(wanted.its)
  if (!kept || 'is' in kept) throw new Error('nothing can be kept')
  for (const id of ids) expect(await store.keep({ id, size: 9, data: new RealBlob([`picture ${id} of this device`]) as Blob, at: 1 }, kept.mark)).toBe(true)
}

test('POS-01/S45 a row of the search has the picture of its own product, and one without a picture has empty room', async () => {
  await open()
  await choose(search(), 'demo')
  await pass(200)
  const all = [[name(1), 'picture 90'], [ofFour, 'picture 60'], [name(2), 'picture 70'], [name(3), 'empty']]
  await shows(() => expect(hits().toSorted()).toEqual(all.toSorted()))
  await choose(search(), 'beta')
  await pass(200)
  await shows(() => expect(hits()).toEqual([[name(2), 'picture 70']]))
  await choose(search(), 'gamma')
  await pass(200)
  await shows(() => expect(hits()).toEqual([[name(3), 'empty']]))
  expect(find('[role=option]').querySelector('button')).toBeNull()
})
test('POS-01/S46 a shop that shows no pictures, or has none, keeps no room for them', async () => {
  const [off, none] = [set({ settings: { ...set().settings, showPictures: false } }), set({}, products.map((each) => ({ ...each, pictureId: undefined })))]
  for (const its of [off, none]) {
    vi.stubGlobal('indexedDB', new IDBFactory())
    server.set.mockImplementation(async () => answer(its))
    const close = await selling(1)
    await choose(search(), 'beta')
    await pass(200)
    expect([cart(), hits()]).toEqual([[[name(1), 'no room']], [[name(2), 'no room']]])
    await close()
  }
  expect(server.picture).not.toHaveBeenCalled()
})
test('POS-01/S47 without the server it shows what this device kept, and what it has not holds up nothing', async () => {
  const close = await selling(1)
  await keep(70)
  // A set that is newer than the picture says that the number still means the same.
  server.set.mockImplementation(async () => answer(set({ serverTime: Date.now() + 60_000 })))
  await pass(every)
  await act(settled)
  await close()
  server.set.mockImplementation(down)
  server.picture.mockImplementation(down)
  const before = server.picture.mock.calls.length
  await selling(1, 4, 3, 2)
  await shows(() => expect(cart().slice(-1)).toEqual([[name(2), 'picture 70 of this device']]))
  expect(cart().slice(0, -1)).toEqual([[name(1), 'empty'], [ofFour, 'empty'], [name(3), 'empty']])
  expect(server.picture.mock.calls.slice(before).flat()).not.toContain(70)
})
test('POS-01/S47 with a browser that keeps none it asks the server, and what comes late or is broken moves no row', async () => {
  noBuckets()
  const late: ((its: Response) => void)[] = []
  server.picture.mockImplementation((id) => (id === 90 ? new Promise((done) => late.push(done)) : Promise.resolve(id === 70 ? new Response(new Blob(['broken']), { headers: { 'PharmaFlow-Epoch': 'demo' } }) : picture(id))))
  await selling(1, 2)
  await shows(() => expect(server.picture.mock.calls.flat().toSorted()).toEqual([70, 90]))
  await act(settled)
  const before = rooms()
  expect([cart(), button('ดูรูป'), text().includes('รูป')]).toEqual([[[name(1), 'empty'], [name(2), 'empty']], undefined, false])
  late[0]!(picture(90))
  await shows(() => expect([cart()[0], !!button(`ดูรูป ${name(1)}`)]).toEqual([[name(1), 'picture 90'], true]))
  expect(rooms()).toEqual(before)
})
test('POS-01/S48 a picture of another database than the set is not shown, nor one that does not say, until a set of that one comes', async () => {
  noBuckets()
  server.picture.mockImplementation(async (id) => picture(id, id === 90 ? 'restored' : null))
  await selling(1, 2)
  await shows(() => expect(server.picture.mock.calls.flat().toSorted()).toEqual([70, 90]))
  await act(settled)
  expect(cart()).toEqual([[name(1), 'empty'], [name(2), 'empty']])
  server.picture.mockImplementation(async (id) => picture(id, 'restored'))
  server.set.mockImplementation(async () => answer(set({ epoch: 'restored' }, products.map((each) => (each.id === 1 ? { ...each, pictureId: 71 } : each)))))
  await pass(every)
  await shows(() => expect(cart()).toEqual([[name(1), 'picture 71'], [name(2), 'picture 70']]))
})

const asButtons = () => products.map((each) => ({ ...each, isQuick: each.id !== 2 }))
const quick = () => seen('[data-slot=quick-buttons] button').map(([its, of]) => [its?.split(' ')[1], of])
test('POS-01/S49 POS-01/S50 a quick button has the picture of its own product, or empty room, and no room when the shop shows none', async () => {
  server.set.mockImplementation(async () => answer(set({}, asButtons())))
  await selling(2, 1)
  await shows(() => expect(quick()).toEqual([['Alpha', 'picture 90'], ['Gamma', 'empty'], ['Alpha', 'picture 60']]))
  server.set.mockImplementation(async () => answer(set({ settings: { ...set().settings, showPictures: false } }, asButtons().map((each) => ({ ...each, pictureId: undefined })))))
  await pass(every)
  await shows(() => expect(quick()).toEqual([['Alpha', 'no room'], ['Gamma', 'no room'], ['Alpha', 'no room']]))
  await click(find('[data-slot=quick-buttons] button'))
  expect(find<HTMLInputElement>(`[aria-label="จำนวน ${name(1)}"]`).value).toBe('2')
})
test('POS-01/S53 a picture of this device that does not open is asked for at the server, once', async () => {
  const close = await selling(1)
  await keep(90)
  const opens = createImageBitmap
  vi.stubGlobal('createImageBitmap', async (blob: Blob) => {
    if ((await blob.text()).endsWith('of this device')) throw new Error('broken')
    return opens(blob)
  })
  server.set.mockImplementation(async () => answer(set({ serverTime: Date.now() + 60_000 })))
  await pass(every)
  await act(settled)
  await close()
  server.picture.mockClear()
  await selling(1)
  await shows(() => expect(cart()).toEqual([[name(1), 'picture 90']]))
  expect(server.picture.mock.calls).toEqual([[90]])
})

test('POS-02/S153 a picture stays with its product when a line goes, comes in another order, and after the bill was put aside', async () => {
  await selling(1, 2, 3)
  const all = [[name(1), 'picture 90'], [name(2), 'picture 70'], [name(3), 'empty']]
  await shows(() => expect(cart()).toEqual(all))
  expect([button(`ดูรูป ${name(3)}`), !!button(`ดูรูป ${name(2)}`)]).toEqual([undefined, true])
  await click(button(`เอา ${name(1)} ออก`)!)
  expect(cart()).toEqual(all.slice(1))
  await scan(codeOf(1))
  const other = [all[1], all[2], all[0]]
  await shows(() => expect(cart()).toEqual(other))
  await click(button('พักบิล')!)
  await shows(() => expect(cart()).toEqual([]))
  await scan(codeOf(4))
  await shows(() => expect(cart()).toEqual([[ofFour, 'picture 60']]))
  await click(button('พักบิล')!)
  await shows(() => expect(cart()).toEqual([]))
  await click(button('ที่พัก')!)
  await shows(() => expect(dialog()?.textContent).toContain(name(2)))
  const row = [...dialog()!.querySelectorAll('li')].find((each) => each.textContent.includes(name(2)))!
  await click([...row.querySelectorAll('button')].find((each) => !each.textContent.includes('ทิ้ง'))!)
  await shows(() => expect(cart()).toEqual(other))
})
test('POS-02/S154 a picture is shown large with the name, the strength and the unit, and the next key is for the search again', async () => {
  await selling(1)
  await scan(codeOf(4, 2))
  await shows(() => expect(button(`ดูรูป ${ofFour}`)).toBeTruthy())
  await click(button(`ดูรูป ${ofFour}`)!)
  await shows(() => expect(dialog()?.querySelector('canvas')?.dataset.of).toBe('picture 60'))
  expect([dialog()!.textContent.includes(ofFour), dialog()!.textContent.includes('หน่วยในบิล กล่อง'), dialog()!.querySelector('canvas')!.getAttribute('aria-label')]).toEqual([true, true, `รูปของ ${ofFour}`])
  await click(button('ปิดรูป')!)
  await pass(50)
  expect([dialog(), document.activeElement]).toEqual([null, search()])
  // Another picture of the product, or none, comes with the next set.
  await click(button(`ดูรูป ${ofFour}`)!)
  server.set.mockImplementation(async () => answer(set({}, products.map((each) => (each.id === 4 ? { ...each, pictureId: undefined } : each)))))
  await pass(every)
  await shows(() => expect([dialog(), cart()]).toEqual([null, [[name(1), 'picture 90'], [ofFour, 'empty']]]))
})
test('POS-02/S155 a scan over a picture goes into the bill, closes it, and presses nothing', async () => {
  await selling(1)
  await shows(() => expect(button('ดูรูป')).toBeTruthy())
  const look = async () => { await click(button(`ดูรูป ${name(1)}`)!); expect(dialog()?.querySelector('canvas')).toBeTruthy() }
  await look()
  await scan(codeOf(2))
  expect([dialog(), cart().map(([its]) => its), document.activeElement]).toEqual([null, [name(1), name(2)], search()])
  // With the focus on the button to close, and what was typed before.
  await look()
  button('ปิดรูป')!.focus()
  await scan(codeOf(2))
  expect([dialog(), find<HTMLInputElement>(`[aria-label="จำนวน ${name(2)}"]`).value]).toEqual([null, '2'])
  await look()
  await scan(codeOf(77))
  expect([dialog(), cart().length, text().includes(codeOf(77))]).toEqual([null, 2, true])
  // Another dialog still keeps it out.
  await click(button('คีย์ลัด')!)
  const other = dialog()
  expect(other).toBeTruthy()
  await scan(codeOf(3))
  expect([dialog(), cart().length]).toEqual([other, 2])
})
test('POS-02/S163 a scan while something else is open over a picture is not in the bill, and the picture says so', async () => {
  await selling(1)
  await shows(() => expect(button('ดูรูป')).toBeTruthy())
  await click(button(`ดูรูป ${name(1)}`)!)
  // With nothing to say there is no room for it above the picture.
  expect(document.querySelector('[data-slot=product-picture] div:empty')).toBeNull()
  await act(async () => tellOver('หน้าต่างสมมติ', 'ปิดก่อน'))
  expect(document.querySelectorAll('[role=dialog]')).toHaveLength(2)
  await scan(codeOf(2))
  expect([cart().length, find('[data-slot=product-picture]').textContent.includes('ยังไม่ได้ใส่สินค้าที่ยิง')]).toEqual([1, true])
})
test('POS-02/S156 while no picture comes, the next scan, a change and the payment go on', async () => {
  server.picture.mockImplementation(() => new Promise(() => {}))
  await selling(1, 2)
  await click(button(`เพิ่ม ${name(2)}`)!)
  expect(cart()).toEqual([[name(1), 'empty'], [name(2), 'empty']])
  await click(button('ไปรับเงิน')!)
  await shows(() => expect(dialog()?.textContent).toContain('135.00'))
})
