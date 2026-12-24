import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { AppView } from './app'
import { opensHere } from './location'
import { allRights, menuFor, type Right } from './menu'

// The rows of the table in docs/design/03-screens-permissions.md section 3 that decide which pages show.
const owner: Right[] = ['sell', 'edit-products', 'view-cost', 'receive-goods', 'count-stock', 'pay-suppliers', 'view-customers', 'view-sales-report', 'view-drug-register', 'manage-shop']
const pharmacist: Right[] = ['sell', 'edit-products', 'view-cost', 'receive-goods', 'count-stock', 'view-customers', 'view-sales-report', 'view-drug-register', 'track-and-trace']
const assistant: Right[] = ['sell', 'receive-goods', 'count-stock', 'view-customers', 'view-sales-report']
const accountant: Right[] = ['view-cost', 'pay-suppliers', 'view-sales-report', 'view-drug-register']

const everything = [
  ['วันนี้', 'Dashboard', 'งานค้าง'],
  ['ขาย', 'ขายยา', 'บิล', 'รอบขาย'],
  ['สินค้า', 'รายการสินค้า', 'ฉลากยา', 'เครื่องมือข้อมูล'],
  ['คลังและซื้อ', 'รับเข้า', 'ใบรับและเจ้าหนี้', 'ผู้ขาย', 'Lot และวันหมดอายุ'],
  ['ลูกค้า', 'ลูกค้าและสมาชิก'],
  ['กฎหมาย', 'ขย.', 'Track and Trace', 'อุณหภูมิ'],
  ['รายงานและการเงิน', 'ยอดขาย'],
  ['ตั้งค่า', 'ร้าน เครื่อง และระบบ', 'พนักงาน'],
]
const pagesFor = (rights: Right[]) => menuFor(new Set(rights)).flatMap((group) => group.pages.map((page) => page.title))
const missing = (rights: Right[]) => {
  const shown = pagesFor(rights)
  return everything.flatMap(([, ...titles]) => titles).filter((title) => !shown.includes(title))
}
const show = (path: string, rights: Iterable<Right>) => renderToStaticMarkup(
  <QueryClientProvider client={new QueryClient()}><AppView path={path} rights={new Set(rights)} /></QueryClientProvider>,
)
const mainOf = (html: string) => /<main.*<\/main>/.exec(html)?.[0] ?? ''

test('menu/S1 all rights show the 8 groups and 19 pages of phase 1', () => {
  expect(menuFor(allRights).map((group) => [group.title, ...group.pages.map((page) => page.title)])).toEqual(everything)
  const paths = menuFor(allRights).flatMap((group) => group.pages.map((page) => page.path))
  expect(new Set(paths).size).toBe(19)
  const html = show('/', allRights)
  for (const path of paths) expect(html).toContain(`href="${path}"`)
})

test('menu/S2 an owner who is not a pharmacist', () => {
  expect(missing(owner)).toEqual(['Track and Trace'])
})

test('menu/S3 a pharmacist', () => {
  expect(missing(pharmacist)).toEqual(['ร้าน เครื่อง และระบบ', 'พนักงาน'])
})

test('menu/S4 an assistant', () => {
  expect(missing(assistant)).toEqual(['เครื่องมือข้อมูล', 'ขย.', 'Track and Trace', 'ร้าน เครื่อง และระบบ', 'พนักงาน'])
})

test('menu/S5 an accountant', () => {
  expect(pagesFor(accountant)).toEqual(['Dashboard', 'งานค้าง', 'บิล', 'ใบรับและเจ้าหนี้', 'ผู้ขาย', 'ขย.', 'ยอดขาย'])
})

test('menu/S6 an owner who is a pharmacist holds both roles', () => {
  expect(missing([...owner, ...pharmacist])).toEqual([])
})

test('menu/S7 a group without pages is not shown', () => {
  const groups = menuFor(new Set(assistant.filter((right) => right !== 'view-customers'))).map((group) => group.title)
  expect(groups).toContain('ขาย')
  expect(groups).not.toContain('ลูกค้า')
  expect(menuFor(new Set()).map((group) => group.title)).toEqual(['วันนี้'])
})

test('menu/S8 a typed address does not get around the menu', () => {
  const main = mainOf(show('/law/track-and-trace', owner))
  expect(main).toContain('ไม่มีสิทธิ์เปิดหน้านี้')
  expect(main).toContain('ให้เจ้าของปรับสิทธิ์')
  expect(main).not.toContain('Track and Trace')
  expect(mainOf(show('/law/track-and-trace', pharmacist))).toContain('Track and Trace')
  expect(mainOf(show('/nowhere', allRights))).toContain('ไม่พบหน้านี้')
})

test('menu/S9 a page without a screen says so', () => {
  const main = mainOf(show('/stock/receive', allRights))
  expect(main).toContain('>รับเข้า</h1>')
  expect(main).toContain('ยังไม่ได้สร้างหน้านี้')
})

const navOf = (html: string, name: string) => new RegExp(`<nav aria-label="${name}".*?</nav>`).exec(html)?.[0] ?? ''

test('menu/S10 the current page is marked, not only by colour', () => {
  const menu = navOf(show('/sale/bills', allRights), 'Menu หลัก')
  expect(menu.match(/aria-current="page"/g)).toHaveLength(1)
  expect(menu).toMatch(/<a href="\/sale\/bills"[^>]*aria-current="page"/)
})

test('menu/S11 only a plain click stays in the app', () => {
  const click = { button: 0, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false }
  expect(opensHere(click)).toBe(true)
  for (const other of [{ button: 1 }, { ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }]) expect(opensHere({ ...click, ...other })).toBe(false)
})

const bottom = (rights: Iterable<Right>) => [...navOf(show('/', rights), 'Menu ล่าง').matchAll(/<(?:a href="([^"]*)"|button)[^>]*>.*?<\/svg>(?:<span[^>]*>)?([^<]*)/g)].map(([, path, name]) => [name, path])

test('menu/S13 the bar at the bottom has only pages this person may open, and the whole menu', () => {
  expect(bottom(allRights)).toEqual([['วันนี้', '/dashboard'], ['งานค้าง', '/tasks'], ['ขายยา', '/sale'], ['สินค้า', '/catalog/products'], ['Menu', undefined]])
  expect(bottom(accountant).map(([name]) => name)).toEqual(['วันนี้', 'งานค้าง', 'Menu'])
})

test('menu/S13 a menu of icons still names every page', () => {
  const menu = navOf(show('/sale', allRights), 'Menu หลัก')
  for (const page of menuFor(allRights).flatMap((group) => group.pages)) expect(menu).toMatch(new RegExp(`<a href="${page.path}" title="${page.title}"[^>]*>.*?<span class="sr-only">${page.title}</span>`))
})
