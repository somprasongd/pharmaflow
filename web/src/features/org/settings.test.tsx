// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import { choose, click, find, mount } from '@/ui/testing'
import { themes } from './settings-info'
import { SettingsPage } from './settings-page'

type Reply = { status: number; body?: unknown } | 'no answer'
const [theme, pharmacists, others] = ['theme', 'pharmacist_lock_minutes', 'other_lock_minutes']
const pictures = 'show_pictures'
const [ceiling, askPin] = ['block_over_ceiling', 'ask_pin_again']
let stored: Record<string, { value: string; version: number }>
let mayManage: boolean
let replies: Record<string, Reply>
let sent: unknown[]
let asked: string[]
/** Just before the server answers. */
let does: Record<string, () => void>
const refused = (status: number, code: string, message: string): Reply => ({ status, body: { code, message } })
const setting = (key: string) => ({ key, isSet: stored[key]!.version > 0, ...stored[key] })
const answers: Record<string, () => unknown> = {
  '/api/settings': () => ({ theme: stored[theme]!.value, colorMode: setting('mode'), ...(mayManage && { shop: [theme, pharmacists, others, ...[pictures, ceiling, askPin].filter((key) => stored[key])].map(setting) }) }),
  '/api/devices': () => [],
  '/api/rights': () => [],
  '/api/unconfirmed': () => [],
  '/api/trace': () => ({ saves: [] }),
  // Made up.
  '/api/shop': () => ({
    printed: { name: 'ร้านสมมติ' },
    ...(mayManage && { forms: { otherShops: 0, shop: { version: 1, details: { name: 'ร้านสมมติ', phone: '000' } }, legalEntity: { version: 1, details: { kind: null, name: 'สมมติ', taxId: null, vatRegistered: null, vatRate: null } } } }),
  }),
}

beforeEach(() => {
  stored = { [theme]: { value: 'mangosteen', version: 0 }, [pharmacists]: { value: '2', version: 0 }, [others]: { value: '10', version: 0 }, mode: { value: 'light', version: 0 } }
  mayManage = true
  replies = {}
  sent = []
  asked = []
  does = {}
  vi.stubGlobal('fetch', async (path: string, { method, body }: RequestInit) => {
    asked.push(path)
    if (method === 'POST') sent.push([path, JSON.parse(String(body))])
    does[path]?.()
    const reply = replies[path] ?? (method === 'GET' ? { status: 200, body: answers[path]!() } : { status: 204 })
    if (reply === 'no answer') throw new TypeError('Failed to fetch')
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), { status: reply.status })
  })
})

const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 30)) })
let client: QueryClient
async function open() {
  client = new QueryClient()
  await mount(<QueryClientProvider client={client}><SettingsPage title="ร้าน เครื่อง และระบบ" /></QueryClientProvider>)
  await settle()
}
const isSeen = (element: Element) => !element.closest('[hidden]')
const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)].filter(isSeen)
const texts = (selector: string) => all(selector).map((each) => each.textContent)
async function push(name: string | RegExp, at = 0) {
  const found = all('button, [role=tab], [role=radio]').filter(({ textContent }) => (typeof name === 'string' ? textContent === name : name.test(textContent ?? '')))[at]
  if (!found) throw new Error(`no ${name} in ${texts('button, [role=tab], [role=radio]').join()}`)
  await click(found)
  await settle()
}
const search = async (typed: string) => { await choose(find<HTMLInputElement>('input[type=search]'), typed); await settle() }
const list = (at: number) => all('select')[at] as HTMLSelectElement
const phone = () => [...document.querySelectorAll('input')].find(({ value }) => value.startsWith('000'))!

test('SYS-09/S14 three sections, each saying what it counts for and what the default is, and typed text stays', async () => {
  await open()
  expect(texts('[role=tab]')).toEqual(['ข้อมูลร้าน', 'การขาย', 'เครื่องขาย', 'เครื่องนี้', 'เรื่องที่ยังไม่มีคนยืนยัน', 'ร่องรอยการใช้งาน'])
  expect(texts('h2')).toEqual(['ข้อมูลร้าน', 'ผู้เสียภาษีและ VAT', 'โลโก้ของร้าน', 'สีของร้าน'])
  expect(texts('section').at(-1)).toContain('ใช้กับทุกเครื่องในสาขานี้')
  expect(texts('[role=radio][aria-checked=true]').at(-1)).toContain('มังคุดค่าเริ่มต้น')
  await choose(phone(), '000 พิมพ์ค้าง')
  await push('การขาย')
  expect(texts('section').join()).toContain('ใช้กับทุกเครื่องในสาขานี้')
  expect([0, 1].map((at) => [list(at).value, list(at).options.length, [...list(at).options].find(({ text }) => text.includes('ค่าเริ่มต้น'))?.value])).toEqual([['2', 5, '2'], ['10', 15, '10']])
  expect(all('button[type=submit]').map((each) => each.getAttribute('aria-label'))).toEqual(['บันทึก เวลาล็อกจอ เภสัชกร และคนที่ได้สิทธิ์ของเภสัชกร', 'บันทึก เวลาล็อกจอ คนอื่น'])
  await push('เครื่องนี้')
  expect(texts('section').join()).toContain('เฉพาะเครื่องนี้')
  expect(texts('[role=radio][aria-checked=true]')).toEqual(['สว่าง'])
  await push('ข้อมูลร้าน')
  expect([phone().value, isSeen(phone())]).toEqual(['000 พิมพ์ค้าง', true])
})

test('SYS-09/S14 settings that do not load: the reason, and the details of the shop can still be changed', async () => {
  replies['/api/settings'] = refused(503, 'busy', 'ฐานข้อมูลไม่ว่าง')
  await open()
  expect(texts('[role=status]').join()).toContain('ฐานข้อมูลไม่ว่าง')
  expect(texts('[role=tab]')).toEqual(['ข้อมูลร้าน'])
  expect(isSeen(phone())).toBe(true)
  replies = {}
  await push('ลองใหม่')
  expect(texts('[role=tab]')).toHaveLength(6)
  // One warning, also in the section of this device.
  await push('เครื่องนี้')
  replies['/api/settings'] = 'no answer'
  await act(async () => { await client.refetchQueries() })
  await settle()
  expect(texts('button').filter((name) => name === 'ลองใหม่')).toHaveLength(1)
})

test('SYS-09/S14 the themes are those of the design system', () => {
  const [tokens] = Object.values(import.meta.glob<string>('/../design-system/tokens.mjs', { query: '?raw', import: 'default', eager: true }))
  expect(themes).toEqual([...tokens!.matchAll(/\{ id: '(.+?)', name: '(.+?)', use: '(.+?)'/g)].map(([, id, name, use]) => ({ id, name, use })))
})

test.each([['ถูกขโมย', 'เครื่องขาย', 'เครื่องขาย'], ['VAT', 'ผู้เสียภาษีและ VAT', 'ข้อมูลร้าน'], ['dark', 'โหมดสี', 'เครื่องนี้'], ['pin', 'ล็อกจอเมื่อไม่มีคนใช้', 'การขาย'], [' ธีม ใบเตย', 'สีของร้าน', 'ข้อมูลร้าน'], ['ประวัติ', 'ร่องรอยการใช้งาน', 'ร่องรอยการใช้งาน'], ['Tramadol', 'เรื่องที่ยังไม่มีคนยืนยัน', 'เรื่องที่ยังไม่มีคนยืนยัน']])('SYS-09/S15 %s finds one setting, wherever it is', async (typed, heading, tab) => {
  await open()
  await choose(phone(), '000 พิมพ์ค้าง')
  await search(typed)
  expect([texts('h2'), texts('[role=tab]')]).toEqual([[heading], [tab]])
  await search('')
  expect([texts('[role=tab]').length, phone().value]).toEqual([6, '000 พิมพ์ค้าง'])
})

test('SYS-03/S77 SYS-05/S20 the password of the owner is with the devices, and an address opens it there', async () => {
  history.replaceState(null, '', '#owner-password')
  try {
    await open()
    expect(texts('h2')).toEqual(['เครื่องขาย', 'รหัสผ่านของเจ้าของ'])
    expect(texts('section').at(-1)).toContain('เครื่องที่เข้าใช้ร้านอยู่ไม่หลุด')
    await search('password')
    expect(texts('h2')).toEqual(['รหัสผ่านของเจ้าของ'])
  } finally { history.replaceState(null, '', location.pathname) }
})

test('SYS-09/S50 a shop shows pictures on the page to sell on or not, which is found by รูป, and a server without it has no such part', async () => {
  await open()
  await push('การขาย')
  expect(texts('h2')).not.toContain('แสดงรูปบนหน้าขาย')
  stored[pictures] = { value: 'on', version: 0 }
  await act(async () => { await client.refetchQueries() })
  await search('รูปสินค้า')
  expect([texts('h2'), texts('[role=radio][aria-checked=true]')]).toEqual([['แสดงรูปบนหน้าขาย'], ['แสดง']])
  does['/api/settings/change'] = () => { stored[pictures] = { value: 'off', version: 1 } }
  await push('ไม่แสดง')
  expect(sent).toEqual([])
  await push('บันทึก')
  expect(sent).toEqual([['/api/settings/change', { key: pictures, value: 'off', version: 0 }]])
  expect([texts('[role=radio][aria-checked=true]'), texts('section').join().includes('บันทึกแล้ว · เครื่องขายได้ค่าใหม่เมื่อดึงข้อมูลครั้งถัดไป')]).toEqual([['ไม่แสดง'], true])
})

const [strict, risk] = ['ความเข้มของการขาย', 'จอของเภสัชกรเปิดค้างนานขึ้น']
test('SYS-09/S52 what a shop wants stricter is two choices that are saved apart, says what each does, and shows only what the server knows', async () => {
  await open()
  await push('การขาย')
  expect(texts('h2')).not.toContain(strict)
  stored[ceiling] = { value: 'off', version: 0 }
  await act(async () => { await client.refetchQueries() })
  await search('เพดาน')
  expect([texts('h2'), texts('[role=radio][aria-checked=true]')]).toEqual([[strict], ['ปิด (ค่าเริ่มต้น)']])
  expect(texts('section').join()).toContain('เปิด: รับเงินไม่ได้จนเจ้าของหรือเภสัชกรใส่ PIN · ปิด: ขายต่อได้ และขึ้นรายการให้เจ้าของดู')
  stored[askPin] = { value: 'off', version: 0 }
  await act(async () => { await client.refetchQueries() })
  await search('pin ใหม่')
  expect(texts('h2')).toEqual([strict])
  expect(texts('section').join()).toContain('ปิด: อาศัยจอที่ล็อกเองเมื่อว่าง ถ้าเภสัชกรเดินออกไปแล้วมีคนใช้จอต่อเนื่อง จอไม่ล็อก คนนั้นขายยาเหล่านี้ในชื่อเภสัชกรได้')
  for (const [at, key, on] of [[0, ceiling, ['เปิด', 'ปิด (ค่าเริ่มต้น)']], [1, askPin, ['เปิด', 'เปิด']]] as const) {
    does['/api/settings/change'] = () => { stored[key] = { value: 'on', version: 1 } }
    await push('เปิด', at)
    await push('บันทึก', at)
    expect(sent.at(-1)).toEqual(['/api/settings/change', { key, value: 'on', version: 0 }])
    expect([sent.length, texts('[role=radio][aria-checked=true]'), texts('section').join().includes('บันทึกแล้ว · เครื่องขายได้ค่าใหม่เมื่อดึงข้อมูลครั้งถัดไป')]).toEqual([at + 1, on, true])
  }
})
const warns = () => [texts('section').join().includes(risk), texts('section').join().includes('ในส่วนความเข้มของการขาย')]
test('SYS-09/S53 more than 2 minutes for the pharmacists says what that risks before it is saved, and points to the PIN when the server knows that', async () => {
  await open()
  await push('การขาย')
  expect(warns()).toEqual([false, false])
  await choose(list(1), '15')
  expect(warns(), 'of the others').toEqual([false, false])
  await choose(list(0), '3')
  expect([warns(), sent]).toEqual([[true, false], []])
  stored[askPin] = { value: 'off', version: 0 }
  await act(async () => { await client.refetchQueries() })
  await settle()
  expect(warns()).toEqual([true, true])
  for (const [value, is] of [['5', true], ['2', false], ['1', false]] as const) {
    await choose(list(0), value)
    expect(warns(), value).toEqual([is, is])
  }
})

test('SYS-09/S15 nothing is found: it says so', async () => {
  await open()
  await search('แต้มสะสม')
  expect(texts('h2')).toEqual([])
  // Not the tax of เสียภาษี.
  await search('สี')
  expect(texts('h2')).toEqual(['สีของร้าน'])
  await search('ไม่มีคำนี้')
  expect([texts('h2'), texts('[role=tab]')]).toEqual([[], []])
  expect(texts('[role=status]').join()).toContain('ไม่พบค่าตั้งที่ตรงกับ “ไม่มีคำนี้”')
})

test('SYS-09/S16 a choice is sent when it is saved, with the version that was seen', async () => {
  await open()
  await push(/^ใบเตย/)
  expect(sent).toEqual([])
  stored[theme] = { value: 'pandan', version: 1 }
  await push('บันทึก')
  await push('การขาย')
  await choose(list(1), '15')
  await push('บันทึก', 1)
  await push('เครื่องนี้')
  await push('ตามเครื่อง')
  await push('บันทึก')
  expect(sent).toEqual([['/api/settings/change', { key: theme, version: 0, value: 'pandan' }], ['/api/settings/change', { key: others, version: 0, value: '15' }], ['/api/device/color-mode', { version: 0, value: 'auto' }]])
  expect(texts('[role=status]').join()).toContain('บันทึกแล้ว')
})

test('SYS-09/S19 the right is taken away: nothing of the shop is left, and the reason', async () => {
  await open()
  await push(/^ใบเตย/)
  mayManage = false
  replies['/api/settings/change'] = refused(403, 'forbidden', 'ไม่มีสิทธิ์')
  await push('บันทึก')
  expect(texts('[role=tab]')).toEqual(['เครื่องนี้'])
  expect(texts('[role=alert]').join()).toContain('ไม่มีสิทธิ์จัดการร้านแล้ว')
})

test('SYS-01/S32 who may not manage the shop has no section with the logo', async () => {
  mayManage = false
  await open()
  expect([texts('[role=tab]'), texts('h2').includes('โลโก้ของร้าน')]).toEqual([['เครื่องนี้'], false])
})

test('SYS-06/S37 SYS-06/S43 only who may manage the shop has the trace, and it is not asked for before it is opened', async () => {
  await open()
  expect(asked).not.toContain('/api/trace')
  await push('ร่องรอยการใช้งาน')
  expect(asked).toContain('/api/trace')
  expect(texts('section').join()).toContain('ยังไม่มีรายการ')
  mayManage = false
  asked = []
  await act(async () => { await client.refetchQueries({ queryKey: ['/api/settings'] }) })
  await settle()
  expect([texts('[role=tab]'), asked]).toEqual([['เครื่องนี้'], ['/api/settings']])
})

test.each([['เปลี่ยนเป็น 3 นาที', '3', true], ['ใช้ 5 นาที ต่อ', '5', false]])('SYS-09/S21 somebody else was first: what it is now, and %s', async (choice, value, sends) => {
  await open()
  await push('การขาย')
  await choose(list(0), '4')
  // This page has loaded the value of the other one, but nobody has seen it, also not who chooses again.
  stored[pharmacists] = { value: '5', version: 4 }
  replies['/api/settings/change'] = refused(409, 'changed', 'มีคนแก้ไปก่อน')
  await act(async () => { await client.refetchQueries() })
  await settle()
  await choose(list(0), '3')
  await push('บันทึก')
  expect(sent).toEqual([['/api/settings/change', { key: pharmacists, version: 0, value: '3' }]])
  expect(texts('[role=alert]').join()).toContain('ตอนนี้เป็น 5 นาที')
  expect(list(0).value).toBe('3')
  replies = {}
  if (sends) stored[pharmacists] = { value: '3', version: 5 }
  await push(choice)
  expect(sent.slice(1)).toEqual(sends ? [['/api/settings/change', { key: pharmacists, version: 4, value: '3' }]] : [])
  expect([list(0).value, texts('[role=alert]')]).toEqual([value, []])
})

test.each<[string, Reply, string]>([['refuses', refused(503, 'busy', 'ฐานข้อมูลไม่ว่าง'), 'ฐานข้อมูลไม่ว่าง'], ['does not answer', 'no answer', 'ไม่ทราบว่าบันทึกแล้วหรือยัง']])('SYS-09/S22 a server that %s: the reason, and the choice stays', async (_, reply, reason) => {
  await open()
  await push('เครื่องนี้')
  await push('มืด')
  replies['/api/device/color-mode'] = reply
  await push('บันทึก')
  expect(texts('[role=alert]').join()).toContain(reason)
  expect(texts('[role=radio][aria-checked=true]')).toEqual(['มืด'])
  await push('บันทึก')
  expect(sent).toHaveLength(2)
  expect(sent[1]).toEqual(sent[0])
})

const time = (version: number, value: string) => ['/api/settings/change', { key: pharmacists, version, value }]

test('SYS-09/S21 another device changed it, and this page still shows the old value: saving asks the server', async () => {
  await open()
  await push('การขาย')
  stored[pharmacists] = { value: '5', version: 1 }
  replies['/api/settings/change'] = refused(409, 'changed', 'มีคนแก้ไปก่อน')
  await push('บันทึก')
  expect(sent).toEqual([time(0, '2')])
  expect(texts('[role=alert]').join()).toContain('ตอนนี้เป็น 5 นาที')
})

test('SYS-09/S22 the answer was lost, but it was saved: the page finds out, and the old value can be chosen again', async () => {
  await open()
  await push('การขาย')
  await choose(list(0), '5')
  replies['/api/settings/change'] = 'no answer'
  stored[pharmacists] = { value: '5', version: 1 }
  await push('บันทึก')
  expect([texts('[role=alert]'), list(0).value]).toEqual([[], '5'])
  expect(texts('[role=status]').join()).toContain('บันทึกแล้ว')
  replies = {}
  await choose(list(0), '2')
  await push('บันทึก')
  expect(sent).toEqual([time(0, '5'), time(1, '2')])
})

test.each<[string, Reply]>([['the answer was lost', 'no answer'], ['it was saved', { status: 204 }]])('SYS-09/S22 %s, and nothing could be loaded: the old value is sent too, and nobody else is blamed', async (_, reply) => {
  await open()
  await push('การขาย')
  await choose(list(0), '5')
  replies = { '/api/settings': 'no answer', '/api/settings/change': reply }
  await push('บันทึก')
  await choose(list(0), '2')
  stored[pharmacists] = { value: '5', version: 1 }
  replies = { '/api/settings/change': refused(409, 'changed', 'มีคนแก้ไปก่อน') }
  await push('บันทึก')
  expect(sent).toEqual([time(0, '5'), time(0, '2')])
  expect(texts('[role=alert]').join()).toContain('อาจเป็นครั้งก่อนที่บันทึกจากหน้านี้เอง')
  expect(texts('[role=alert]').join()).toContain('ตอนนี้เป็น 5 นาที')
})

test('SYS-09/S22 saved, but the new value came later: the next save is of the new version', async () => {
  await open()
  await push('การขาย')
  await choose(list(0), '5')
  replies['/api/settings'] = 'no answer'
  stored[pharmacists] = { value: '5', version: 1 }
  await push('บันทึก')
  replies = {}
  await push('ลองใหม่')
  await choose(list(0), '2')
  await push('บันทึก')
  expect(sent).toEqual([time(0, '5'), time(1, '2')])
})

test('SYS-05/S17 the device got another name since: its colour mode is still the one on the screen, and is saved at once', async () => {
  await open()
  await push('เครื่องนี้')
  await push('มืด')
  replies['/api/device/color-mode'] = refused(409, 'changed', 'มีคนแก้ไปก่อน')
  stored.mode = { value: 'light', version: 3 }
  await push('บันทึก')
  // Refused twice: another name in between. Not sent a third time by itself.
  expect(sent).toEqual([0, 3].map((version) => ['/api/device/color-mode', { version, value: 'dark' }]))
  expect(texts('[role=alert]').join()).toContain('ยังไม่ได้บันทึก')
  does['/api/device/color-mode'] = () => { if (sent.length === 4) { delete replies['/api/device/color-mode']; stored.mode = { value: 'dark', version: 5 } } }
  stored.mode = { value: 'light', version: 4 }
  await push('บันทึก')
  expect([sent.length, texts('[role=alert]')]).toEqual([4, []])
  expect(texts('[role=status]').join()).toContain('บันทึกแล้ว')
})

test('SYS-09/S21 a save of ours was stored but not loaded, and somebody put the old value back: that is said, not overwritten', async () => {
  await open()
  await push('การขาย')
  await choose(list(0), '5')
  replies['/api/settings'] = 'no answer'
  await push('บันทึก')
  await choose(list(0), '3')
  replies = { '/api/settings/change': refused(409, 'changed', 'มีคนแก้ไปก่อน') }
  stored[pharmacists] = { value: '2', version: 2 }
  await push('บันทึก')
  expect(sent).toHaveLength(2)
  expect(texts('[role=alert]').join()).toContain('ตอนนี้เป็น 2 นาที')
})

test('SYS-09/S24 what was saved stands beside the word saved, also when the page had an older value of another device', async () => {
  await open()
  await push('การขาย')
  await choose(list(0), '5')
  stored[pharmacists] = { value: '3', version: 1 }
  await act(async () => { await client.refetchQueries() })
  await settle()
  // Another device saves the same 5, so the server takes ours whatever its version.
  replies['/api/settings'] = 'no answer'
  await push('บันทึก')
  expect(texts('[role=status]').join()).toContain('บันทึกแล้ว')
  expect(list(0).value).toBe('5')
  // Anything newer counts again.
  stored[pharmacists] = { value: '4', version: 3 }
  replies = {}
  await push('ลองใหม่')
  expect(list(0).value).toBe('4')
})

test.each([
  [{ persisted: async () => true }, 'เบราว์เซอร์นี้รับปากว่าจะเก็บข้อมูลไว้ถาวร'], [{ persisted: async () => false }, 'เบราว์เซอร์นี้ไม่รับปากว่าจะเก็บข้อมูลไว้ถาวร'], [undefined, 'เบราว์เซอร์นี้ไม่รับปากว่าจะเก็บข้อมูลไว้ถาวร'],
  [{ persisted: async () => { throw new Error('made up') } }, 'ไม่ทราบว่าเบราว์เซอร์นี้จะเก็บข้อมูลไว้ถาวรหรือไม่'],
])('POS-02/S143 the section of this device says whether the browser promised to keep the data: %o', async (storage, says) => {
  vi.stubGlobal('navigator', { storage })
  await open()
  await search('เก็บถาวร')
  expect([texts('[role=tab]'), texts('h2'), texts('section').join().includes(says)]).toEqual([['เครื่องนี้'], ['ที่เก็บข้อมูลของเครื่องนี้'], true])
})
