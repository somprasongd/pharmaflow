// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { click, find, mount, press } from '@/ui/testing'
import { App, AppView } from './app'
import { opensHere } from './location'
import { allRights, menuFor, type Right } from './menu'

// The rows of the table in docs/design/03-screens-permissions.md section 3 that decide which pages show.
const owner: Right[] = ['sell', 'refund', 'manage-cash', 'edit-products', 'edit-prices', 'view-cost', 'adjust-stock', 'receive-goods', 'count-stock', 'pay-suppliers', 'view-customers', 'view-sales-report', 'view-drug-register', 'manage-shop']
const pharmacist: Right[] = ['sell', 'refund', 'manage-cash', 'edit-products', 'edit-prices', 'classify-drugs', 'view-cost', 'adjust-stock', 'receive-goods', 'count-stock', 'view-customers', 'view-sales-report', 'view-drug-register', 'track-and-trace']
// Of the sales report an assistant sees only today, which comes with the right to sell.
const assistant: Right[] = ['sell', 'receive-goods', 'count-stock', 'view-customers']
const accountant: Right[] = ['view-cost', 'pay-suppliers', 'view-sales-report', 'view-drug-register']

const everything = [
  ['วันนี้', 'Dashboard', 'งานค้าง'],
  ['ขาย', 'ขาย', 'บิล', 'รอบขาย', 'ให้เจ้าของดู'],
  ['สินค้า', 'รายการสินค้า', 'ฉลากยา', 'เครื่องมือข้อมูล'],
  ['คลังและซื้อ', 'รับเข้า', 'ใบรับและเจ้าหนี้', 'ผู้ขาย', 'Lot และวันหมดอายุ', 'ของที่กัก'],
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

test('menu/S1 all rights show the 8 groups and 21 pages of phase 1', () => {
  expect(menuFor(allRights).map((group) => [group.title, ...group.pages.map((page) => page.title)])).toEqual(everything)
  const paths = menuFor(allRights).flatMap((group) => group.pages.map((page) => page.path))
  expect(new Set(paths).size).toBe(21)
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
  expect(missing(assistant)).toEqual(['ให้เจ้าของดู', 'เครื่องมือข้อมูล', 'ของที่กัก', 'ขย.', 'Track and Trace', 'ร้าน เครื่อง และระบบ', 'พนักงาน'])
})

test('menu/S5 an accountant', () => {
  expect(pagesFor(accountant)).toEqual(['Dashboard', 'งานค้าง', 'บิล', 'ให้เจ้าของดู', 'ใบรับและเจ้าหนี้', 'ผู้ขาย', 'ขย.', 'ยอดขาย'])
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
  // No owner can give this right to somebody who is not a pharmacist.
  expect(main).toContain('หน้านี้สำหรับเภสัชกร')
  expect(main).not.toContain('ปรับสิทธิ์')
  expect(main).not.toContain('Track and Trace')
  const other = mainOf(show('/settings/shop', pharmacist))
  expect(other).toContain('ไม่มีสิทธิ์เปิดหน้านี้')
  expect(other).toContain('ให้เจ้าของปรับสิทธิ์')
  expect(other).not.toContain('เภสัชกร')
  expect(mainOf(show('/law/track-and-trace', pharmacist))).toContain('Track and Trace')
  expect(mainOf(show('/nowhere', allRights))).toContain('ไม่พบหน้านี้')
})

test('SYS-01/S20 the page of the shop is only for who may manage the shop, also by its address', () => {
  expect(pagesFor(pharmacist)).not.toContain('ร้าน เครื่อง และระบบ')
  const main = mainOf(show('/settings/shop', pharmacist))
  expect(main).toContain('ไม่มีสิทธิ์เปิดหน้านี้')
  expect(main).not.toContain('กำลังโหลด')
  const mine = mainOf(show('/settings/shop', ['manage-shop']))
  expect(mine).toContain('>ร้าน เครื่อง และระบบ</h1>')
  expect(mine).toContain('กำลังโหลด')
})

test('menu/S8 a slash at the end opens the same page', () => {
  expect(show('/stock/receive/', allRights)).toBe(show('/stock/receive', allRights))
  expect(show('/sale/', allRights)).toBe(show('/sale', allRights))
  expect(mainOf(show('/', allRights))).toContain('สถานะระบบ')
})

test('menu/S9 a page without a screen says so', () => {
  const main = mainOf(show('/law/temperature', allRights))
  expect(main).toContain('>อุณหภูมิ</h1>')
  expect(main).toContain('ยังไม่ได้สร้างหน้านี้')
})

const navOf = (html: string, name: string) => new RegExp(`<nav aria-label="${name}".*?</nav>`).exec(html)?.[0] ?? ''

test('menu/S10 the current page is marked, not only by colour', () => {
  for (const [path, name] of [['/sale/bills', 'Menu หลัก'], ['/sale', 'Menu หลัก'], ['/sale', 'Menu ล่าง']] as const) {
    const links = [...navOf(show(path, allRights), name).matchAll(/<a [^>]*>/g)].map(([link]) => link)
    const current = links.filter((link) => link.includes(' aria-current="page"'))
    expect(current).toHaveLength(1)
    expect(current[0]).toContain(`href="${path}"`)
    // A line, for the places where the name is not there or is bold on every page.
    expect(current[0]).toMatch(/aria-\[current=page\]:border-[lt]-current/)
  }
})

test('menu/S11 only a plain click stays in the app', () => {
  const plain = { button: 0, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false }
  expect(opensHere(plain)).toBe(true)
  for (const other of [{ button: 1 }, { ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }]) expect(opensHere({ ...plain, ...other })).toBe(false)
})

const bottom = (rights: Iterable<Right>) => [...navOf(show('/', rights), 'Menu ล่าง').matchAll(/<(?:a href="([^"]*)"|button)[^>]*>.*?<\/svg>(?:<span[^>]*>)?([^<]*)/g)].map(([, path, name]) => [name, path])

test('menu/S13 the bar at the bottom has only pages this person may open, and the whole menu', () => {
  expect(bottom(allRights)).toEqual([['วันนี้', '/dashboard'], ['งานค้าง', '/tasks'], ['ขาย', '/sale'], ['สินค้า', '/catalog/products'], ['Menu', undefined]])
  expect(bottom(accountant).map(([name]) => name)).toEqual(['วันนี้', 'งานค้าง', 'Menu'])
})

test('menu/S13 a menu of icons still names every page', () => {
  const menu = navOf(show('/sale', allRights), 'Menu หลัก')
  for (const page of menuFor(allRights).flatMap((group) => group.pages)) expect(menu).toMatch(new RegExp(`<a href="${page.path}" title="${page.title}"[^>]*>.*?<span class="sr-only">${page.title}</span>`))
})

const app = (rights: Iterable<Right>) => <QueryClientProvider client={new QueryClient()}><App rights={new Set(rights)} /></QueryClientProvider>
const link = (path: string) => find<HTMLAnchorElement>(`nav[aria-label="Menu หลัก"] a[href="${path}"]`)

test('menu/S11 a link changes the page without loading the app again', async () => {
  history.replaceState(null, '', '/dashboard')
  await mount(app(allRights))
  let stopped = false
  const listen = (event: Event) => {
    stopped = event.defaultPrevented
    event.preventDefault()
  }
  addEventListener('click', listen)
  try {
    await click(link('/sale/shifts'), { ctrlKey: true })
    expect([stopped, location.pathname]).toEqual([false, '/dashboard'])
    await click(link('/sale/shifts'))
    expect([stopped, location.pathname]).toEqual([true, '/sale/shifts'])
  } finally {
    removeEventListener('click', listen)
  }
  expect(find('main h1').textContent).toBe('รอบขาย')
  expect(link('/sale/shifts').getAttribute('aria-current')).toBe('page')
  expect(document.title).toBe('รอบขาย · PharmaFlow')
  expect(document.activeElement).toBe(find('main'))
})

test('menu/S13 the whole menu opens above the page, and closes when a page is chosen', async () => {
  history.replaceState(null, '', '/dashboard')
  await mount(app(allRights))
  const opener = find('nav[aria-label="Menu ล่าง"] button')
  opener.focus()
  await press('Enter')
  const drawer = find('[role=dialog][aria-label=Menu]')
  expect(drawer.querySelectorAll('a[href]')).toHaveLength(21)
  expect(drawer.contains(document.activeElement)).toBe(true)
  await press('Escape')
  expect(document.querySelector('[role=dialog]')).toBeNull()
  expect(document.activeElement).toBe(opener)

  await press('Enter')
  await click(find('[role=dialog] a[href="/tasks"]'))
  expect(document.querySelector('[role=dialog]')).toBeNull()
  expect(location.pathname).toBe('/tasks')
  // The next Tab is in the page, not on the button that opened the menu.
  await expect.poll(() => document.activeElement).toBe(find('main'))
})

test('menu/S13 going back in the browser closes the whole menu, and the focus goes to the page', async () => {
  history.replaceState(null, '', '/dashboard')
  await mount(app(allRights))
  await click(link('/tasks'))
  find('nav[aria-label="Menu ล่าง"] button').focus()
  await press('Enter')
  find('[role=dialog]')
  const back = new Promise((done) => { addEventListener('popstate', done, { once: true }) })
  await act(async () => {
    history.back()
    await back
  })
  expect(find('main h1').textContent).toBe('Dashboard')
  expect(document.querySelector('[role=dialog]')).toBeNull()
  await expect.poll(() => document.activeElement).toBe(find('main'))
})

// Every right and the pages where it does its work. The type check stops when one is missing.
const pagesOf: Record<Right, string[]> = {
  sell: ['ขาย', 'บิล', 'รอบขาย', 'รายการสินค้า', 'ฉลากยา', 'ยอดขาย'],
  refund: [], // the list of bills is for who sells or sees the sales report
  'manage-cash': ['รอบขาย'],
  'view-expected-cash': ['รอบขาย'],
  'edit-products': ['รายการสินค้า', 'เครื่องมือข้อมูล'],
  'edit-prices': ['รายการสินค้า'],
  'classify-drugs': ['รายการสินค้า', 'ฉลากยา', 'เครื่องมือข้อมูล'],
  'view-cost': [],
  'receive-goods': ['รับเข้า', 'ใบรับและเจ้าหนี้', 'ผู้ขาย', 'Lot และวันหมดอายุ'],
  'price-on-receipt': [], // only on a page that receive-goods opens
  'adjust-stock': ['Lot และวันหมดอายุ', 'ของที่กัก'],
  'count-stock': ['อุณหภูมิ'],
  'pay-suppliers': ['ใบรับและเจ้าหนี้', 'ผู้ขาย'],
  'view-customers': ['ลูกค้าและสมาชิก'],
  'view-sales-report': ['บิล', 'ให้เจ้าของดู', 'ยอดขาย'],
  'view-drug-register': ['ขย.'],
  'track-and-trace': ['Track and Trace'],
  'manage-shop': ['เครื่องมือข้อมูล', 'ร้าน เครื่อง และระบบ', 'พนักงาน'],
  'record-duty-pharmacists': [], // the page is opened from the menu of the person and from that of the shop (SYS-04/S12)
  'view-health': [], // on pages that other rights open
  'open-health-when-needed': [], // as view-health
  'edit-drug-register': [], // as view-health, until the page of the register is there
}
test.each([...allRights])('menu/S14 the right %s is enough for every page where it does its work', (right) => {
  expect(pagesFor([right])).toEqual(['Dashboard', 'งานค้าง', ...pagesOf[right]])
})

test.each<[string, Right[], string]>([['/', ['sell'], '/sale'], ['/', ['receive-goods'], '/'], ['/tasks', ['sell'], '/tasks'], ['/stock/receive?draft=1', ['sell', 'receive-goods'], '/stock/receive?draft=1']])('SYS-03/S105 opened at %s with %s, it shows %s', async (typed, rights, shown) => {
  history.replaceState(null, '', typed)
  const before = history.length
  await mount(<QueryClientProvider client={new QueryClient()}><App rights={new Set(rights)} /></QueryClientProvider>)
  expect([location.pathname + location.search, history.length]).toEqual([shown, before])
  expect(document.querySelector('a[href="/sale"][aria-current="page"]') !== null).toBe(shown === '/sale')
  expect(find('main').textContent.includes('สถานะระบบ')).toBe(shown === '/')
})
