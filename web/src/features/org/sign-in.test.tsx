// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, type ReactNode } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ShopToSignIn } from '@/api/api.gen.schemas'
import { choose, click, find, mount, press, scan } from '@/ui/testing'
import { ChangePin } from './new-pin'
import { SignIn } from './sign-in'
import { Who } from './who'

// The shops, the people and the words to sign in with are made up.
const shop = (id: number, name: string, devices: ShopToSignIn['devices'] = [{ id: id * 10, code: 'A', name: 'หน้าร้าน', inUse: false }, { id: id * 10 + 1, code: 'B', name: 'หลังร้าน', inUse: true }]): ShopToSignIn => ({ id, name, devices })
type Reply = { status: number; body?: unknown } | 'no answer'
const refuse = (status: number, code: string, message: string, rest = {}): Reply => ({ status, body: { code, message, ...rest } })

let replies: Record<string, Reply>
let sent: { path: string; body: any }[]
let hold: Promise<void> | undefined
let done: number
beforeEach(() => {
  replies = { '/api/device': { status: 200, body: { shop: 'ร้านสมมติ', device: 'หน้าร้าน', people: [{ id: 1, name: 'สมมติ หนึ่ง' }, { id: 2, name: 'สมมติ สอง' }] } } }
  sent = []
  hold = undefined
  done = 0
  vi.stubGlobal('fetch', async (path: string, { method, body }: RequestInit) => {
    if (method === 'POST') {
      sent.push({ path, body: JSON.parse(String(body)) })
      await hold
    }
    const reply = replies[path] ?? { status: 204 }
    if (reply === 'no answer') throw new TypeError('Failed to fetch')
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), { status: reply.status })
  })
})
afterEach(() => { vi.useRealTimers() })

const settle = () => act(async () => { await new Promise((ready) => setTimeout(ready, 20)) })
const show = async (element: ReactNode) => { await mount(<QueryClientProvider client={new QueryClient()}>{element}</QueryClientProvider>); await settle() }
const finished = async () => { done += 1 }
const text = () => document.body.textContent
/** An answer that comes when the test says so. */
function later() {
  let answer!: () => void
  const promise = new Promise<void>((ready) => { answer = ready })
  return { promise, answer }
}
/** Without the letter in the avatar, which nobody hears. */
const nameOf = (each: Element) => each.getAttribute('aria-label') ?? [...each.childNodes].map((node) => (node instanceof Element && node.getAttribute('aria-hidden') ? '' : node.textContent)).join('')
const button = (name: string) => {
  const found = [...document.querySelectorAll('button')].find((each) => nameOf(each) === name)
  if (!found) throw new Error(`no button ${name} in ${text()}`)
  return found
}
const push = async (name: string) => { await click(button(name)); await settle() }
const field = (label: string) => {
  const found = [...document.querySelectorAll('label')].find((each) => each.textContent === label)
  if (!found) throw new Error(`no field ${label} in ${text()}`)
  return found.htmlFor ? find<HTMLInputElement>(`[id="${found.htmlFor}"]`) : found.querySelector('input')!
}
const typeAccount = async () => {
  await choose(field('ชื่อเข้าใช้'), 'made-up-owner')
  await choose(field('รหัสผ่าน'), 'made up words')
}
const pick = (label: string, value: string) => choose(find<HTMLSelectElement>(`[id="${field(label).id}"]`), value)
const account = { login: 'made-up-owner', password: 'made up words' }

test('SYS-03/S50 first the account, then the shop and the device', async () => {
  await show(<SignIn onDone={finished} />)
  await typeAccount()
  replies['/api/device/sign-in'] = { status: 200, body: [shop(1, 'สาขาหนึ่ง'), shop(2, 'สาขาสอง')] }
  await push('ต่อไป')
  expect(sent[0]?.body).toEqual({ ...account, shopId: null, deviceId: null, newDevice: null, takeOver: false })
  expect(button('เข้าใช้').disabled).toBe(true)
  await pick('สาขา', '2')
  await pick('เครื่องนี้คือ', '20')
  replies['/api/device/sign-in'] = { status: 204 }
  await push('เข้าใช้')
  expect(sent[1]?.body).toEqual({ ...account, shopId: 2, deviceId: 20, newDevice: null, takeOver: false })
  expect(done).toBe(1)
})

test('SYS-03/S50 a new device gets a name, what is wrong stands beside it, and another account chooses again', async () => {
  await show(<SignIn onDone={finished} />)
  await typeAccount()
  replies['/api/device/sign-in'] = { status: 200, body: [shop(1, 'สาขาหนึ่ง', [])] }
  await push('ต่อไป')
  await pick('เครื่องนี้คือ', 'new')
  await choose(field('ชื่อเครื่องใหม่'), 'หน้าร้าน')
  replies['/api/device/sign-in'] = refuse(422, 'invalid', 'ข้อมูลยังไม่ถูกต้อง', { fields: [{ field: 'newDevice', message: 'สาขานี้มีเครื่องชื่อนี้แล้ว' }] })
  await push('เข้าใช้')
  expect(sent[1]?.body).toMatchObject({ shopId: 1, deviceId: null, newDevice: 'หน้าร้าน' })
  expect(field('ชื่อเครื่องใหม่').getAttribute('aria-invalid')).toBe('true')
  expect(text()).toContain('สาขานี้มีเครื่องชื่อนี้แล้ว')
  await choose(field('รหัสผ่าน'), 'other words')
  expect(text()).not.toContain('เครื่องนี้คือ')
  button('ต่อไป')
})

test('SYS-05/S23 no more new devices today: the words of the server, and one that is there can be chosen instead', async () => {
  await show(<SignIn onDone={finished} />)
  await typeAccount()
  replies['/api/device/sign-in'] = { status: 200, body: [shop(1, 'สาขาหนึ่ง')] }
  await push('ต่อไป')
  await pick('เครื่องนี้คือ', 'new')
  await choose(field('ชื่อเครื่องใหม่'), 'เครื่องที่หก')
  const words = 'บัญชีนี้ตั้งเครื่องใหม่ครบ 5 เครื่องใน 24 ชั่วโมงแล้ว ตั้งเพิ่มได้ในอีกราว 7 ชั่วโมง หรือเลือกเครื่องเดิม'
  replies['/api/device/sign-in'] = refuse(409, 'devices_used', words)
  await push('เข้าใช้')
  expect(find('[role=alert]').textContent).toContain(words)
  replies = {}
  await pick('เครื่องนี้คือ', '10')
  await push('เข้าใช้')
  expect([sent.at(-1)?.body, done]).toEqual([{ ...account, shopId: 1, deviceId: 10, newDevice: null, takeOver: false }, 1])
})

test('SYS-03/S50 sends once, and says why it was refused', async () => {
  await show(<SignIn onDone={finished} />)
  await typeAccount()
  const { promise, answer } = later()
  hold = promise
  replies['/api/device/sign-in'] = refuse(403, 'wrong_login', 'ชื่อเข้าใช้หรือรหัสผ่านไม่ถูกต้อง')
  const form = find<HTMLFormElement>('form')
  await act(async () => { form.requestSubmit(); form.requestSubmit() })
  answer()
  await settle()
  expect(sent).toHaveLength(1)
  expect(find('[role=alert]').textContent).toContain('ชื่อเข้าใช้หรือรหัสผ่านไม่ถูกต้อง')
  replies['/api/device/sign-in'] = 'no answer'
  await push('ต่อไป')
  expect(find('[role=alert]').textContent).toContain('ติดต่อเซิร์ฟเวอร์ไม่ได้')
})

test('SYS-03/S51 a device that another browser uses is replaced only after somebody says so', async () => {
  await show(<SignIn onDone={finished} />)
  await typeAccount()
  replies['/api/device/sign-in'] = { status: 200, body: [shop(1, 'สาขาหนึ่ง', [...shop(1, '').devices, { id: 12, code: 'C', name: 'ห้องยา', inUse: true }])] }
  await push('ต่อไป')
  await pick('เครื่องนี้คือ', '11')
  expect(button('เข้าใช้').disabled).toBe(true)
  await click(field('แทนที่เบราว์เซอร์นั้น'))
  expect(button('เข้าใช้').disabled).toBe(false)
  await pick('เครื่องนี้คือ', '12')
  expect(button('เข้าใช้').disabled).toBe(true)
  await pick('เครื่องนี้คือ', '10')
  // It was free when the list was made.
  replies['/api/device/sign-in'] = refuse(409, 'device_in_use', 'มีเบราว์เซอร์อื่นเข้าใช้เป็นเครื่องนี้อยู่')
  await push('เข้าใช้')
  expect(sent.at(-1)?.body).toMatchObject({ deviceId: 10, takeOver: false })
  expect(button('เข้าใช้').disabled).toBe(true)
  await act(async () => find<HTMLFormElement>('form').requestSubmit())
  expect(sent).toHaveLength(2)
  await click(field('แทนที่เบราว์เซอร์นั้น'))
  replies['/api/device/sign-in'] = { status: 204 }
  await push('เข้าใช้')
  expect(sent.at(-1)?.body).toMatchObject({ deviceId: 10, takeOver: true })
  expect(done).toBe(1)
})

const page = () => document.documentElement.outerHTML + location.href
const openPad = async () => { await show(<Who onChange={finished} onLost={async () => {}} />); await push('สมมติ สอง') }
/** Until the last digit of the keyboard is surely not the first one of a scan. */
const pause = () => act(async () => { await new Promise((ready) => setTimeout(ready, 120)) })
const type = async (digits: string) => { for (const digit of digits) await press(digit); await pause(); await settle() }
const entered = () => /\d+/.exec(find('[aria-label^="ใส่แล้ว"]').getAttribute('aria-label') ?? '')?.[0]
const tries = () => sent.map(({ body }) => body.pin)

test('SYS-03/S52 a person is chosen and the sixth digit sends the PIN, from keys and from buttons', async () => {
  await openPad()
  expect(text()).toContain('สมมติ สอง')
  replies['/api/device/unlock'] = refuse(403, 'wrong_pin', 'PIN ไม่ถูกต้อง')
  await type('80402')
  expect([entered(), tries()]).toEqual(['5', []])
  await press('Backspace')
  await type('26')
  expect(sent).toEqual([{ path: '/api/device/unlock', body: { staffId: 2, pin: '804026' } }])
  expect([find('[role=alert]').textContent, entered(), done]).toEqual(['PIN ไม่ถูกต้อง', '0', 0])
  replies['/api/device/unlock'] = { status: 204 }
  for (const digit of '917305') await click(button(digit))
  await settle()
  expect([tries(), done]).toEqual([['804026', '917305'], 1])
})

test('SYS-03/S52 the keys of a Thai keyboard are digits too', async () => {
  await openPad()
  for (const [index, code] of ['Digit8', 'Digit0', 'Numpad4', 'Digit0', 'Digit2', 'Digit6'].entries()) {
    const event = new KeyboardEvent('keydown', { key: 'ค', code, bubbles: true, cancelable: true })
    Object.defineProperty(event, 'timeStamp', { value: 1e6 + index * 300 })
    await act(async () => document.body.dispatchEvent(event))
  }
  await pause()
  expect(tries()).toEqual(['804026'])
})

test('SYS-03/S52 a person without a PIN reads what to do', async () => {
  await openPad()
  replies['/api/device/unlock'] = refuse(409, 'no_pin', 'ยังไม่ได้ตั้ง PIN ให้ขอรหัสตั้ง PIN จากเจ้าของ')
  await type('804026')
  expect(find('[role=alert]').textContent).toContain('ขอรหัสตั้ง PIN จากเจ้าของ')
})

test('SYS-03/S52 nobody else can be chosen while a PIN is checked', async () => {
  await openPad()
  const { promise, answer } = later()
  hold = promise
  replies['/api/device/unlock'] = refuse(403, 'wrong_pin', 'PIN ไม่ถูกต้อง')
  await type('804026')
  await push('เลือกคนอื่น')
  expect(find('h1').textContent).toBe('สมมติ สอง')
  answer()
  await settle()
  await push('เลือกคนอื่น')
  expect(find('h1').textContent).toBe('ใครใช้เครื่องนี้')
})

test('SYS-03/S50 an answer that says nothing is told in words, and can be tried again', async () => {
  await show(<SignIn onDone={finished} />)
  await typeAccount()
  replies['/api/device/sign-in'] = { status: 502 }
  await push('ต่อไป')
  expect(find('[role=alert]').textContent).toContain('ติดต่อเซิร์ฟเวอร์ไม่ได้')
  await push('ต่อไป')
  expect(sent).toHaveLength(2)
})

test('SYS-03/S52 the PIN and the password are not in the page, the address or the console', async () => {
  const written = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => vi.spyOn(console, level))
  await openPad()
  replies['/api/device/unlock'] = refuse(403, 'wrong_pin', 'PIN ไม่ถูกต้อง')
  await type('80402')
  expect(page()).not.toContain('80402')
  await type('6')
  expect(page()).not.toContain('804026')
  await push('เลือกคนอื่น')
  await push('ออกจากบัญชีร้าน')
  await typeAccount()
  expect(field('รหัสผ่าน').type).toBe('password')
  expect(page()).not.toContain(account.password)
  expect(JSON.stringify(written.flatMap((each) => each.mock.calls))).not.toMatch(/80402|made up words/)
})

test('SYS-03/S53 a pause counts down from what the server says, and nothing is sent in it', async () => {
  await openPad()
  replies['/api/device/unlock'] = refuse(429, 'pin_paused', 'ใส่ผิดหลายครั้งจึงพักไว้ก่อน', { retryAfterSeconds: 65 })
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] })
  await type('804026')
  expect(find('[role=timer]').textContent).toContain('1:05')
  await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
  expect(find('[role=timer]').textContent).toContain('1:00')
  await type('804026')
  await click(button('8'))
  expect([sent.length, entered()]).toEqual([1, '0'])
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
  expect(document.querySelector('[role=timer]')).toBeNull()
  await type('804026')
  expect(sent).toHaveLength(2)
})

test('SYS-03/S54 a key that is held down is one digit', async () => {
  await openPad()
  await press('8')
  for (let i = 0; i < 9; i++) await press('8', { repeat: true, after: 60 })
  expect([entered(), sent.length]).toEqual(['1', 0])
})

test.each(['0000000', '804026', 'DO80402651'])('SYS-03/S54 a scanner does not send a PIN (%s)', async (code) => {
  await openPad()
  await press('8')
  await scan(code)
  expect([entered(), sent.length]).toEqual(['0', 0])
  expect(find('[role=alert]').textContent).toContain('เครื่องสแกน')
  await type('804026')
  expect(tries()).toEqual(['804026'])
})

test.each(['6000000000009', '9000000000001'])('SYS-03/S79 a scan after five digits sends nothing, whatever its first one is (%s)', async (code) => {
  await openPad()
  await type('80402')
  await scan(code)
  await pause()
  expect([entered(), sent.length]).toEqual(['0', 0])
  expect(find('[role=alert]').textContent).toContain('เครื่องสแกน')
  await push('ตั้ง PIN ด้วยรหัสจากเจ้าของ')
  await type('0123456')
  await scan(code)
  await pause()
  expect([entered(), padSays()]).toEqual(['0', 'ใส่รหัสตั้ง PIN 8 หลัก'])
})
test('SYS-03/S79 whoever types fast sends it once, and a digit on the page sends it at once', async () => {
  await openPad()
  for (const digit of '804026') await press(digit, { after: 60 })
  await pause()
  expect(tries()).toEqual(['804026'])
  sent = []
  for (const digit of '80402') await press(digit)
  await click(button('6'))
  expect(tries()).toEqual(['804026'])
})
test('SYS-03/S79 whoever types on without a stop loses no digit between the code and the new PIN', async () => {
  await openCode()
  for (const digit of '01234567804026804026') await press(digit, { after: 60 })
  await pause()
  expect(bodies(setPath)).toEqual([{ code: '01234567', newPin: '804026' }])
})
test('SYS-03/S79 nothing is sent after somebody left', async () => {
  await openPad()
  for (const digit of '804026') await press(digit)
  await click(button('ตั้ง PIN ด้วยรหัสจากเจ้าของ'))
  await pause()
  expect(sent).toEqual([])
})
test('SYS-03/S54 a scan on a digit that has the focus does not press it', async () => {
  await openPad()
  button('5').focus()
  await scan('000000')
  expect([entered(), sent.length]).toEqual(['0', 0])
})

test('SYS-03/S54 digits that come while the server thinks are not sent, then or later', async () => {
  await openPad()
  const { promise, answer } = later()
  hold = promise
  replies['/api/device/unlock'] = refuse(403, 'wrong_pin', 'PIN ไม่ถูกต้อง')
  await type('8040261234567')
  answer()
  await settle()
  expect([tries(), entered()]).toEqual([['804026'], '0'])
})

test('SYS-03/S57 the shop account is left only with the login of an owner', async () => {
  await show(<Who onChange={finished} onLost={async () => {}} />)
  await push('ออกจากบัญชีร้าน')
  await typeAccount()
  replies['/api/device/sign-out'] = refuse(403, 'wrong_login', 'ชื่อเข้าใช้หรือรหัสผ่านไม่ถูกต้อง')
  await push('ออกจากบัญชี')
  expect(sent).toEqual([{ path: '/api/device/sign-out', body: account }])
  expect([find('[role=dialog] [role=alert]').textContent?.includes('ไม่ถูกต้อง'), done]).toEqual([true, 0])
  replies['/api/device/sign-out'] = refuse(429, 'password_paused', 'ใส่ผิดหลายครั้งจึงพักไว้ก่อน', { retryAfterSeconds: 60 })
  // Here the sum of the clock and 60 seconds, less the clock, is a little more than 60 seconds.
  const clock = vi.spyOn(performance, 'now').mockReturnValue(8000.1)
  await push('ออกจากบัญชี')
  clock.mockRestore()
  expect(find('[role=dialog] [role=timer]').textContent).toContain('1:00')
  await push('ออกจากบัญชี')
  expect([sent.length, done]).toEqual([2, 0])
})

test('SYS-03/S57 after leaving, the gate is asked what comes next', async () => {
  await show(<Who onChange={finished} onLost={async () => {}} />)
  await push('ออกจากบัญชีร้าน')
  await typeAccount()
  await push('ออกจากบัญชี')
  expect(done).toBe(1)
})

const padSays = () => find('[aria-label^="ใส่แล้ว"]').previousElementSibling?.textContent
const bodies = (path: string) => sent.filter((each) => each.path === path).map(({ body }) => body)
const setPath = '/api/staff/2/pin'
const newPin = refuse(422, 'invalid', 'ข้อมูลยังไม่ถูกต้อง', { fields: [{ field: 'newPin', message: 'PIN นี้เดาง่าย' }] })
const openCode = async () => { await openPad(); await push('ตั้ง PIN ด้วยรหัสจากเจ้าของ') }

test('SYS-03/S58 a code and twice the same PIN set it and open the program', async () => {
  await openCode()
  expect(padSays()).toBe('ใส่รหัสตั้ง PIN 8 หลัก')
  await type('01234567')
  expect(padSays()).toBe('ตั้ง PIN ใหม่ 6 หลัก')
  await type('804026')
  expect(padSays()).toBe('ใส่ PIN ใหม่อีกครั้ง')
  expect(sent).toEqual([])
  await type('804026')
  expect(sent).toEqual([{ path: setPath, body: { code: '01234567', newPin: '804026' } }, { path: '/api/device/unlock', body: { staffId: 2, pin: '804026' } }])
  expect(done).toBe(1)
})

test('SYS-03/S58 a new PIN that differs or is refused is asked for again without the code', async () => {
  await openCode()
  await type('01234567')
  await type('804026')
  await type('804027')
  expect([padSays(), sent.length]).toEqual(['ตั้ง PIN ใหม่ 6 หลัก', 0])
  expect(find('[role=alert]').textContent).toContain('ไม่ตรงกัน')
  replies[setPath] = newPin
  await type('111111')
  await type('111111')
  expect([padSays(), find('[role=alert]').textContent]).toEqual(['ตั้ง PIN ใหม่ 6 หลัก', 'PIN นี้เดาง่าย'])
  replies[setPath] = refuse(403, 'wrong_code', 'รหัสตั้ง PIN ไม่ถูกต้อง')
  await type('804026')
  await type('804026')
  expect(bodies(setPath).at(-1)).toEqual({ code: '01234567', newPin: '804026' })
  expect([padSays(), find('[role=alert]').textContent, done]).toEqual(['ใส่รหัสตั้ง PIN 8 หลัก', 'รหัสตั้ง PIN ไม่ถูกต้อง', 0])
})

test('SYS-03/S58 a pause holds for the code and for the PIN', async () => {
  await openCode()
  replies[setPath] = refuse(429, 'pin_paused', 'พักไว้ก่อน', { retryAfterSeconds: 60 })
  await type('01234567')
  await type('804026')
  await type('804026')
  await push('กลับไปใส่ PIN')
  await type('804026')
  expect([sent.length, find('[role=timer]').textContent?.includes('ลองใหม่ได้ในอีก')]).toEqual([1, true])
  // The server ends the pause when it gives a code.
  await push('ตั้ง PIN ด้วยรหัสจากเจ้าของ')
  await push('ออกรหัสด้วยบัญชีเจ้าของ')
  await push('ไม่ทำ')
  expect(document.querySelector('[role=timer]')).not.toBeNull()
  await push('ออกรหัสด้วยบัญชีเจ้าของ')
  await typeAccount()
  replies['/api/staff/2/pin-code'] = { status: 200, body: { code: '01234567', minutes: 15 } }
  await push('ออกรหัส')
  await push('ปิดรหัส')
  expect(document.querySelector('[role=timer]')).toBeNull()
  await type('01234567')
  expect(padSays()).toBe('ตั้ง PIN ใหม่ 6 หลัก')
})

test('SYS-03/S59 without an answer the new PIN is tried first, and the code is not sent again', async () => {
  await openCode()
  replies[setPath] = 'no answer'
  await type('01234567')
  await type('804026')
  await type('804026')
  expect(padSays()).toBe('ใส่ PIN 6 หลัก')
  expect(text()).toContain('ลองใส่ PIN ใหม่ก่อน')
  expect(sent).toHaveLength(1)
  await type('804026')
  expect([bodies(setPath).length, bodies('/api/device/unlock'), done]).toEqual([1, [{ staffId: 2, pin: '804026' }], 1])
})

test('SYS-03/S60 the present PIN comes first, and a wrong one is asked for again', async () => {
  await show(<ChangePin onDone={() => { done += 1 }} onCancel={() => {}} />)
  replies['/api/me/pin'] = refuse(403, 'wrong_pin', 'PIN ไม่ถูกต้อง')
  expect(padSays()).toBe('ใส่ PIN เดิม 6 หลัก')
  for (const pin of ['804026', '913057', '913057']) await type(pin)
  expect([padSays(), find('[role=alert]').textContent, done]).toEqual(['ใส่ PIN เดิม 6 หลัก', 'PIN ไม่ถูกต้อง', 0])
  replies['/api/me/pin'] = 'no answer'
  for (const pin of ['804026', '913057', '913057']) await type(pin)
  expect(find('[role=alert]').textContent).toContain('อาจเปลี่ยนไปแล้ว')
  replies['/api/me/pin'] = { status: 204 }
  for (const pin of ['804026', '913057', '913057']) await type(pin)
  expect(bodies('/api/me/pin').map(({ pin, newPin: next }) => `${pin} ${next}`)).toEqual(['804026 913057', '804026 913057', '804026 913057'])
  expect(done).toBe(1)
})

test('SYS-03/S61 SYS-03/S62 on the locked screen an owner gives a code, which is shown once and kept nowhere', async () => {
  const written = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => vi.spyOn(console, level))
  await openCode()
  await push('ออกรหัสด้วยบัญชีเจ้าของ')
  expect(find('[role=dialog]').textContent).toContain('สมมติ สอง')
  await typeAccount()
  replies['/api/staff/2/pin-code'] = refuse(403, 'wrong_login', 'ชื่อเข้าใช้หรือรหัสผ่านไม่ถูกต้อง')
  await push('ออกรหัส')
  expect(find('[role=dialog] [role=alert]').textContent).toContain('ไม่ถูกต้อง')
  replies['/api/staff/2/pin-code'] = { status: 200, body: { code: '01234567', minutes: 15 } }
  await push('ออกรหัส')
  expect(bodies('/api/staff/2/pin-code')).toEqual([account, account])
  expect(find('[role=dialog]').textContent).toMatch(/สมมติ สอง.*0123 4567.*15 นาที/)
  await press('Escape')
  expect(text()).toContain('0123 4567')
  await push('ปิดรหัส')
  await type('01234567')
  await type('804026')
  expect(page()).not.toMatch(/0123 ?4567|804026|made up words/)
  await type('804026')
  expect(page() + JSON.stringify({ ...localStorage, ...sessionStorage }) + JSON.stringify(written.flatMap((each) => each.mock.calls))).not.toMatch(/0123 ?4567|804026|made up words/)
})

const leave = () => act(async () => { await vi.advanceTimersByTimeAsync(121_000) })

test('SYS-03/S63 a locked screen that is left alone drops a code and the account of the owner, but waits for an answer', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
  await openCode()
  await push('ออกรหัสด้วยบัญชีเจ้าของ')
  await typeAccount()
  await leave()
  expect([find('h1').textContent, document.querySelector('[role=dialog]')]).toEqual(['ใครใช้เครื่องนี้', null])
  await push('สมมติ สอง')
  await push('ตั้ง PIN ด้วยรหัสจากเจ้าของ')
  await push('ออกรหัสด้วยบัญชีเจ้าของ')
  expect(field('รหัสผ่าน').value).toBe('')
  const { promise, answer } = later()
  hold = promise
  replies['/api/staff/2/pin-code'] = { status: 200, body: { code: '01234567', minutes: 15 } }
  await push('ออกรหัส')
  await leave()
  expect(document.querySelector('[role=dialog]')).not.toBeNull()
  answer()
  await settle()
  await leave()
  expect([find('h1').textContent, text()?.includes('0123')]).toEqual(['ใครใช้เครื่องนี้', false])
  expect(sent.map(({ path }) => path)).toEqual(['/api/staff/2/pin-code'])
  // After a sleep the key comes before the timer.
  await push('สมมติ สอง')
  await type('80402')
  vi.setSystemTime(Date.now() + 121_000)
  await type('6')
  expect([find('h1').textContent, sent.length]).toEqual(['ใครใช้เครื่องนี้', 1])
})

test('SYS-03/S72 leaving the shop account is dropped when nobody is there, but waits for an answer', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
  await show(<Who onChange={finished} onLost={async () => {}} />)
  await push('ออกจากบัญชีร้าน')
  await typeAccount()
  await leave()
  expect(document.querySelector('[role=dialog]')).toBeNull()
  await push('ออกจากบัญชีร้าน')
  expect([field('ชื่อเข้าใช้').value, field('รหัสผ่าน').value]).toEqual(['', ''])
  await typeAccount()
  const { promise, answer } = later()
  hold = promise
  replies['/api/device/sign-out'] = refuse(403, 'wrong_login', 'ชื่อเข้าใช้หรือรหัสผ่านไม่ถูกต้อง')
  await push('ออกจากบัญชี')
  await leave()
  expect(document.querySelector('[role=dialog]')).not.toBeNull()
  answer()
  await settle()
  await leave()
  expect([document.querySelector('[role=dialog]'), sent.length]).toEqual([null, 1])
})

test('SYS-03/S72 without an answer the gate asks whether the device has left the shop', async () => {
  await show(<Who onChange={finished} onLost={async () => {}} />)
  await push('ออกจากบัญชีร้าน')
  await typeAccount()
  replies['/api/device/sign-out'] = 'no answer'
  await push('ออกจากบัญชี')
  expect([done, find('[role=dialog]').textContent?.includes('ติดต่อเซิร์ฟเวอร์ไม่ได้')]).toEqual([1, true])
})

const codePath = '/api/staff/2/pin-code'
const given = { status: 200, body: { code: '01234567', minutes: 15 } }
const openMine = async () => { await openPad(); await push('ฉันเป็นเจ้าของ ตั้ง PIN ของฉัน'); await typeAccount() }
const twice = async (pin: string) => { await type(pin); await type(pin) }

test('SYS-03/S100 an owner sets their own PIN in one dialog, and never sees the code', async () => {
  const written = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => vi.spyOn(console, level))
  await openMine()
  replies[codePath] = given
  await push('ต่อไป ตั้ง PIN')
  expect([document.querySelectorAll('[role=dialog]').length, padSays()]).toEqual([1, 'ตั้ง PIN ใหม่ 6 หลัก'])
  const isKept = /0123 ?4567|804026|made up words/
  const kept = () => page() + JSON.stringify({ ...localStorage, ...sessionStorage }) + JSON.stringify(written.flatMap((each) => each.mock.calls))
  expect(kept()).not.toMatch(isKept)
  await type('804026')
  expect(kept()).not.toMatch(isKept)
  await type('804026')
  expect(sent).toEqual([{ path: codePath, body: account }, { path: setPath, body: { code: '01234567', newPin: '804026' } }, { path: '/api/device/unlock', body: { staffId: 2, pin: '804026' } }])
  expect([done, document.querySelector('[role=dialog]')]).toEqual([1, null])
  expect(kept()).not.toMatch(isKept)
})

test('SYS-03/S101 without a PIN both ways are told: of an owner, and of anybody else', async () => {
  await openPad()
  replies['/api/device/unlock'] = refuse(409, 'no_pin', 'made up')
  await type('804026')
  expect(find('[role=alert]').textContent).toMatch(/ยังไม่ได้ตั้ง PIN.*เจ้าของตั้งเองได้.*คนอื่นขอรหัสตั้ง PIN จากเจ้าของ/)
  button('ฉันเป็นเจ้าของ ตั้ง PIN ของฉัน')
  button('ตั้ง PIN ด้วยรหัสจากเจ้าของ')
})

test('SYS-03/S102 a new PIN that differs or is refused is asked for again with the same code', async () => {
  await openMine()
  replies[codePath] = given
  await push('ต่อไป ตั้ง PIN')
  await type('804026')
  await type('804027')
  expect([padSays(), find('[role=alert]').textContent]).toEqual(['ตั้ง PIN ใหม่ 6 หลัก', 'PIN ใหม่สองครั้งไม่ตรงกัน ตั้งใหม่อีกครั้ง'])
  replies[setPath] = newPin
  await twice('111111')
  expect([padSays(), find('[role=alert]').textContent]).toEqual(['ตั้ง PIN ใหม่ 6 หลัก', 'PIN นี้เดาง่าย'])
  delete replies[setPath]
  await twice('804026')
  expect([bodies(codePath).length, bodies(setPath).map(({ code }) => code), done]).toEqual([1, ['01234567', '01234567'], 1])
})

test('SYS-03/S103 an answer that is lost, for the code or for the PIN, can be tried again until it is done', async () => {
  await openMine()
  replies[codePath] = 'no answer'
  await push('ต่อไป ตั้ง PIN')
  expect(find('[role=dialog] [role=alert]').textContent).toContain('ติดต่อเซิร์ฟเวอร์ไม่ได้')
  replies[codePath] = given
  await push('ต่อไป ตั้ง PIN')
  replies[setPath] = 'no answer'
  await twice('804026')
  expect([padSays(), document.querySelector('[role=dialog]'), text()?.includes('ลองใส่ PIN ใหม่ก่อน ถ้าไม่ผ่านจึงกด “ฉันเป็นเจ้าของ')]).toEqual(['ใส่ PIN 6 หลัก', null, true])
  replies['/api/device/unlock'] = refuse(409, 'no_pin', 'made up')
  await type('804026')
  delete replies['/api/device/unlock']
  // Another code took the place of this one.
  replies[setPath] = refuse(403, 'wrong_code', 'made up')
  await push('ฉันเป็นเจ้าของ ตั้ง PIN ของฉัน')
  await typeAccount()
  await push('ต่อไป ตั้ง PIN')
  await twice('804026')
  expect([find('[role=dialog]').textContent?.includes('ใส่รหัสผ่านอีกครั้งเพื่อเริ่มใหม่'), field('รหัสผ่าน').value, done]).toEqual([true, '', 0])
  delete replies[setPath]
  await typeAccount()
  await push('ต่อไป ตั้ง PIN')
  await twice('804026')
  expect(done).toBe(1)
})

test.each([
  ['a wrong password', 403, 'wrong_login', 'ชื่อเข้าใช้หรือรหัสผ่านไม่ถูกต้อง'],
  ['no code left today', 409, 'codes_used', 'ออกรหัสตั้ง PIN ให้คนนี้ครบ 5 รหัสใน 24 ชั่วโมงแล้ว ออกรหัสใหม่ได้ในอีกราว 7 ชั่วโมง'],
])('SYS-03/S104 %s is told in the dialog, and no PIN is asked for', async (_, status, code, words) => {
  await openMine()
  replies[codePath] = refuse(status, code, words)
  await push('ต่อไป ตั้ง PIN')
  expect([find('[role=dialog] [role=alert]').textContent?.includes(words), document.querySelector('[aria-label^="ใส่แล้ว"]')]).toEqual([true, null])
})

test('SYS-03/S107 SYS-03/S103 both steps say whose PIN it is and what to do when it is another name, and starting again says that it is limited', async () => {
  const limited = 'จำกัดครั้งใน 24 ชั่วโมง'
  const said = () => { const words = find('[role=dialog]').textContent ?? ''; return [words.includes('PIN ของ สมมติ สอง'), words.includes('ถ้าไม่ใช่ชื่อของคุณ ให้ปิดกล่องนี้แล้วเลือกชื่อใหม่'), words.includes(limited)] }
  await openMine()
  expect(said()).toEqual([true, true, false])
  replies[codePath] = given
  await push('ต่อไป ตั้ง PIN')
  expect(said()).toEqual([true, true, false])
  replies[setPath] = refuse(403, 'wrong_code', 'made up')
  await twice('804026')
  expect(said()).toEqual([true, true, true])
  await typeAccount()
  await push('ต่อไป ตั้ง PIN')
  replies[setPath] = 'no answer'
  await twice('804026')
  expect(text()).toContain(limited)
})

test.each(['closed', 'left alone'])('SYS-03/S108 %s at the new PIN, the code is gone, and it starts with the password again', async (how) => {
  if (how === 'left alone') vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
  await openMine()
  replies[codePath] = given
  await push('ต่อไป ตั้ง PIN')
  await type('804026')
  if (how === 'closed') await push('ปิด')
  else {
    await leave()
    await push('สมมติ สอง')
  }
  expect([document.querySelector('[role=dialog]'), page().includes('01234567'), bodies(setPath)]).toEqual([null, false, []])
  await push('ฉันเป็นเจ้าของ ตั้ง PIN ของฉัน')
  expect(field('รหัสผ่าน').value).toBe('')
  replies[codePath] = { status: 200, body: { code: '98765432', minutes: 15 } }
  await typeAccount()
  await push('ต่อไป ตั้ง PIN')
  await twice('804026')
  expect(bodies(setPath)).toEqual([{ code: '98765432', newPin: '804026' }])
})
