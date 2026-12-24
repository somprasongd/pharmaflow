// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import { ConfirmDialog } from './confirm-dialog'
import { RadioField, TextField } from './form-fields'
import { click, find, mount, press, scan } from './testing'

const onConfirm = vi.fn<() => void | Promise<void>>()
const onCancel = vi.fn()
beforeEach(() => {
  onConfirm.mockReset()
  onCancel.mockReset()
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

test('ui/S3 Enter in a field confirms', async () => {
  await mount(withReason)
  await press('ก')
  await press('Enter')
  expect(onConfirm).toHaveBeenCalledOnce()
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
  await press('ก')
  await press('Enter')
  await press('Enter')
  await click(button('ยกเลิกบิล'))
  expect(onConfirm).toHaveBeenCalledOnce()
  expect(find('[role=dialog] [role=status]').textContent).toBe('กำลังบันทึก…')
  for (const name of ['ปิด', 'ไม่ทำ', 'ยกเลิกบิล']) expect(button(name).getAttribute('aria-disabled')).toBe('true')
  await press('Escape')
  await click(button('ไม่ทำ'))
  expect(onCancel).not.toHaveBeenCalled()

  await act(async () => finish())
  expect(button('ยกเลิกบิล').getAttribute('aria-disabled')).not.toBe('true')
  await press('Escape')
  expect(onCancel).toHaveBeenCalledOnce()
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
