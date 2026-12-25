// @vitest-environment happy-dom
import { expect, test, vi } from 'vitest'
import { Button, IconButton } from './button'
import { columnsOf, DataTable } from './data-table'
import { CheckboxField, RadioField, SelectField, TextField } from './form-fields'
import { Notice } from './notice'
import { choose, click, described, find, mount, press } from './testing'

const nothing = () => {}
const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]

test('ui/S5 a button that is off says why, next to it', async () => {
  const pressed = vi.fn()
  const show = await mount(<><p id="more">รอบเช้า</p><Button disabledReason="ยังมีบิลพักอยู่ 2 ใบ" aria-describedby="more" onClick={pressed}>ปิดรอบขาย</Button></>)
  const button = find<HTMLButtonElement>('button')
  expect(button.disabled).toBe(true)
  expect(described(button)).toEqual(['รอบเช้า', 'ยังมีบิลพักอยู่ 2 ใบ'])
  expect(button.nextElementSibling?.textContent).toBe('ยังมีบิลพักอยู่ 2 ใบ')
  await click(button)
  expect(pressed).not.toHaveBeenCalled()

  await show(<Button onClick={pressed}>ปิดรอบขาย</Button>)
  expect(find<HTMLButtonElement>('button').disabled).toBe(false)
  expect(described(find('button'))).toEqual([])
  await click(find('button'))
  expect(pressed).toHaveBeenCalledOnce()
})

test('ui/S5 an icon button has a name', async () => {
  await mount(<IconButton label="พิมพ์ฉลาก"><svg /></IconButton>)
  expect(find('button').getAttribute('aria-label')).toBe('พิมพ์ฉลาก')
})

const units: [string, string][] = [['strip', 'แผง'], ['box', 'กล่อง']]
const nameOf = (element: HTMLElement) => {
  const [first] = (element.getAttribute('aria-labelledby') ?? '').split(' ').filter(Boolean)
  return (first ? document.getElementById(first) : find(`label[for="${element.id}"]`))?.textContent
}
const oneOfEach = (texts: { hint?: string; error?: string }) => (
  <>
    <TextField label="เลข Lot" {...texts} />
    <SelectField label="หน่วย" options={units} value="strip" onChange={nothing} {...texts} />
    <CheckboxField label="พิมพ์ฉลาก" checked={false} onChange={nothing} {...texts} />
    <RadioField label="ราคา" options={units} value="box" onChange={nothing} {...texts} />
  </>
)
const controls = ':is([data-slot=input], select, [role=checkbox], [role=radiogroup])'

test('ui/S6 every kind of field has a name', async () => {
  await mount(oneOfEach({}))
  expect(all(controls).map(nameOf)).toEqual(['เลข Lot', 'หน่วย', 'พิมพ์ฉลาก', 'ราคา'])
  expect(all(controls).map(described)).toEqual([[], [], [], []])
  expect(all('[aria-invalid=true]')).toEqual([])
})

test('ui/S6 a wrong value says how to fix it, in every kind of field', async () => {
  await mount(oneOfEach({ hint: 'ดูที่กล่อง', error: 'เลือกหน่วยที่ขาย' }))
  expect(all(controls).map(described)).toEqual(all(controls).map(() => ['เลือกหน่วยที่ขาย', 'ดูที่กล่อง']))
  expect(all(controls).map((control) => control.getAttribute('aria-invalid'))).toEqual(Array(4).fill('true'))
})

test('ui/S6 what somebody types or chooses reaches the screen', async () => {
  const [typed, chosen] = [vi.fn(), vi.fn()]
  await mount(<><TextField label="เลข Lot" onChange={typed} /><SelectField label="หน่วย" options={units} value="strip" onChange={chosen} /></>)
  await choose(find<HTMLInputElement>('input'), 'DEMO-1')
  expect(typed.mock.calls).toEqual([['DEMO-1']])
  await choose(find<HTMLSelectElement>('select'), 'box')
  expect(chosen.mock.calls).toEqual([['box']])
})

test('ui/S6 a text nobody knows is not a zero or an empty field', async () => {
  await mount(<TextField label="ทุนต่อหน่วย" value={null} />)
  expect(find<HTMLInputElement>('input').value).toBe('ไม่ทราบ')
  expect(find<HTMLInputElement>('input').disabled).toBe(true)
})

const shown = () => {
  const { options, selectedIndex } = find<HTMLSelectElement>('select')
  return options[selectedIndex]?.textContent
}

test('ui/S6 a choice nobody knows is not the first choice', async () => {
  const chosen = vi.fn()
  const show = await mount(<SelectField label="หน่วย" options={units} value={null} onChange={chosen} />)
  expect(shown()).toBe('ไม่ทราบ')
  await show(<SelectField label="หน่วย" options={units} value="a unit that was removed" onChange={chosen} />)
  expect(shown()).toBe('ไม่ทราบ')
  await show(<SelectField label="หน่วย" options={units} value="box" onChange={chosen} />)
  expect(shown()).toBe('กล่อง')
  expect(find('select').textContent).not.toContain('ไม่ทราบ')
})

test('ui/S6 a box nobody knows about is not an open box', async () => {
  const changed = vi.fn()
  const show = await mount(<CheckboxField label="ขายปลีกได้" checked={null} onChange={changed} />)
  expect(find('[role=checkbox]').getAttribute('aria-checked')).toBe('mixed')
  expect(find('label').textContent).toBe('ขายปลีกได้ · ไม่ทราบ')
  await click(find('[role=checkbox]'))
  expect(changed.mock.lastCall?.[0]).toBe(true)
  await show(<CheckboxField label="ขายปลีกได้" checked={false} onChange={changed} />)
  expect(find('[role=checkbox]').getAttribute('aria-checked')).toBe('false')
  expect(find('label').textContent).toBe('ขายปลีกได้')
})

const checked = () => all('[role=radio][aria-checked=true]').map((each) => each.textContent)

test('ui/S6 a group without a known choice says so', async () => {
  const chosen = vi.fn()
  const radio = (value: string | null) => <RadioField label="วิธีรับเงิน" options={[['cash', 'เงินสด'], ['card', 'บัตร']]} value={value} onChange={chosen} />
  const show = await mount(radio(null))
  expect(checked()).toEqual([])
  expect(described(find('[role=radiogroup]'))).toEqual(['ไม่ทราบ'])
  await click(find('[role=radio]'))
  expect(chosen).toHaveBeenCalledWith('cash')
  await show(radio('a choice that was removed'))
  expect(described(find('[role=radiogroup]'))).toEqual(['ไม่ทราบ'])
  await show(radio('card'))
  expect(checked()).toEqual(['บัตร'])
  expect(described(find('[role=radiogroup]'))).toEqual([])
})

test('ui/S7 the three notices differ without colour', async () => {
  await mount((['block', 'warn', 'unknown'] as const).map((kind) => <Notice key={kind} kind={kind} title="หัวข้อ">ข้อความ</Notice>))
  const icons = all('svg').map((icon) => icon.innerHTML)
  expect([icons.length, new Set(icons).size]).toEqual([3, 3])
  const notices = all('[role=alert], [role=status]')
  expect(notices.map((notice) => notice.textContent)).toEqual(['กั้น: หัวข้อข้อความ', 'เตือน: หัวข้อข้อความ', 'ไม่ทราบ: หัวข้อข้อความ'])
  expect(notices.map((notice) => notice.getAttribute('role'))).toEqual(['alert', 'status', 'status'])
  expect(notices.map((notice) => notice.classList.contains('border-dashed'))).toEqual([false, false, true])
  expect(notices[2]?.className).not.toMatch(/-(block|warn|done|action)\b/)
})

type Lot = { id: string; name: string; expiry: string | null; left: number | null }
const lots: Lot[] = [
  { id: '1', name: 'Sample A', expiry: '08/70', left: 0 },
  { id: '2', name: 'Sample B', expiry: '', left: null },
]
const column = columnsOf<Lot>()
const columns = column.columns([
  column.accessor('name', { header: 'สินค้า' }),
  column.accessor('expiry', { header: 'หมดอายุ' }),
  column.accessor('left', { header: 'คงเหลือ', meta: { number: true }, cell: (cell) => <b>{cell.getValue()}</b> }),
])
const table = (rows: Lot[], rest: { selected?: string; onSelect?: (key: string) => void } = {}) => <DataTable label="Lot" columns={columns} rows={rows} rowKey={(lot) => lot.id} {...rest} />

// The name of the column in front of a value is only there on a narrow screen.
const valueOf = (cell: HTMLElement) => (cell.tagName === 'TD' ? cell.lastElementChild : cell)?.textContent

test('ui/S9 unknown is written out, and a real zero stays a zero', async () => {
  await mount(table(lots))
  expect(all('tbody tr').map((row) => [...row.querySelectorAll<HTMLElement>('th, td')].map(valueOf))).toEqual([['Sample A', '08/70', '0'], ['Sample B', 'ไม่ทราบ', 'ไม่ทราบ']])
  expect(all('thead th').map((head) => head.classList.contains('text-right'))).toEqual([false, false, true])
  expect(all('td.text-right.tabular-nums')).toHaveLength(2)
})

test('ui/S9 a table without rows says so', async () => {
  await mount(table([]))
  expect(find('[role=region]').textContent).toBe('ไม่มีรายการ')
})

test('ui/S10 on a narrow screen every value after the name of the row has the name of its column', async () => {
  await mount(table(lots))
  expect(all('tbody .md\\:hidden').map((name) => name.textContent)).toEqual(['หมดอายุ', 'คงเหลือ', 'หมดอายุ', 'คงเหลือ'])
  expect(all('tbody th[scope=row]').map((name) => name.textContent)).toEqual(['Sample A', 'Sample B'])
})

test('ui/S10 a wide table scrolls in its own frame, also from the keyboard', async () => {
  await mount(table(lots))
  const frame = find('[role=region][aria-label=Lot]')
  expect(frame.classList.contains('overflow-x-auto')).toBe(true)
  expect(frame.tabIndex).toBe(0)
})

test('ui/S10 a row is chosen with a button, and says that it is chosen', async () => {
  const onSelect = vi.fn()
  await mount(table(lots, { selected: '2', onSelect }))
  // On the button, which has the focus: a screen reader does not read what the row around it says.
  expect(all('tbody button').map((button) => button.getAttribute('aria-current'))).toEqual([null, 'true'])
  find('tbody tr:first-child button').focus()
  await press('Enter')
  expect(onSelect).toHaveBeenCalledWith('1')
})
