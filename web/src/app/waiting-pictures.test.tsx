// @vitest-environment happy-dom
import { act } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { click, find, mount, pass, settled, until } from '@/ui/testing'
import { App } from './app'
import type { Right } from './menu'

let asked: string[]
let isWaiting: boolean
const picture = { productId: 1, tradeName: 'Sommut', nameTh: null, genericName: null, strengthText: '10 mg', version: 3, waitingPictureId: 101, pictureId: null, sentAt: '2026-12-28T03:00:00Z', sentBy: null, isProductChanged: false, isPictureChanged: false }

beforeEach(() => {
  asked = []
  isWaiting = true
  vi.stubGlobal('IntersectionObserver', class {
    #on: (all: { intersectionRatio: number }[]) => void
    constructor(on: (all: { intersectionRatio: number }[]) => void) { this.#on = on }
    observe() { this.#on([{ intersectionRatio: 1 }]) }
    disconnect() {}
  })
  vi.stubGlobal('createImageBitmap', async () => ({ width: 40, height: 30, close: () => {} }))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ({ fillRect: () => {}, drawImage: () => {} }) as unknown as GPUCanvasContext)
  vi.stubGlobal('fetch', async (path: string, { method }: RequestInit) => {
    asked.push(path)
    if (method === 'POST') { isWaiting = false; return new Response(null, { status: 204 }) }
    const body = path === '/api/pending' ? (isWaiting ? [{ kind: 'product.picture_waiting', title: 'รูปสินค้าที่มีคนส่งมา', isUrgent: false, count: 1, openAt: '/catalog/waiting-pictures' }] : []) : path.startsWith('/api/files/') ? 'made up' : { pictures: isWaiting ? [picture] : [] }
    return new Response(JSON.stringify(body), { status: 200 })
  })
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

const shows = (check: () => void) => until(async () => { await pass(1); check() })
async function open(path: string, rights: Right[]) {
  history.replaceState(null, '', path)
  await mount(<QueryClientProvider client={new QueryClient()}><App rights={new Set(rights)} /></QueryClientProvider>)
}
const take = () => [...document.querySelectorAll('button')].find((each) => each.textContent === 'รับรูปนี้')
const mark = () => find('nav[aria-label="Menu ล่าง"] a[href="/tasks"]').textContent

test('PRD-01/S94 S95 the pending work opens the page, which is not in the menu, and is counted again after a decision', async () => {
  await open('/tasks', ['edit-products'])
  await shows(() => expect(find('main li a').textContent).toContain('รูปสินค้าที่มีคนส่งมา'))
  await click(find('main li a'))
  await shows(() => expect([location.pathname, find('main h1').textContent, find('main h2').textContent]).toEqual(['/catalog/waiting-pictures', 'รูปสินค้าที่รอกดรับ', 'Sommut 10 mg']))
  expect([document.querySelector('nav a[href="/catalog/waiting-pictures"]'), mark()]).toEqual([null, 'งานค้าง1 เรื่อง'])
  await shows(() => expect(take()?.matches(':disabled, [aria-disabled=true]')).toBe(false))
  await click(take()!)
  await shows(() => expect(mark()).toBe('งานค้าง'))
})

test('PRD-01/S98 without the right there is no page and no question', async () => {
  await open('/catalog/waiting-pictures', ['receive-goods', 'count-stock', 'classify-drugs'])
  await act(settled)
  expect(find('main').textContent).toContain('ไม่มีสิทธิ์เปิดหน้านี้')
  expect(asked.filter((path) => path !== '/api/pending')).toEqual([])
})
