// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Device } from '@/api/api.gen.schemas'
import { choose, click, described, find, mount, press, scan } from '@/ui/testing'
import { Devices } from './devices'

// Every device, person and password here is made up.
type Reply = { status: number; body?: unknown } | 'no answer'
const device = (id: number, code: string, name: string, rest: Partial<Device> = {}): Device => ({ id, code, name, version: 1, isThis: false, signedIn: false, lastSeenAt: null, revoked: null, ...rest })
const refused = (status: number, code: string, message: string, rest = {}): Reply => ({ status, body: { code, message, ...rest } })
const revokedNow = { at: '2026-12-26T07:05:00Z', by: 'สมมติ เจ้าของ', reason: 'เครื่องหาย' }
const [one, two] = [{ id: 1, name: 'สมมติ หนึ่ง' }, { id: 2, name: 'สมมติ สอง' }]
const people: Reply = { status: 200, body: { changePin: [one, two] } }

let devices: Device[]
let replies: Record<string, Reply>
let sent: { path: string; body: any }[]
/** What the server does when it takes a request, also when its answer is lost. */
let does: Record<string, () => void>
beforeEach(() => {
  devices = [
    device(1, 'A', 'หน้าร้าน', { isThis: true, signedIn: true, lastSeenAt: '2026-12-26T07:05:00Z' }),
    device(2, 'B', 'หลังร้าน'),
    device(3, 'C', 'เครื่องเก่า', { revoked: { at: '2026-12-24T18:30:00Z', by: null, reason: 'จอแตก' } }),
  ]
  replies = {}
  sent = []
  does = {}
  localStorage.clear()
  sessionStorage.clear()
  vi.stubGlobal('fetch', async (path: string, { method, body }: RequestInit) => {
    if (method === 'POST') sent.push({ path, body: JSON.parse(String(body)) })
    does[path]?.()
    const reply = replies[path] ?? (path === '/api/devices' ? { status: 200, body: devices } : { status: 204 })
    if (reply === 'no answer') throw new TypeError('Failed to fetch')
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), { status: reply.status })
  })
})
afterEach(() => { vi.unstubAllGlobals() })

const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 30)) })
const open = async () => { await mount(<QueryClientProvider client={new QueryClient()}><Devices /></QueryClientProvider>); await settle() }
const text = () => document.body.textContent
const dialog = () => document.querySelector('[role=dialog]')?.textContent
const alerts = () => [...document.querySelectorAll('[role=dialog] [role=alert]')].map((each) => each.textContent).join()
async function push(name: string) {
  const button = [...document.querySelectorAll('button')].find((each) => (each.getAttribute('aria-label') ?? each.textContent) === name)
  if (!button) throw new Error(`no button ${name} in ${text()}`)
  await click(button)
  await settle()
}
const field = (label: string) => find<HTMLInputElement>(`[id="${[...document.querySelectorAll('label')].find((each) => each.textContent === label)!.htmlFor}"]`)
const table = (label: string) => [...document.querySelectorAll(`[aria-label="${label}"] tbody tr`)].map((each) => [...each.children].slice(0, 4).map((cell) => (cell.lastElementChild ?? cell).textContent))

const account = { login: 'made-up-owner', password: 'made up words' }
async function fillIn(reason?: string) {
  if (reason) await choose(field('เหตุผล'), reason)
  await choose(field('ชื่อเข้าใช้'), account.login)
  await choose(field('รหัสผ่าน'), account.password)
}
const isRevoked = (id: number) => () => { devices = devices.map((each) => (each.id === id ? { ...each, signedIn: false, revoked: revokedNow } : each)) }
/** B, and the server does it. */
async function revokeB(reply: Reply = people) {
  await open()
  await push('เพิกถอน เครื่อง B · หลังร้าน')
  await fillIn('เครื่องหาย')
  replies['/api/devices/2/revoke'] = reply
  does['/api/devices/2/revoke'] = isRevoked(2)
  await push('เพิกถอนเครื่อง B')
}

test('SYS-05/S15 what there is to know about each device, and the revoked ones apart', async () => {
  await open()
  expect(table('เครื่องที่ใช้ได้').map((each) => each.slice(0, 3))).toEqual([['เครื่อง A · หน้าร้าน (เครื่องนี้)', '26 ธ.ค. 2569 14:05', 'เข้าใช้ร้านอยู่'], ['เครื่อง B · หลังร้าน', 'ไม่ทราบ', 'ไม่ได้เข้าใช้ร้าน']])
  expect(table('เครื่องที่เพิกถอนแล้ว')).toEqual([['เครื่อง C · เครื่องเก่า', '25 ธ.ค. 2569 01:30', 'ไม่ทราบ', 'จอแตก']])
  expect([...document.querySelectorAll('tbody button')].map((each) => each.getAttribute('aria-label'))).toEqual(['แก้ชื่อ เครื่อง A · หน้าร้าน', 'เพิกถอน เครื่อง A · หน้าร้าน', 'แก้ชื่อ เครื่อง B · หลังร้าน', 'เพิกถอน เครื่อง B · หลังร้าน', 'ดูคนที่ต้องเปลี่ยน PIN เครื่อง C · เครื่องเก่า'])
})

test('SYS-05/S15 a list that does not load: the reason, no old list, and another try', async () => {
  await open()
  await push('แก้ชื่อ เครื่อง B · หลังร้าน')
  replies['/api/devices'] = refused(403, 'forbidden', 'คุณไม่มีสิทธิ์ทำรายการนี้')
  await push('บันทึกชื่อ') // loads the list again
  expect([find('[role=status]:has(button)').textContent?.includes('คุณไม่มีสิทธิ์ทำรายการนี้'), document.querySelector('table')]).toEqual([true, null])
  replies = {}
  await push('ลองใหม่')
  expect(table('เครื่องที่ใช้ได้')).toHaveLength(2)
})

const isNamed = (name: string, version: number) => { devices = devices.map((each) => (each.id === 2 ? { ...each, name, version } : each)) }
const names = () => sent.map(({ body }) => body)
async function rename(to: string, reply?: Reply) {
  await open()
  await push('แก้ชื่อ เครื่อง B · หลังร้าน')
  await choose(field('ชื่อเครื่อง'), to)
  if (reply) replies['/api/devices/2/rename'] = reply
}

test('SYS-05/S16 a new name shows in the list, and the page says so', async () => {
  await rename('ห้องยา')
  does['/api/devices/2/rename'] = () => isNamed('ห้องยา', 2)
  await push('บันทึกชื่อ')
  expect(sent).toEqual([{ path: '/api/devices/2/rename', body: { version: 1, name: 'ห้องยา' } }])
  expect([dialog(), table('เครื่องที่ใช้ได้')[1]?.[0], find('[role=status]').textContent]).toEqual([undefined, 'เครื่อง B · ห้องยา', 'เปลี่ยนชื่อแล้ว: เครื่อง B · ห้องยา'])
})

test('SYS-05/S16 a name that cannot be used: why, beside the field, and it stays there', async () => {
  await rename('หน้าร้าน', refused(422, 'invalid', 'ข้อมูลยังไม่ถูกต้อง', { fields: [{ field: 'name', message: 'สาขานี้มีเครื่องชื่อนี้แล้ว ตั้งชื่ออื่น' }] }))
  await push('บันทึกชื่อ')
  expect([field('ชื่อเครื่อง').value, described(field('ชื่อเครื่อง')), alerts()]).toEqual(['หน้าร้าน', ['สาขานี้มีเครื่องชื่อนี้แล้ว ตั้งชื่ออื่น'], ''])
})

test('SYS-05/S16 somebody else was first: their name, and it is replaced only by saving once more', async () => {
  await rename('ห้องยา', refused(409, 'changed', 'มีคนแก้ไปก่อน'))
  isNamed('เคาน์เตอร์สอง', 2)
  await push('บันทึกชื่อ')
  expect(alerts()).toMatch(/มีคนแก้ข้อมูลนี้ไปก่อน.*ตอนนี้ชื่อ “เคาน์เตอร์สอง”/)
  expect(field('ชื่อเครื่อง').value).toBe('ห้องยา')
  replies = {}
  await push('บันทึกชื่อ')
  expect(names()).toEqual([{ version: 1, name: 'ห้องยา' }, { version: 2, name: 'ห้องยา' }])
})

test.each([[1, 'ห้องยา'], [2, 'หลังร้าน']])('SYS-05/S17 the colour mode of the device changed since: the name is sent once more by itself (%#)', async (refusals, shown) => {
  await rename('ห้องยา', refused(409, 'changed', 'มีคนแก้ไปก่อน'))
  isNamed('หลังร้าน', 2)
  does['/api/devices/2/rename'] = () => {
    if (sent.length <= refusals) return isNamed('หลังร้าน', sent.length + 1)
    replies = {}
    isNamed('ห้องยา', 9)
  }
  await push('บันทึกชื่อ')
  expect(names()).toEqual([{ version: 1, name: 'ห้องยา' }, { version: 2, name: 'ห้องยา' }])
  expect(table('เครื่องที่ใช้ได้')[1]?.[0]).toBe(`เครื่อง B · ${shown}`)
  expect([alerts().includes('ยังไม่ได้บันทึก'), text()?.includes('เปลี่ยนชื่อแล้ว')]).toEqual([refusals === 2, refusals === 1])
})

test.each(['เคาน์เตอร์สอง', 'หลังร้าน'])('SYS-05/S16 no answer, and then the name is %s: nothing goes over it before the page has said so', async (name) => {
  await rename('ห้องยา', 'no answer')
  isNamed(name, 3)
  await push('บันทึกชื่อ')
  replies['/api/devices/2/rename'] = refused(409, 'changed', 'มีคนแก้ไปก่อน')
  await push('บันทึกชื่อ')
  expect(names()).toEqual([{ version: 1, name: 'ห้องยา' }, { version: 1, name: 'ห้องยา' }])
  expect(alerts()).toContain(`ตอนนี้ชื่อ “${name}”`)
})

test('SYS-05/S16 the present name does not load: the old version is sent again, so nothing is overwritten unseen', async () => {
  await rename('ห้องยา', refused(409, 'changed', 'มีคนแก้ไปก่อน'))
  replies['/api/devices'] = 'no answer'
  await push('บันทึกชื่อ')
  expect(alerts()).toContain('โหลดชื่อตอนนี้ไม่ได้')
  await push('บันทึกชื่อ')
  expect(names()).toEqual([{ version: 1, name: 'ห้องยา' }, { version: 1, name: 'ห้องยา' }])
})

test.each([[true, 'เปลี่ยนชื่อแล้ว'], [false, 'ไม่ทราบว่าบันทึกแล้วหรือยัง']])('SYS-05/S16 no answer, and the server did it: %s', async (isDone, words) => {
  await rename(' ห้องยา ', 'no answer')
  if (isDone) does['/api/devices/2/rename'] = () => isNamed('ห้องยา', 2)
  await push('บันทึกชื่อ')
  expect(text()).toContain(words)
  expect(!!dialog()).toBe(!isDone)
})

test('SYS-05/S18 what will happen is said first, and for this device that you are out too', async () => {
  await open()
  await push('เพิกถอน เครื่อง B · หลังร้าน')
  expect(dialog()).toMatch(/เพิกถอน เครื่อง B · หลังร้าน.*เอาคืนไม่ได้.*คนที่ใช้เครื่องนี้อยู่จะออกจากร้านทันที/)
  expect(document.activeElement).toBe(field('เหตุผล'))
  await push('ไม่ทำ')
  await push('เพิกถอน เครื่อง A · หน้าร้าน')
  expect(dialog()).toContain('นี่คือเครื่องที่คุณใช้อยู่ คุณจะออกจากร้านทันที')
  expect(sent).toEqual([])
})

test.each<[string, Reply, string]>([
  ['a wrong password', refused(403, 'wrong_login', 'ชื่อเข้าใช้หรือรหัสผ่านไม่ถูกต้อง'), 'ชื่อเข้าใช้หรือรหัสผ่านไม่ถูกต้อง'],
  ['a pause', refused(429, 'password_paused', 'ใส่ผิดหลายครั้ง', { retryAfterSeconds: 300 }), 'ใส่ผิดหลายครั้ง'],
  ['not an owner', refused(403, 'forbidden', 'ให้เจ้าของร้านเปิดสิทธิ์'), 'บัญชีนี้ไม่ใช่เจ้าของสาขานี้'],
  ['the last device', refused(409, 'last_device', 'สาขานี้เหลือเครื่องนี้เครื่องเดียว ระหว่างนี้ให้ออกจากบัญชีร้านแทน'), 'เหลือเครื่องนี้เครื่องเดียว'],
])('SYS-05/S18 %s: why, and what was typed stays', async (what, reply, words) => {
  await open()
  await push('เพิกถอน เครื่อง B · หลังร้าน')
  await fillIn('เครื่องหาย')
  replies['/api/devices/2/revoke'] = reply
  await push('เพิกถอนเครื่อง B')
  expect(alerts()).toContain(words)
  expect(dialog()?.includes('ลองใหม่ได้ในอีก 5:00 นาที')).toBe(what === 'a pause')
  expect([field('เหตุผล').value, field('รหัสผ่าน').value, table('เครื่องที่ใช้ได้').length]).toEqual(['เครื่องหาย', account.password, 2])
  expect(sent).toEqual([{ path: '/api/devices/2/revoke', body: { ...account, reason: 'เครื่องหาย' } }])
})

test('SYS-05/S18 no reason: said beside the field', async () => {
  await open()
  await push('เพิกถอน เครื่อง B · หลังร้าน')
  replies['/api/devices/2/revoke'] = refused(422, 'invalid', 'ข้อมูลยังไม่ถูกต้อง', { fields: [{ field: 'reason', message: 'ใส่เหตุผล' }] })
  await push('เพิกถอนเครื่อง B')
  expect([described(field('เหตุผล'))[0], alerts()]).toEqual(['ใส่เหตุผล', ''])
})

test('SYS-05/S19 no answer: not known, until the list says that it is revoked, and then the names can be asked for', async () => {
  await open()
  await push('เพิกถอน เครื่อง B · หลังร้าน')
  await fillIn('เครื่องหาย')
  replies['/api/devices/2/revoke'] = 'no answer'
  for (const list of ['no answer', undefined] as const) {
    if (list) replies['/api/devices'] = list
    else delete replies['/api/devices']
    await push('เพิกถอนเครื่อง B')
    expect(dialog()).toContain('จึงไม่ทราบว่าเพิกถอนแล้วหรือยัง')
    expect(dialog()).not.toMatch(/ถูกเพิกถอนแล้ว|ไม่สำเร็จ/)
  }
  does['/api/devices/2/revoke'] = isRevoked(2)
  await push('เพิกถอนเครื่อง B')
  expect(dialog()).toContain('เครื่องนี้ถูกเพิกถอนแล้ว แต่ไม่ได้รายชื่อ')
  replies['/api/devices/2/revoke'] = people
  await push('เพิกถอนเครื่อง B')
  expect(dialog()).toContain('2 คนนี้ต้องเปลี่ยน PIN')
  expect(dialog()).not.toContain('มีคนเพิกถอนเครื่องนี้ไปก่อนแล้ว')
})

test('SYS-05/S20 who has to change their PIN and how, until somebody presses the button, and kept nowhere', async () => {
  const written = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => vi.spyOn(console, level))
  await revokeB()
  expect([...document.querySelectorAll('[role=dialog] li')].map((each) => each.textContent)).toEqual([one.name, two.name])
  expect(dialog()).toMatch(/26 ธ\.ค\. 2569 14:05 โดย สมมติ เจ้าของ · เหตุผล: เครื่องหาย.*เปลี่ยน PIN.*ให้เจ้าของคนนั้นเปลี่ยนรหัสผ่านที่รหัสผ่านของเจ้าของ/)
  expect([...document.querySelectorAll('[role=dialog] a')].map((each) => each.getAttribute('href'))).toEqual(['/settings/staff', '/settings/shop#owner-password'])
  await press('Escape')
  await scan()
  await click(find('[data-slot=dialog-overlay]'))
  await settle()
  expect(dialog()).toContain(two.name)
  expect(JSON.stringify([{ ...localStorage, ...sessionStorage }, written.flatMap((each) => each.mock.calls)])).not.toMatch(/สมมติ|made up/)
  await push('จดแล้ว ปิดรายชื่อ')
  expect([dialog(), text()?.includes(two.name)]).toEqual([undefined, false])
  expect(table('เครื่องที่เพิกถอนแล้ว')).toHaveLength(2)
})

test('SYS-05/S20 nobody has to change anything: it says so', async () => {
  await revokeB({ status: 200, body: { changePin: [] } })
  expect(dialog()).toContain('ไม่มีใครต้องเปลี่ยน PIN')
})

test('SYS-05/S20 somebody else was first: who, when, and that their reason stays', async () => {
  await open()
  await push('เพิกถอน เครื่อง B · หลังร้าน')
  await fillIn('เลิกใช้')
  replies['/api/devices/2/revoke'] = people
  does['/api/devices/2/revoke'] = isRevoked(2)
  await push('เพิกถอนเครื่อง B')
  expect(dialog()).toMatch(/มีคนเพิกถอนเครื่องนี้ไปก่อนแล้ว.*สมมติ เจ้าของ · เหตุผล: เครื่องหาย/)
})

test('SYS-05/S20 this device, and the shop has another one: the password is changed there', async () => {
  await open()
  await push('เพิกถอน เครื่อง A · หน้าร้าน')
  await fillIn('เครื่องหาย')
  replies['/api/devices/1/revoke'] = people
  await push('เพิกถอนเครื่อง A')
  expect(dialog()).toContain('ให้แต่ละคนปลดล็อกเครื่องอื่นของร้าน กดชื่อ')
  expect(dialog()).toContain('เปลี่ยนรหัสผ่าน โดยใช้เครื่องอื่นของร้าน แล้วไปที่หน้า')
})

test('SYS-05/S22 the names of a device that was revoked before, with the account of an owner', async () => {
  await open()
  await push('ดูคนที่ต้องเปลี่ยน PIN เครื่อง C · เครื่องเก่า')
  await fillIn()
  replies['/api/devices/3/revoke'] = people
  await push('ดูรายชื่อ')
  expect(sent).toEqual([{ path: '/api/devices/3/revoke', body: { ...account, reason: 'จอแตก' } }])
  expect(dialog()).toContain(one.name)
})
