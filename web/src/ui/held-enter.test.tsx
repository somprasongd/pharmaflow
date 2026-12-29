// @vitest-environment happy-dom
import type { ReactNode } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Button } from './button'
import { ConfirmDialog } from './confirm-dialog'
import { click, find, mount, pass, press, scan } from './testing'

const onPress = vi.fn()
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
afterEach(() => { vi.useRealTimers(); onPress.mockReset() })

const places: [name: string, page: () => ReactNode, selector: string][] = [
  ['a button of the page', () => <Button onClick={onPress}>รับเข้า</Button>, 'button'],
  ['a button that is none of ours', () => <button type="button" onClick={onPress}>บิล 1</button>, 'button'],
  ['the button that confirms', () => <ConfirmDialog title="?" confirm="รับเงิน" onConfirm={onPress} onCancel={onPress} />, 'button[type=submit]'],
]

test.each(places)('ui/S18 a code that begins with Enter does not press %s, and a person does, once', async (_, page, selector) => {
  await mount(page())
  find(selector).focus()
  await scan('2000000000022', ['Enter'])
  await scan('2000000000039', ['Enter', 'Shift'])
  await scan('', ['Enter'])
  expect(onPress).not.toHaveBeenCalled()
  await press('Enter')
  for (let time = 0; time < 5; time++) await press('Enter', { repeat: true, after: 33 })
  expect(onPress).toHaveBeenCalledOnce()
})

test('ui/S18 a click and Space do not wait', async () => {
  await mount(<Button onClick={onPress}>รับเข้า</Button>)
  await click(find('button'))
  expect(onPress).toHaveBeenCalledTimes(1)
  find('button').focus()
  await press(' ')
  expect(onPress).toHaveBeenCalledTimes(2)
})

const page = (its: { busy?: boolean; disabledReason?: string } = {}) => <><Button onClick={onPress} {...its}>รับเข้า</Button><input /></>
test.each<[string, (show: (next: ReactNode) => Promise<void>) => unknown]>([
  ['is off', (show) => show(page({ disabledReason: 'ยังนับไม่ครบ' }))],
  ['is busy', (show) => show(page({ busy: true }))],
  ['is gone', (show) => show(<input />)],
  ['has the focus no more', () => find('input').focus()],
])('ui/S19 a button that %s by the time it would act is not pressed', async (_, change) => {
  const show = await mount(page())
  find('button').focus()
  await press('Enter', { before: 5 })
  await change(show)
  await pass(100)
  expect(onPress).not.toHaveBeenCalled()
})

test.each([['button', 'ctrlKey'], ['button', 'altKey'], ['button', 'metaKey'], ['a', 'none']])('ui/S19 Enter on %s with %s does not wait', async (selector, held) => {
  await mount(<>{page()}<a href="#bill" onClick={(event) => { event.preventDefault(); onPress() }}>บิล 1</a></>)
  find(selector).focus()
  expect(find(selector).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', [held]: true, bubbles: true, cancelable: true }))).toBe(true)
  find(selector).click()
  expect(onPress).toHaveBeenCalledOnce()
})
