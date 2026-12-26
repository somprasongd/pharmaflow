// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { click, find, mount } from '@/ui/testing'
import { Program } from './program'

let rights: string[]
let asked: string[]
const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  asked = []
  vi.stubGlobal('fetch', async (path: string) => {
    asked.push(path)
    if (path === '/api/me') return answer(200, { id: 1, name: 'สมมติ หนึ่ง', roles: ['assistant'], shopId: 1, shop: 'ร้านสมมติ', device: 'หน้าร้าน', deviceCode: 'A1', idleSeconds: 600, theme: 'mangosteen', colorMode: 'light', rights })
    if (path === '/api/pending') return answer(200, [{ kind: 'supplier.license_expired', title: 'ผู้ขายที่ใบอนุญาตหมดอายุ', isUrgent: false, count: 1, openAt: '/stock/suppliers?license=expired' }])
    if (path.startsWith('/api/suppliers')) return answer(200, { suppliers: [{ id: 1, name: 'สมมติ ค้าส่ง', phone: null, creditDays: null, isRetired: false, licenseStatus: 'expired' }] })
    return answer(503, { code: 'busy', message: 'ไม่ว่าง' })
  })
})
afterEach(() => { vi.unstubAllGlobals() })

const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 30)) })
const questions = () => asked.filter((path) => path.startsWith('/api/suppliers'))
async function open(path: string, held: string[]) {
  history.replaceState(null, '', path)
  rights = held
  await mount(<Program />)
  await settle()
}

test('BUY-03/S34 the pending work opens the list with its filter, inside the program', async () => {
  await open('/tasks', ['receive-goods'])
  const link = [...document.querySelectorAll<HTMLAnchorElement>('main li a')].find((each) => each.textContent.includes('ผู้ขายที่ใบอนุญาตหมดอายุ'))
  await click(link ?? document.body)
  await settle()
  expect(location.pathname + location.search).toBe('/stock/suppliers?license=expired')
  expect(questions()).toEqual(['/api/suppliers?license=expired'])
  expect(find('main').textContent).toContain('สมมติ ค้าส่ง')
  expect(find<HTMLSelectElement>('main select').value).toBe('expired')
})

test.each([['receive-goods', true], ['pay-suppliers', false]])('BUY-03/S32 %s opens the page', async (right, mayAdd) => {
  await open('/stock/suppliers', [right])
  expect(questions()).toHaveLength(1)
  expect(find('main').textContent.includes('เพิ่มผู้ขาย')).toBe(mayAdd)
})

test('BUY-03/S32 without either right there is no menu, no page and no question', async () => {
  await open('/stock/suppliers', ['sell'])
  expect(document.querySelector('a[href="/stock/suppliers"]')).toBeNull()
  expect(find('main').textContent).toContain('ไม่มีสิทธิ์เปิดหน้านี้')
  expect(questions()).toEqual([])
})
