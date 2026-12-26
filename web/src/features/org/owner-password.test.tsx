// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { choose, click, described, find, mount } from '@/ui/testing'
import { OwnerPassword } from './owner-password'

// Every name and password here is made up.
type Reply = { status: number; body?: unknown } | 'no answer'
const refused = (status: number, code: string, message: string, rest = {}): Reply => ({ status, body: { code, message, ...rest } })
const [login, password, newPassword] = ['made-up-owner', 'made up words', 'other made up words']
let reply: Reply
let sent: unknown[]
let hold: Promise<void> | undefined
beforeEach(() => {
  reply = { status: 204 }
  sent = []
  hold = undefined
  vi.stubGlobal('fetch', async (path: string, { body }: RequestInit) => {
    sent.push([path, JSON.parse(String(body))])
    await (hold ?? new Promise((done) => setTimeout(done, 5)))
    if (reply === 'no answer') throw new TypeError('Failed to fetch')
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), { status: reply.status })
  })
})
afterEach(() => { vi.unstubAllGlobals() })

const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 40)) })
const dialog = () => document.querySelector('[role=dialog]')?.textContent
const field = (label: string) => find<HTMLInputElement>(`[id="${[...document.querySelectorAll('label')].find((each) => each.textContent === label)!.htmlFor}"]`)
const submit = () => click(find('[role=dialog] button[type=submit]'))
const labels = ['ชื่อเข้าใช้', 'รหัสผ่านเดิม', 'รหัสผ่านใหม่', 'รหัสผ่านใหม่อีกครั้ง']
const typed = () => labels.map((label) => field(label).value)
async function fillIn(again = newPassword) {
  await mount(<OwnerPassword />)
  await click(find('button'))
  await settle()
  for (const [index, text] of [login, password, newPassword, again].entries()) await choose(field(labels[index]!), text)
}

test('SYS-03/S77 it is sent once, the dialog closes, and the page says so and keeps nothing', async () => {
  await fillIn()
  expect(document.body.innerHTML).not.toMatch(/made up words/)
  // The answer waits for the second press, however slow the machine is.
  let release!: () => void
  hold = new Promise((done) => { release = done })
  await submit()
  await submit()
  release()
  await settle()
  expect(sent).toEqual([['/api/account/password', { login, password, newPassword }]])
  expect([dialog(), find('[role=status]').textContent]).toEqual([undefined, 'เปลี่ยนรหัสผ่านแล้ว ครั้งต่อไปใช้รหัสใหม่ · รหัสตั้ง PIN ที่บัญชีนี้ออกไว้และยังไม่ได้ใช้ ใช้ไม่ได้แล้ว'])
  expect(JSON.stringify([{ ...localStorage, ...sessionStorage }, document.body.innerHTML])).not.toContain('made')
})

test('SYS-03/S77 the new one is not the same twice: said beside the field, and nothing is sent', async () => {
  await fillIn('other made up word')
  await submit()
  await settle()
  expect([sent, described(field(labels[3]!))]).toEqual([[], ['รหัสผ่านใหม่สองครั้งไม่ตรงกัน']])
})

test.each<[string, Reply, string]>([
  ['a wrong password', refused(403, 'wrong_login', 'ชื่อเข้าใช้หรือรหัสผ่านไม่ถูกต้อง'), 'ชื่อเข้าใช้หรือรหัสผ่านไม่ถูกต้อง'],
  ['a pause', refused(429, 'password_paused', 'ใส่ผิดหลายครั้ง', { retryAfterSeconds: 300 }), 'ลองใหม่ได้ในอีก 5:00 นาที'],
  ['a busy server', refused(503, 'busy', 'มีคนเข้าใช้พร้อมกันมาก'), 'มีคนเข้าใช้พร้อมกันมาก'],
  ['not an owner', refused(403, 'forbidden', 'ให้เจ้าของร้านเปิดสิทธิ์'), 'บัญชีนี้ไม่ใช่เจ้าของสาขานี้'],
  ['one that is easy', refused(422, 'invalid', 'ข้อมูลยังไม่ถูกต้อง', { fields: [{ field: 'newPassword', message: 'รหัสผ่านนี้เดาง่าย' }] }), 'รหัสผ่านนี้เดาง่าย'],
])('SYS-03/S77 %s: why, and what was typed stays', async (what, answer, words) => {
  await fillIn()
  reply = answer
  await submit()
  await settle()
  expect(dialog()).toContain(words)
  expect(described(field('รหัสผ่านใหม่')).includes(words)).toBe(what === 'one that is easy')
  expect(typed()).toEqual([login, password, newPassword, newPassword])
  await submit()
  await settle()
  expect(sent).toHaveLength(what === 'a pause' ? 1 : 2)
})

test.each<[string, Reply]>([
  ['no answer', 'no answer'],
  ['a server that broke', refused(500, 'internal', 'ระบบขัดข้อง')],
  ['a database that went away', refused(503, 'database_unavailable', 'ฐานข้อมูลไม่ตอบ')],
])('SYS-03/S78 %s: not known, try the new one first, and nothing is sent again', async (_, answer) => {
  await fillIn()
  reply = answer
  await submit()
  await settle()
  expect(dialog()).toBeUndefined()
  expect(document.body.textContent).toMatch(/ไม่ทราบว่าเปลี่ยนรหัสผ่านแล้วหรือยัง.*ให้ลองรหัสใหม่ก่อน ถ้าไม่ผ่านจึงใช้รหัสเดิม/)
  expect(document.body.textContent).not.toContain('เปลี่ยนรหัสผ่านแล้ว ครั้งต่อไป')
  expect(sent).toHaveLength(1)
})
