// The keys of the page to sell on. Each device has its own: their keyboards are not the same (test/scenarios/POS-10.md).

export const saleActions = {
  search: 'ไปช่องค้นหา', quantity: 'แก้จำนวน', unit: 'เปลี่ยนหน่วย', lot: 'เลือก Lot หรือใส่วันบนกล่อง', price: 'แก้ราคาหรือส่วนลดของบรรทัด', remove: 'เอาบรรทัดออก',
  customer: 'ลูกค้า', history: 'ซักประวัติ', billDiscount: 'ส่วนลดท้ายบิล', checks: 'ดูผลตรวจของบิล', pay: 'ไปรับเงิน', park: 'พักบิล หรือดูบิลที่พักเมื่อบิลว่าง', labels: 'ฉลากยาของบิล', duty: 'ลงเวรหรือออกเวรเภสัชกร', help: 'ดูคีย์ทั้งหมด',
}
export type SaleAction = keyof typeof saleActions
export type SaleKeys = Readonly<Record<SaleAction, string>>
export const actions = Object.keys(saleActions) as SaleAction[]
export const firstKeys: SaleKeys = { search: 'F2', quantity: 'Alt+Q', unit: 'Alt+U', lot: 'Alt+L', price: 'Alt+P', remove: 'Alt+X', customer: 'F8', history: 'Alt+A', billDiscount: 'Alt+B', checks: 'Alt+C', pay: 'F4', park: 'Alt+H', labels: 'Alt+T', duty: 'Alt+W', help: 'Alt+K' }

type Pressed = Pick<KeyboardEvent, 'key' | 'code' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>
/** By the key itself and not by the letter that comes of it, which is another one on a Thai keyboard. */
export function nameOfKey({ key, code, altKey, ctrlKey, metaKey, shiftKey }: Pressed) {
  const name = /^F\d+$/.test(key) ? key : code.replace(/^(Key|Digit)(?=.$)/, '')
  return [ctrlKey && 'Ctrl', metaKey && 'Meta', altKey && 'Alt', shiftKey && 'Shift', name].filter(Boolean).join('+')
}

/** Why this key may not do that. null: it may. A scanner sends letters, digits, Ctrl with a letter, and Alt with the digits at the side. Windows changes the language with Alt and Shift. */
export function whyNotKey(name: string, does: SaleAction, keys: SaleKeys) {
  if (/^(F([135679]|1[0-2])|Alt\+[DEF])$/.test(name)) return `เบราว์เซอร์ใช้ ${name} อยู่`
  if (name === 'F8' && does !== 'customer') return 'F8 จองไว้ให้ช่องลูกค้า'
  if (!/^(F2|F4|F8|Alt\+[A-Z\d])$/.test(name)) return `ใช้ได้เฉพาะ F2 F4 ${does === 'customer' ? 'F8 ' : ''}หรือ Alt กับตัวอักษรหรือเลขแถวบน คีย์อื่นชนกับการพิมพ์ เบราว์เซอร์ หรือเครื่องยิง`
  const other = actions.find((each) => each !== does && keys[each] === name)
  return other ? `${name} ใช้กับ "${saleActions[other]}" อยู่แล้ว` : null
}

const place = 'pharmaflow-sale-keys'
const version = 1
const freeOf = (letters: string, taken: object) => [...letters].map((letter) => `Alt+${letter}`).find((name) => !Object.values(taken).includes(name))!
/** All of them or none: one of these and one of those might be the same key. */
function read(text: string | null): SaleKeys {
  try {
    const { v, keys: kept } = JSON.parse(text ?? '') as { v: unknown; keys: Partial<SaleKeys> }
    // What was kept before there were these six still counts, also when it has the first key of one of them. There are more letters than other actions.
    const withPark = { park: freeOf('HJLGNMRTVW', kept), ...kept }
    const withHistory = { history: freeOf('ASYIOZJLGNMR', withPark), ...withPark }
    const withDuty = { duty: freeOf('WNMRTVGLJOIYZ', withHistory), ...withHistory }
    const withLabels = { labels: freeOf('TLGVRYIOZJNMS', withDuty), ...withDuty }
    const keys = { customer: firstKeys.customer, lot: freeOf('LOVGRYIZJNMSTH', withLabels), ...withLabels } as SaleKeys
    if (v === version && actions.every((does) => typeof keys[does] === 'string' && !whyNotKey(keys[does], does, keys))) return keys
  } catch { /* Nothing was kept, or it is damaged. */ }
  return firstKeys
}

/** What the browser did not want to keep. It counts until the page is loaded again. */
let mine: string | null = null
let last = { text: null as string | null, keys: firstKeys }
function textNow() {
  if (mine !== null) return mine
  try { return localStorage.getItem(place) } catch { return null }
}
/** The same object as long as nothing changed. */
export function saleKeys() {
  const text = textNow()
  if (text !== last.text) last = { text, keys: read(text) }
  return last.keys
}
const watchers = new Set<() => void>()
/** Also what another tab changes. */
export function watchSaleKeys(tell: () => void) {
  watchers.add(tell)
  addEventListener('storage', tell)
  return () => { watchers.delete(tell); removeEventListener('storage', tell) }
}
/** False: they count only until the page is loaded again. */
export function setSaleKeys(keys: SaleKeys) {
  const text = JSON.stringify({ v: version, keys })
  try { localStorage.setItem(place, text); mine = null } catch { mine = text }
  for (const tell of watchers) tell()
  return mine === null
}
