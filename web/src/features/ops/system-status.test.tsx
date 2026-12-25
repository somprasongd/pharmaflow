import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { SystemStatusView, toStatus } from './system-status'

const headers = new Headers()
const text = (...args: Parameters<typeof toStatus>) => renderToStaticMarkup(<SystemStatusView status={toStatus(...args)} />)

test('shows the versions when the server is ready', () => {
  const html = text({ status: 200, data: { version: '1.2.3', databaseVersion: '18.1' }, headers }, false)
  expect(html).toContain('พร้อมใช้งาน')
  expect(html).toContain('1.2.3')
})

test('shows the reason from the server', () => {
  const html = text({ status: 503, data: { code: 'database_unavailable', message: 'ติดต่อฐานข้อมูลไม่ได้' }, headers }, false)
  expect(html).toContain('ติดต่อฐานข้อมูลไม่ได้')
  expect(html).not.toContain('พร้อมใช้งาน')
})

test('an unreachable server never shows the last good answer', () => {
  const html = text({ status: 200, data: { version: '1.2.3', databaseVersion: '18.1' }, headers }, true)
  expect(html).toContain('ติดต่อเซิร์ฟเวอร์ไม่ได้')
  expect(html).not.toContain('พร้อมใช้งาน')
})

test('an answer without a reason, as from a proxy, still says what is wrong', () => {
  const fromProxy = { status: 502, data: {}, headers } as unknown as Parameters<typeof toStatus>[0]
  expect(text(fromProxy, false)).toContain('ติดต่อเซิร์ฟเวอร์ไม่ได้')
})

test('a problem is read out once, not twice', () => {
  const html = text(undefined, true)
  expect(html.match(/ (aria-live|role)="(polite|status|alert)"/g)).toEqual([' aria-live="polite"'])
})
