// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import type { CutoffPlan } from '@/api/api.gen.schemas'
import { choose, click, mount } from '@/ui/testing'
import { SettingsPage } from './settings-page'

// The page with a server that is made up.
const everyDay = [1, 2, 3, 4, 5, 6, 7]
let plan: CutoffPlan
let mayManage: boolean
/** For the next saves, in their order. lost: it was saved, and no answer came. dead: it was not. */
let fates: ('lost' | 'dead')[]
let sent: CutoffPlan[]
const reply = (status: number, data?: unknown) => new Response(data === undefined ? null : JSON.stringify(data), { status })
beforeEach(() => {
  plan = { mode: 'cut', countMinutes: 30, times: [], version: 0 }
  mayManage = true
  fates = []
  sent = []
  vi.stubGlobal('fetch', async (path: string, { body }: RequestInit) => {
    if (path === '/api/settings') return reply(200, { theme: 'mangosteen', colorMode: { value: 'light', isSet: false, version: 0 }, ...(mayManage && { shop: [{ key: 'cash_rounding', isSet: true, value: '0', version: 0 }] }) })
    if (path === '/api/pay-channels') return reply(200, [])
    if (!path.startsWith('/api/cutoff-plan')) throw new TypeError('Failed to fetch')
    if (!mayManage) return reply(403, { code: 'forbidden', message: 'ไม่มีสิทธิ์ทำรายการนี้' })
    if (path === '/api/cutoff-plan') return reply(200, plan)
    const given = JSON.parse(String(body)) as CutoffPlan
    sent.push(given)
    const fate = fates.shift()
    if (fate !== 'dead' && given.version !== plan.version) return reply(409, { code: 'changed', message: 'มีคนแก้ไปก่อน' })
    if (fate !== 'dead') plan = { ...given, version: given.version + 1 }
    if (fate) throw new TypeError('Failed to fetch')
    return reply(204)
  })
})

const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 30)) })
const card = () => [...document.querySelectorAll('section')].find((each) => each.querySelector('h2')?.textContent === 'เวลาปิดยอด')!
const button = (name: string, set = 0) => {
  const within = set ? card().querySelectorAll('fieldset')[set - 1]! : card()
  const found = [...within.querySelectorAll<HTMLElement>('button, label, [role=radio]')].find((each) => (each.getAttribute('aria-label') ?? each.textContent) === name)
  if (!found) throw new Error(`no ${name} in ${within.innerHTML}`)
  return found
}
const push = async (name: string, set = 0) => { await click(button(name, set)); await settle() }
const save = () => push('บันทึก เวลาปิดยอด')
const type = async (at: number, value: string) => { await choose([...card().querySelectorAll('input')].filter(({ inputMode }) => inputMode === 'numeric').at(at)!, value) }
const typed = () => [...card().querySelectorAll('input')].filter(({ inputMode }) => inputMode === 'numeric').map(({ value }) => value)
const says = () => card().textContent ?? ''
async function open() {
  await mount(<QueryClientProvider client={new QueryClient()}><SettingsPage title="ร้าน เครื่อง และระบบ" /></QueryClientProvider>)
  await settle()
  await click([...document.querySelectorAll<HTMLElement>('[role=tab]')].find(({ textContent }) => textContent === 'การขาย')!)
  await settle()
}

test('PAY-08/S13 PAY-08/S16 PAY-08/S105 PAY-08/S118 times are added, changed, switched off and removed, and saved at once', async () => {
  await open()
  for (const said of ['มีผลตั้งแต่ครั้งถัดไป ไม่ตัดย้อนหลัง', 'เงินในลิ้นชักต้องมีคนนับเสมอ', 'เกินแล้วขึ้นใน "ทำวันนี้" ของหน้างานค้าง', 'ไม่มีเวลาปิดยอดที่เปิดใช้']) expect(says()).toContain(said)
  expect(says()).not.toMatch(/ยังไม่บอกเจ้าของ|ยังไม่เปิดใช้|ยังไม่ตัดยอด/)
  await push('เพิ่มเวลา')
  expect(says()).toContain('ใส่เวลาและเลือกวันให้ครบก่อน')
  await type(0, '๑๘๐๕')
  expect(typed()[0]).toBe('18:05')
  await type(0, '๑๘:๐๕')
  await push('อาทิตย์', 1)
  await push('เพิ่มเวลา')
  await type(1, '0.00')
  for (const day of ['จันทร์', 'พุธ']) await push(day, 2)
  await push('ทุกวัน', 2)
  await push('เปิดใช้', 2)
  await push('เตือนอย่างเดียว')
  await type(-1, '๔๕')
  expect([button('อาทิตย์', 1), button('จันทร์', 1), button('ทุกวัน', 1), button('ทุกวัน', 2)].map((each) => each.getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false', 'true'])
  await save()
  const [first, second] = [{ minute: 1085, weekdays: [1, 2, 3, 4, 5, 6], isOn: true }, { minute: 0, weekdays: everyDay, isOn: false }]
  expect(sent).toEqual([{ mode: 'remind', countMinutes: 45, times: [first, second], version: 0 }])
  expect(says()).toContain('บันทึกแล้ว')
  await push('ลบชุดที่ 1', 1)
  expect(document.activeElement).toBe(button('เพิ่มเวลา'))
  await save()
  expect([sent[1], typed()]).toEqual([{ mode: 'remind', countMinutes: 45, times: [second], version: 1 }, ['00:00', '45']])
})

test('PAY-08/S13 Enter in the time says how the saving went, and a time that is removed from there stays away', async () => {
  plan.times = [{ minute: 480, weekdays: [1], isOn: true }]
  await open()
  const enter = async (value: string) => {
    await type(0, value)
    const field = [...card().querySelectorAll('input')].find(({ inputMode }) => inputMode === 'numeric')!
    await act(async () => { field.focus(); field.form!.requestSubmit() })
    await settle()
  }
  await enter('8:0')
  expect([typed()[0], card().querySelector('[role=alert]')?.textContent?.includes('ชุดที่ 1: ใส่เวลาแบบ 24 ชั่วโมง')]).toEqual(['8:0', true])
  fates = ['dead']
  await enter('0815')
  expect(says()).toContain('ไม่ทราบว่าบันทึกแล้วหรือยัง')
  await enter('0830')
  expect([says().includes('บันทึกแล้ว'), says().includes('ไม่ทราบว่าบันทึกแล้วหรือยัง'), plan.times[0]?.minute]).toEqual([true, false, 510])
  await type(0, '0900')
  card().querySelector('input')!.focus()
  await push('ลบชุดที่ 1', 1)
  expect(card().querySelectorAll('fieldset')).toHaveLength(0)
})

test('PAY-08/S14 what is wrong is not sent, and each is said with its place', async () => {
  plan.times = [{ minute: 60, weekdays: [1], isOn: true }]
  await open()
  await push('จันทร์', 1)
  await push('เพิ่มเวลา')
  for (const [time, minutes] of [['24:00', '4'], ['18', '721'], ['180', '4'], ['2460', '4'], ['', '5.5'], ['12:60', '']] as const) {
    await type(1, time)
    await type(-1, minutes)
    await save()
    const alert = card().querySelector('[role=alert]')?.textContent
    for (const said of ['ชุดที่ 1: เลือกวันอย่างน้อยหนึ่งวัน', 'ชุดที่ 2: ใส่เวลาแบบ 24 ชั่วโมง', '5 ถึง 720']) expect(alert, time).toContain(said)
    expect([sent, typed()]).toEqual([[], ['01:00', time, minutes]])
  }
})

test('PAY-08/S15 the page says which day and time is next, in Thailand, of what is typed and on', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-31T18:00:00+07:00') })
  try {
    plan.times = [{ minute: 1080, weekdays: [4, 5], isOn: true }, { minute: 1200, weekdays: [4], isOn: false }]
    await open()
    expect(says()).toContain('วันศุกร์ 1 ม.ค. 2570 18:00')
    await push('เปิดใช้', 2)
    expect(says()).toContain('วันพฤหัสบดี 31 ธ.ค. 2569 20:00')
  } finally { vi.useRealTimers() }
})

test('PAY-08/S17 somebody else was first: what it is now, and either of the two is kept', async () => {
  for (const [choice, kept] of [['บันทึกที่แก้ไว้แทน', 45], ['ใช้ที่คนอื่นแก้', 60]] as const) {
    plan = { mode: 'cut', countMinutes: 30, times: [], version: 1 }
    await open()
    plan = { mode: 'remind', countMinutes: 60, times: [{ minute: 485, weekdays: [6, 7], isOn: false }], version: 2 }
    await type(-1, '45')
    await save()
    expect(says()).toContain('ตอนนี้เป็น 08:05 ส อา (ปิดใช้) · เตือนอย่างเดียว · บอกเจ้าของเมื่อไม่นับเงินเกิน 60 นาที')
    expect(plan.countMinutes).toBe(60)
    await push(choice)
    expect([plan.countMinutes, typed().at(-1)]).toEqual([kept, `${kept}`])
    document.body.replaceChildren()
  }
})

test('PAY-08/S17 no answer keeps what is typed, and without the right nothing of the shop is shown', async () => {
  await open()
  await type(-1, '45')
  fates = ['dead']
  await save()
  expect([says().includes('ไม่ทราบว่าบันทึกแล้วหรือยัง'), typed(), plan.version]).toEqual([true, ['45'], 0])
  fates = ['lost']
  await save()
  expect([says().includes('บันทึกแล้ว'), typed(), plan.version]).toEqual([true, ['45'], 1])
  mayManage = false
  await type(-1, '50')
  await save()
  expect([card(), document.body.textContent?.includes('บอกเจ้าของเมื่อไม่นับเงินเกินกี่นาที')]).toEqual([undefined, false])
})
