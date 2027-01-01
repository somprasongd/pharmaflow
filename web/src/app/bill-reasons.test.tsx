// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { GateReason } from '@/api/api.gen.schemas'
import { BillsPage } from '@/features/bills/bills-page'
import { click, mount, settled, until } from '@/ui/testing'

// Why a pharmacist went past a gate in an old bill. The server is made up, as is every name and reason.
const reason = (more: Partial<GateReason> = {}): GateReason => ({ gates: [6, 7], staffId: 3, staffName: 'เภสัชกรสมมติ', code: null, text: 'เหตุผลสมมติ', isLate: false, ...more })
let [has, status, reasons, asked]: [boolean | undefined, number, GateReason[], number] = [true, 200, [], 0]
const answer = (body: unknown, code = 200) => new Response(JSON.stringify(body), { status: code })
beforeEach(() => {
  [has, status, reasons, asked] = [true, 200, [reason()], 0]
  vi.stubGlobal('fetch', async (path: string) => {
    if (path.endsWith('/gate-reasons')) { asked++; return status === 200 ? answer({ reasons }) : answer({ code: 'busy', message: 'สมมติว่าไม่ว่าง' }, status) }
    if (path.endsWith('/returns')) return answer({ why: null, paidSatang: 0, leftSatang: 0, cashStepSatang: 25, lines: [], returns: [] })
    const bill = { billId: 5, no: 'RX-5', soldAt: '2026-08-01T03:00:00Z', receivedAt: null, sellerId: 2, sellerName: 'สมมติ สอง', deviceName: 'เครื่องสมมติ', totalSatang: 0 }
    return answer(path.startsWith('/api/bills/') ? { bill, roundingSatang: 0, lines: [], payments: [], ...(has !== undefined && { hasGateReasons: has }) } : { bills: [] })
  })
})
afterEach(() => { vi.unstubAllGlobals() })

const text = () => document.body.textContent
const shows = (words: string) => until(() => { expect(text()).toContain(words) })
const push = async (name: string) => { await click([...document.querySelectorAll('button')].findLast((each) => each.textContent === name)!); await act(settled) }
const title = 'เหตุผลที่ข้ามด่านความปลอดภัย'
const client = () => new QueryClient()
const page = (seesHealth: boolean, its = client()) => <QueryClientProvider client={its}><BillsPage title="บิล" search="?bill=5" onSearch={() => {}} seesCosts={false} mayRefund={false} seesHealth={seesHealth} giver={undefined} mayManage={false} onQueue={() => {}} /></QueryClientProvider>

test('BIL-01/S274 nothing is asked for before somebody presses, who is told that it is written down, and it goes with the right', async () => {
  const its = client()
  const show = await mount(page(true, its))
  await shows('การเปิดดูลงร่องรอยไว้ว่าใครเปิด')
  expect([asked, text().includes('เหตุผลสมมติ')]).toEqual([0, false])
  await push('เปิดดูเหตุผล')
  await shows('แพ้ยา และ ยาตีกันหรือห้ามใช้: เหตุผลสมมติ')
  expect([asked, text().includes('คนยืนยันตามที่บิลบอก เภสัชกรสมมติ')]).toEqual([1, true])
  await show(page(false, its))
  expect([asked, /เหตุผลสมมติ|เภสัชกรสมมติ|แพ้ยา/.test(text())]).toEqual([1, false])
})
test('BIL-01/S274 when it does not come it says why, and can be tried again', async () => {
  status = 503
  await mount(page(true))
  await shows('เปิดดูเหตุผล')
  await push('เปิดดูเหตุผล')
  await shows('สมมติว่าไม่ว่าง')
  status = 200
  await push('ลองใหม่')
  await shows('เหตุผลสมมติ')
})
test.each([[true, false, 'มีเหตุผลบันทึกไว้ แต่เป็นข้อมูลสุขภาพ คุณไม่มีสิทธิ์ดู'], [false, true, 'ไม่มีเหตุผลบันทึกไว้'], [false, false, 'ไม่มีเหตุผลบันทึกไว้'], [undefined, true, null]])('BIL-01/S271 BIL-01/S274 there is one: %s, with the right: %s', async (is, seesHealth, words) => {
  has = is
  await mount(page(seesHealth))
  await shows('ยังไม่เคยคืน')
  expect([text().includes(title), words === null || text().includes(words), text().includes('เปิดดูเหตุผล'), asked]).toEqual([words !== null, true, false, 0])
})
test('BIL-01/S275 a code without words, what could not be read, and what came later are told as they are', async () => {
  reasons = [reason({ code: 'made_up', text: null, gates: [7] }), reason({ text: null, gates: [], staffId: null, staffName: null }), reason({ text: 'อีกข้อสมมติ', isLate: true })]
  await mount(page(true))
  await shows('เปิดดูเหตุผล')
  await push('เปิดดูเหตุผล')
  await shows('อีกข้อสมมติ')
  for (const words of ['ยาตีกันหรือห้ามใช้: เหตุผลสำเร็จรูปที่โปรแกรมนี้ไม่มีข้อความ (made_up)', 'เครื่องส่งเหตุผลมา แต่อ่านไม่ได้คนยืนยันตามที่บิลบอก ไม่ทราบ', 'จึงอาจไม่ใช่ของบิลนี้']) expect(text()).toContain(words)
  expect(text().split('จึงอาจไม่ใช่ของบิลนี้')).toHaveLength(2)
})
