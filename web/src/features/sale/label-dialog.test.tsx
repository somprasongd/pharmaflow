// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { act } from 'react'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import type { KeptBill } from '@/local/bill'
import { labelSet, ofProduct, someLabel } from '@/local/label-sample'
import { printStore } from '@/local/label-print'
import type { AskedLabels, TickList } from '@/local/label-store'
import type { DrugLabel } from '@/local/label-words'
import { openBills } from '@/local/open-bill'
import type { SaleSet } from '@/local/sale-data'
import { lostCustomers } from '@/local/new-customer'
import { lostLabels, saleStore } from '@/local/sale-store'
import { openStore } from '@/local/store'
import { codeOf, drug, goods, lot, people, setOf, staffName, thing } from '@/samples/sale'
import { choose, click as clickNow, described, find, mount, pass, press, scan, settled, until } from '@/ui/testing'
import { CartLabels } from './cart-labels'
import { LabelDialog } from './label-dialog'
import { smallest } from '@/ui/label-paper'
import { TillPage, ourDay } from './till-page'
import type { Sale } from './use-sale'

// Every name, text and number is made up, and so are the page to print on and who is on duty.
const soldAt = '2026-12-29T17:20:00.000Z'
const at = Date.parse(soldAt)
let onDuty: { staffId: number; since: number; seen: number }[] | null
let leftAt: number | undefined
vi.mock('@/local/unlock-store', async (real) => ({
  ...(await real<object>()),
  unlockStore: () => ({
    duty: async () => ({ on: onDuty, leftAt, posts: [3, 4].map((staffId) => ({ staffId, type: 'in_charge', startsOn: '2026-01-01', endsOn: null, notifiedOn: null })) }),
    approvers: async () => ({ is: 'people', people: [3, 4].map((id) => ({ id, name: `เภสัชกรสมมติ ${id}`, mayDispense: true, mayOverrideSafety: true, mayExceedDiscount: true, shut: null })) }),
  }),
}))

const none = { minAgeMonths: null, maxAgeMonths: null }
const line = (field: DrugLabel['lines'][number]['field'], text: string) => ({ field, text })
const adult = someLabel('ADULT', { ...none, name: 'ฉบับผู้ใหญ่', audience: 'adult', hasDose: true, lines: [line('used_for', 'อาการสมมติ'), line('dose', 'ขนาดผู้ใหญ่สมมติ'), line('frequency', 'ความถี่สมมติ'), line('warning', 'คำเตือนสมมติ')] })
const child = someLabel('CHILD', { ...none, name: 'ฉบับเด็ก', audience: 'child', maxAgeMonths: 144, lines: [line('used_for', 'อาการเด็กสมมติ')] })
/** With all that the law asks for, and one that is no dangerous drug and may be sold with nobody on duty. */
const [full, simple] = [{ ...drug, genericName: 'fakecillin + fakezolam' }, thing(20, 'Demo Herb (สมมติ)', { product: { ...drug.product, legalClass: 'general', hasIngredient: false } })].map((its) => ({ ...its, labelKey: `k${its.id}` }))
const set = { ...setOf([...goods, full!, simple!], [lot(1, 1), lot(10, 10), lot(20, 20)]), serverTime: at } as SaleSet
const shop = { ...set.shop, addressShort: '1 ถนนสมมติ', phone: '0812345678' }
const billOf = (...lines: { product: number; name: string }[]) => ({ id: 'b1', no: 'RX-2569-12-A-000001', content: { no: 'RX-2569-12-A-000001', soldAt, shop, lines: lines.map((each) => ({ unitName: 'แผง', qty: 2, ...each })) } }) as unknown as KeptBill
const [ofFull, ofSimple] = [{ product: 10, name: full!.tradeName }, { product: 20, name: simple!.tradeName }]

/** What came on paper each time. */
let out: string[][]
const print = vi.fn<() => void>()
/** How high the text is in a box of 100, for each size of its letters. */
let height: (size: number, text: string) => number
beforeEach(() => {
  localStorage.clear()
  shut = toTick = undefined
  ;[onDuty, leftAt, out, height] = [[{ staffId: 3, since: at - 1, seen: at }], undefined, [], () => 100]
  print.mockReset().mockImplementation(() => { dispatchEvent(new Event('beforeprint')); out.push([...find('.paper').children].map((each) => each.textContent)) })
  vi.stubGlobal('print', print)
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(100)
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) { return height(parseFloat(this.style.fontSize), this.textContent) })
  // Just after midnight in Thailand, where the day and the hour are of two dates.
  vi.useFakeTimers({ now: at, toFake: ['Date', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const shows = (check: () => void | Promise<void>) => until(async () => { await act(async () => {}); await check() })
/** Before it opens the page to print on, the device keeps what is on the labels. */
const click = async (its: HTMLElement) => { await clickNow(its); await shows(() => expect(document.querySelector('[role=dialog] button[aria-disabled=true]:not(:disabled)')).toBeNull()) }
const button = (name: string) => [...document.querySelectorAll('button')].find((each) => (each.getAttribute('aria-label') ?? each.textContent) === name)
const box = () => [...document.querySelectorAll<HTMLElement>('[role=dialog]')].at(-1)!
const field = (label: string) => { const its = [...box().querySelectorAll('label')].find((each) => each.textContent === label); return its && (document.getElementById(its.htmlFor) as HTMLInputElement) }
const write = (label: string, value: string) => choose(field(label)!, value)
const label = (name: string) => find(`[aria-label^="ตัวอย่างฉลาก ${name}"]`)
const section = (name: string) => find(`section[aria-label="${name}"]`).textContent
const texts = () => field('ข้อความจาก') as unknown as HTMLSelectElement | undefined
const chosen = () => texts()?.selectedOptions[0]?.textContent
const offered = () => [...(texts()?.options ?? [])].map(({ value }) => value)

/** What can be ticked for the field for warnings. undefined: nothing. */
let toTick: TickList | undefined
async function keep(labels: DrugLabel[], more: Partial<Parameters<typeof ofProduct>[3]> = {}, toChoose: DrugLabel[] = []) {
  const opened = openStore()
  const { belongTo, labels: store } = saleStore(opened)
  await belongTo({ shopId: 1, deviceId: 1 })
  const asked = await store.asking(set, null)
  if (!asked || 'is' in asked) throw new Error('nothing is due')
  const codes = labels.map(({ code }) => code)
  expect(await store.take(labelSet({ deviceId: 1, texts: [...labels, ...toChoose], products: [10, 20].map((id) => ofProduct(id, codes, toChoose.map(({ code }) => code), more)), ...(toTick && { toTick }) }), asked)).toEqual({ is: 'saved' })
  opened.db.close()
}
/** The one before is closed. */
let shut: Awaited<ReturnType<typeof mount>> | undefined
async function open(bill: KeptBill, its: { taker?: { name: string | null; age: { years: number; months: number | null } | null } } = {}) {
  await shut?.(null)
  shut = await mount(<LabelDialog bill={bill} set={set} now={() => Date.now()} {...its} focusAfter={() => null} onClose={() => {}} />)
  await shows(() => expect(box().textContent).not.toContain('กำลังอ่านฉลาก'))
}

test('LBL-01/S10 LBL-01/S15 all eleven are on the label, and that nobody checked it is on the screen alone', async () => {
  await keep([{ ...adult, hasUnsourced: true, note: 'หมายเหตุสมมติ' }])
  await open(billOf(ofFull!), { taker: { name: 'ผู้รับสมมติ', age: { years: 30, months: null } } })
  const its = label(full!.tradeName).textContent
  for (const each of ['ร้านสมมติ', '1 ถนนสมมติ', 'โทร 0812345678', 'ผู้รับสมมติ', '30 ธ.ค. 2569', full!.tradeName, 'fakecillin + fakezolam', 'ความแรง 500 mg', 'จำนวน 2 แผง', 'อาการสมมติ', 'ขนาดผู้ใหญ่สมมติ', 'ความถี่สมมติ', 'คำเตือนสมมติ', 'เภสัชกร(เภสัชกรสมมติ 3)']) expect(its).toContain(each)
  expect(section(full!.tradeName)).toMatch(/พร้อมพิมพ์.*ยังไม่ตรวจ.*หมายเหตุสมมติ/)
  expect(box().textContent).not.toContain('ยังขาด')
  await click(button('พิมพ์')!)
  expect(out).toEqual([[its]])
  expect(its).not.toContain('ยังไม่ตรวจ')
})

test('LBL-01/S10 LBL-01/S11 LBL-01/S13 what is missing is told and has a line to write on, the dose too, and it still prints', async () => {
  await keep([child])
  onDuty = []
  const bill = billOf(ofFull!)
  await open({ ...bill, content: { ...bill.content, shop: set.shop } })
  expect([field('ชื่อผู้รับยา')!.value, field('อายุ (ปี)')!.value]).toEqual(['', ''])
  expect(box().textContent).toContain('ทุกดวงยังขาด ที่อยู่ร้าน · เบอร์โทรร้าน · ชื่อผู้รับยา · ชื่อเภสัชกร')
  expect(section(full!.tradeName)).toContain('ขาด ขนาด · ความถี่')
  expect([field('ขนาด')!.value, described(field('ขนาด')!)]).toEqual(['', ['คนจ่ายใส่เอง · ที่มาของขนาดคือเอกสารอ้างอิง']])
  await click(button('พิมพ์')!)
  for (const each of ['ที่อยู่ร้าน', 'โทร', 'ชื่อผู้รับยา', 'ขนาด', 'ความถี่', 'เภสัชกร']) expect(out[0]![0]).toContain(each)
  await write('ขนาด', 'ขนาดที่คนจ่ายใส่')
  expect(section(full!.tradeName)).toContain('ขาด ความถี่')
  expect(label(full!.tradeName).textContent).toContain('ขนาด ขนาดที่คนจ่ายใส่')
  // One that the law asks less of: nothing is said of the shop.
  await open({ ...billOf(ofSimple!), content: { ...billOf(ofSimple!).content, shop: set.shop } })
  expect(box().textContent).not.toContain('ทุกดวงยังขาด')
})

test('LBL-01/S6 LBL-01/S5 the text for adults goes away as soon as the age is that of a child, also when somebody wrote over it, and comes back for nobody else', async () => {
  await keep([adult])
  await open(billOf(ofFull!))
  expect([chosen(), box().textContent.includes('ยังไม่รู้อายุคนใช้ยา')]).toEqual(['ฉบับผู้ใหญ่ · สำหรับผู้ใหญ่ · ต้นฉบับไม่บอกอายุ', true])
  await choose(field('ข้อความจาก')!, 'ADULT')
  await write('ขนาด', 'ขนาดที่แก้แล้ว')
  expect(label(full!.tradeName).textContent).toContain('ขนาดที่แก้แล้ว')
  await write('อายุ (ปี)', '11')
  expect([offered(), section(full!.tradeName).includes('ไม่มีฉลากสำหรับอายุนี้')]).toEqual([[], true])
  expect(label(full!.tradeName).textContent).not.toMatch(/แก้แล้ว|ผู้ใหญ่|อาการสมมติ|ความถี่สมมติ/)
  await click(button('พิมพ์')!)
  expect(out[0]![0]).not.toMatch(/แก้แล้ว|ผู้ใหญ่|อาการสมมติ|ความถี่สมมติ/)
  await write('อายุ (ปี)', '12')
  expect(chosen()).toContain('ฉบับผู้ใหญ่')
})

test('LBL-01/S4 LBL-01/S8 of several a person chooses, and one of a strength that nobody confirmed says so', async () => {
  await keep([adult, child], {}, [someLabel('UNSURE', { ...none, name: 'ฉบับไม่แน่' })])
  await open(billOf(ofFull!))
  expect([offered(), field('ข้อความจาก')!.value]).toEqual([['', 'ADULT', 'CHILD', 'UNSURE'], ''])
  expect(section(full!.tradeName)).toMatch(/ขาด ใช้สำหรับ · ขนาด · ความถี่.*มี 2 ฉบับ โปรแกรมไม่เลือกให้/)
  await write('อายุ (ปี)', '8')
  expect([offered(), field('ข้อความจาก')!.value]).toEqual([['', 'CHILD', 'UNSURE'], 'CHILD'])
  await choose(field('ข้อความจาก')!, 'UNSURE')
  expect(section(full!.tradeName)).toContain('ยังยืนยันความแรงไม่ได้')
  await choose(field('ข้อความจาก')!, '')
  expect([field('ข้อความจาก')!.value, field('ใช้สำหรับ')!.value]).toEqual(['', ''])
})

test('LBL-01/S9 without a label it says why, and what somebody writes is printed', async () => {
  await open(billOf(ofFull!))
  expect(section(full!.tradeName)).toContain('เครื่องนี้ยังไม่ได้รับฉลากจากเซิร์ฟเวอร์')
  await keep([], { noneBecause: 'other_strength' })
  await open(billOf(ofFull!, { product: 10, name: 'ชื่อเดิมสมมติ' }))
  expect(section(full!.tradeName)).toContain('ไม่มีฉลากที่ตรงกับสินค้านี้')
  expect(section('ชื่อเดิมสมมติ')).toMatch(/ความแรง.*ไม่ตรงกับในบิล/)
  expect(label('ชื่อเดิมสมมติ').textContent).not.toMatch(/500 mg|fakecillin/)
  await write('ใช้สำหรับ', 'ที่เขียนเอง')
  await click(button('พิมพ์ทั้งหมด 2 ดวง')!)
  expect([out[0]!.length, out[0]![0]!.includes('ที่เขียนเอง')]).toEqual([2, true])
})

test('LBL-01/S3 LBL-01/S12 one is printed alone or all together, what was changed is for this once, and a barcode is no text', async () => {
  await keep([adult])
  await open(billOf({ product: 1, name: goods[0]!.tradeName }, ofFull!, ofSimple!))
  expect(document.querySelectorAll('section')).toHaveLength(2)
  await write('ชื่อผู้รับยา', '9000000000101')
  expect(described(field('ชื่อผู้รับยา')!)[0]).toContain('มีเลขเหมือน Barcode')
  await write('ใช้สำหรับ', 'แก้เฉพาะครั้งนี้')
  await click(button(`พิมพ์ดวงนี้ ${simple!.tradeName}`)!)
  await click(button('พิมพ์ทั้งหมด 2 ดวง')!)
  expect(out.map((each) => each.map((text) => [full!, simple!].findIndex(({ tradeName }) => text.includes(tradeName))))).toEqual([[1], [0, 1]])
  expect(out[1]![0]).toContain('แก้เฉพาะครั้งนี้')
  expect(out.flat().join('')).not.toContain('9000000000101')
  await open(billOf(ofFull!))
  expect([field('ใช้สำหรับ')!.value, field('ชื่อผู้รับยา')!.value]).toEqual(['อาการสมมติ', ''])
})

test('LBL-01/S14 only the one who was on duty before the sale is taken without asking', async () => {
  await keep([adult])
  const signer = async (...since: number[]) => {
    onDuty = since.map((each, i) => ({ staffId: 3 + i, since: each, seen: each }))
    await open(billOf(ofFull!))
    return field('เภสัชกรที่เซ็น')?.value
  }
  expect([await signer(at), await signer(at + 1), await signer(at - 2, at - 1), await signer()]).toEqual(['3', '', '', undefined])
  await signer(at - 2, at - 1)
  expect(label(full!.tradeName).textContent).not.toContain('เภสัชกรสมมติ')
  await choose(field('เภสัชกรที่เซ็น')!, '4')
  expect(label(full!.tradeName).textContent).toContain('(เภสัชกรสมมติ 4)')
  onDuty = null
  await open(billOf(ofFull!))
  expect(box().textContent).toContain('ยังขาด ชื่อผู้รับยา · ชื่อเภสัชกร')
})

test('LBL-01/S19 labels that came more than a day ago say when, and print as before', async () => {
  await keep([adult])
  const old = 'มาจากเซิร์ฟเวอร์ครั้งล่าสุดเมื่อ 30 ธ.ค. 2569 00:20 น.'
  for (const [after, isOld] of [[24 * 3_600_000, false], [24 * 3_600_000 + 1, true]] as const) {
    vi.setSystemTime(at + after)
    await open(billOf(ofFull!))
    expect(box().textContent.includes(old), `${after}`).toBe(isOld)
  }
  await click(button('พิมพ์')!)
  expect(out).toHaveLength(1)
})

const ofAdult = /แก้แล้ว|ผู้ใหญ่|อาการสมมติ|ความถี่สมมติ/
test('LBL-01/S20 LBL-01/S6 what cannot be read as an age may be that of a child: no text for some is on the label until it is corrected', async () => {
  await keep([adult, child, someLabel('PLAIN', none)])
  await open(billOf(ofFull!))
  await choose(field('ข้อความจาก')!, 'ADULT')
  await write('ขนาด', 'ขนาดที่แก้แล้ว')
  for (const [years, months] of [['6 เดือน'], ['5 ปี'], ['8.5'], ['5', '12'], ['5', '6 เดือน'], ['9000000000101'], ['89000000000101']]) {
    await write('อายุ (ปี)', years!)
    if (months) await write('เดือน', months)
    expect([offered(), section(full!.tradeName).includes('อ่านอายุไม่ได้'), field('ข้อความจาก')!.value], `${years} ${months}`).toEqual([['', 'PLAIN'], true, ''])
    await click(button('พิมพ์')!)
    expect(out.at(-1)![0]).not.toMatch(ofAdult)
    if (months) await write('เดือน', '')
    // Corrected, it is a child still.
    await write('อายุ (ปี)', '8')
    expect([offered().includes('ADULT'), ofAdult.test(label(full!.tradeName).textContent)]).toEqual([false, false])
  }
  await write('อายุ (ปี)', '')
  expect(field('ข้อความจาก')!.value).toBe('ADULT')
})

test('LBL-01/S21 the phone of the shop is on the label however the shop wrote it', async () => {
  // Made up, as long as real ones.
  for (const phone of ['0812345678', '021234567', '081 234 5678', '081-234-5678', '(02) 123 4567']) {
    const bill = billOf(ofFull!)
    await open({ ...bill, content: { ...bill.content, shop: { ...shop, phone } } })
    expect([label(full!.tradeName).textContent.includes(`โทร ${phone}`), box().textContent.includes('เบอร์โทรร้าน')], phone).toEqual([true, false])
  }
})

test('LBL-01/S22 what is typed and does not get on the label is told at its drug, whatever the field, and never left out on paper', async () => {
  await keep([adult])
  await open(billOf(ofFull!, ofSimple!), { taker: { name: 'ผู้รับสมมติ', age: { years: 30, months: null } } })
  for (const name of ['ใช้สำหรับ', 'ขนาด', 'ความถี่', 'มื้ออาหาร', 'คำเตือน']) for (const typed of ['ข้อความสมมติ โทร 0812345678', 'ข้อความสมมติ9000000000101']) {
    const before = field(name)!.value
    print.mockClear()
    await write(name, typed)
    expect(section(full!.tradeName)).toContain(`แก้ช่อง ${name}`)
    expect(section(full!.tradeName)).not.toContain('พร้อมพิมพ์')
    await click(button('พิมพ์ทั้งหมด 2 ดวง')!)
    await click(button(`พิมพ์ดวงนี้ ${full!.tradeName}`)!)
    expect(print, `${name} ${typed}`).not.toHaveBeenCalled()
    await write(name, before)
  }
  await write('คำเตือน', 'ข้อความสมมติ โทร 081-234-5678')
  expect(section(full!.tradeName)).toContain('พร้อมพิมพ์')
  await write('ชื่อผู้รับยา', '9000000000101')
  expect(section(full!.tradeName)).toContain('แก้ช่อง ชื่อผู้รับยา')
  expect(section(simple!.tradeName)).toContain('แก้ช่อง ชื่อผู้รับยา')
  await click(button('พิมพ์ทั้งหมด 2 ดวง')!)
  expect(out.at(-1)![0]).toContain('ข้อความสมมติ โทร 081-234-5678')
})

test('LBL-01/S23 what the one who drafted it noted is on the screen for each label that has it, and never on paper', async () => {
  for (const hasUnsourced of [false, true]) {
    await keep([{ ...adult, hasUnsourced, note: 'หมายเหตุสมมติก่อนพิมพ์' }])
    await open(billOf(ofFull!))
    expect(section(full!.tradeName).split('หมายเหตุสมมติก่อนพิมพ์')).toHaveLength(2)
    await click(button('พิมพ์')!)
    expect(out.at(-1)![0]).not.toContain('หมายเหตุ')
    vi.stubGlobal('indexedDB', new IDBFactory())
  }
})

test('LBL-01/S24 what was written for another age is to be read again, a press beside the dialog closes nothing, and no generic name is told', async () => {
  const close = vi.fn<() => void>()
  await keep([adult])
  await open(billOf({ product: 10, name: 'ชื่อเดิมสมมติ' }))
  await shut?.(<LabelDialog bill={billOf({ product: 10, name: 'ชื่อเดิมสมมติ' })} set={set} now={() => at} focusAfter={() => null} onClose={close} />)
  expect(box().textContent).toContain('ไม่มีชื่อสามัญ')
  await write('ขนาด', 'ที่เขียนเอง')
  expect(box().textContent).not.toContain('อายุเปลี่ยน')
  await write('อายุ (ปี)', '8')
  expect([box().textContent.includes('อายุเปลี่ยน'), field('ขนาด')!.value]).toEqual([true, 'ที่เขียนเอง'])
  await write('ขนาด', 'ที่ทวนแล้ว')
  expect(box().textContent).not.toContain('อายุเปลี่ยน')
  await click(document.body)
  expect(close).not.toHaveBeenCalled()
  await press('Escape')
  expect(close).toHaveBeenCalled()
})

test('LBL-01/S16 long text gets smaller, and what is still too long is not printed, but the other one is', async () => {
  await keep([adult])
  height = (size, text) => (text.includes('ยาวมาก') ? 101 : size > 8 ? 101 : 100)
  await open(billOf(ofFull!, ofSimple!))
  const size = () => (label(full!.tradeName).firstChild!.firstChild as HTMLElement).style.fontSize
  expect(size()).toBe('8pt')
  await write('คำเตือน', 'ยาวมาก')
  expect([size(), section(full!.tradeName).includes('ข้อความยาวเกินดวง')]).toEqual([`${smallest}pt`, true])
  await click(button('พิมพ์ทั้งหมด 2 ดวง')!)
  await click(button(`พิมพ์ดวงนี้ ${full!.tradeName}`)!)
  expect(print).not.toHaveBeenCalled()
  await click(button(`พิมพ์ดวงนี้ ${simple!.tradeName}`)!)
  await write('คำเตือน', 'สั้น')
  await click(button('พิมพ์ทั้งหมด 2 ดวง')!)
  expect(out.map((each) => each.length)).toEqual([1, 2])
})

test('LBL-01/S17 nothing says that it was printed, a browser that refuses is told, and its menu prints no label before', async () => {
  await keep([adult])
  await open(billOf(ofFull!))
  expect(find('.paper').textContent).toContain('ยังไม่ใช่ฉลาก')
  await click(button('พิมพ์')!)
  expect(box().textContent).toContain('โปรแกรมไม่รู้ว่ากระดาษออกหรือไม่')
  print.mockImplementation(() => {})
  await click(button('พิมพ์')!)
  expect(box().textContent).toContain('เบราว์เซอร์ไม่เปิดหน้าต่างพิมพ์')
  expect(box().textContent).not.toContain('ปลอดภัย')
})

async function openTill(bills = openBills()) {
  vi.stubGlobal('fetch', (async (url: string) => (url === '/api/sale-set' ? Response.json({ ...set, productCount: set.products.length, lotCount: set.lots.length }) : url === '/api/bill-series' ? Response.json({ shopId: 1, deviceId: 1, series: 'A', isLast: true }) : new Response('', { status: 503 }))) as typeof fetch)
  const day = ourDay()
  day.tell(true)
  const show = await mount(<TillPage shopId={1} deviceCode="A" person={people[0]!} staffName={staffName} bills={bills} day={day} />)
  await shows(() => { expect(button('ใบเสร็จล่าสุด')).toBeDefined(); expect(document.body.textContent).not.toContain('ชุดเลขบิล') })
  return () => show(null)
}
async function sell(id: number) {
  await scan(codeOf(id))
  await press('F4')
  await press('Enter')
  await shows(() => expect(button('เริ่มบิลใหม่')).toBeDefined())
  await pass(300)
}

test('LBL-01/S1 LBL-01/S2 a bill with a drug has the button, Enter still begins the next bill, and the last labels are here after the page is loaded again', async () => {
  const close = await openTill()
  expect(button('ฉลากยาล่าสุด')).toBeUndefined()
  await sell(1)
  expect(button('ฉลากยา')).toBeUndefined()
  await press('Enter')
  await sell(20)
  button('ฉลากยา')!.focus()
  await press('Enter')
  await shows(() => expect(section(simple!.tradeName)).toContain('ยังไม่ได้รับฉลาก'))
  await press('Escape')
  expect(button('เริ่มบิลใหม่')).toBeDefined()
  await press('Enter')
  await shows(() => { expect(button('เริ่มบิลใหม่')).toBeUndefined(); expect(button('ฉลากยาล่าสุด')).toBeDefined() })
  await close()
  await openTill()
  await shows(() => expect(button('ฉลากยาล่าสุด')).toBeDefined())
  await click(button('ฉลากยาล่าสุด')!)
  await shows(() => expect(label(simple!.tradeName).textContent).toContain('จำนวน 1 แผง'))
  await press('Escape')
  await sell(1)
  await press('Enter')
  await shows(() => expect(button('เริ่มบิลใหม่')).toBeUndefined())
  await settled()
  expect(button('ฉลากยาล่าสุด')).toBeUndefined()
})

test('LBL-01/S13 the name and the age that were asked for the bill are there until it was seen, and never on the disk', async () => {
  await openTill()
  await press('a', { alt: true, code: 'KeyA' })
  await write('ชื่อผู้รับยา', 'ผู้รับลับสมมติ')
  await write('อายุ (ปี)', '4')
  await press('Escape')
  await sell(20)
  await click(button('ฉลากยา')!)
  await shows(() => expect(field('ชื่อผู้รับยา')?.value).toBe('ผู้รับลับสมมติ'))
  expect([field('อายุ (ปี)')!.value, field('เดือน')?.value]).toEqual(['4', ''])
  const { db } = openStore()
  expect(JSON.stringify([await Promise.all(db.tables.map((each) => each.toArray())), { ...localStorage }])).not.toMatch(/ผู้รับลับ|"years"/)
  db.close()
  await press('Escape')
  await press('Enter')
  await shows(() => expect(button('ฉลากยาล่าสุด')).toBeDefined())
  await click(button('ฉลากยาล่าสุด')!)
  await shows(() => expect(field('ชื่อผู้รับยา')?.value).toBe(''))
  expect(field('อายุ (ปี)')!.value).toBe('')
})

test('LBL-01/S13 the name and the age are gone once the page to sell on went, as when the screen is locked', async () => {
  const bills = openBills()
  const close = await openTill(bills)
  await press('a', { alt: true, code: 'KeyA' })
  await write('ชื่อผู้รับยา', 'ผู้รับลับสมมติ')
  await press('Escape')
  await sell(20)
  expect(bills.justSold()!.taker?.name).toBe('ผู้รับลับสมมติ')
  await close()
  expect(bills.justSold()).toMatchObject({ how: 'sold' })
  expect(bills.justSold()).not.toHaveProperty('taker')
})

test('LBL-01/S9 labels on the device that cannot be read are told as that, and what somebody writes is printed', async () => {
  await keep([adult])
  const { db } = openStore()
  await db.table('labels').update('labels 1', { products: null })
  db.close()
  await open(billOf(ofFull!))
  expect([section(full!.tradeName).includes('อ่านฉลากที่เก็บในเครื่องนี้ไม่ได้'), label(full!.tradeName).textContent.includes('อาการสมมติ')]).toEqual([true, false])
  await write('ใช้สำหรับ', 'ที่เขียนเอง')
  await click(button('พิมพ์')!)
  expect(out[0]![0]).toContain('ที่เขียนเอง')
})

test('LBL-01/S31 with the years cleared no months stay behind', async () => {
  await keep([someLabel('BABY', { ...none, name: 'ฉบับเล็ก', audience: 'child', minAgeMonths: 6, maxAgeMonths: 18 })])
  await open(billOf(ofFull!), { taker: { name: null, age: { years: 1, months: 11 } } })
  await write('อายุ (ปี)', '')
  await write('อายุ (ปี)', '2')
  expect([field('เดือน')!.value, offered()]).toEqual(['', []])
  await write('อายุ (ปี)', '1')
  expect([field('เดือน')!.value, offered()]).toEqual(['', ['', 'BABY']])
})

test('LBL-01/S32 each text that was written for another age stays to be read again until somebody did', async () => {
  await keep([adult])
  await open(billOf(ofFull!))
  await write('ขนาด', 'ขนาดที่เขียน')
  await write('คำเตือน', 'คำเตือนที่เขียน')
  await write('อายุ (ปี)', '30')
  expect(box().textContent).toContain('อ่านทวนว่ายังใช้กับคนนี้ได้: ขนาด · คำเตือน')
  await write('ขนาด', 'ขนาดที่เขียนใหม่')
  expect(box().textContent).toContain('อ่านทวนว่ายังใช้กับคนนี้ได้: คำเตือน')
  await write('ชื่อผู้รับยา', 'ผู้รับสมมติ')
  await write('ใช้สำหรับ', 'อาการที่เขียน')
  expect(box().textContent).toContain('อ่านทวนว่ายังใช้กับคนนี้ได้: คำเตือน')
  await click(button('ทวนแล้ว')!)
  expect([box().textContent.includes('อ่านทวนว่า'), field('คำเตือน')!.value]).toEqual([false, 'คำเตือนที่เขียน'])
  await write('อายุ (ปี)', '80')
  expect(box().textContent).toContain('อ่านทวนว่ายังใช้กับคนนี้ได้: ใช้สำหรับ · ขนาด · คำเตือน')
})

test('LBL-01/S33 the text for adults says so by itself as long as nobody knows the age, and that of a child does not', async () => {
  const told = 'ฉบับนี้สำหรับผู้ใหญ่ · ยังไม่รู้อายุคนใช้ยา'
  await keep([adult])
  await open(billOf(ofFull!))
  expect(find('section [role=status], section [role=alert]').textContent).toContain(told)
  await write('อายุ (ปี)', '30')
  expect(box().textContent).not.toContain(told)
  vi.stubGlobal('indexedDB', new IDBFactory())
  await keep([child])
  await open(billOf(ofFull!))
  expect([box().textContent.includes(told), box().textContent.includes('ยังไม่รู้อายุคนใช้ยา')]).toEqual([false, true])
})

test('OFF-01/S383 the one that comes up by itself says that nobody knows the age when it has a dose, or when there is one for children', async () => {
  const told = 'ยังไม่รู้อายุคนใช้ยา'
  const plain = someLabel('PLAIN', { ...none, name: 'ฉบับทั่วไปสมมติ' })
  const dose = someLabel('DOSE', { ...none, name: 'ฉบับมีขนาดสมมติ', hasDose: true, lines: [line('dose', 'ขนาดสมมติ')] })
  for (const [labels, isTold] of [[[dose, plain], true], [[plain, child], true], [[plain, dose], false]] as const) {
    vi.stubGlobal('indexedDB', new IDBFactory())
    await keep([...labels], { chosen: [{ code: labels[0].code, audience: 'any', symptom: null, version: 1 }] })
    await open(billOf(ofFull!))
    expect([chosen()?.startsWith(labels[0].name), box().textContent.includes(told)]).toEqual([true, isTold])
    await write('อายุ (ปี)', '30')
    expect([chosen()?.startsWith(labels[0].name), box().textContent.includes(told)]).toEqual([true, false])
  }
})

/** The set to sell with after a choice of the shop. */
const setAfter = (mark: string) => ({ ...set, serverTime: at + mark.charCodeAt(0), products: set.products.map((p) => ({ ...p, labelKey: p.labelKey && `${p.labelKey}.${mark}` })) }) as SaleSet
const fieldOf = (name: string, what: string) => { const within = find(`section[aria-label="${name}"]`); return document.getElementById([...within.querySelectorAll('label')].find((each) => each.textContent === what)!.htmlFor) as HTMLInputElement }
test.each([['on the one that comes up by itself', true], ['on no label', false]])('OFF-01/S387 a pharmacist chooses another label while the labels are open: what was written %s stays, and the other drug has the new one as soon as it is here', async (_, isOnLabel) => {
  const [first, second] = ['FIRST', 'SECOND'].map((code) => someLabel(code, { ...none, name: `ฉบับ ${code}`, lines: [line('dose', `ขนาดสมมติ ${code}`), line('warning', `คำเตือนสมมติ ${code}`)] })) as [DrugLabel, DrugLabel]
  /** Of both drugs. */
  const choice = async (mark: string, code?: string) => {
    const opened = openStore()
    const { belongTo, labels: store } = saleStore(opened)
    await belongTo({ shopId: 1, deviceId: 1 })
    const asked = await store.asking(setAfter(mark), null)
    if (!asked || 'is' in asked) throw new Error('nothing is due')
    const products = [10, 20].map((id) => ofProduct(id, ['FIRST', 'SECOND'], [], { labelKey: `k${id}.${mark}`, chosen: code ? [{ code, audience: 'any', symptom: null, version: 1 }] : [] }))
    expect(await store.take(labelSet({ deviceId: 1, texts: [first, second], productsVersion: mark, products }), asked)).toEqual({ is: 'saved' })
    opened.db.close()
  }
  const both = () => [full!, simple!].map(({ tradeName }) => ['ข้อความจาก', 'ขนาด', 'คำเตือน'].map((what) => fieldOf(tradeName, what).value))
  const [mine, untouchedOne] = [isOnLabel ? ['FIRST', 'ขนาดที่พิมพ์เอง', 'คำเตือนสมมติ FIRST'] : ['', 'ขนาดที่พิมพ์เอง', ''], (code: string) => [code, `ขนาดสมมติ ${code}`, `คำเตือนสมมติ ${code}`]]
  const page = (mark: string) => <LabelDialog bill={bill} set={setAfter(mark)} now={() => Date.now()} focusAfter={() => null} onClose={() => {}} />
  const bill = billOf(ofFull!, ofSimple!)
  await choice('a', isOnLabel ? 'FIRST' : undefined)
  const show = await mount(page('a'))
  await shows(() => expect(both()[1]).toEqual(isOnLabel ? untouchedOne('FIRST') : ['', '', '']))
  await choose(fieldOf(full!.tradeName, 'ขนาด'), 'ขนาดที่พิมพ์เอง')
  expect(both()[0]).toEqual(mine)
  // The set to sell with is here, and its labels are not.
  await show(page('b'))
  await shows(() => expect(both()).toEqual([mine, ['', '', '']]))
  expect(box().textContent).not.toContain('ไม่ตรงกับ')
  await act(() => choice('b', 'SECOND'))
  await shows(() => expect(both()).toEqual([mine, untouchedOne('SECOND')]))
  // What was written over a label is not there for a child, and what was written on none is to be read again.
  await write('อายุ (ปี)', '5')
  expect([both(), box().textContent.includes('เปลี่ยนหลังเขียนข้อความนี้')]).toEqual([[['', isOnLabel ? '' : 'ขนาดที่พิมพ์เอง', ''], ['', '', '']], !isOnLabel])
})

test.each([['5'], ['30'], ['']])('OFF-01/S388 the labels are not here yet after a choice of the shop, for the age "%s": nothing comes up by itself, for a drug with one label and one with two, it says why, and what a person chose stays', async (years) => {
  const [one, two] = ['ONE', 'TWO'].map((code) => someLabel(code, { ...none, name: `ฉบับ ${code}`, minAgeMonths: 24, hasDose: true, lines: [line('dose', `ขนาดสมมติ ${code}`)] })) as [DrugLabel, DrugLabel]
  const opened = openStore()
  const { belongTo, labels: store } = saleStore(opened)
  await belongTo({ shopId: 1, deviceId: 1 })
  const forAdults = [{ code: 'ONE', audience: 'adult' as const, symptom: null, version: 1 }]
  const products = [ofProduct(10, ['ONE'], [], { labelKey: 'k10.a', chosen: forAdults }), ofProduct(20, ['ONE', 'TWO'], [], { labelKey: 'k20.a', chosen: forAdults })]
  expect(await store.take(labelSet({ deviceId: 1, texts: [one, two], products }), (await store.asking(setAfter('a'), null)) as AskedLabels)).toEqual({ is: 'saved' })
  opened.db.close()
  const bill = billOf(ofFull!, ofSimple!)
  const page = (mark: string) => <LabelDialog bill={bill} set={setAfter(mark)} now={() => Date.now()} focusAfter={() => null} onClose={() => {}} />
  const both = () => [full!, simple!].map(({ tradeName }) => ['ข้อความจาก', 'ขนาด'].map((what) => fieldOf(tradeName, what).value))
  const show = await mount(page('b'))
  await shows(() => expect(box().textContent).not.toContain('กำลังอ่านฉลาก'))
  if (years) await write('อายุ (ปี)', years)
  expect(both()).toEqual([['', ''], ['', '']])
  for (const { tradeName } of [full!, simple!]) expect(section(tradeName)).toContain('เครื่องนี้ยังไม่รู้ว่าร้านเลือกฉลากใดให้ยานี้')
  await choose(fieldOf(simple!.tradeName, 'ข้อความจาก'), 'TWO')
  expect(both()).toEqual([['', ''], ['TWO', 'ขนาดสมมติ TWO']])
  // Once both sets are of the same choice it comes up again, and not for a child.
  await show(page('a'))
  await shows(() => expect(section(full!.tradeName)).not.toContain('ยังไม่รู้ว่าร้านเลือก'))
  expect(both()).toEqual([years === '5' ? ['', ''] : ['ONE', 'ขนาดสมมติ ONE'], ['TWO', 'ขนาดสมมติ TWO']])
})

const after = (mark: string) => <LabelDialog bill={billOf(ofFull!, ofSimple!)} set={setAfter(mark)} now={() => Date.now()} focusAfter={() => null} onClose={() => {}} />
test.each([['5'], ['30'], ['']])('LBL-01/S43 OFF-01/S390 a label of the shop says so on the screen alone, and of a drug to choose for again nothing comes up by itself, for the age "%s"', async (years) => {
  const [own, two] = ['OWN-1', 'TWO'].map((code) => someLabel(code, { ...none, isChecked: code === 'OWN-1', name: `ฉบับ ${code}`, minAgeMonths: 24, hasDose: true, lines: [line('dose', `ขนาดสมมติ ${code}`)] })) as [DrugLabel, DrugLabel]
  const opened = openStore()
  const { belongTo, labels: store } = saleStore(opened)
  await belongTo({ shopId: 1, deviceId: 1 })
  const ofShop = [{ code: 'OWN-1', audience: 'any' as const, symptom: null, version: 1 }]
  const keepWith = async (mark: string, isToChooseAgain: boolean) => {
    const products = [ofProduct(10, ['OWN-1'], [], { labelKey: `k10.${mark}`, chosen: ofShop, isToChooseAgain }), ofProduct(20, ['OWN-1', 'TWO'], [], { labelKey: `k20.${mark}`, chosen: ofShop, isToChooseAgain })]
    expect(await store.take(labelSet({ deviceId: 1, texts: [own, two], productsVersion: mark, products }), (await store.asking(setAfter(mark), null)) as AskedLabels)).toEqual({ is: 'saved' })
  }
  await keepWith('a', true)
  const both = () => [full!, simple!].map(({ tradeName }) => fieldOf(tradeName, 'ขนาด').value)
  const show = await mount(after('a'))
  await shows(() => expect(box().textContent).not.toContain('กำลังอ่านฉลาก'))
  if (years) await write('อายุ (ปี)', years)
  expect(both()).toEqual(['', ''])
  for (const { tradeName } of [full!, simple!]) expect(section(tradeName)).toMatch(/^(?!.*ยังไม่รู้ว่าร้านเลือก).*ต้องเลือกฉลากของยานี้ใหม่/s)
  await keepWith('b', false)
  opened.db.close()
  await show(after('b'))
  // Of two, one that is only for some is for a person to choose while nobody knows the age (OFF-01/S382).
  await shows(() => expect(both()).toEqual(['ขนาดสมมติ OWN-1', years ? 'ขนาดสมมติ OWN-1' : '']))
  await choose(fieldOf(simple!.tradeName, 'ข้อความจาก'), 'OWN-1')
  expect(section(simple!.tradeName)).toContain('ฉลากของร้าน')
  expect(section(simple!.tradeName)).not.toContain('ยังไม่ตรวจ')
  expect(label(simple!.tradeName).textContent).not.toContain('ฉลากของร้าน')
  await choose(fieldOf(simple!.tradeName, 'ข้อความจาก'), 'TWO')
  expect(section(simple!.tradeName)).toContain('ยังไม่ตรวจ')
})

test('LBL-03/S47 with nothing left to choose from it still says that somebody has to choose again, and not of a drug that never had a label', async () => {
  const opened = openStore()
  const { belongTo, labels: store } = saleStore(opened)
  await belongTo({ shopId: 1, deviceId: 1 })
  const keepWith = async (mark: string, again: number) => {
    const products = [10, 20].map((id) => ofProduct(id, [], [], { labelKey: `k${id}.${mark}`, noneBecause: 'ingredients_unknown', isToChooseAgain: id === again }))
    expect(await store.take(labelSet({ deviceId: 1, texts: [], productsVersion: mark, products }), (await store.asking(setAfter(mark), null)) as AskedLabels)).toEqual({ is: 'saved' })
  }
  await keepWith('a', 10)
  const show = await mount(after('a'))
  const saysAgain = () => [full!, simple!].map(({ tradeName }) => section(tradeName)!.includes('ต้องเลือกฉลากของยานี้ใหม่'))
  await shows(() => expect(saysAgain()).toEqual([true, false]))
  expect(section(full!.tradeName)).toContain('ระหว่างนี้เขียนวิธีใช้เอง')
  await keepWith('b', 20)
  opened.db.close()
  await show(after('b'))
  await shows(() => expect(saysAgain()).toEqual([false, true]))
})

test('LBL-01/S34 with somebody off duty since the sale the one who is left is not taken without asking', async () => {
  await keep([adult])
  for (const [left, signer] of [[at - 1, '3'], [at, ''], [at + 1, '']] as const) {
    leftAt = left
    await open(billOf(ofFull!))
    expect(field('เภสัชกรที่เซ็น')!.value, `${left - at}`).toBe(signer)
  }
  await choose(field('เภสัชกรที่เซ็น')!, '3')
  expect(label(full!.tradeName).textContent).toContain('(เภสัชกรสมมติ 3)')
})

/** A button of the line of this product. */
const ofLine = (what: string, name: string, end = '') => [...document.querySelectorAll<HTMLElement>('[data-line] button')].find((each) => new RegExp(`^${what} .*${end}$`).test(each.getAttribute('aria-label') ?? '') && each.getAttribute('aria-label')!.includes(name))
const isOpen = () => document.querySelector('[role=dialog]') !== null
async function seeLabels(name?: string) {
  if (name) await click(ofLine('ฉลากยา', name)!)
  else await press('t', { alt: true, code: 'KeyT' })
  await shows(() => expect(section(name ?? simple!.tradeName)).toBeTruthy())
}
const quantityOf = (name: string) => find<HTMLInputElement>(`[aria-label^="จำนวน ${name}"]`)
async function toHistory() { await press('a', { alt: true, code: 'KeyA' }); await shows(() => expect(field('ชื่อผู้รับยา')).toBeDefined()) }
const back = () => document.querySelector<HTMLElement>('[aria-label^="เรียกกลับ "]')
const typeAll = async () => { await seeLabels(); await write('ชื่อผู้รับยา', 'ผู้รับลับสมมติ'); await write('ขนาด', 'ขนาดลับสมมติ'); await press('Escape') }
const isGone = async () => { await seeLabels(); const its = [field('ชื่อผู้รับยา')!.value, field('ขนาด')!.value]; await press('Escape'); return its.join('') === '' }
const inCart = (key: number, productId: number) => ({ key, productId, unitId: full!.units[0]!.id, quantity: 1 })
const stop = (gate: number | null, because: string, by: string, ...lines: number[]) => ({ gate, because, by, lines, outcome: 'blocked' })
const next = async () => { await press('Enter'); await shows(() => expect(button('เริ่มบิลใหม่')).toBeUndefined()) }

test('LBL-01/S25 LBL-01/S30 from the cart its labels open with the key or for one line, say that there is no number yet, and nothing comes without a drug', async () => {
  await openTill()
  await scan(codeOf(1))
  await press('t', { alt: true, code: 'KeyT' })
  expect([isOpen(), document.body.textContent.includes('ไม่มียาในบิลนี้'), ofLine('ฉลากยา', goods[0]!.tradeName)]).toEqual([false, true, undefined])
  await scan(codeOf(20))
  await scan(codeOf(10))
  await seeLabels()
  expect(box().querySelectorAll('section')).toHaveLength(2)
  expect(box().textContent).toContain('ยังไม่รับเงิน จึงยังไม่มีเลขบิล · วันที่บนฉลาก 30 ธ.ค. 2569')
  expect(box().textContent).not.toContain('RX-')
  expect(label(simple!.tradeName).textContent).toMatch(/ร้านสมมติ.*30 ธ.ค. 2569/)
  await click(button(`พิมพ์ดวงนี้ ${simple!.tradeName}`)!)
  expect(out).toHaveLength(1)
  await press('Escape')
  expect(document.activeElement).toBe(find('[role=combobox]'))
  await seeLabels(simple!.tradeName)
  expect(box().querySelectorAll('section')).toHaveLength(1)
  await click(button('พิมพ์')!)
  expect(out[1]).toEqual(out[0])
})

test('LBL-01/S26 what was typed before the payment is there again before and after it, and never on the disk', async () => {
  await openTill()
  await scan(codeOf(20))
  await seeLabels()
  await write('ชื่อผู้รับยา', 'ผู้รับลับสมมติ')
  await write('อายุ (ปี)', '4')
  await write('ขนาด', 'ขนาดลับสมมติ')
  await choose(field('เภสัชกรที่เซ็น')!, '')
  const now = () => ['ชื่อผู้รับยา', 'อายุ (ปี)', 'ขนาด', 'เภสัชกรที่เซ็น'].map((name) => field(name)!.value)
  const typed = ['ผู้รับลับสมมติ', '4', 'ขนาดลับสมมติ', '']
  await press('Escape')
  await seeLabels()
  expect(now()).toEqual(typed)
  await press('Escape')
  await click(button('พักบิล')!)
  await shows(() => expect(button('พักบิล')).toBeUndefined())
  await scan(codeOf(20))
  await seeLabels()
  expect(now()).toEqual(['', '', '', '3'])
  await press('Escape')
  await click(ofLine('เอา', simple!.tradeName, 'ออก')!)
  await press('h', { alt: true, code: 'KeyH' })
  await shows(() => expect(back()).not.toBeNull())
  await click(back()!)
  await shows(() => expect(quantityOf(simple!.tradeName)).toBeTruthy())
  await press('F4')
  await press('Enter')
  await shows(() => expect(button('เริ่มบิลใหม่')).toBeDefined())
  await pass(300)
  await click(button('ฉลากยา')!)
  await shows(() => expect(field('ขนาด')).toBeDefined())
  expect(now()).toEqual(typed)
  const { db } = openStore()
  expect(JSON.stringify([await Promise.all(db.tables.map((each) => each.toArray())), { ...localStorage }])).not.toMatch(/ผู้รับลับ|ขนาดลับ/)
  db.close()
})

test('LBL-01/S27 nothing of it comes to the next bill, to a cart that was emptied, or after the sold page went', async () => {
  const bills = openBills()
  const close = await openTill(bills)
  await scan(codeOf(20))
  await typeAll()
  await click(ofLine('เอา', simple!.tradeName, 'ออก')!)
  await scan(codeOf(20))
  expect(await isGone()).toBe(true)
  await typeAll()
  await press('F4')
  await press('Enter')
  await shows(() => expect(button('เริ่มบิลใหม่')).toBeDefined())
  await pass(300)
  expect(bills.justSold()!.labels?.draft.name).toBe('ผู้รับลับสมมติ')
  await next()
  await scan(codeOf(20))
  expect(await isGone()).toBe(true)
  await typeAll()
  await press('F4')
  await press('Enter')
  await shows(() => expect(button('เริ่มบิลใหม่')).toBeDefined())
  await close()
  expect(bills.justSold()).toMatchObject({ how: 'sold' })
  expect(bills.justSold()).not.toHaveProperty('labels')
})

test('LBL-01/S27 nothing of it stays for another person of the same bill, and another age asks to read it again', async () => {
  await openTill()
  await scan(codeOf(20))
  const typed = async (...names: string[]) => { await seeLabels(); const its = names.map((name) => field(name)!.value); await press('Escape'); return its }
  const typeDose = async () => { await seeLabels(); await write('ขนาด', 'ขนาดลับสมมติ'); await press('Escape') }
  await typeDose()
  await toHistory()
  await write('ชื่อผู้รับยา', 'ผู้รับสมมติ หนึ่ง')
  await write('อายุ (ปี)', '30')
  await press('Escape')
  // Only now somebody said who it is.
  await seeLabels()
  expect([field('ชื่อผู้รับยา')!.value, field('อายุ (ปี)')!.value, field('ขนาด')!.value, box().textContent.includes('อ่านทวนว่า')]).toEqual(['ผู้รับสมมติ หนึ่ง', '30', 'ขนาดลับสมมติ', true])
  await write('อายุ (ปี)', '31')
  await press('Escape')
  await toHistory()
  await write('อายุ (ปี)', '40')
  await press('Escape')
  expect(await typed('อายุ (ปี)', 'ขนาด')).toEqual(['40', 'ขนาดลับสมมติ'])
  await toHistory()
  await write('ชื่อผู้รับยา', 'ผู้รับสมมติ สอง')
  await press('Escape')
  expect(await typed('ชื่อผู้รับยา', 'ขนาด')).toEqual(['ผู้รับสมมติ สอง', ''])
  await typeDose()
  await toHistory()
  await click(button('เริ่มถามคนใหม่')!)
  await press('Escape')
  expect(await typed('ชื่อผู้รับยา', 'อายุ (ปี)', 'ขนาด')).toEqual(['', '', ''])
  // The label names one, and then the history another.
  await seeLabels()
  await write('ชื่อผู้รับยา', 'ผู้รับสมมติ สาม')
  await write('ขนาด', 'ขนาดลับสมมติ')
  await press('Escape')
  await toHistory()
  await write('ชื่อผู้รับยา', 'ผู้รับสมมติ สี่')
  await press('Escape')
  expect(await typed('ชื่อผู้รับยา', 'ขนาด')).toEqual(['ผู้รับสมมติ สี่', ''])
})

test('LBL-01/S28 the label has what the cart has now, and that of a drug that was taken out is gone', async () => {
  await openTill()
  await scan(codeOf(10))
  await scan(codeOf(20))
  await seeLabels(full!.tradeName)
  await write('ขนาด', 'ขนาดของตัวที่เอาออก')
  await press('Escape')
  await seeLabels(simple!.tradeName)
  await write('ขนาด', 'ขนาดของตัวที่อยู่')
  expect(label(simple!.tradeName).textContent).toContain('จำนวน 1 แผง')
  await press('Escape')
  await act(async () => quantityOf(simple!.tradeName).focus())
  await choose(quantityOf(simple!.tradeName), '3')
  await click(ofLine('เอา', full!.tradeName, 'ออก')!)
  await seeLabels()
  expect(box().querySelectorAll('section')).toHaveLength(1)
  expect(label(simple!.tradeName).textContent).toMatch(/จำนวน 3 แผง.*ขนาดของตัวที่อยู่/)
  await press('Escape')
  await scan(codeOf(10))
  await seeLabels(full!.tradeName)
  expect(field('ขนาด')!.value).toBe('')
})

test('LBL-01/S29 a drug that cannot be sold yet says so and why before it is printed, and prints', async () => {
  await openTill()
  await scan(codeOf(10))
  await scan(codeOf(20))
  await seeLabels()
  expect(section(full!.tradeName)).toMatch(/ยังขายยานี้ไม่ได้.*ต้องให้เภสัชกรยืนยัน/)
  expect(section(simple!.tradeName)).not.toContain('ยังขายยานี้ไม่ได้')
  await click(button('พิมพ์ทั้งหมด 2 ดวง')!)
  expect(out[0]).toHaveLength(2)
  expect(out.flat().join('')).not.toContain('ยังขาย')
})

test('LBL-01/S29 only the law, the shop and a pharmacist who did not confirm it yet are told, each at its own drug', async () => {
  const bills = openBills()
  const cart = { id: 'c1', receiver: null, lines: [inCart(4, 10), inCart(7, 20)] }
  const told = async (...stops: ReturnType<typeof stop>[]) => {
    const end = await mount(<CartLabels sale={{ cart, names: new Map(), result: { cart, stops } } as unknown as Sale} set={set} bills={bills} only={undefined} now={() => at} focusAfter={() => null} onClose={() => {}} />)
    await shows(() => expect(section(simple!.tradeName)).toBeTruthy())
    const its = [full!, simple!].map(({ tradeName }) => section(tradeName).includes('ยังขายยานี้ไม่ได้'))
    await end(null)
    return its
  }
  expect(await told(stop(5, 'no_prescription', 'nobody', 0))).toEqual([true, false])
  expect(await told(stop(4, 'needs_pharmacist', 'pharmacist', 1))).toEqual([false, true])
  // Goods, money, and what whoever sells puts right. With what was confirmed there is no stop.
  expect(await told(stop(11, 'short', 'pharmacist', 0), stop(15, 'no_total', 'nobody', 0), stop(12, 'short', 'seller', 0))).toEqual([false, false])
  expect(await told()).toEqual([false, false])
})

/** The doses in the open dialog, in the order of the cart: also of two lines of one drug, which have the same name. */
const doses = () => [...box().querySelectorAll('label')].filter((each) => each.textContent === 'ขนาด').map((each) => document.getElementById(each.htmlFor) as HTMLInputElement)
const seen = async () => { await openAll(); const its = doses().map(({ value }) => value); await press('Escape'); return its }
const openAll = async () => { await press('t', { alt: true, code: 'KeyT' }); await shows(() => expect(doses()).not.toEqual([])) }
const writeAt = async (i: number, dose: string) => { await openAll(); await choose(doses()[i]!, dose); await press('Escape') }
const takeOut = (name: string) => click(ofLine('เอา', name, 'ออก')!)
async function park() { await click(button('พักบิล')!); await shows(() => expect(button('พักบิล')).toBeUndefined()) }
/** With goods on the screen, those are put aside instead. */
async function bringBack(name: string) { await click([...document.querySelectorAll('button')].find((each) => each.textContent.startsWith('ที่พัก'))!); await shows(() => expect(back()).not.toBeNull()); await click(back()!); await shows(() => expect(quantityOf(name)).toBeTruthy()) }
/** The shop lets whoever sells give a price for a drug. */
const openWithPrices = async () => { set.settings.drugItemDiscount = true; onTestFinished(() => { set.settings.drugItemDiscount = false }); await openTill() }
/** Two lines of the same drug and unit, as the first has a price of its own. */
async function twice() {
  await scan(codeOf(20))
  await click(find(`[aria-label^="แก้ราคาหรือส่วนลด ${simple!.tradeName}"]`))
  await pass(20)
  await choose([...box().querySelectorAll('label')].find((each) => each.textContent!.startsWith('ราคาใหม่ต่อ'))!.control as HTMLInputElement, '40')
  await click(button('ใช้ราคานี้')!)
  await pass(20)
  await scan(codeOf(20))
}
const who = (name: string) => [...box().querySelectorAll<HTMLElement>('[role=radio]')].find((each) => each.textContent === name)!
const typedNow = async () => { await openAll(); const its = ['ชื่อผู้รับยา', 'อายุ (ปี)'].map((name) => field(name)!.value); its.push(...doses().map(({ value }) => value)); await press('Escape'); return its }
const typeOf = async (years = '40') => { await openAll(); await write('ชื่อผู้รับยา', 'ผู้รับลับสมมติ'); await write('อายุ (ปี)', years); await choose(doses()[1]!, 'ขนาดลับสมมติ'); await press('Escape') }
const nothing = ['', '', '', '']
const longAfter = 25 * 3_600_000

test('LBL-01/S35 what was written for a drug is on that drug after a line before it went and the bill was put aside', async () => {
  await openTill()
  for (const id of [1, 20, 10]) await scan(codeOf(id))
  await writeAt(0, 'ขนาดของตัวแรก')
  await takeOut(goods[0]!.tradeName)
  expect(await seen()).toEqual(['ขนาดของตัวแรก', ''])
  await park()
  await bringBack(full!.tradeName)
  expect(await seen()).toEqual(['ขนาดของตัวแรก', ''])
})

test('LBL-01/S35 what was written for a drug that was taken out is on no other drug that comes after it', async () => {
  await openTill()
  for (const id of [1, 20]) await scan(codeOf(id))
  await writeAt(0, 'ขนาดของตัวที่เอาออก')
  await takeOut(simple!.tradeName)
  await park()
  await bringBack(goods[0]!.tradeName)
  await scan(codeOf(10))
  expect(await seen()).toEqual([''])
})

test('LBL-01/S35 of two lines of one drug each has its own, also with two bills that change places, and after the payment', async () => {
  await openWithPrices()
  await scan(codeOf(1))
  await twice()
  await writeAt(0, 'ขนาดบรรทัดหนึ่ง')
  await writeAt(1, 'ขนาดบรรทัดสอง')
  await takeOut(goods[0]!.tradeName)
  await park()
  for (const id of [1, 10]) await scan(codeOf(id))
  await writeAt(0, 'ขนาดของบิลสอง')
  await takeOut(goods[0]!.tradeName)
  await bringBack(simple!.tradeName)
  expect(await seen()).toEqual(['ขนาดบรรทัดหนึ่ง', 'ขนาดบรรทัดสอง'])
  await bringBack(full!.tradeName)
  expect(await seen()).toEqual(['ขนาดของบิลสอง'])
  await bringBack(simple!.tradeName)
  await press('F4')
  await press('Enter')
  await shows(() => expect(button('เริ่มบิลใหม่')).toBeDefined())
  await pass(300)
  await click(button('ฉลากยา')!)
  await shows(() => expect(doses().map(({ value }) => value)).toEqual(['ขนาดบรรทัดหนึ่ง', 'ขนาดบรรทัดสอง']))
})

const lost = 'ไม่ได้ใช้ข้อความที่แก้ไว้ของยานี้'
test('LBL-01/S36 with a line of the same drug that did not come back nobody knows whose the text is: it is not used, and the drug says so until somebody writes', async () => {
  await openWithPrices()
  await scan(codeOf(10))
  await twice()
  await writeAt(0, 'ขนาดของอีกยา')
  await writeAt(1, 'ขนาดบรรทัดที่หายไป')
  await park()
  const { db } = openStore()
  await db.table('carts').toCollection().modify((row: { cart: { lines: { quantity: unknown }[] } }) => { row.cart.lines[1]!.quantity = 'x' })
  db.close()
  await bringBack(simple!.tradeName)
  await openAll()
  expect(doses().map(({ value }) => value)).toEqual(['ขนาดของอีกยา', ''])
  expect([section(full!.tradeName).includes(lost), section(simple!.tradeName).includes(lost)]).toEqual([false, true])
  await choose(doses()[1]!, 'ขนาดที่เขียนใหม่')
  expect(box().textContent).not.toContain(lost)
})

test('LBL-01/S36 a line that went into another one with its unit says that its text is not used', async () => {
  await openTill()
  for (const code of [codeOf(10), codeOf(20), codeOf(20, 2)]) await scan(code)
  await writeAt(1, 'ขนาดบรรทัดที่หายไป')
  const unit = find<HTMLSelectElement>(`select[aria-label^="หน่วยของ ${simple!.tradeName}"]`)
  await act(async () => unit.focus())
  await choose(unit, '201')
  await act(async () => find('[role=combobox]').focus())
  await openAll()
  expect(doses().map(({ value }) => value)).toEqual(['', ''])
  expect([section(full!.tradeName).includes(lost), section(simple!.tradeName).includes(lost)]).toEqual([false, true])
})

test('LBL-01/S37 another one takes the drug as soon as somebody says so the first time, when they go back, and when they ask a new one: nothing of the labels stays', async () => {
  await openTill()
  for (const id of [10, 20]) await scan(codeOf(id))
  for (const choice of ['ซื้อให้คนอื่น', 'คนที่มาซื้อ']) {
    await typeOf()
    expect(await typedNow()).toEqual(['ผู้รับลับสมมติ', '40', '', 'ขนาดลับสมมติ'])
    await toHistory()
    await click(who(choice))
    await press('Escape')
    expect(await typedNow(), choice).toEqual(nothing)
  }
  // Nobody answered anything yet: what stands in the field is no age.
  await typeOf()
  await toHistory()
  await write('อายุ (ปี)', '200')
  await click(button('เริ่มถามคนใหม่')!)
  await press('Escape')
  expect(await typedNow()).toEqual(nothing)
})

test('LBL-01/S37 an age that is only taken out of the history leaves the text, to be read again', async () => {
  await openTill()
  for (const id of [10, 20]) await scan(codeOf(id))
  await toHistory()
  await write('อายุ (ปี)', '30')
  await press('Escape')
  await writeAt(1, 'ขนาดลับสมมติ')
  await toHistory()
  await click(who('ไม่ทราบ'))
  await click(who('ยังไม่ได้ถาม'))
  await press('Escape')
  await openAll()
  expect([doses()[1]!.value, field('อายุ (ปี)')!.value, box().textContent.includes('อ่านทวนว่า')]).toEqual(['ขนาดลับสมมติ', '', true])
})

/** Somebody was asked, and the label says something else. */
async function askedAndTyped() {
  for (const id of [10, 20]) await scan(codeOf(id))
  await toHistory()
  await write('อายุ (ปี)', '30')
  await press('Escape')
  await typeOf('31')
  expect(await typedNow()).toEqual(['ผู้รับลับสมมติ', '31', '', 'ขนาดลับสมมติ'])
}
test('LBL-01/S38 what was typed goes with the answers that became too old, of a bill that waits and of one on the screen', async () => {
  await openTill()
  await askedAndTyped()
  await park()
  vi.setSystemTime(Date.now() + longAfter)
  await pass(15_000)
  await bringBack(simple!.tradeName)
  expect(document.body.textContent).toContain('คำตอบเดิมถูกล้างแล้ว')
  expect(await typedNow()).toEqual(nothing)
  await takeOut(simple!.tradeName)
  await takeOut(full!.tradeName)
  await askedAndTyped()
  vi.setSystemTime(Date.now() + longAfter)
  await pass(15_000)
  expect(await typedNow()).toEqual(nothing)
})

test('LBL-01/S38 labels that are open as the answers go are empty at once, and typing on brings nothing back', async () => {
  await openTill()
  await askedAndTyped()
  await openAll()
  vi.setSystemTime(Date.now() + longAfter)
  await pass(15_000)
  expect([field('ชื่อผู้รับยา')!.value, field('อายุ (ปี)')!.value, ...doses().map(({ value }) => value)]).toEqual(nothing)
  await choose(doses()[0]!, 'ขนาดใหม่')
  await press('Escape')
  expect(await typedNow()).toEqual(['', '', 'ขนาดใหม่', ''])
})

test('LBL-01/S38 an answer that comes just as the ones before it are too old is of somebody new', async () => {
  await openTill()
  await askedAndTyped()
  await toHistory()
  vi.setSystemTime(Date.now() + longAfter)
  // Before the page looked at the clock by itself.
  await act(async () => who('ไม่ทราบ').click())
  await press('Escape')
  expect(await typedNow()).toEqual(nothing)
})

const rename = async (to: string) => { await act(async () => field('ชื่อผู้รับยา')!.focus()); await write('ชื่อผู้รับยา', to); await act(async () => field('อายุ (ปี)')!.focus()) }
const again = 'อ่านทวนว่ายังใช้กับคนนี้ได้: ขนาด'
test('LBL-01/S39 another name in the labels asks to read the text again, and the first one does not', async () => {
  await openTill()
  for (const id of [10, 20]) await scan(codeOf(id))
  await openAll()
  await choose(doses()[1]!, 'ขนาดลับสมมติ')
  await rename('ผู้รับสมมติ หนึ่ง')
  expect(box().textContent).not.toContain('อ่านทวนว่า')
  await rename('ผู้รับสมมติ สอง')
  expect([section(full!.tradeName).includes(again), section(simple!.tradeName).includes(again)]).toEqual([false, true])
  await press('Escape')
  await openAll()
  expect(section(simple!.tradeName)).toContain(again)
  await rename('ผู้รับสมมติ หนึ่ง')
  expect(box().textContent).not.toContain('อ่านทวนว่า')
  await rename('ผู้รับสมมติ สอง')
  await click(button('ทวนแล้ว')!)
  expect([box().textContent.includes('อ่านทวนว่า'), doses()[1]!.value]).toEqual([false, 'ขนาดลับสมมติ'])
})

test('LBL-01/S40 a barcode that is scanned into a field that has to be read again leaves the text and the notice as they were', async () => {
  await openTill()
  for (const id of [10, 20]) await scan(codeOf(id))
  await openAll()
  await choose(doses()[1]!, 'ขนาดลับสมมติ')
  await write('อายุ (ปี)', '8')
  await act(async () => doses()[1]!.focus())
  await scan(codeOf(1))
  expect([doses()[1]!.value, section(simple!.tradeName).includes(again)]).toEqual(['ขนาดลับสมมติ', true])
  await choose(doses()[1]!, 'ขนาดที่เขียนใหม่')
  expect(box().textContent).not.toContain(again)
})

test('LBL-01/S41 a label with a note does not only say that it is ready, and one without does', async () => {
  await keep([{ ...adult, note: 'หมายเหตุสมมติ' }])
  await openTill()
  await scan(codeOf(20))
  await openAll()
  await shows(() => expect(section(simple!.tradeName)).toContain('พร้อมพิมพ์ · อ่านหมายเหตุก่อน'))
  await click(button('พิมพ์')!)
  expect(out).toHaveLength(1)
  await choose(field('ข้อความจาก')!, '')
  for (const name of ['ใช้สำหรับ', 'ขนาด', 'ความถี่']) await write(name, 'ที่เขียนเอง')
  expect([section(simple!.tradeName).includes('พร้อมพิมพ์'), section(simple!.tradeName).includes('อ่านหมายเหตุก่อน')]).toEqual([true, false])
})

const some = { warnings: [{ id: 5, text: 'ห้ามขับรถสมมติ' }, { id: 6, text: 'งดนมสมมติ' }], phrases: [{ code: 'PHR-1', part: 'warning' as const, text: 'ง่วงสมมติ', marks: [] }, { code: 'PHR-2', part: 'storage' as const, text: 'ใช้ใน {n} วันสมมติ', marks: ['n'] }] }
const warningOf = (name: string) => { const its = [...find(`section[aria-label="${name}"]`).querySelectorAll('label')].find((each) => each.textContent === 'คำเตือน')!; return document.getElementById(its.htmlFor) as HTMLInputElement }
const isPicking = () => !!box().querySelector('h2')?.textContent.startsWith('คำเตือน: ')
const pickFor = async (name: string) => { await click(button(`เลือกคำเตือน ${name}`)!); await shows(() => expect(isPicking()).toBe(true)) }
const tick = async (...names: string[]) => { for (const name of names) await click([...box().querySelectorAll('li')].find((each) => each.querySelector('label')!.textContent === name)!.querySelector<HTMLElement>('input[type=checkbox]')!) }
const put = async () => { await click(button('ใส่ในช่อง')!); await shows(() => expect(isPicking()).toBe(false)) }

test('LBL-05/S13 LBL-05/S14 LBL-05/S15 LBL-05/S16 warnings go in the field of that drug alone, in the order of ticking, after what is there and none twice, without the server', async () => {
  toTick = some
  await keep([adult])
  const asked = vi.fn<() => never>(() => { throw new TypeError('no net') })
  vi.stubGlobal('fetch', asked)
  await open(billOf(ofFull!, ofSimple!))
  expect(warningOf(simple!.tradeName).value).toBe('คำเตือนสมมติ')
  await pickFor(simple!.tradeName)
  expect([...box().querySelectorAll('ul')].map((each) => [each.getAttribute('aria-label'), each.querySelectorAll('li').length, each.querySelectorAll('input:checked').length])).toEqual([['คำเตือนของร้าน', 2, 0], ['ข้อความสำเร็จรูป', 2, 0]])
  expect(box().textContent).toMatch(/เภสัชกรใส่เอง.*ยังไม่ตรวจ/)
  expect([...box().querySelectorAll('button')].filter((each) => /เก็บเป็น|เลิกใช้/.test(each.getAttribute('aria-label') ?? each.textContent))).toEqual([])
  await click(button('ใส่ในช่อง')!)
  expect([isPicking(), box().textContent.includes('ติ๊กข้อความก่อน')]).toEqual([true, true])
  await tick('ใช้ใน … วันสมมติ', 'งดนมสมมติ')
  await click(button('ใส่ในช่อง')!)
  expect(isPicking()).toBe(true)
  await write('ตัวเลข', '7')
  await put()
  expect([warningOf(simple!.tradeName).value, warningOf(full!.tradeName).value]).toEqual(['คำเตือนสมมติ ใช้ใน 7 วันสมมติ งดนมสมมติ', 'คำเตือนสมมติ'])
  await choose(warningOf(simple!.tradeName), 'ไม่ง่วงสมมติ ใช้ใน 7 วันสมมติ  งดนมสมมติ ')
  await pickFor(simple!.tradeName)
  expect([...box().querySelectorAll('li')].map((each) => each.textContent.includes('อยู่ในช่องนี้แล้ว'))).toEqual([false, true, false, false])
  await tick('ง่วงสมมติ', 'ใช้ใน … วันสมมติ')
  await write('ตัวเลข', '7')
  await put()
  await click(button('พิมพ์ทั้งหมด 2 ดวง')!)
  expect([warningOf(simple!.tradeName).value, out[0]![1]!.includes('งดนมสมมติ ง่วงสมมติ'), out[0]![0]!.includes('ง่วงสมมติ'), asked.mock.calls]).toEqual(['ไม่ง่วงสมมติ ใช้ใน 7 วันสมมติ  งดนมสมมติ ง่วงสมมติ', true, false, []])
})

test('LBL-05/S17 LBL-05/S24 a device without the list says so, only that box closes with Escape, and typing works', async () => {
  await open(billOf(ofSimple!))
  await pickFor(simple!.tradeName)
  expect([box().textContent.includes('เครื่องนี้ยังไม่มีรายการคำเตือน'), button('ใส่ในช่อง')]).toEqual([true, undefined])
  await press('Escape')
  await shows(() => expect(isPicking()).toBe(false))
  await write('คำเตือน', 'พิมพ์เองสมมติ')
  expect(label(simple!.tradeName).textContent).toContain('พิมพ์เองสมมติ')
})

test('LBL-05/S18 LBL-05/S19 what was put in stays with its label, also when the device gets a list without it', async () => {
  toTick = some
  await keep([adult, someLabel('OTHER', { ...none, name: 'อีกฉบับ' })])
  await open(billOf(ofSimple!))
  await choose(field('ข้อความจาก')!, 'ADULT')
  await pickFor(simple!.tradeName)
  await tick('งดนมสมมติ')
  await put()
  toTick = { ...some, warnings: [] }
  const opened = openStore()
  await opened.db.table('labels').where('key').equals('labels 1').modify({ toTick })
  opened.db.close()
  await pickFor(simple!.tradeName)
  await shows(() => expect(box().querySelectorAll('li')).toHaveLength(2))
  await press('Escape')
  await shows(() => expect(isPicking()).toBe(false))
  const seenOf = async (code: string) => { await choose(field('ข้อความจาก')!, code); return field('คำเตือน')!.value }
  expect([await seenOf('OTHER'), await seenOf('ADULT')]).toEqual(['คำเตือนสมมติ', 'คำเตือนสมมติ งดนมสมมติ'])
})

test('LBL-05/S20 LBL-05/S21 LBL-05/S23 before the payment: a scan over the box ticks and adds nothing, what has to be read again still has, and it is there after the payment too', async () => {
  toTick = some
  await keep([adult])
  await openTill()
  await scan(codeOf(20))
  await seeLabels()
  await write('คำเตือน', 'พิมพ์เองสมมติ')
  await write('อายุ (ปี)', '30')
  await pickFor(simple!.tradeName)
  await tick('งดนมสมมติ')
  const search = field('ค้นข้อความสำเร็จรูป')!
  await act(async () => search.focus())
  await scan(codeOf(10))
  expect([isPicking(), search.value, box().querySelectorAll('input:checked').length]).toEqual([true, '', 1])
  await act(async () => button('ใส่ในช่อง')!.focus())
  await scan(codeOf(10))
  expect(isPicking()).toBe(true)
  await put()
  const isToRead = () => box().textContent.includes('อ่านทวนว่ายังใช้กับคนนี้ได้: คำเตือน')
  expect([field('คำเตือน')!.value, isToRead(), ofLine('ฉลากยา', full!.tradeName)]).toEqual(['พิมพ์เองสมมติ งดนมสมมติ', true, undefined])
  await press('Escape')
  await press('F4')
  await press('Enter')
  await shows(() => expect(button('เริ่มบิลใหม่')).toBeDefined())
  await pass(300)
  await click(button('ฉลากยา')!)
  await shows(() => expect(field('คำเตือน')?.value).toBe('พิมพ์เองสมมติ งดนมสมมติ'))
  await pickFor(simple!.tradeName)
  await tick('ห้ามขับรถสมมติ')
  await put()
  expect([field('คำเตือน')!.value, isToRead()]).toEqual(['พิมพ์เองสมมติ งดนมสมมติ ห้ามขับรถสมมติ', true])
})

test('LBL-05/S22 nothing that is typed, pasted or put in is cut off: it says how much is too much, and only that label waits', async () => {
  toTick = some
  const long = 'ย'.repeat(301)
  await keep([{ ...adult, lines: [...adult.lines.slice(0, 3), line('warning', long)] }])
  await open(billOf(ofFull!, ofSimple!))
  await click(button('พิมพ์ทั้งหมด 2 ดวง')!)
  expect(out).toHaveLength(1) // nobody changed it
  await choose(warningOf(full!.tradeName), 'ย'.repeat(295))
  await pickFor(full!.tradeName)
  await tick('งดนมสมมติ')
  await put()
  const its = warningOf(full!.tradeName)
  expect([its.maxLength, its.value.endsWith('ย งดนมสมมติ'), described(its).join()]).toEqual([-1, true, expect.stringContaining('ยาว 305 ตัวอักษร เกินไป 5')])
  await click(button('พิมพ์ทั้งหมด 2 ดวง')!)
  await click(button(`พิมพ์ดวงนี้ ${full!.tradeName}`)!)
  expect(out).toHaveLength(1)
  await click(button(`พิมพ์ดวงนี้ ${simple!.tradeName}`)!)
  await choose(its, 'สั้นสมมติ')
  await write('ชื่อผู้รับยา', 'น'.repeat(101))
  expect([field('ชื่อผู้รับยา')!.maxLength, described(field('ชื่อผู้รับยา')!).join()]).toEqual([-1, expect.stringContaining('เกินไป 1')])
  await click(button('พิมพ์ทั้งหมด 2 ดวง')!)
  await write('ชื่อผู้รับยา', 'น'.repeat(100))
  await click(button('พิมพ์ทั้งหมด 2 ดวง')!)
  expect(out.map((each) => each.length)).toEqual([2, 1, 2])
})

const firstIs = (code: string) => ({ chosen: [{ code, audience: 'any' as const, symptom: null, version: 1 }] })
const putIn = async (name: string, ...names: string[]) => { await pickFor(name); await tick(...names); await put() }
const isSaid = (name: string) => section(name).includes('คำเตือนที่ใส่ยังไม่ตรวจ')
test.each([[['งดนมสมมติ เด็กเล็ก', 'งดนมสมมติ']], [['งดนมสมมติ', 'งดนมสมมติ เด็กเล็ก']]])('LBL-05/S25 LBL-05/S26 all that is ticked is on the label, also what is a part of another one: %s. Of the shop alone nothing is said', async (names) => {
  toTick = { ...some, warnings: [...some.warnings, { id: 7, text: 'งดนมสมมติ เด็กเล็ก' }] }
  await keep([adult])
  await open(billOf(ofFull!, ofSimple!))
  await putIn(simple!.tradeName, ...names)
  expect([warningOf(simple!.tradeName).value, isSaid(simple!.tradeName)]).toEqual([`คำเตือนสมมติ ${names.join(' ')}`, false])
})

test('LBL-05/S26 a phrase that nobody checked is told of for that drug until it is gone, also after the payment, and never on the label', async () => {
  toTick = some
  await keep([adult])
  await openTill()
  for (const id of [10, 20]) await scan(codeOf(id))
  await openAll()
  await putIn(simple!.tradeName, 'งดนมสมมติ', 'ง่วงสมมติ')
  expect([isSaid(full!.tradeName), isSaid(simple!.tradeName), label(simple!.tradeName).textContent.includes('ยังไม่ตรวจ')]).toEqual([false, true, false])
  await press('Escape')
  await takeOut(full!.tradeName) // so the line has another number in the bill
  for (const key of ['F4', 'Enter']) await press(key)
  await shows(() => expect(button('เริ่มบิลใหม่')).toBeDefined())
  await pass(300)
  await click(button('ฉลากยา')!)
  await shows(() => expect(isSaid(simple!.tradeName)).toBe(true))
  await choose(warningOf(simple!.tradeName), 'งดนมสมมติ')
  expect(isSaid(simple!.tradeName)).toBe(false)
})

test('LBL-05/S27 LBL-05/S28 what was put in a field that is to be read again stays when the shop chooses another label, and the Enter of a slow scanner puts nothing in', async () => {
  toTick = some
  await keep(['FIRST', 'SECOND'].map((code) => someLabel(code, { ...none, name: code, lines: [line('warning', `คำเตือนสมมติ ${code}`)] })), firstIs('FIRST'))
  await open(billOf(ofSimple!))
  await write('คำเตือน', 'พิมพ์เองสมมติ')
  await write('อายุ (ปี)', '30')
  await pickFor(simple!.tradeName)
  await tick('งดนมสมมติ')
  await write('ค้นข้อความสำเร็จรูป', codeOf(20))
  await act(async () => field('ค้นข้อความสำเร็จรูป')!.focus())
  await pass(300)
  await press('Enter')
  expect(isPicking()).toBe(true)
  await put()
  const opened = openStore()
  await opened.db.table('labels').where('key').equals('labels 1').modify((kept: { products: object[] }) => { kept.products = kept.products.map((each) => ({ ...each, ...firstIs('SECOND') })) })
  opened.db.close()
  await settled()
  expect([texts()!.value, field('คำเตือน')!.value, box().textContent.includes('อ่านทวนว่ายังใช้กับคนนี้ได้: คำเตือน')]).toEqual(['FIRST', 'พิมพ์เองสมมติ งดนมสมมติ', true])
})

test('LBL-05/S29 the answers go while somebody ticks: the box goes too, and nothing of it is for the next one', async () => {
  toTick = some
  await keep([someLabel('ANY', { ...none, lines: [line('warning', 'คำเตือนสมมติ')] })])
  await openTill()
  await askedAndTyped()
  await openAll()
  await pickFor(simple!.tradeName)
  await tick('งดนมสมมติ')
  vi.setSystemTime(Date.now() + longAfter)
  await pass(15_000)
  await shows(() => expect(isPicking()).toBe(false))
  expect(warningOf(simple!.tradeName).value).not.toContain('งดนม')
})

/** What this device keeps of the labels that were printed. */
async function printed<T>(look: (store: ReturnType<typeof printStore>, rows: { id: string; bill: string; no?: string; print?: { isBeforeSale: boolean; sheet: { person: object | null; staffId: number | null }; labels: { drug: string; dose: string | null; quantity: string | null; edited: string[]; isReprint: boolean; line: number | null }[] } }[]) => T | Promise<T>) {
  const opened = openStore()
  try { return await look(printStore(opened), await opened.db.table('printed').toArray()) } finally { opened.db.close() }
}

test('LBL-04/S23 what is on the paper is kept before the page to print on opens, no more than that, and a browser that refuses printed nothing', async () => {
  await keep([adult])
  await open(billOf(ofFull!, ofSimple!), { taker: { name: 'ผู้รับสมมติ', age: { years: 30, months: null } } })
  await choose(fieldOf(simple!.tradeName, 'ขนาด'), 'ขนาดที่พิมพ์เอง')
  let there: Promise<number> | undefined
  print.mockImplementation(() => { dispatchEvent(new Event('beforeprint')); there = printed((_, rows) => rows.length) })
  await click(button(`พิมพ์ดวงนี้ ${simple!.tradeName}`)!)
  expect(await there).toBe(1)
  await printed((_, rows) => expect(rows).toMatchObject([{ bill: 'b1', print: { isBeforeSale: false, sheet: { shopName: 'ร้านสมมติ', shopAddress: '1 ถนนสมมติ', shopPhone: '0812345678', day: '30 ธ.ค. 2569', pharmacist: 'เภสัชกรสมมติ 3', person: { name: 'ผู้รับสมมติ', years: 30, months: null } },
    labels: [{ line: 2, drug: simple!.tradeName, generic: null, quantity: '2 แผง', usedFor: 'อาการสมมติ', dose: 'ขนาดที่พิมพ์เอง', frequency: 'ความถี่สมมติ', meal: null, warning: 'คำเตือนสมมติ', edited: ['dose'], code: 'ADULT', release: adult.release, isChecked: adult.isChecked, isReprint: false }] } }]))
  expect(box().textContent).not.toContain('จะไม่อยู่กับบิล')
  print.mockImplementation(() => {})
  await click(button('พิมพ์ทั้งหมด 2 ดวง')!)
  await shows(() => printed((_, rows) => expect(rows).toHaveLength(1)))
})

test('LBL-04/S24 what cannot be kept is printed all the same, and it says that it will not be with the bill', async () => {
  await keep([adult])
  await open(billOf(ofFull!))
  const { transaction } = IDBDatabase.prototype
  vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (this: IDBDatabase, names, mode, options) { if (mode === 'readwrite') throw new DOMException('', 'UnknownError'); return transaction.call(this, names, mode, options) })
  await click(button('พิมพ์')!)
  expect([out.length, box().textContent.includes('ฉลากที่พิมพ์ครั้งนี้จะไม่อยู่กับบิล')]).toEqual([1, true])
})

test('LBL-04/S26 LBL-04/S28 printed before and after the payment it is of that bill and of whoever is here, and one that the server refuses is told with the number alone until somebody saw it', async () => {
  await openTill()
  await scan(codeOf(20))
  await seeLabels()
  await write('ชื่อผู้รับยา', 'ผู้รับลับสมมติ')
  await click(button('พิมพ์')!)
  await press('Escape')
  await press('F4')
  await press('Enter')
  await shows(() => expect(button('เริ่มบิลใหม่')).toBeDefined())
  await pass(300)
  await click(button('ฉลากยา')!)
  await shows(() => expect(field('ขนาด')).toBeDefined())
  await click(button('พิมพ์')!)
  await printed(async (store, rows) => {
    const both = rows.toSorted((a, b) => Number(b.print!.isBeforeSale) - Number(a.print!.isBeforeSale))
    expect(both).toMatchObject([true, false].map((isBeforeSale) => ({ bill: rows[0]!.bill, print: { isBeforeSale, sheet: { staffId: people[0]!.id, person: { name: 'ผู้รับลับสมมติ' } }, labels: [{ line: isBeforeSale ? null : 1, isReprint: !isBeforeSale }] } })))
    await store.toSend()
    await store.answered([{ id: both[0]!.id, text: '' }], ['refused'])
  })
  await press('Escape')
  await press('Enter')
  await shows(() => expect(document.body.textContent).toMatch(/มีฉลากของบิล 1 ใบที่ไม่ได้ไปอยู่กับบิลในระบบ.*\(RX-/))
  expect(document.body.textContent).not.toContain('ผู้รับลับ')
  await click(button('รับทราบ')!)
  await shows(() => expect(document.body.textContent).not.toContain('ที่ไม่ได้ไปอยู่กับบิล'))
})

test('LBL-04/S46 the page to sell on says of how many bills labels went with the data of the shop, until somebody knows', async () => {
  localStorage.setItem(lostLabels, '2')
  await openTill()
  const title = 'ฉลากที่พิมพ์แล้วของบิล 2 ใบไม่ได้ไปอยู่กับบิลในระบบ'
  await shows(() => expect(document.body.textContent).toContain(title))
  await click(button('รับทราบ')!)
  expect([document.body.textContent.includes(title), localStorage.getItem(lostLabels)]).toEqual([false, null])
})

test('CUS-02/S52 the page to sell on says how many added customers went, also to who only hears it, until somebody knows', async () => {
  localStorage.setItem(lostCustomers, '2')
  await openTill()
  const title = 'ลูกค้าที่เพิ่มที่เครื่องนี้ 2 รายหายไปก่อนถึงเซิร์ฟเวอร์'
  const isRead = () => [...document.querySelectorAll('.sr-only[role=status]')].some((each) => each.textContent.includes(title))
  await shows(() => expect([isRead(), document.body.textContent.includes('ค้นชื่อก่อน')]).toEqual([true, true]))
  await click(button('รับทราบ')!)
  expect([document.body.textContent.includes(title), localStorage.getItem(lostCustomers)]).toEqual([false, null])
})

test('LBL-04/S50 the open page to sell on says so at once when the labels go', async () => {
  await openTill()
  const opened = openStore()
  await opened.db.table('printed').add({ id: 'one', bill: 'made-up-1', spots: [], text: '{}' })
  await saleStore(opened).belongTo({ shopId: 1, deviceId: 2 })
  opened.db.close()
  await shows(() => expect(document.body.textContent).toContain('ฉลากที่พิมพ์แล้วของบิล 1 ใบไม่ได้ไปอยู่กับบิลในระบบ'))
})

test.each([['ก ลับสมมติ', true], [null, undefined]])('LBL-04/S51 a label without a name only says whether its cart had one: %s', async (receiver, isNamed) => {
  await keep([adult])
  await mount(<CartLabels sale={{ cart: { id: 'c1', receiver, lines: [inCart(4, 10)] }, names: new Map(), result: { stops: [] } } as unknown as Sale} set={set} bills={openBills()} only={undefined} now={() => at} focusAfter={() => null} onClose={() => {}} />)
  await shows(() => expect(field('ขนาด')!.value).not.toBe(''))
  await write('ชื่อผู้รับยา', '')
  await click(button('พิมพ์')!)
  await shows(() => printed((_, rows) => expect([rows.map((r) => (r as { isNamed?: true }).isNamed), JSON.stringify(rows).includes('ลับสมมติ')]).toEqual([[isNamed], false])))
})

test('LBL-04/S27 the box for warnings goes with whoever it was for, also when nothing was typed in the labels', async () => {
  toTick = some
  await keep([adult])
  await openTill()
  await scan(codeOf(20))
  await toHistory()
  await act(async () => who('ไม่ทราบ').click())
  await press('Escape')
  await seeLabels()
  expect(field('อายุ (ปี)')!.value).toBe('')
  await pickFor(simple!.tradeName)
  vi.setSystemTime(Date.now() + longAfter)
  await pass(15_000)
  await shows(() => expect(isPicking()).toBe(false))
})

const paper = () => find('.paper').textContent
test('LBL-04/S39 LBL-04/S23 the paper is only what is on the screen: with another word, name, age or label there is none until somebody presses again', async () => {
  await keep([adult, { ...adult, code: 'TWIN' }])
  await open(billOf(ofSimple!, ofFull!))
  await choose(field('ข้อความจาก')!, 'ADULT')
  const no = 'ยังไม่ใช่ฉลาก'
  const [how, dose] = ['ข้อความจาก', 'ขนาด'].map((words) => () => fieldOf(simple!.tradeName, words))
  for (const [what, value, then] of [[dose, 'ขนาดแก้แล้ว', undefined], [() => field('ชื่อผู้รับยา')!, 'ผู้รับสอง', ''], [() => field('อายุ (ปี)')!, '40', ''], [how, 'TWIN', 'ADULT']] as const) {
    await click(button(`พิมพ์ดวงนี้ ${simple!.tradeName}`)!)
    expect(paper()).toContain(simple!.tradeName)
    const was = what!().value
    await choose(what!(), value)
    expect(paper()).toContain(no)
    await choose(what!(), then ?? was)
    expect(paper()).toContain(no)
  }
  // Another drug is another label.
  await click(button(`พิมพ์ดวงนี้ ${simple!.tradeName}`)!)
  await choose(fieldOf(full!.tradeName, 'ขนาด'), 'ของอีกดวง')
  expect(paper()).toContain(simple!.tradeName)
  await click(button(`พิมพ์ดวงนี้ ${full!.tradeName}`)!)
  expect([paper().includes('ของอีกดวง'), paper().includes(simple!.tradeName)]).toEqual([true, false])
  // Changed between the press and the page to print on: neither printed nor kept.
  const [before, kept] = [print.mock.calls.length, await printed((_, rows) => rows.length)]
  const { transaction } = IDBDatabase.prototype
  let isIn = false
  vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (this: IDBDatabase, names, mode, options) {
    if (!isIn && mode === 'readwrite' && [names].flat().includes('printed')) { isIn = true; void choose(fieldOf(full!.tradeName, 'ขนาด'), 'แก้ระหว่างรอ') }
    return transaction.call(this, names, mode, options)
  })
  await click(button(`พิมพ์ดวงนี้ ${full!.tradeName}`)!)
  await shows(() => expect(box().textContent).toContain('ยังไม่ได้พิมพ์ เพราะข้อมูลบนฉลากเปลี่ยน'))
  expect([isIn, print.mock.calls.length, paper().includes(no)]).toEqual([true, before, true])
  await shows(async () => expect(await printed((_, rows) => rows.length)).toBe(kept))
})
