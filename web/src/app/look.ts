import type { ColorMode } from '@/api/api.gen.schemas'
import { read, write } from './between-tabs'

/** What this device looked like last: the theme of the shop and the mode of the device. The server has the real ones. */
const kept = 'pharmaflow-look'
const machine = matchMedia('(prefers-color-scheme: dark)')
let look = ''

function show() {
  const [theme, mode] = look.split(' ')
  const { dataset } = document.documentElement
  dataset.theme = theme || 'mangosteen'
  dataset.mode = mode === 'dark' || (mode === 'auto' && machine.matches) ? 'dark' : 'light'
}

/** Before anything is drawn, and before the server is asked. */
export function startLook() {
  look = read(kept) ?? ''
  show()
  machine.addEventListener('change', show)
  addEventListener('storage', ({ key, newValue }) => {
    if (key !== kept || !newValue) return
    look = newValue
    show()
  })
}

/** What the server says. The other windows of this browser hear of it. */
export function wear({ theme, colorMode }: { theme: string; colorMode: ColorMode }) {
  const next = `${theme} ${colorMode}`
  if (next === look) return
  look = next
  write(kept, next)
  show()
}
