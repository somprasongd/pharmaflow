import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'
import { Button, IconButton } from './button'
import { ConfirmDialog, openDialog, stopHeldEnter } from './confirm-dialog'
import { CheckboxField, RadioField, SelectField, TextField } from './field'
import { Notice } from './notice'
import { Table, type Column } from './table'

const press = (key: string, repeat: boolean) => {
  const preventDefault = vi.fn()
  stopHeldEnter({ key, repeat, preventDefault })
  return preventDefault.mock.calls.length > 0
}
const html = (element: ReactElement) => renderToStaticMarkup(element)
/** The attributes of the first tag with this name. */
const tag = (text: string, name: string) => new RegExp(`<${name}\\b[^>]*>`).exec(text)?.[0] ?? ''
const attribute = (text: string, name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(text)?.[1]
const textOf = (text: string, id: string | undefined) => new RegExp(`id="${id}"[^>]*>([^<]*)<`).exec(text)?.[1]

test('ui/S3 Enter confirms, the button to go back does not', () => {
  const text = html(<ConfirmDialog title="ยกเลิกบิลนี้?" confirm="ยกเลิกบิล คืน 135.00" cancel="ไม่ยกเลิก" onConfirm={() => {}} onCancel={() => {}}>บิลเดิมยังดูได้</ConfirmDialog>)
  const buttons = [...text.matchAll(/(<button[^>]*>)([^<]*)/g)].map(([, open = '', name]) => [attribute(open, 'type'), name || attribute(open, 'aria-label')])
  expect(buttons).toEqual([['button', 'ปิด'], ['button', 'ไม่ยกเลิก'], ['submit', 'ยกเลิกบิล คืน 135.00']])
  expect(textOf(text, attribute(tag(text, 'dialog'), 'aria-labelledby'))).toBe('ยกเลิกบิลนี้?')
})

test('ui/S4 opens as a modal with the focus on the first field, or else on confirm', () => {
  const [field, confirm] = [{ focus: vi.fn() }, { focus: vi.fn() }]
  const dialog = (hasField: boolean) => ({
    showModal: vi.fn(),
    close: vi.fn(),
    querySelector: (selector: string) => (selector.includes('submit') ? confirm : hasField ? field : null),
  })
  const plain = dialog(false)
  const close = openDialog(plain as unknown as HTMLDialogElement)
  expect(plain.showModal).toHaveBeenCalledOnce()
  expect(confirm.focus).toHaveBeenCalledOnce()
  expect(plain.close).not.toHaveBeenCalled()
  close()
  expect(plain.close).toHaveBeenCalledOnce()

  openDialog(dialog(true) as unknown as HTMLDialogElement)
  expect(field.focus).toHaveBeenCalledOnce()
  expect(confirm.focus).toHaveBeenCalledOnce()
})

test('ui/S4 Esc and a click outside close the dialog the way the browser does it', () => {
  expect(attribute(tag(html(<ConfirmDialog title="?" confirm="ลบ" onConfirm={() => {}} onCancel={() => {}} />), 'dialog'), 'closedby')).toBe('any')
})

test('ui/S4 an Enter that is still held down does not confirm', () => {
  expect(press('Enter', true)).toBe(true)
  expect(press('Enter', false)).toBe(false)
  expect(press('a', true)).toBe(false)
})

test('ui/S5 a button that is off says why, next to it', () => {
  const text = html(<Button disabledReason="ยังมีบิลพักอยู่ 2 ใบ">ปิดรอบขาย</Button>)
  expect(tag(text, 'button')).toContain(' disabled=""')
  expect(textOf(text, attribute(tag(text, 'button'), 'aria-describedby'))).toBe('ยังมีบิลพักอยู่ 2 ใบ')

  const on = html(<Button>ปิดรอบขาย</Button>)
  expect(tag(on, 'button')).not.toContain(' disabled=')
  expect(tag(on, 'button')).not.toContain('aria-describedby')
})

test('ui/S5 an icon button has a name', () => {
  expect(attribute(html(<IconButton label="พิมพ์ฉลาก"><svg /></IconButton>), 'aria-label')).toBe('พิมพ์ฉลาก')
})

test('ui/S6 the name is above the field and belongs to it', () => {
  for (const [element, field] of [
    [<TextField key="t" label="เลข Lot" />, 'input'],
    [<SelectField key="s" label="หน่วย"><option>แผง</option></SelectField>, 'select'],
  ] as const) {
    const text = html(element)
    expect(text).toMatch(new RegExp(`<label[^>]*for="${attribute(tag(text, field), 'id')}"[^>]*>(เลข Lot|หน่วย)</label><${field}`))
  }
  expect(html(<CheckboxField label="พิมพ์ฉลากหลังรับเงิน" />)).toMatch(/<label[^>]*><input[^>]*type="checkbox"[^>]*>พิมพ์ฉลากหลังรับเงิน<\/label>/)
  const radio = html(<RadioField label="วิธีรับเงิน" name="pay" options={[['cash', 'เงินสด'], ['promptpay', 'PromptPay']]} value="cash" onChange={() => {}} />)
  expect(radio).toMatch(/<fieldset[^>]*><legend[^>]*>วิธีรับเงิน<\/legend>/)
  expect(radio.match(/type="radio"[^>]*name="pay"/g)).toHaveLength(2)
  expect(radio.match(/checked=""/g)).toHaveLength(1)
})

test('ui/S6 a wrong value says how to fix it, under the field', () => {
  const text = html(<TextField label="วันหมดอายุ" hint="เดือน/ปี" error="เดือนต้องเป็น 01 ถึง 12" />)
  const input = tag(text, 'input')
  expect(attribute(input, 'aria-invalid')).toBe('true')
  expect(attribute(input, 'aria-describedby')?.split(' ').map((id) => textOf(text, id))).toEqual(['เดือนต้องเป็น 01 ถึง 12', 'เดือน/ปี'])
  expect(tag(html(<TextField label="วันหมดอายุ" />), 'input')).not.toMatch(/ aria-(invalid|describedby)=/)
})

test('ui/S6 a value nobody knows is not a zero or an empty field', () => {
  const input = tag(html(<TextField label="ทุนต่อหน่วย" value="0" onChange={() => {}} unknown />), 'input')
  expect(attribute(input, 'value')).toBe('ไม่ทราบ')
  expect(input).toContain(' disabled=""')
})

test('ui/S7 the three notices differ without colour', () => {
  const [block, warn, unknown] = (['block', 'warn', 'unknown'] as const).map((kind) => html(<Notice kind={kind} title="หัวข้อ">ข้อความ</Notice>)) as [string, string, string]
  const icons = [block, warn, unknown].map((text) => /<svg.*?<\/svg>/.exec(text)?.[0])
  expect(new Set(icons).size).toBe(3)
  expect(icons).not.toContain(undefined)
  expect(block).toContain('กั้น:')
  expect(warn).toContain('เตือน:')
  expect(unknown).toContain('ไม่ทราบ:')
  expect([block, warn, unknown].map((text) => text.includes('border-dashed'))).toEqual([false, false, true])
  expect(unknown).not.toMatch(/-(block|warn|done|action)\b/)
  expect(attribute(block, 'role')).toBe('alert')
})

type Lot = { id: string; name: string; expiry: string | null; left: number | null }
const lots: Lot[] = [
  { id: '1', name: 'Sample A', expiry: '08/70', left: 0 },
  { id: '2', name: 'Sample B', expiry: '', left: null },
]
const columns: Column<Lot>[] = [
  { header: 'สินค้า', cell: (lot) => lot.name },
  { header: 'หมดอายุ', cell: (lot) => lot.expiry },
  { header: 'คงเหลือ', cell: (lot) => lot.left, number: true },
]
// The name of the column in front of a value is only there on a narrow screen.
const cells = (text: string) => [...text.replace(/<span class="[^"]*md:hidden[^"]*">[^<]*<\/span>/g, '').matchAll(/<tr\b[^>]*>(.*?)<\/tr>/g)].slice(1).map(([, row = '']) => [...row.matchAll(/<t[dh]\b[^>]*>(.*?)<\/t[dh]>/g)].map(([, cell = '']) => cell.replace(/<[^>]*>/g, '')))

test('ui/S9 unknown is written out, and a real zero stays a zero', () => {
  const text = html(<Table label="Lot" columns={columns} rows={lots} rowKey={(lot) => lot.id} />)
  expect(cells(text)).toEqual([['Sample A', '08/70', '0'], ['Sample B', 'ไม่ทราบ', 'ไม่ทราบ']])
  expect(text.match(/<th[^>]*text-right/g)).toHaveLength(1)
  expect(text.match(/<td[^>]*text-right[^>]*tabular-nums/g)).toHaveLength(2)
})

test('ui/S9 a table without rows says so', () => {
  expect(html(<Table label="Lot" columns={columns} rows={[]} rowKey={(lot) => lot.id} />)).toContain('ไม่มีรายการ')
})

test('ui/S10 on a narrow screen every value has the name of its column', () => {
  const text = html(<Table label="Lot" columns={columns} rows={lots} rowKey={(lot) => lot.id} />)
  expect([...text.matchAll(/<span class="[^"]*md:hidden[^"]*">([^<]*)</g)].map(([, name]) => name)).toEqual(['หมดอายุ', 'คงเหลือ', 'หมดอายุ', 'คงเหลือ'])
})

test('ui/S10 a wide table scrolls in its own frame, also from the keyboard', () => {
  const frame = tag(html(<Table label="Lot" columns={columns} rows={lots} rowKey={(lot) => lot.id} />), 'div')
  expect(frame).toContain('overflow-x-auto')
  expect(frame).toContain('tabindex="0"')
  expect([attribute(frame, 'role'), attribute(frame, 'aria-label')]).toEqual(['region', 'Lot'])
})

test('ui/S10 a row is chosen with a button, and says that it is chosen', () => {
  const text = html(<Table label="Lot" columns={columns} rows={lots} rowKey={(lot) => lot.id} selected="2" onSelect={() => {}} />)
  const rows = [...text.matchAll(/<tr\b[^>]*>.*?<\/tr>/g)].slice(1).map(([row]) => row)
  expect(rows.map((row) => attribute(tag(row, 'tr'), 'aria-current'))).toEqual([undefined, 'true'])
  expect(rows.map((row) => row.match(/<button/g)?.length)).toEqual([1, 1])
})
