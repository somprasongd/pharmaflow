// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import type { PayChannel, PayChannelToSave } from '@/api/api.gen.schemas'
import { firstChannels } from '@/local/sale-data'
import { choose, click, described, find, mount, press } from '@/ui/testing'
import { SettingsPage } from './settings-page'

// The page with a server that is made up, and saves as the real one does. Every name is made up too.
type Refused = { status: number; code: string; message: string; fields?: { field: string; message: string }[] }
/** lost: it was saved, and no answer came. dead: it was not. */
type Fate = 'lost' | 'dead' | Refused
let rounding: { value: string; version: number }
let channels: PayChannel[]
let mayManage: boolean
/** For the next saves, in their order. */
let fates: (Fate | undefined)[]
let isListDead: boolean
let sent: Partial<PayChannelToSave>[]
let asked: string[]
const at = (id: number, name: string, more: Partial<PayChannel> = {}): PayChannel => ({ id, name, method: 'transfer', needsReference: false, promptpayId: null, isRetired: false, version: 1, ...more })
const bank = at(1, 'ธนาคารสมมติ', { needsReference: true })
const wallet = at(2, 'กระเป๋าสมมติ', { method: 'other' })

function keep({ id, version, promptpayId, ...rest }: PayChannelToSave): Refused | undefined {
  const now = channels.find((each) => (id ? each.id === id : each.version === 1 && each.name === rest.name))
  const its = { ...rest, promptpayId: (promptpayId ?? (id && now?.promptpayId)) || null }
  if (now && JSON.stringify({ ...now, ...its }) === JSON.stringify(now)) return undefined
  if (id && now?.version !== version) return { status: 409, code: 'changed', message: 'มีคนแก้ไปก่อน' }
  if (!its.isRetired && channels.some((each) => each.id !== id && !each.isRetired && each.name === its.name)) return { status: 409, code: 'name_used', message: 'มีช่องทางชื่อนี้ที่ใช้อยู่แล้ว ใช้ชื่ออื่น' }
  if (id) channels = channels.map((each) => (each.id === id ? { ...each, ...its, version: each.version + 1 } : each))
  else channels = [...channels, { ...its, id: channels.length + 1, version: 1 }]
  return undefined
}
const reply = (status: number, data?: unknown) => new Response(data === undefined ? null : JSON.stringify(data), { status })
beforeEach(() => {
  rounding = { value: '0', version: 0 }
  channels = [bank, wallet]
  mayManage = true
  fates = []
  isListDead = false
  sent = []
  asked = []
  vi.stubGlobal('fetch', async (path: string, { body }: RequestInit) => {
    asked.push(path)
    const given = body ? JSON.parse(String(body)) as object : {}
    if (path === '/api/settings') return reply(200, { theme: 'mangosteen', colorMode: { value: 'light', isSet: false, version: 0 }, ...(mayManage && { shop: [{ key: 'cash_rounding', isSet: true, ...rounding }] }) })
    if (path === '/api/settings/change') { rounding = { value: (given as typeof rounding).value, version: rounding.version + 1 }; return reply(204) }
    if (path === '/api/cutoff-plan') return reply(200, { mode: 'cut', countMinutes: 30, times: [], version: 0 })
    if (path === '/api/pay-channels' && !isListDead) return reply(200, channels)
    if (path !== '/api/pay-channels/save') throw new TypeError('Failed to fetch')
    sent.push(given)
    const fate = fates.shift()
    if (fate === 'dead') throw new TypeError('Failed to fetch')
    const refused = typeof fate === 'object' ? fate : keep(given as PayChannelToSave)
    if (fate === 'lost') throw new TypeError('Failed to fetch')
    return refused ? reply(refused.status, refused) : reply(204)
  })
})

const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 30)) })
let client: QueryClient
async function open(isSale = true) {
  client = new QueryClient()
  const show = await mount(<QueryClientProvider client={client}><SettingsPage title="ร้าน เครื่อง และระบบ" /></QueryClientProvider>)
  await settle()
  if (isSale) await push('การขาย')
  return show
}
const all = (selector: string, within: ParentNode = document) => [...within.querySelectorAll<HTMLElement>(selector)].filter((each) => !each.closest('[hidden]'))
const named = (name: string) => {
  const found = all('button, [role=tab], [role=radio], [role=dialog] label').findLast((each) => each.getAttribute('aria-label') === name || each.textContent === name)
  if (!found) throw new Error(`no ${name} in ${document.body.textContent}`)
  return found
}
async function push(...names: string[]) { for (const name of names) { await act(async () => named(name).focus()); await click(named(name)); await settle() } }
const page = () => all('section').map((each) => each.textContent).join('\n')
const dialog = () => document.querySelector('[role=dialog]')?.textContent ?? ''
const rows = (label: string) => all(`[aria-label="${label}"] tbody tr`).map((each) => all('td, th', each).slice(0, 3).map((cell) => cell.textContent.replace(/^(วิธี|เลขอ้างอิง)(?=.)/, '')))
const name = () => find<HTMLInputElement>('[role=dialog] input:not([type=radio]):not([type=checkbox]):not([aria-hidden])')
const first = 'ตั้งพร้อมเพย์ โอนเงิน และบัตร'
const later = 'เครื่องขายได้ค่าใหม่เมื่อดึงข้อมูลครั้งถัดไป'

test('PAY-05/S30 PAY-05/S32 rounding: an example of each choice before it is saved, and what tills do with it is said once', async () => {
  await open()
  expect(page()).toContain('ปัดลงอย่างเดียว')
  expect(page()).toContain('ยอดบิลไม่เปลี่ยน')
  for (const [choice, pays] of [['0.25 บาท', '100.75'], ['0.50 บาท', '100.50'], ['ไม่ปัด (ค่าเริ่มต้น)', '100.90'], ['1 บาท', '100.00']] as const) {
    await push(choice)
    expect(page()).toContain(`บิล 100.90 บาท ลูกค้าจ่ายเงินสด ${pays} บาท`)
  }
  expect(asked).not.toContain('/api/settings/change')
  await push('บันทึก การปัดเศษเงินสด')
  expect([rounding.value, page().includes(later), page().includes('อาจเข้าคิวตรวจ')]).toEqual(['100', true, true])
  // The same value again, and then another choice.
  await push('บันทึก การปัดเศษเงินสด')
  expect([page().includes('บันทึกแล้ว'), page().includes('อาจเข้าคิวตรวจ')]).toEqual([true, false])
  await push('0.25 บาท', 'บันทึก การปัดเศษเงินสด', '1 บาท')
  expect(page()).not.toContain('อาจเข้าคิวตรวจ')
})
test('PAY-05/S31 a step that this page does not know is shown as it is, and not as no rounding', async () => {
  rounding.value = '10'
  await open()
  expect([named('ค่า “10” ที่หน้านี้ไม่รู้จัก').getAttribute('aria-checked'), named('ไม่ปัด (ค่าเริ่มต้น)').getAttribute('aria-checked'), page().includes('หน้านี้ไม่รู้ว่าค่านี้ปัดอย่างไร')]).toEqual(['true', 'false', true])
  await push('0.50 บาท', 'บันทึก การปัดเศษเงินสด')
  expect(rounding.value).toBe('50')
})

test('PAY-05/S33 the ways in use and those of before, and a list that does not load is not one of a shop without any', async () => {
  channels = [bank, wallet, at(3, 'แบบใหม่สมมติ', { method: 'sham' as 'card' }), at(4, 'บัตรเก่าสมมติ', { method: 'card', isRetired: true })]
  await open()
  expect(rows('ช่องทางที่ใช้อยู่')).toEqual([[bank.name, 'โอน', 'ให้ใส่'], [wallet.name, 'อื่น ๆ', 'ไม่ต้องใส่'], ['แบบใหม่สมมติ', 'หน้านี้ไม่รู้จัก (sham)', 'ไม่ต้องใส่']])
  expect(rows('ช่องทางที่เลิกใช้แล้ว')).toEqual([['บัตรเก่าสมมติ', 'บัตร', 'ไม่ต้องใส่']])
  isListDead = true
  await act(async () => { await client.refetchQueries() })
  await settle()
  expect([page().includes('ไม่ทราบว่าตอนนี้ร้านมีช่องทางใด'), page().includes('ร้านไม่มีช่องทางที่ใช้อยู่')]).toEqual([true, false])
  isListDead = false
  await push('ลองใหม่')
  expect(rows('ช่องทางที่ใช้อยู่')).toHaveLength(3)
})
test('PAY-05/S34 PAY-05/S43 a way is added, changed, taken out of use and back, with the keyboard from the name on', async () => {
  await open()
  await push('เพิ่มช่องทาง')
  expect([document.activeElement === name(), described(name()).join()]).toEqual([true, expect.stringContaining('ห้ามใส่เลขบัญชี เลขบัตร หรือเลขพร้อมเพย์')])
  await choose(name(), '  บัตร  สมมติ ')
  await press('Enter')
  await settle()
  expect([sent, dialog().includes('เลือกวิธีก่อน')]).toEqual([[], true])
  await push('บัตร', 'ให้ใส่เลขอ้างอิงตอนรับเงิน')
  await act(async () => name().focus())
  await press('Enter')
  await settle()
  const card = { name: 'บัตร สมมติ', method: 'card', needsReference: true, isRetired: false }
  expect([sent, dialog(), rows('ช่องทางที่ใช้อยู่')[2]]).toEqual([[{ ...card, version: 0 }], '', ['บัตร สมมติ', 'บัตร', 'ให้ใส่']])
  expect([page().includes(`เพิ่มแล้ว: บัตร สมมติ · ${later}`), page().includes('อาจเข้าคิวตรวจ')]).toEqual([true, false])
  await push('แก้ บัตร สมมติ', 'พร้อมเพย์', 'บันทึกช่องทาง')
  expect(sent[1]).toEqual({ ...card, id: 3, version: 1, method: 'promptpay', promptpayId: '' })
  expect(document.activeElement).toBe(named('แก้ บัตร สมมติ'))
  await push('เลิกใช้ บัตร สมมติ', 'เลิกใช้ช่องทางนี้')
  expect([sent[2], rows('ช่องทางที่ใช้อยู่').length, rows('ช่องทางที่เลิกใช้แล้ว').length]).toEqual([{ ...card, id: 3, version: 2, method: 'promptpay', promptpayId: '', isRetired: true }, 2, 1])
  // Its button is gone with the row.
  expect(document.activeElement?.textContent).toContain('เลิกใช้แล้ว: บัตร สมมติ')
  await push('เปิดใช้ บัตร สมมติ', 'เปิดใช้ช่องทางนี้')
  expect([sent[3]?.isRetired, sent[3]?.version, rows('ช่องทางที่ใช้อยู่').length]).toEqual([false, 3, 3])
})
test('PAY-05/S35 a shop with no way of its own: what the page to pay on does then, and all three at once, of which one comes back', async () => {
  channels = [at(1, 'โอนเงิน', { needsReference: true, isRetired: true }), at(2, 'บัตร', { isRetired: true })]
  await open()
  for (const words of ['หน้ารับเงินใช้พร้อมเพย์ โอนเงิน และบัตรให้เอง', 'เมื่อเพิ่มช่องทางแรก หน้ารับเงินจะแสดงเฉพาะที่ตั้งไว้']) expect(page()).toContain(words)
  await push(first, 'ตั้งสามช่องทางนี้')
  // The card of before was another way to pay, so its name alone brings nothing back.
  expect(channels.filter(({ isRetired }) => !isRetired).map((each) => [each.name, each.method, each.needsReference]).toSorted()).toEqual([['บัตร', 'card', false], ['พร้อมเพย์', 'promptpay', false], ['โอนเงิน', 'transfer', true]])
  expect([channels.length, dialog(), page().includes('ร้านไม่มีช่องทางที่ใช้อยู่')]).toEqual([4, '', false])
})
test.each<[string, Fate, boolean]>([['refused', { status: 503, code: 'busy', message: 'ฐานข้อมูลไม่ว่าง' }, false], ['not answered', 'dead', false], ['saved without an answer, and the list did not come', 'lost', true]])('PAY-05/S36 PAY-05/S41 the second of the three is %s: what is there is said, and pressing again does the rest', async (_, fate, isDead) => {
  channels = []
  fates = [undefined, fate]
  await open()
  await push(first)
  isListDead = isDead
  await push('ตั้งสามช่องทางนี้')
  expect([sent.length, dialog().includes('ตั้งแล้ว: พร้อมเพย์'), dialog().includes('“โอนเงิน”')]).toEqual([2, true, true])
  expect(dialog()).toContain('หน้ารับเงินจะมีเฉพาะช่องทางที่ตั้งแล้ว')
  isListDead = false
  await push('ตั้งสามช่องทางนี้')
  expect([channels.map((each) => each.name), dialog()]).toEqual([firstChannels.map((each) => each.name), ''])
})
test('PAY-05/S36 PAY-05/S40 the right is taken away between the three: what is there is said, and the part of the shop goes when it is closed', async () => {
  channels = []
  fates = [undefined, { status: 403, code: 'forbidden', message: 'ไม่มีสิทธิ์' }]
  await open()
  await push(first, 'ตั้งสามช่องทางนี้')
  expect(dialog()).toMatch(/ไม่มีสิทธิ์จัดการร้านแล้ว.*ตั้งแล้ว: พร้อมเพย์.*เฉพาะช่องทางที่ตั้งแล้ว.*“โอนเงิน” ให้เจ้าของปรับสิทธิ์/)
  expect(dialog()).not.toMatch(/ยังไม่ได้บันทึก|ที่พิมพ์ไว้/)
  mayManage = false
  await push('ไม่ตั้ง')
  expect(page()).not.toContain('ช่องทางรับเงิน')
})
// What the server is at when the page goes: the first of three, or the list before a second try to add.
test.each([['three'], ['again']])('PAY-05/S36 PAY-05/S41 the page goes while the server is busy, and nothing more is sent for who was there: %s', async (when) => {
  channels = []
  const show = await open()
  if (when === 'again') {
    fates = ['dead']
    isListDead = true
    await push('เพิ่มช่องทาง', 'โอน')
    await choose(name(), 'ก สมมติ')
    await push('บันทึกช่องทาง')
    await choose(name(), 'ข สมมติ')
  } else await push(first)
  isListDead = false
  const real = fetch
  const waiting: (() => void)[] = []
  vi.stubGlobal('fetch', async (...of: Parameters<typeof fetch>) => { const its = await real(...of); await new Promise<void>((done) => { waiting.push(done) }); return its })
  await push(when === 'again' ? 'บันทึกช่องทาง' : 'ตั้งสามช่องทางนี้')
  const before = asked.length
  await show(null)
  for (const answer of waiting) answer()
  await settle()
  expect([asked.length, sent.length]).toEqual([before, 1])
})
test('PAY-05/S37 before the last one in use goes, the page says what the page to pay on does then', async () => {
  const words = 'หน้ารับเงินจะกลับไปใช้พร้อมเพย์ โอนเงิน และบัตร'
  await open()
  await push(`เลิกใช้ ${bank.name}`)
  expect(dialog()).not.toContain(words)
  await push('เลิกใช้ช่องทางนี้', `เลิกใช้ ${wallet.name}`)
  expect([dialog().includes(words), sent.length]).toEqual([true, 1])
  await push('เลิกใช้ช่องทางนี้')
  expect(page()).toContain('ร้านไม่มีช่องทางที่ใช้อยู่')
})
const long = 'ชื่อต้องไม่มีเลขบัญชี เลขบัตร หรือเลขพร้อมเพย์ ใส่แค่ 4 ตัวท้ายถ้าต้องแยกบัญชี'
test.each<[string, string, Refused | undefined]>([
  ['ใช้ชื่ออื่น', bank.name, undefined],
  ['ใส่แค่ 4 ตัวท้ายถ้าต้องแยกบัญชี', 'สมมติ 000000000', { status: 422, code: 'invalid', message: 'ข้อมูลไม่ถูกต้อง', fields: [{ field: 'name', message: long }] }],
  ['ให้แก้ช่องทางที่เลิกใช้แล้วเปิดใช้ใหม่', 'ที่สามสิบเอ็ดสมมติ', { status: 409, code: 'too_many', message: 'มีช่องทางครบ 30 ช่องทางแล้ว รวมที่เลิกใช้ ให้แก้ช่องทางที่เลิกใช้แล้วเปิดใช้ใหม่' }],
])('PAY-05/S38 refused, and what to do: %s. What was typed stays', async (words, typed, refused) => {
  fates = [refused]
  await open()
  await push('เพิ่มช่องทาง', 'โอน')
  await choose(name(), typed)
  await push('บันทึกช่องทาง')
  expect([dialog().includes(words), name().value, named('โอน').getAttribute('aria-checked')]).toEqual([true, typed, 'true'])
  await choose(name(), 'ชื่ออื่นสมมติ')
  await push('บันทึกช่องทาง')
  expect([channels.at(-1)?.name, dialog()]).toEqual(['ชื่ออื่นสมมติ', ''])
})
test('PAY-05/S38 one of before comes back under another name when its own is taken', async () => {
  channels = [bank, at(2, bank.name, { isRetired: true })]
  await open()
  await push(`เปิดใช้ ${bank.name}`, 'เปิดใช้ช่องทางนี้')
  expect(described(name()).join()).toContain('ใช้ชื่ออื่น')
  await choose(name(), 'ธนาคารสองสมมติ')
  await push('เปิดใช้ช่องทางนี้')
  expect(channels[1]).toMatchObject({ name: 'ธนาคารสองสมมติ', isRetired: false })
})
test('PAY-05/S39 somebody else was first: what it is now, and only another press changes it, without bringing it back into use', async () => {
  await open()
  await push(`แก้ ${bank.name}`)
  await choose(name(), 'ชื่อของฉันสมมติ')
  channels = [at(1, 'ชื่อของเขาสมมติ', { isRetired: true, version: 5 }), wallet]
  await push('บันทึกช่องทาง')
  expect([dialog().includes('ตอนนี้เป็น “ชื่อของเขาสมมติ” · โอน · ไม่ต้องใส่เลขอ้างอิง · เลิกใช้แล้ว'), name().value, channels[0]!.version]).toEqual([true, 'ชื่อของฉันสมมติ', 5])
  await push('บันทึกช่องทาง')
  expect(channels[0]).toMatchObject({ name: 'ชื่อของฉันสมมติ', isRetired: true, version: 6 })
})
test('PAY-05/S40 the right is taken away while somebody types: why, and what was typed stays until it is closed', async () => {
  await open()
  await push('เพิ่มช่องทาง', 'โอน')
  await choose(name(), 'พิมพ์ค้างสมมติ')
  fates = [{ status: 403, code: 'forbidden', message: 'ไม่มีสิทธิ์' }]
  mayManage = false
  await push('บันทึกช่องทาง')
  expect([dialog().includes('ให้เจ้าของปรับสิทธิ์'), name().value]).toEqual([true, 'พิมพ์ค้างสมมติ'])
  await push('ไม่บันทึก')
  expect([all('[role=tab]').map((each) => each.textContent), document.body.textContent.includes('ไม่มีสิทธิ์จัดการร้านแล้ว')]).toEqual([['เครื่องนี้'], true])
})
test('PAY-05/S41 the answer to adding was lost, but it is in the list: added, and once', async () => {
  fates = ['lost']
  await open()
  await push('เพิ่มช่องทาง', 'โอน')
  await choose(name(), 'ใหม่สมมติ')
  await push('บันทึกช่องทาง')
  expect([dialog(), page().includes('เพิ่มแล้ว: ใหม่สมมติ'), channels.length]).toEqual(['', true, 3])
})
test.each([[true], [false]])('PAY-05/S41 nobody knows whether it was added, and then it gets another name: never a second one. It was: %s', async (isAdded) => {
  fates = [isAdded ? 'lost' : 'dead']
  await open()
  await push('เพิ่มช่องทาง', 'โอน')
  await choose(name(), 'ใหม่สมมติ')
  isListDead = true
  await push('บันทึกช่องทาง')
  expect(dialog()).toContain('ไม่ทราบว่าครั้งนี้สำเร็จหรือไม่')
  await choose(name(), 'ใหม่กว่าสมมติ')
  await push('บันทึกช่องทาง')
  expect([sent.length, dialog().includes('ยังไม่ทราบว่าครั้งก่อนเพิ่มช่องทางแล้วหรือยัง'), name().value]).toEqual([1, true, 'ใหม่กว่าสมมติ'])
  isListDead = false
  await push('บันทึกช่องทาง')
  if (isAdded) {
    expect(dialog()).toContain('ครั้งก่อนเพิ่ม “ใหม่สมมติ” ไว้แล้ว')
    await push('บันทึกช่องทาง')
  }
  expect([dialog(), channels.map((each) => each.name)]).toEqual(['', [bank.name, wallet.name, 'ใหม่กว่าสมมติ']])
})
test.each([['แก้', 'บันทึกช่องทาง'], ['เลิกใช้', 'เลิกใช้ช่องทางนี้'], ['เปิดใช้', 'เปิดใช้ช่องทางนี้']])('PAY-05/S41 %s without an answer: done when the list says so, and otherwise nobody knows and it can be pressed again', async (button, confirm) => {
  channels = [{ ...bank, isRetired: button === 'เปิดใช้' }, wallet]
  await open()
  for (const fate of ['dead', 'lost'] as const) {
    fates = [fate]
    if (fate === 'dead') await push(`${button} ${bank.name}`)
    if (button === 'แก้') await push('อื่น ๆ')
    await push(confirm)
    expect(dialog().includes('ไม่ทราบว่าครั้งนี้สำเร็จหรือไม่')).toBe(fate === 'dead')
  }
  expect([dialog(), channels[0]!.version, page().includes(`แล้ว: ${bank.name}`)]).toEqual(['', 2, true])
})
test('PAY-05/S42 without the right there is neither part and nothing is asked for, and with it not before somebody looks', async () => {
  await open(false)
  expect(asked).not.toContain('/api/pay-channels')
  mayManage = false
  await act(async () => { await client.refetchQueries() })
  await settle()
  expect([all('[role=tab]').map((each) => each.textContent), page().includes('ปัดเศษ'), page().includes('ช่องทางรับเงิน'), asked.includes('/api/pay-channels')]).toEqual([['เครื่องนี้'], false, false, false])
})

// The number of PromptPay (test/scenarios/PAY-02.md). Every one is made up.
const qr = (promptpayId: string | null) => at(1, 'พร้อมเพย์สมมติ', { method: 'promptpay', promptpayId })
const number = () => find<HTMLInputElement>('[role=dialog] input[inputmode=numeric]')
const hasNumber = () => !!document.querySelector('[role=dialog] input[inputmode=numeric]')
const idCard = 'ลูกค้าที่สแกน QR อ่านเลขนี้ได้'

test('PAY-02/S11 PAY-02/S12 the field is only there for promptpay, says which kind a complete number is, and tells of an ID card without stopping anybody', async () => {
  await open()
  await push('เพิ่มช่องทาง')
  for (const [method, isThere] of [['โอน', false], ['บัตร', false], ['อื่น ๆ', false], ['พร้อมเพย์', true]] as const) {
    await push(method)
    expect(hasNumber()).toBe(isThere)
  }
  expect(described(number()).join()).toContain('เว้นว่างได้ แต่จะไม่มี QR')
  for (const [typed, kind, isTold] of [['080-000-000', 'เว้นว่างได้', false], ['080-000-0000', 'เป็นเบอร์มือถือ', false], ['๐๐๐๐๐๐๐๐๐๐๐๐๐๐๒', 'เป็นเลข e-Wallet', false], ['0 0000 00000 00 1', 'เป็นเลขผู้เสียภาษีหรือเลขประจำตัวประชาชน', true]] as const) {
    await choose(number(), typed)
    expect([described(number()).join(), dialog().includes(idCard)]).toEqual([expect.stringContaining(kind), isTold])
  }
  await choose(name(), 'พร้อมเพย์สมมติ')
  fates = [{ status: 422, code: 'invalid', message: 'ข้อมูลไม่ถูกต้อง', fields: [{ field: 'promptpayId', message: 'ใส่ใหม่สมมติ' }] }]
  await push('บันทึกช่องทาง')
  expect([described(number()).join(), number().value]).toEqual([expect.stringContaining('ใส่ใหม่สมมติ'), '0 0000 00000 00 1'])
  await push('บันทึกช่องทาง')
  expect([dialog(), channels.at(-1)?.promptpayId]).toEqual(['', '0000000000001'])
})
test('PAY-02/S3 PAY-02/S14 the list has the last four or says that there is none, and the number is taken out, and stays when the way goes out of use and back', async () => {
  channels = [qr('0800001234'), { ...qr(null), id: 2, name: 'อีกอันสมมติ' }, at(3, 'โอนสมมติ')]
  await open()
  expect(rows('ช่องทางที่ใช้อยู่').map((each) => each[1])).toEqual(['พร้อมเพย์เลขลงท้าย 1234', 'พร้อมเพย์ยังไม่มีเลขพร้อมเพย์ จึงไม่มี QR', 'โอน'])
  expect(page()).not.toContain('0800001234')
  await push('เลิกใช้ พร้อมเพย์สมมติ', 'เลิกใช้ช่องทางนี้', 'เปิดใช้ พร้อมเพย์สมมติ', 'เปิดใช้ช่องทางนี้')
  expect(channels[0]).toMatchObject({ promptpayId: '0800001234', isRetired: false, version: 3 })
  await push('แก้ พร้อมเพย์สมมติ')
  await choose(number(), '')
  await push('บันทึกช่องทาง')
  expect(channels[0]).toMatchObject({ promptpayId: null, version: 4 })
})
test('PAY-02/S13 another method takes the number away: said before it is saved, and going back before that keeps what was typed', async () => {
  channels = [qr('0800001234')]
  await open()
  await push('แก้ พร้อมเพย์สมมติ', 'โอน')
  expect([dialog().includes('เลขพร้อมเพย์ของช่องทางนี้จะหายไป'), hasNumber()]).toEqual([true, false])
  await push('พร้อมเพย์')
  expect([dialog().includes('จะหายไป'), number().value]).toEqual([false, '0800001234'])
  await push('โอน', 'บันทึกช่องทาง')
  expect([dialog(), channels[0]]).toEqual(['', { ...qr(null), method: 'transfer', version: 2 }])
})
test('PAY-02/S15 somebody else changed the number: all of it is said, also with the same last four, and only another press changes it', async () => {
  channels = [qr('0800001234')]
  await open()
  await push('แก้ พร้อมเพย์สมมติ')
  await choose(number(), '0600001234')
  channels = [{ ...qr('0900001234'), version: 5 }]
  await push('บันทึกช่องทาง')
  expect([dialog().includes('พร้อมเพย์ เลข 0900001234'), number().value, channels[0]!.version]).toEqual([true, '0600001234', 5])
  await push('บันทึกช่องทาง')
  expect(channels[0]).toMatchObject({ promptpayId: '0600001234', version: 6 })
})
test.each([['แก้', 'บันทึกช่องทาง'], ['เลิกใช้', 'เลิกใช้ช่องทางนี้']])('PAY-02/S15 somebody else gave a number to a way that had none: said, and not overwritten by a page that still shows none (%s)', async (action, confirm) => {
  channels = [qr(null), wallet]
  await open()
  await push(`${action} พร้อมเพย์สมมติ`)
  const theirs = { ...qr('0900001234'), version: 2, isRetired: action === 'เลิกใช้' }
  channels = [theirs, wallet]
  await push(confirm)
  expect([dialog().includes('พร้อมเพย์ เลข 0900001234'), channels[0]]).toEqual([true, theirs])
})
test('PAY-02/S16 a new way with the name of one that has a number: said at the name as for any other, and not that it was added', async () => {
  channels = [qr('0800001234')]
  await open()
  await push('เพิ่มช่องทาง')
  await choose(name(), 'พร้อมเพย์สมมติ')
  for (const method of ['โอน', 'พร้อมเพย์']) {
    await push(method, 'บันทึกช่องทาง')
    expect([described(name()).join(), channels]).toEqual([expect.stringContaining('มีช่องทางชื่อนี้'), [qr('0800001234')]])
  }
})
test('PAY-02/S15 no answer, and the list has another number with the same last four: not said to be saved', async () => {
  channels = [qr('0800001234')]
  await open()
  await push('แก้ พร้อมเพย์สมมติ')
  await choose(number(), '0600001234')
  fates = ['dead', 'lost']
  await push('บันทึกช่องทาง')
  expect(dialog()).toContain('ไม่ทราบว่าครั้งนี้สำเร็จหรือไม่')
  await push('บันทึกช่องทาง')
  expect([dialog(), channels[0]!.promptpayId]).toEqual(['', '0600001234'])
})
