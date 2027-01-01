// @vitest-environment happy-dom
import { act, type ComponentProps, type ComponentType } from 'react'
import { expect, test } from 'vitest'
import { Button, IconButton } from '@/ui/button'
import { DataTable } from '@/ui/data-table'
import { Empty } from '@/ui/empty'
import { CheckboxField, RadioField, SelectField, TextField } from '@/ui/form-fields'
import { Notice, StatusBadge } from '@/ui/notice'
import { Page } from '@/ui/page'
import { click, mount, press } from '@/ui/testing'
import { Samples } from './samples'

const files = import.meta.glob<Record<string, unknown>>(['/src/ui/*.tsx', '!/src/ui/*.test.tsx', '!/src/ui/testing.tsx'], { eager: true })
const components = Object.values(files).flatMap((file) => Object.entries(file)).filter(([name]) => /^[A-Z][a-z]/.test(name))

type Shown = { type: unknown; props: Record<string, unknown> }
type Fiber = { elementType: unknown; memoizedProps: Record<string, unknown> | null; child: Fiber | null; sibling: Fiber | null }

/** Every component on the page now, with what it was given. React keeps this tree on its container. */
function onThePage(): Shown[] {
  const container = document.querySelector('main.samples')?.parentElement
  const key = Object.keys(container ?? {}).find((each) => each.startsWith('__reactContainer$'))
  if (!container || !key) throw new Error('React keeps its tree somewhere else now')
  const { stateNode } = (container as unknown as Record<string, { stateNode: { current: Fiber } }>)[key]!
  const from = (fiber: Fiber | null): Shown[] => (fiber ? [{ type: fiber.elementType, props: fiber.memoizedProps ?? {} }, ...from(fiber.child), ...from(fiber.sibling)] : [])
  return from(stateNode.current)
}

const button = (name: string) => {
  const found = [...document.querySelectorAll('button')].find((each) => each.textContent === name)
  if (!found) throw new Error(`no button ${name}`)
  return found
}

/** The page, and then with each of its dialogs and panels open. */
async function everything() {
  await mount(<Samples />)
  const shown = onThePage()
  for (const name of ['กล่องไม่มีช่องกรอก', 'กล่องต้องกรอกเหตุผล', 'กล่องมีตัวเลือก', 'กล่องคืนสินค้า', 'กล่องแก้ข้อมูล', 'แผงด้านซ้าย']) {
    await click(button(name))
    shown.push(...onThePage())
    await press('Escape')
  }
  await click(button('ช่องใส่ PIN'))
  shown.push(...onThePage())
  await press('Escape')
  await click(button('กล่องบันทึกช้า 3 วินาที'))
  await act(async () => document.querySelector<HTMLButtonElement>('[role=dialog] [type=submit]')?.click())
  return [...shown, ...onThePage()]
}

/** Every name of a type. The type check stops when one is missing here. */
const all = <Name extends string>(names: Record<Name, true>) => Object.keys(names) as Name[]
type Look = [name: string, on: (shown: Shown) => boolean]
const look = <Props,>(component: ComponentType<Props>, name: string, on: (props: Props) => boolean): Look =>
  [`${component.name} ${name}`, ({ type, props }) => type === component && on(props as Props)]

type Buttons = ComponentProps<typeof Button>
const looks: Look[] = [
  ...all<NonNullable<Buttons['variant']>>({ default: true, action: true, secondary: true, outline: true, ghost: true, bar: true }).map((variant) => look(Button, variant, (props) => (props.variant ?? 'default') === variant)),
  ...all<NonNullable<Buttons['size']>>({ sm: true, default: true, lg: true, icon: true, 'icon-sm': true }).map((size) => look(Button, `size ${size}`, (props) => (props.size ?? (props.variant === 'action' ? 'lg' : 'default')) === size)),
  look(Button, 'with a key', (props) => !!props.shortcut),
  look(Button, 'off, with the reason', (props) => !!props.disabledReason),
  look(Button, 'busy', (props) => !!props.busy),
  look(IconButton, 'on the page', (props) => !props.onBar),
  look(IconButton, 'with a key', (props) => !!props.shortcut),
  look(IconButton, 'on the bar', (props) => !!props.onBar),
  ...all<ComponentProps<typeof Notice>['kind']>({ block: true, warn: true, unknown: true }).map((kind) => look(Notice, kind, (props) => props.kind === kind)),
  look(Notice, 'with a button', (props) => !!props.actions),
  look(Notice, 'quiet', (props) => !!props.quiet),
  ...all<ComponentProps<typeof StatusBadge>['kind']>({ done: true, block: true, warn: true, unknown: true }).map((kind) => look(StatusBadge, kind, (props) => props.kind === kind)),
  look(Page, 'with a title', (props) => !!props.title),
  look(Empty, 'with a button', (props) => !!props.action),
  look(Empty, 'with its own icon', (props) => !!props.icon),
  look(TextField, 'to fill in', (props) => props.value !== null && !props.error),
  look(TextField, 'unknown', (props) => props.value === null),
  look(TextField, 'with a hint', (props) => !!props.hint),
  look(TextField, 'wrong', (props) => !!props.error),
  look(SelectField, 'known', (props) => props.value !== null && !props.error),
  look(SelectField, 'unknown', (props) => props.value === null),
  look(SelectField, 'wrong', (props) => !!props.error),
  ...[true, false, null].map((checked) => look(CheckboxField, String(checked), (props) => props.checked === checked)),
  look(CheckboxField, 'wrong', (props) => !!props.error),
  look(RadioField, 'known', (props) => props.value !== null && !props.error),
  look(RadioField, 'unknown', (props) => props.value === null),
  look(RadioField, 'wrong', (props) => !!props.error),
  look(DataTable, 'to choose from', (props) => !!props.onSelect && !!props.selected),
  look(DataTable, 'to read only', (props) => !props.onSelect && props.rows.length > 0),
  look(DataTable, 'empty', (props) => props.rows.length === 0),
]

/** Milliseconds of this thread alone, so other programs do not count. */
async function took(work: () => Promise<unknown>) {
  const start = process.threadCpuUsage()
  await work()
  const { user, system } = process.threadCpuUsage(start)
  return (user + system) / 1000
}

const long = <ul>{Array.from({ length: 4000 }, (_, i) => <li key={i}><button type="button">{i}</button></li>)}</ul>

// It opens every dialog of the page. A component that got slow is found against a long list on the same machine, because
// the clock says more about what else runs there. Usual is 2 times.
test('ui/S15 the sample page has every component, in every look', async () => {
  // The list goes again: a dialog looks at everything that is on the page.
  const once = () => took(async () => (await mount(long))(null))
  const usual = Math.min(await once(), await once())
  let shown: Shown[] = []
  expect(await took(async () => { shown = await everything() })).toBeLessThan(6 * usual)
  expect(components.length).toBeGreaterThan(30)
  expect(components.filter(([, component]) => !shown.some(({ type }) => type === component)).map(([name]) => name)).toEqual([])
  expect(looks.filter(([, on]) => !shown.some(on)).map(([name]) => name)).toEqual([])
})
