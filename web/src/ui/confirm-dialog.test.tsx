// @vitest-environment happy-dom
import { act, useState, type ReactNode } from 'react'
import { beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { Button } from './button'
import { ConfirmDialog } from './confirm-dialog'
import { columnsOf, DataTable } from './data-table'
import { CheckboxField, RadioField, SelectField, TextField } from './form-fields'
import { choose, click, find, mount, press, scan } from './testing'

const onConfirm = vi.fn<() => void | Promise<void>>()
const onCancel = vi.fn()
beforeEach(() => {
  onConfirm.mockReset()
  onCancel.mockReset()
  onChange.mockReset()
})

const nothing = () => {}
const plain = <ConfirmDialog title="ยกเลิกบิลนี้?" description="บิลเดิมยังดูได้" confirm="ยกเลิกบิล คืน 135.00" cancel="ไม่ยกเลิก" onConfirm={onConfirm} onCancel={onCancel} />
const withReason = <ConfirmDialog title="ยกเลิกบิลนี้?" confirm="ยกเลิกบิล" onConfirm={onConfirm} onCancel={onCancel}><TextField label="เลขที่บิล" value={null} /><TextField label="เหตุผล" name="reason" /></ConfirmDialog>
const button = (name: string) => {
  const found = [...document.querySelectorAll('button')].find((each) => (each.getAttribute('aria-label') ?? each.textContent) === name)
  if (!found) throw new Error(`no button ${name}`)
  return found
}
const dialog = () => find('[role=dialog]')
const read = (attribute: string) => document.getElementById(dialog().getAttribute(attribute) ?? '')?.textContent

test('ui/S3 the button that confirms says what will happen, and the button to go back does not confirm', async () => {
  await mount(plain)
  expect([...document.querySelectorAll('button')].map((each) => [each.type, each.getAttribute('aria-label') ?? each.textContent])).toEqual([['button', 'ปิด'], ['button', 'ไม่ยกเลิก'], ['submit', 'ยกเลิกบิล คืน 135.00']])
  await click(button('ไม่ยกเลิก'))
  expect(onCancel).toHaveBeenCalledOnce()
  expect(onConfirm).not.toHaveBeenCalled()
  await click(button('ยกเลิกบิล คืน 135.00'))
  expect(onConfirm).toHaveBeenCalledOnce()
})

// One field of every kind, each with a value that nobody knows yet, and what it is on the page.
const onChange = vi.fn()
const kinds: [name: string, field: () => ReactNode, control: string][] = [
  ['a text field', () => <TextField label="เหตุผล" onChange={onChange} />, 'input'],
  ['a list', () => <SelectField label="จำนวน" options={[['1', '1 เม็ด'], ['10', '10 เม็ด']]} value={null} onChange={onChange} />, 'select'],
  ['a checkbox', () => <CheckboxField label="รับของคืนแล้ว" checked={null} onChange={onChange} />, '[role=checkbox]'],
  ['a group of choices', () => <RadioField label="คืนเป็น" options={[['cash', 'เงินสด'], ['card', 'บัตร']]} value={null} onChange={onChange} />, '[role=radio]'],
]
const withField = (field: ReactNode) => <ConfirmDialog title="คืนเงิน?" confirm="คืนเงิน 90.00" onConfirm={onConfirm} onCancel={onCancel}>{field}</ConfirmDialog>

test.each(kinds)('ui/S3 Enter in %s confirms once', async (_, field, control) => {
  await mount(withField(field()))
  expect(document.activeElement).toBe(find(`[role=dialog] ${control}`))
  await press('Enter')
  expect(onConfirm).toHaveBeenCalledOnce()
  expect(onChange).not.toHaveBeenCalled()
})

test('ui/S4 without a field the focus is on the dialog, where Enter does nothing', async () => {
  await mount(plain)
  expect(document.activeElement).toBe(dialog())
  await press('Enter')
  expect(onConfirm).not.toHaveBeenCalled()
})

test('ui/S4 the dialog has a name, and what happens is read out with it', async () => {
  await mount(plain)
  expect(read('aria-labelledby')).toBe('ยกเลิกบิลนี้?')
  expect(read('aria-describedby')).toBe('บิลเดิมยังดูได้')
})

test('ui/S4 the focus starts at the first field, or at the choice that is made', async () => {
  const show = await mount(withReason)
  expect(document.activeElement).toBe(find('input[name=reason]'))
  await show(null)
  await show(<ConfirmDialog title="?" confirm="รับเงิน" onConfirm={nothing} onCancel={nothing}><RadioField label="วิธีรับเงิน" options={[['cash', 'เงินสด'], ['card', 'บัตร']]} value="card" onChange={nothing} /></ConfirmDialog>)
  expect(document.activeElement?.textContent).toBe('บัตร')
})

test('ui/S4 Esc, the close button and a press outside go back without doing anything', async () => {
  await mount(plain)
  await press('Escape')
  expect(onCancel).toHaveBeenCalledTimes(1)
  await click(button('ปิด'))
  expect(onCancel).toHaveBeenCalledTimes(2)
  const outside = find('[data-slot=dialog-overlay]')
  await act(async () => {
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) outside.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }))
  })
  expect(onCancel).toHaveBeenCalledTimes(3)
  expect(onConfirm).not.toHaveBeenCalled()
})

const nameOfFocus = () => {
  const at = document.activeElement
  return at instanceof HTMLButtonElement ? (at.getAttribute('aria-label') ?? at.textContent) : (at?.getAttribute('role') ?? at?.tagName)
}

test('ui/S4 Tab stays in the dialog, both ways', async () => {
  const show = await mount(null)
  await show(<><button type="button">ก่อน</button>{withField(kinds.map(([name, field]) => <div key={name}>{field()}</div>))}<button type="button">หลัง</button></>)
  const names = ['INPUT', 'SELECT', 'checkbox', 'radio', 'ไม่ทำ', 'คืนเงิน 90.00', 'ปิด']
  for (const [shift, order] of [[false, names], [true, names.toReversed()]] as const) {
    find('[role=dialog] input').focus()
    const start = order.indexOf('INPUT')
    // Twice around.
    for (let step = 1; step <= names.length * 2; step++) {
      await press('Tab', { shift })
      expect(nameOfFocus()).toBe(order[(start + step) % names.length])
    }
  }
})

test('ui/S4 the focus goes back to where it was', async () => {
  const page = <button type="button" id="opener">ยกเลิกบิล</button>
  const show = await mount(page)
  find('#opener').focus()
  await show(<>{page}{plain}</>)
  expect(document.activeElement).toBe(dialog())
  await show(page)
  expect(document.activeElement).toBe(find('#opener'))
})

test('ui/S13 a barcode does not confirm, wherever the focus is', async () => {
  const show = await mount(plain)
  await scan()
  button('ยกเลิกบิล คืน 135.00').focus()
  await scan()
  await press('Tab')
  await scan('00 00')
  await show(null)
  await show(withReason)
  await scan()
  expect(onConfirm).not.toHaveBeenCalled()
  expect(onCancel).not.toHaveBeenCalled()
})

test.each(kinds)('ui/S13 a barcode does not confirm or change %s', async (_, field, control) => {
  await mount(withField(field()))
  const typed = control === 'input'
  const codes = ['1000', '00 00', '0000000', '1 1']
  for (const code of codes) {
    find(`[role=dialog] ${control}`).focus()
    await scan(code)
  }
  // A text field takes the whole code, also the spaces in it.
  if (typed) expect(find<HTMLInputElement>('[role=dialog] input').value).toBe(codes.join(''))
  else expect(onChange).not.toHaveBeenCalled()
  expect(onConfirm).not.toHaveBeenCalled()
  expect(onCancel).not.toHaveBeenCalled()
})

test.each(kinds)('ui/S20 a code that begins with Enter does not confirm from %s, and a person does, once', async (_, field, control) => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  onTestFinished(() => { vi.useRealTimers() })
  await mount(withField(field()))
  find(`[role=dialog] ${control}`).focus()
  await scan('2000000000022', ['Enter'])
  expect(onConfirm).not.toHaveBeenCalled()
  if (control === 'input') expect(find<HTMLInputElement>('[role=dialog] input').value).toBe('2000000000022')
  else expect(onChange).not.toHaveBeenCalled()
  await press('Enter')
  expect(onConfirm).toHaveBeenCalledOnce()
})

test('ui/S13 a person can still change a checkbox and a group of choices', async () => {
  await mount(withField(kinds.slice(2).map(([name, field]) => <div key={name}>{field()}</div>)))
  await press(' ')
  // The first call: in happy-dom the label around the box presses it a second time.
  expect(onChange.mock.calls[0]?.[0]).toBe(true)
  await press('Tab')
  await press(' ')
  expect(onChange.mock.lastCall?.[0]).toBe('cash')
  await press('ArrowRight')
  expect(onChange.mock.lastCall?.[0]).toBe('card')
})

test('ui/S13 a barcode that started before the dialog opened does not confirm', async () => {
  const at = performance.now()
  await mount(withReason)
  await press('Enter', { at })
  expect(onConfirm).not.toHaveBeenCalled()
})

test('ui/S13 a code with a space in it does not press the button', async () => {
  await mount(plain)
  button('ยกเลิกบิล คืน 135.00').focus()
  await press('0')
  await press(' ', { after: 5 })
  expect(onConfirm).not.toHaveBeenCalled()
})

test('ui/S13 an Enter that is still held down does not confirm, and a new one does', async () => {
  await mount(withReason)
  for (let time = 0; time < 5; time++) await press('Enter', { repeat: true, after: 33 })
  expect(onConfirm).not.toHaveBeenCalled()
  await press('Enter')
  expect(onConfirm).toHaveBeenCalledOnce()
})

// Everything that can open a dialog and has the focus again after it.
const row = columnsOf<{ id: string }>()
const columns = row.columns([row.accessor('id', { header: 'บิล' })])
const inForm = (field: ReactNode, open: () => void) => <form onSubmit={(event) => { event.preventDefault(); open() }}>{field}<button type="submit">ค้นหา</button></form>
const openers: [name: string, opener: (open: () => void) => ReactNode, control?: string][] = [
  ['a button', (open) => <Button onClick={open}>ยกเลิกบิล</Button>],
  ['a row', (open) => <DataTable label="บิล" columns={columns} rows={[{ id: 'บิล 1' }]} rowKey={({ id }) => id} onSelect={open} />],
  ['a text field', (open) => inForm(<TextField label="เลขที่บิล" />, open), 'input'],
  ['a list', (open) => inForm(<SelectField label="กะ" options={[['1', 'เช้า']]} value="1" onChange={onChange} />, open), 'select'],
  ['a group of choices', (open) => inForm(<RadioField label="กะ" options={[['1', 'เช้า']]} value="1" onChange={onChange} />, open), '[role=radio]'],
]
function Opened({ opener }: { opener: (open: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false)
  return <>{opener(() => setOpen(true))}{open && <ConfirmDialog title="?" confirm="ยืนยัน" onConfirm={() => { onConfirm(); setOpen(false) }} onCancel={onCancel}><TextField label="เหตุผล" /></ConfirmDialog>}</>
}

test.each(openers)('ui/S13 an Enter that confirmed and is still held down does not open the dialog again from %s', async (_, opener, control = 'button') => {
  await mount(<Opened opener={opener} />)
  find(control).focus()
  await press('Enter')
  expect(document.activeElement).toBe(find('[role=dialog] input'))
  await press('Enter')
  await expect.poll(() => document.activeElement).toBe(find(control))
  for (let time = 0; time < 5; time++) await press('Enter', { repeat: true, after: 33 })
  expect(document.querySelector('[role=dialog]')).toBeNull()
  expect(onConfirm).toHaveBeenCalledOnce()
  // A new press of either key still works.
  for (const key of control === 'button' ? ['Enter', ' '] : ['Enter']) {
    await press(key)
    expect(document.querySelector('[role=dialog]')).not.toBeNull()
    await expect.poll(() => document.activeElement).toBe(find('[role=dialog] input'))
    await press('Enter')
    await expect.poll(() => document.activeElement).toBe(find(control))
  }
})

test('ui/S13 an Enter that is held down still makes new lines in a long text', async () => {
  await mount(<><textarea /><input /></>)
  for (const [field, passes] of [['textarea', true], ['input', false]] as const) {
    expect(find(field).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true }))).toBe(passes)
  }
})

test('ui/S13 after a barcode a person can still confirm', async () => {
  await mount(plain)
  await scan()
  button('ยกเลิกบิล คืน 135.00').focus()
  await press('Enter')
  expect(onConfirm).toHaveBeenCalledOnce()
})

test('ui/S14 work that takes time starts once, and the dialog stays until it ends', async () => {
  let finish = nothing
  onConfirm.mockReturnValue(new Promise((done) => { finish = done }))
  await mount(withReason)
  // It is there before it has something to say. Otherwise a screen reader may miss the first words.
  const status = find('[role=dialog] [role=status]')
  expect(status.textContent).toBe('')
  expect(status.className).not.toMatch(/\b(hidden|invisible)\b/)
  await press('ก')
  await press('Enter')
  await press('Enter')
  await click(button('ยกเลิกบิล'))
  expect(onConfirm).toHaveBeenCalledOnce()
  expect(status.isConnected && status.textContent).toBe('กำลังบันทึก…')
  for (const name of ['ปิด', 'ไม่ทำ', 'ยกเลิกบิล']) expect(button(name).getAttribute('aria-disabled')).toBe('true')
  await press('Escape')
  await click(button('ไม่ทำ'))
  expect(onCancel).not.toHaveBeenCalled()

  await act(async () => finish())
  expect(button('ยกเลิกบิล').getAttribute('aria-disabled')).not.toBe('true')
  await press('Escape')
  expect(onCancel).toHaveBeenCalledOnce()
})

test.each(kinds)('ui/S14 while the work goes on nobody can change %s, and the focus stays there', async (_, field, control) => {
  let finish = nothing
  onConfirm.mockReturnValue(new Promise((done) => { finish = done }))
  await mount(withField(field()))
  const element = find<HTMLInputElement>(`[role=dialog] ${control}`)
  const change = async () => {
    if (element instanceof HTMLSelectElement) await choose(element, '10')
    else await press(control === 'input' ? 'ก' : ' ')
  }
  await press('Enter')
  await change()
  await click(element)
  expect(onChange).not.toHaveBeenCalled()
  if (control === 'input') expect(element.value).toBe('')
  expect(document.activeElement).toBe(element)

  await act(async () => finish())
  await change()
  if (control === 'input') expect(element.value).toBe('ก')
  else expect(onChange).toHaveBeenCalled()
})

test('ui/S14 after work that failed the dialog is still there for another try', async () => {
  const failed = vi.fn()
  onConfirm.mockImplementation(() => Promise.reject(new Error('no answer from the server')).catch(failed))
  await mount(withReason)
  await press('ก')
  await press('Enter')
  expect(failed).toHaveBeenCalledOnce()
  expect(find('[role=dialog] [role=status]').textContent).toBe('')
  await press('Enter')
  expect(failed).toHaveBeenCalledTimes(2)
  expect(onCancel).not.toHaveBeenCalled()
})

test('ui/S14 two presses before the next picture still start the work once', async () => {
  onConfirm.mockReturnValue(new Promise(nothing))
  await mount(plain)
  await act(async () => {
    button('ยกเลิกบิล คืน 135.00').click()
    button('ยกเลิกบิล คืน 135.00').click()
  })
  expect(onConfirm).toHaveBeenCalledOnce()
})
