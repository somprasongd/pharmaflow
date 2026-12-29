// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import type { Me } from '@/api/api.gen.schemas'
import { click, find, mount } from '@/ui/testing'
import { AppView } from './app'
import { allRights, type Right } from './menu'
import { PersonMenu } from './person-menu'

let asked: string[]
beforeEach(() => {
  asked = []
  vi.stubGlobal('fetch', async (path: string) => { asked.push(path); return new Response(JSON.stringify(path === '/api/pharmacist-posts' ? { posts: [], pharmacists: [] } : {}), { status: path === '/api/pharmacist-posts' ? 200 : 500 }) })
})
const show = async (element: React.ReactNode) => { await mount(<QueryClientProvider client={new QueryClient()}>{element}</QueryClientProvider>); await act(async () => { await new Promise((done) => setTimeout(done, 30)) }) }
const without: Right[] = [...allRights].filter((right) => right !== 'record-duty-pharmacists')
const path = '/settings/duty-pharmacists'

test.each<[Right[], boolean]>([[['record-duty-pharmacists'], true], [without, false]])('SYS-04/S12 the rights %s decide who gets to the page: %s', async (rights, may) => {
  await show(<AppView path={path} rights={new Set(rights)} />)
  expect(find('main').textContent.includes('ไม่มีสิทธิ์เปิดหน้านี้')).toBe(!may)
  expect(asked.includes('/api/pharmacist-posts')).toBe(may)
  // Made up.
  const me = { name: 'สมมติ หนึ่ง', roles: ['owner'], rights: rights as string[], deviceCode: 'A1', device: 'สมมติ', shop: 'ร้านสมมติ', shopId: 1 } as unknown as Me
  await show(<PersonMenu me={me} onLock={() => {}} />)
  await click([...document.querySelectorAll<HTMLElement>('button')].find((each) => each.getAttribute('aria-label') === 'บัญชีของ สมมติ หนึ่ง')!)
  const link = [...document.querySelectorAll<HTMLElement>('[role=dialog] button')].find(({ textContent }) => textContent === 'เภสัชกรผู้มีหน้าที่')
  expect(!!link).toBe(may)
  if (link) { await click(link); expect(location.pathname).toBe(path) }
})

test.each<[Right[], boolean]>([[['manage-shop', 'record-duty-pharmacists'], true], [without, false]])('SYS-04/S18 the page of the shop warns who may record it: %s, %s', async (rights, may) => {
  await show(<AppView path="/settings/shop" rights={new Set(rights)} />)
  expect(find('main').textContent.includes('ขายยาอันตรายและยาควบคุมพิเศษไม่ได้')).toBe(may)
  expect(asked.includes('/api/pharmacist-posts')).toBe(may)
})
