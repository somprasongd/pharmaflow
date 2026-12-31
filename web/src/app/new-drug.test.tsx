// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { act, StrictMode } from 'react'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import pins from '../../../test/cases/sealed-pin.json'
import { asProduct } from '@/local/added-products'
import type { KeptBill } from '@/local/bill'
import type { billStore } from '@/local/bill-store'
import { drugSet, made } from '@/local/drug-sample'
import { classText, uuidOf, type AddedRow, type NewProduct, type SentProduct } from '@/local/new-product'
import { saleStore, type Asked } from '@/local/sale-store'
import { openStore } from '@/local/store'
import { codeOf, lot, setOf, thing } from '@/samples/sale'
import { choose, click, find, mount, pass, press, scan, settled, until } from '@/ui/testing'
import { lastUse } from './between-tabs'
import { Program } from './program'

/** For the next sale, and once: the bill is kept, and no answer comes. */
const crash = vi.hoisted(() => ({ isLost: false }))
vi.mock('@/local/bill-store', async (original) => {
  const real = await original<{ billStore: typeof billStore }>()
  return { ...real, billStore: (opened: Parameters<typeof billStore>[0]) => {
    const its = real.billStore(opened)
    return { ...its, sell: async (sale: Parameters<typeof its.sell>[0]) => {
      const { isLost } = crash
      crash.isLost = false
      const sold = await its.sell(sale)
      if (isLost) throw new Error('made up')
      return sold
    } }
  } }
})

// A new drug in a bill, with the class that somebody says with their own PIN (test/scenarios/POS-03.md, from S104 on): the whole program with a server that is made up. Every name, price and number is too.
const [till, day, name] = [{ shopId: 1, deviceId: 1 }, 86_400_000, 'ของสมมติ ก']
const [codeA, codeB] = ['2000000000022', '2000000000039'] as const
const { salt, value, pin } = pins.checks.find((c) => c.fits)!
const wrong = pins.checks.find((c) => !c.fits && c.pin)!.pin
const names: Record<number, string> = { 1: 'สมมติ หนึ่ง', 2: 'สมมติ สอง', 3: 'สมมติ สาม' }
/** 1 sells, 2 is the pharmacist of this shop, and 3 only says classes. */
const rights: Record<number, string[]> = { 1: ['sell'], 2: ['sell', 'classify-drugs', 'dispense-controlled'], 3: ['classify-drugs'] }
const person = (id: number, its = rights[id]!) => ({ id, name: names[id], idleSeconds: 600, roles: [{ role: id === 2 ? 'pharmacist' : 'assistant', validUntil: null }], rights: its.map((right) => ({ right, validUntil: null })), pinCheck: { salt, value } })
interface Heard { eventId: string; kind: string; staffId: number; contentHash: string }
/** got: in the order they came, the id of each event and all of each bill. */
let server: { isUp: boolean; session: number; people: object[]; products: ReturnType<typeof thing>[]; got: string[]; events: Heard[] }
const saleSet = () => ({ ...setOf(server.products, server.products.map(({ id }) => lot(id, id))), serverTime: Date.now(), productCount: server.products.length, lotCount: server.products.length })
function answer(path: string, body: string): unknown {
  if (path === '/api/me') return { id: server.session, name: names[server.session], roles: ['assistant'], rights: rights[server.session], shopId: 1, shop: 'ร้านสมมติ', device: 'หน้าร้าน', deviceCode: 'A', idleSeconds: 600, theme: 'mangosteen', colorMode: 'light' }
  if (path === '/api/device/offline') return { deviceId: 1, issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 7 * day).toISOString(), key: pins.key, people: server.people, posts: [{ id: 1, staffId: 2, type: 'in_charge', startsOn: '2026-01-01', endsOn: null, notifiedOn: null }] }
  if (path === '/api/device/events') { const { events } = JSON.parse(body) as { events: string[] }; for (const each of events.map((text) => JSON.parse(text) as Heard)) { server.events.push(each); server.got.push(each.eventId) } return { results: events.map(() => 'ok') } }
  if (path === '/api/sale-set') return saleSet()
  if (path.startsWith('/api/sale-set/drugs')) return drugSet({ ...till, data: { ...drugSet().data!, allergyTopics: [], ingredients: [made(1), made(99, { nameEn: 'Fakecillin' })], products: [] } })
  if (path.startsWith('/api/central-items?')) return { items: [{ id: 4, kind: 'drug', tradeName: `${name} กลาง`, nameTh: null, genericName: null, strengthText: null, dosageForm: null, route: null, manufacturer: null, registrationNo: null, legalClass: 'dangerous', registeredClass: null, labelClass: null, classSources: 'unknown', conditionText: null, ingredientsKnown: 'unknown', baseUnit: 'เม็ด', productId: null }], namesDrug: false }
  if (path === '/api/bill-series') return { ...till, series: 'A', isLast: true }
  if (path === '/api/shift-events') return { results: (JSON.parse(body) as { events: string[] }).events.map(() => 'ok') }
  if (path.startsWith('/api/bills?')) { server.got.push(`bill ${body}`); return { result: 'recorded', billId: 1, checks: 0 } }
}
beforeEach(() => {
  history.replaceState(null, '', '/sale')
  localStorage.clear()
  sessionStorage.clear()
  server = { isUp: true, session: 1, people: [person(1), person(2), person(3)], products: [thing(1, 'Demo Alpha (สมมติ)')], got: [], events: [] }
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('fetch', async (path: string, { body }: RequestInit = {}) => {
    if (!server.isUp) throw new TypeError('net')
    const its = answer(path, typeof body === 'string' ? body : '')
    return new Response(JSON.stringify(its ?? {}), { status: its ? 200 : path.endsWith('changes') ? 422 : 503 })
  })
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const text = () => document.body.textContent
const dialog = () => document.querySelector('[role=dialog]')?.textContent ?? ''
const shows = (check: () => void | Promise<void>) => until(async () => { await act(async () => {}); await check() })
const button = (its: string) => [...document.querySelectorAll('button')].find((each) => each.textContent.startsWith(its) || each.getAttribute('aria-label') === its)
const push = async (its: string) => { await shows(() => expect(button(its), its).toBeTruthy()); await click(button(its)!) }
const field = <F extends HTMLElement = HTMLInputElement>(label: string) => find<F>(`#${CSS.escape([...document.querySelectorAll('[role=dialog] label')].find((each) => each.textContent.startsWith(label))!.getAttribute('for')!)}`)
const db = () => { const its = openStore(); onTestFinished(() => its.db.close()); return its }
const rows = <T,>(table: string) => db().db.table<T>(table).toArray()
/** Those of a PIN for an approval, sent or not. */
const approvals = async () => [...server.events, ...(await rows<{ text: string }>('events')).map(({ text: its }) => JSON.parse(its) as Heard)].filter(({ kind }, i, all) => kind === 'approve' && all.findIndex(({ eventId }) => eventId === all[i]!.eventId) === i)
const added = () => rows<AddedRow>('added')
const bills = async () => (await rows<KeptBill>('bills')).toSorted((a, b) => a.seq - b.seq).map(({ content }) => content)
const quantities = () => [...document.querySelectorAll<HTMLInputElement>('[data-line] input')].map((its) => its.value)
const net = async (isUp: boolean) => { server.isUp = isUp; await act(async () => { dispatchEvent(new Event(isUp ? 'online' : 'offline')) }); await pass(10_000); await act(settled) }
async function open() {
  const show = await mount(<StrictMode><Program /></StrictMode>)
  await shows(() => expect(document.querySelector('[role=combobox]')).toBeTruthy())
  dispatchEvent(new Event('online')) // it may not have come in a test before this one
  await shows(async () => { expect(text()).not.toContain('ชุดเลขบิล'); expect((await rows<{ key: string }>('unlock')).map(({ key }) => key)).toContain('set'); expect(await db().db.table('drugs').count()).toBeGreaterThan(0) })
  await act(settled)
  return show
}
/** Up to the class. kind: 1 it is a drug, 2 nobody is sure. */
async function begin({ code = codeA as string, its = name, kind = 1 as number | null } = {}) {
  await scan(code)
  await push('เพิ่มเป็นสินค้าใหม่')
  await choose(field('ชื่อสินค้า'), its)
  await choose(field('ราคาขาย'), '15')
  if (kind !== null) await click(document.querySelectorAll<HTMLElement>('[role=dialog] [role=radio]')[kind]!)
}
const classes = () => field<HTMLSelectElement>('ประเภทตามกฎหมาย')
const says = async (legalClass: string, who = 2) => { await choose(classes(), legalClass); await push(`ใส่ PIN ของ ${names[who]!}`); await pass(750) }
const enter = async (its = pin) => { for (const digit of its) await press(digit); await pass(200) }
const isIn = (...its: string[]) => shows(() => expect([dialog(), quantities()]).toEqual(['', its]))
async function create(legalClass = 'general', who = 2, code: string = codeA) { await begin({ code }); await says(legalClass, who); await enter(); await isIn('1') }
async function pay() { await press('F4'); await shows(() => expect(dialog()).toContain('รับเงินสด')); await pass(750); await press('Enter'); await shows(() => expect(dialog()).toContain('เริ่มบิลใหม่')); await press('Enter'); await shows(() => expect(dialog()).toBe('')) }
/** The server has another set, as another tab would get it. */
async function newer(...more: typeof server.products) {
  server.products = [...server.products, ...more]
  const store = saleStore(db())
  expect(await store.take({ ...saleSet(), serverTime: Date.now() + 60_000, position: 2 }, (await store.asking()) as Asked)).toEqual({ is: 'saved' })
  await pass(100)
  await act(settled)
}
const ofServer = (its: NewProduct, id: number, product: object = {}): (typeof server.products)[number] => { const { added: _, ...real } = asProduct(its); return { ...real, id, tillId: uuidOf(its.id), product: { ...real.product, ...product }, units: [{ ...real.units[0]!, id: id * 10 }] } }

test.each([['with the server', true, true, 2], ['without it', false, false, 2], ['and it is back meanwhile', false, true, 2], ['by whoever sells', false, false, 1]])('POS-03/S104 POS-03/S108 a drug goes in the bill with the class and the PIN of who may say it, %s', async (_, isUp, isUpLater, who) => {
  if (who === 1) { rights[1] = ['sell', 'classify-drugs']; onTestFinished(() => { rights[1] = ['sell'] }); server.people = [person(1)] }
  await open()
  if (!isUp) await net(false)
  await begin()
  await says('general', who)
  if (isUpLater !== isUp) await net(isUpLater)
  await enter()
  await isIn('1')
  await pay()
  await scan(codeA) // the next bill finds it
  await isIn('1')
  await pay()
  const [row] = await added()
  const [first, second] = await bills()
  const { proof, at, ...said } = first!.newProducts![0]!.drug!
  expect([said, row!.name, row!.drug!.by, first!.seller, first!.approvals]).toEqual([{ class: 'general', by: who }, name, who, 1, []])
  expect([proof.content, second!.newProducts, new Date(at).getTime()]).toEqual([classText(row!, row!.drug!), first!.newProducts, row!.drug!.at])
  const digest = Buffer.from(await crypto.subtle.digest('SHA-256', Buffer.from(proof.content))).toString('base64')
  expect((await approvals()).map(({ eventId, staffId, contentHash }) => [eventId, staffId, contentHash])).toEqual([[proof.event, who, digest]])
  await net(true)
  await shows(() => expect(server.got.filter((its) => its.startsWith('bill'))).toHaveLength(2))
  expect(server.got.indexOf(proof.event)).toBeGreaterThanOrEqual(0)
  expect(server.got.indexOf(proof.event)).toBeLessThan(server.got.findIndex((its) => its.startsWith('bill')))
  expect(server.got.join()).not.toContain(pin)
})

test('POS-03/S104 only those who may are shown, also when nobody is sure or the name is that of an ingredient, and nobody when the shop has it', async () => {
  await open()
  for (const [its, kind] of [[name, 1], [name, 2], ['Fakecillin 500 mg', null], ['Fakecillin 500 mg', 0]] as const) {
    await begin({ its, kind })
    expect([...document.querySelectorAll('[role=dialog] button')].map((each) => each.textContent).filter((words) => words.includes('PIN'))).toEqual([`ใส่ PIN ของ ${names[2]!}`, `ใส่ PIN ของ ${names[3]!}`])
    expect([button('เพิ่มแล้วใส่'), dialog().includes('ให้เภสัชกรเพิ่มที่')]).toEqual([undefined, false])
    await push('ไม่เพิ่ม')
  }
  await begin({ its: 'demo alpha (สมมติ)' }) // the shop has it
  expect([dialog().includes('ร้านมีสินค้านี้แล้ว'), dialog().includes('PIN')]).toEqual([true, false])
})

test('POS-03/S104 without anybody who may, the product has to be added elsewhere', async () => {
  server.people = [person(1), person(2, ['sell', 'dispense-controlled'])]
  await open()
  await begin()
  expect([dialog().includes('ให้เภสัชกรเพิ่มที่ สินค้า > รายการสินค้า'), dialog().includes('PIN')]).toEqual([true, false])
  await push('เพิ่มแล้วใส่')
  expect([quantities(), await added()]).toEqual([[], []])
})

test('POS-03/S105 no class is chosen before, and nobody is asked for a PIN until all of it is right', async () => {
  await open()
  await begin()
  expect([classes().value, [...classes().options].some((each) => each.textContent.includes('ต้องดูทะเบียนยา')), [...classes().options].some((each) => each.textContent.includes('ยาอันตราย'))]).toEqual(['', false, true])
  await push(`ใส่ PIN ของ ${names[2]!}`)
  expect([dialog().includes('เลือกประเภทตามกฎหมายก่อน'), dialog().includes('PIN 6 หลัก')]).toEqual([true, false])
  await choose(field('ราคาขาย'), '0')
  await says('dangerous')
  expect([dialog().includes('ต้องมากกว่า 0'), dialog().includes('PIN 6 หลัก')]).toEqual([true, false])
  await choose(field('ราคาขาย'), '15')
  await push(`ใส่ PIN ของ ${names[2]!}`)
  for (const words of [names[2]!, name, 'ชิ้น', codeA, 'ยาอันตราย', 'PIN 6 หลัก']) expect(dialog()).toContain(words)
  expect(document.querySelector('[role=dialog] input[type=text], [role=dialog] select')).toBeNull()
})

test('POS-03/S106 a wrong PIN, a pause and going back add nothing, what was typed stays, and no PIN is kept', async () => {
  const said = (['log', 'warn', 'error', 'info'] as const).map((each) => vi.spyOn(console, each))
  await open()
  await begin()
  await says('dangerous')
  await enter(wrong)
  await shows(() => expect(dialog()).toContain('PIN ไม่ถูกต้อง'))
  await push('ย้อนกลับ')
  expect([field('ชื่อสินค้า').value, field('ราคาขาย').value, classes().value]).toEqual([name, '15', 'dangerous'])
  await push(`ใส่ PIN ของ ${names[2]!}`)
  await pass(750)
  for (let i = 0; i < 4; i++) { await enter(wrong); await act(settled) }
  await shows(() => expect(dialog()).toContain('พักไว้ก่อน'))
  await enter()
  expect([quantities(), await added()]).toEqual([[], []])
  await push('ย้อนกลับ')
  await push(`ใส่ PIN ของ ${names[3]!}`) // the pause is of the other one
  await pass(750)
  await enter()
  await isIn('1')
  const kept = JSON.stringify([await added(), await rows('events'), await rows('unlock'), await rows('carts'), { ...localStorage }, said.map((spy) => spy.mock.calls)])
  for (const its of [pin, wrong]) expect(kept).not.toMatch(new RegExp(`(?<!\\d)${its}(?!\\d)`))
})

test.each(['the screen is locked', 'that person lost the right', 'somebody goes back'])('POS-03/S106 nothing is added when %s before the PIN is checked', async (what) => {
  await open()
  await begin()
  await says('dangerous')
  for (const digit of pin.slice(0, 5)) await press(digit)
  if (what === 'the screen is locked') { localStorage.setItem(lastUse, '0'); await net(false); await pass(600_000); await shows(() => expect(text()).toContain('ใครใช้เครื่องนี้')) }
  if (what === 'somebody goes back') await push('ย้อนกลับ')
  if (what === 'that person lost the right') {
    server.people = [person(1), person(2, ['sell']), person(3)]
    await db().db.table('unlock').where('key').equals('set').modify((row: { set: { people: object[] } }) => { row.set.people = server.people })
    await pass(60_000)
    await shows(() => expect(dialog()).not.toContain('PIN 6 หลัก'))
  }
  await press(pin[5]!)
  await pass(1_000)
  await act(settled)
  expect([await added(), await approvals()]).toEqual([[], []])
})

test('POS-03/S106 a right PIN adds nothing when somebody went back while it was being checked', async () => {
  await open()
  await begin()
  await says('dangerous')
  const real = crypto.subtle.encrypt.bind(crypto.subtle)
  let goOn!: () => void
  const held = new Promise<void>((done) => { goOn = done })
  const spy = vi.spyOn(crypto.subtle, 'encrypt').mockImplementation(async (...its) => { await held; return real(...its) })
  await enter()
  await shows(() => expect(spy).toHaveBeenCalled())
  await push('ย้อนกลับ')
  goOn()
  await shows(async () => expect(await approvals()).toHaveLength(1))
  await pass(1_000)
  await act(settled)
  expect([quantities(), await added(), dialog().includes('เพิ่มสินค้าใหม่ในบิล')]).toEqual([[], [], true])
})

test('POS-03/S107 what could not be kept, and another name, unit, barcode or class, need another PIN', async () => {
  await open()
  await begin()
  await says('general')
  const real = IDBObjectStore.prototype.add
  const spy = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (this: IDBObjectStore, ...its) {
    if (this.name === 'added') throw new DOMException('', 'QuotaExceededError')
    return real.apply(this, its)
  })
  await enter()
  await shows(() => expect(dialog()).toContain('ยังไม่ได้เพิ่ม พื้นที่ของเครื่องนี้เต็ม'))
  spy.mockRestore()
  await pass(1_000)
  expect([await added(), quantities(), !!button('เพิ่มแล้วใส่')]).toEqual([[], [], false])
  await choose(field('ชื่อสินค้า'), 'ของสมมติ ข')
  await choose(field('หน่วย'), 'แผง')
  await says('dangerous')
  await enter()
  await isIn('1')
  const [row] = await added()
  expect(JSON.parse(row!.drug!.proof.content)).toMatchObject({ name: 'ของสมมติ ข', unit: 'แผง', class: 'dangerous', barcode: codeA })
  expect(new Set((await approvals()).map(({ contentHash }) => contentHash)).size).toBe(2)
})

test('POS-03/S110 a dangerous one waits for a pharmacist as any other, says that nothing could be checked, and is still that after the page was closed and the bill was put aside', async () => {
  const show = await open()
  await create('dangerous', 3)
  const waits = async () => {
    await press('F4')
    await shows(() => expect(dialog()).toContain('ต้องให้เภสัชกรยืนยัน'))
    expect([dialog().includes('รับเงินสด'), text().includes('ตรวจไม่ได้'), text().includes('ไม่พบคำเตือน')]).toEqual([false, true, false])
    await press('Escape')
  }
  await waits()
  await show(null)
  await open()
  await isIn('1')
  await waits()
  await push('พักบิล')
  await shows(() => expect(quantities()).toEqual([]))
  await push('ที่พัก')
  await push('เรียกกลับ')
  await isIn('1')
  await waits()
  await click(find('[data-line] [aria-label^="เอา ของสมมติ ก"]'))
  await scan(codeA)
  await isIn('1')
  await waits()
  expect((await added()).map(({ drug }) => drug?.class)).toEqual(['dangerous'])
})

test('POS-03/S110 a drug of special control needs a prescription, as any other', async () => {
  await open()
  await create('special')
  await press('F4')
  await shows(() => expect(dialog()).toContain('ใบสั่ง'))
  expect(dialog()).not.toContain('รับเงินสด')
})

test.each<[string, object, boolean, number]>([
  ['the same drug', {}, true, 0],
  ['one that waits for a pharmacist', { needsPharmacist: true }, false, 1],
  ['one of another class by now', { legalClass: 'dangerous' }, false, 1],
])('POS-03/S111 what the server has is %s', async (_, product, isSold, changes) => {
  await open()
  await create('general')
  const [row] = await added()
  await newer({ ...ofServer(row!, 17, product), cannotSellBecause: 'needsPharmacist' in product ? ['not_confirmed'] : [] })
  await shows(() => expect(text().includes('ข้อมูลเปลี่ยนระหว่างขาย')).toBe(changes > 0))
  if (isSold) {
    await pay()
    const [bill] = await bills()
    return expect([bill!.lines.map(({ product: id, newProduct }) => [id, newProduct]), bill!.newProducts]).toEqual([[[17, undefined]], undefined])
  }
  await press('F4')
  await act(settled)
  expect([dialog().includes('รับเงินสด'), await bills()]).toEqual([false, []])
})

test('POS-03/S111 a bill that nobody knows the end of goes on with the drug of this device when the server has it, and is sold once', async () => {
  await open()
  await create('general')
  crash.isLost = true
  await press('F4')
  await shows(() => expect(dialog()).toContain('รับเงินสด'))
  await pass(750)
  await press('Enter')
  await shows(() => expect(text()).toContain('ไม่รู้ว่าบิลนี้ขายแล้วหรือยัง'))
  await push('กลับไปที่บิล')
  const [row] = await added()
  await newer(ofServer(row!, 17))
  await pay()
  expect((await bills()).map(({ newProducts, lines }) => [newProducts?.map(({ drug }) => drug?.class), lines.map(({ newProduct }) => newProduct)])).toEqual([[['general'], [uuidOf(row!.id)]]])
})

const shopHas = 'Demo Household (สมมติ)'
const plain = async (id = 17): Promise<(typeof server.products)[number]> => ({ ...ofServer((await added())[0]!, id, { kind: 'household', legalClass: null }), tillId: undefined, isQuick: true, tradeName: shopHas })
/** It waits for what a drug of that class needs, and the screen says what the shop has, with nothing to press. */
async function isStillDrug(legalClass: string) {
  await shows(() => expect(text()).toContain(`ร้านมี ${shopHas} เป็นของทั่วไป`))
  expect([find('[data-line]').textContent.includes(name), document.querySelectorAll('[data-line]').length, text().includes('ข้อมูลเปลี่ยนระหว่างขาย')]).toEqual([true, 1, false])
  await press('F4')
  await shows(() => expect(dialog()).toContain(legalClass === 'special' ? 'ใบสั่ง' : 'ต้องให้เภสัชกรยืนยัน'))
  expect(dialog()).not.toContain('รับเงินสด')
  await press('Escape')
}
const empty = async () => { await click(find(`[data-line] [aria-label^="เอา ${name}"]`)); await shows(() => expect(quantities()).toEqual([])) }

test.each(['dangerous', 'special'].flatMap((legalClass) => ['the bill is open', 'the bill waits', 'before the next bill', 'the net is lost'].map((when) => [legalClass, when] as const)))('POS-03/S116 a stated drug (%s) is still sold as that when the shop has its barcode as no drug, and that comes while %s', async (legalClass, when) => {
  const show = await open()
  await create(legalClass)
  if (when === 'the net is lost') await net(false)
  if (when === 'the bill waits') { await push('พักบิล'); await shows(() => expect(quantities()).toEqual([])) }
  if (when === 'before the next bill') await empty()
  await newer(await plain())
  if (when === 'the bill waits') { await push('ที่พัก'); await push('เรียกกลับ') }
  if (when === 'before the next bill') await scan(codeA)
  await isIn('1')
  await isStillDrug(legalClass)
  expect(button(shopHas)).toBeUndefined()
  await empty()
  await choose(find<HTMLInputElement>('[role=combobox]'), shopHas.slice(0, 9))
  await pass(500)
  expect([...document.querySelectorAll('[role=option]')].filter((each) => each.textContent.includes(shopHas))).toEqual([])
  await choose(find<HTMLInputElement>('[role=combobox]'), '')
  await scan(codeA)
  await isIn('1')
  await isStillDrug(legalClass)
  if (when === 'the net is lost') await net(true) // the page is opened again with the PIN of who uses it otherwise
  await show(null)
  await open()
  await isIn('1')
  await isStillDrug(legalClass)
})

test('POS-03/S116 that bill has the class and the proof, and so has the next one', async () => {
  await open()
  await create('general')
  await newer(await plain())
  await pay()
  await scan(codeA)
  await isIn('1')
  await pay()
  const [row] = await added()
  expect((await bills()).map(({ lines, newProducts }) => [lines.map(({ newProduct }) => newProduct), newProducts!.map(({ drug }) => [drug?.class, drug?.proof])])).toEqual([1, 2].map(() => [[uuidOf(row!.id)], [['general', row!.drug!.proof]]]))
})

test('POS-03/S117 it is over when the shop makes that a drug, and starts again when that is none any more', async () => {
  await open()
  await create('general')
  await newer(await plain())
  await shows(() => expect(text()).toContain(shopHas))
  const its = await plain()
  server.products = server.products.filter(({ id }) => id !== 17)
  await newer({ ...its, product: { ...its.product, kind: 'drug', legalClass: 'special' } })
  await shows(() => expect(find('[data-line]').textContent).toContain(shopHas))
  expect(text()).not.toContain('เป็นของทั่วไป')
  await press('F4')
  await act(settled)
  expect(dialog()).not.toContain('รับเงินสด')
  await press('Escape')
  server.products = server.products.filter(({ id }) => id !== 17)
  await newer(its)
  await shows(() => expect(find('[data-line]').textContent).toContain(name))
  expect(text()).toContain(`ร้านมี ${shopHas} เป็นของทั่วไป`)
})

test('POS-03/S118 going back while it is being kept puts nothing in the bill, and it can be put there after', async () => {
  await open()
  await begin()
  await says('dangerous')
  const real = IDBObjectStore.prototype.add
  let isKeeping = false
  vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (this: IDBObjectStore, ...its) {
    if (this.name === 'added' && !isKeeping) { isKeeping = true; button('ย้อนกลับ')!.click() }
    return real.apply(this, its)
  })
  await enter()
  await shows(async () => expect(await added()).toHaveLength(1))
  await pass(1_000)
  await act(settled)
  expect([isKeeping, quantities(), dialog().includes('เพิ่มสินค้าใหม่ในบิล')]).toEqual([true, [], true])
  await push('ไม่เพิ่ม')
  await scan(codeA)
  await isIn('1')
})

test('POS-03/S119 a drug of the central data gets its class with a PIN when the net is lost, under the same name', async () => {
  await open()
  await begin({ kind: null })
  await push('ค้นในข้อมูลยากลาง')
  await push(`${name} กลาง`)
  await net(false)
  await pass(60_000)
  await shows(() => expect(dialog()).toContain('ติดต่อเซิร์ฟเวอร์ไม่ได้'))
  expect(button('เพิ่มแล้วใส่')).toBeUndefined()
  await choose(field('ราคาขาย'), '15')
  await says('dangerous')
  await enter()
  await isIn('1')
  expect((await added()).map((its) => [its.name, its.drug?.class])).toEqual([[name, 'dangerous']])
})

test('POS-03/S39 POS-03/S104 what is no drug is added as before: no class, no PIN and no more in the bill', async () => {
  await open()
  await begin({ code: codeB, kind: 0 })
  expect(dialog()).not.toContain('PIN')
  await push('เพิ่มแล้วใส่')
  await isIn('1')
  await scan(codeOf(1))
  await isIn('1', '1')
  await pay()
  const its = (await bills())[0]!.newProducts as SentProduct[]
  expect([its.length, 'drug' in its[0]!, await approvals()]).toEqual([1, false, []])
})
