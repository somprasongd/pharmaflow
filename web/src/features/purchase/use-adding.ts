import { useEffect, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import type { ProductToSell } from '@/api/api.gen.schemas'
import { productName } from '@/ui/unknown'
import type { BoxSaid, OpenDraft } from './open-draft'
import { lineOf } from './receipt-draft'

/** Undefined: not known. */
type Added = { id: number; name: string; isSoldHere?: boolean; isChecked?: boolean }
/** What was not found: a word, a number that was scanned, or a product that this shop does not sell yet. */
type Asked = { q?: string; code?: string; product?: ProductToSell }
type Maybe = { name: string; q: string }
/** The pages that add a product belong to another part, so the program hands them in. */
type Page = Asked & {
  /** As soon as they are there. */
  onAdded: (ids: number[]) => void
  /**
   * isUnsure: nobody knows whether this shop sells the product by now, or whether the number that was scanned has one.
   * maybe: those that were sent and may be there, because no answer came. q: a search for this finds it.
   * isLeftOut: somebody chose one that was not added.
   */
  onClose: (added: Added[], isUnsure: boolean, maybe: Maybe[], isLeftOut: boolean) => void
  focusAfter: () => HTMLElement | true | null
}
export type Adder = (page: Page) => ReactNode
/** The new line of each product that was added. */
export type Made = ReadonlyMap<number, string>
/** The code of what is said of a product that had a line before. */
export const hadLine = (id: number) => `มีบรรทัดแล้ว ${id}`

/** The code of one that was chosen and not scanned. Two can have the same name. */
export const picked = (id: number) => `สินค้า ${id}`
/**
 * A new line of it is for one box at most. own: what was said of that box, which the caller takes away. Without that it may be for
 * the only other box of it that was found, but not for one that the last check waits for, nor, of a code that was scanned, for one
 * with another code. The last check waits for all that are left.
 */
export function gotLine(work: OpenDraft, id: number, own?: string, code?: string) {
  const others = work.view.boxes.filter((box) => box.product?.id === id && box.code !== own)
  const [box] = others
  if (!own && box && others.length === 1 && !box.isLacking && (!code || box.code === picked(id))) work.boxSeen(box.code)
  else for (const other of others) work.lacks(other.code)
}

/** Of a product that this shop does not sell yet. */
export const notSold = (product: ProductToSell, text = '') => ({ kind: 'block' as const, title: `สาขานี้ยังไม่ได้เปิดขาย ${productName(product)}`, text: `${text}ยังไม่ได้เพิ่มบรรทัด`, product })

export const whoAdds = 'ให้เจ้าของ เภสัชกร หรือคนที่มีสิทธิ์แก้ทะเบียนสินค้า'
const left: BoxSaid = { code: 'ที่กำลังเพิ่ม', name: 'ที่กำลังเพิ่ม', kind: 'unknown', title: 'ออกจากร่างนี้ขณะกำลังเพิ่มสินค้า ใบนี้อาจขาดกล่อง', text: 'เทียบกล่องจริงกับบรรทัดในใบนี้ ยิงหรือค้นตัวที่ขาด แล้วกด “ดูแล้ว”' }

/**
 * Adds products from a draft that stays open behind it. Until that is closed a box may be missing, as with one that has no
 * answer yet, so whoever opens the draft after a lock is told. However it is closed, what it was opened for has a new line then,
 * or a warning that the last check waits for. onDone: something was added or may have been. code: what was scanned before.
 * isElse: the box may be of one that got no new line.
 */
export function useAdding(work: OpenDraft, onDone: (code: string | undefined, made: Made, isElse: boolean) => void, search: () => HTMLElement | null | undefined) {
  const [page, setPage] = useState<Page>()
  const release = useRef<() => void>(undefined)
  // The page closes, also with the lock. What was sent may still come.
  useEffect(() => () => {
    if (!release.current) return
    work.say(left)
    release.current()
    release.current = undefined
  }, [work])

  /** box: what is said of it now. */
  function begin(asked: Asked, box?: BoxSaid) {
    if (release.current) return
    release.current = work.hold()
    const made = new Map<number, string>()
    let isDone = false
    const opener = document.activeElement
    setPage({
      ...asked,
      onAdded: (ids) => {
        const { draft } = work.view
        // Who opens one product for its box gets a line as with every scan. A copy that is sent twice gives only one.
        const lines = ids.filter((id) => asked.product || !draft.lines.some(({ productId }) => productId === id)).map((id) => lineOf(id, null))
        for (const { productId, key } of lines) made.set(productId, key)
        if (lines.length > 0) work.change({ ...draft, lines: [...draft.lines, ...lines] })
        for (const { productId } of lines) gotLine(work, productId, box?.code)
      },
      onClose: (added, isUnsure, maybe, isLeftOut) => {
        isDone = added.length > 0
        // At once, so that the new line is there when the page goes and the focus with it.
        flushSync(() => {
          if (isDone || maybe.length > 0 || (isUnsure && asked.code)) onDone(isDone || isUnsure ? asked.code : undefined, made, isUnsure || isLeftOut || maybe.length > 0 || added.some(({ id }) => !made.has(id)))
          if (box && !asked.code && isDone) work.boxSeen(box.code)
          else if (box && !asked.code && isUnsure) work.say({ ...box, kind: 'unknown', title: `ไม่ทราบว่าสาขานี้เปิดขาย ${box.name} แล้วหรือยัง`, text: 'ยังไม่ได้เพิ่มบรรทัด เปิดดูอีกครั้ง', isLacking: true })
          else if (box && !isDone && !isUnsure) work.lacks(box.code, box.kind === 'unknown' && box.product ? notSold(box.product) : undefined)
          if (maybe.length > 0) work.say(maybeOf(maybe))
          if (made.size > 0) work.say(saidOf(added.filter(({ id }) => made.has(id))))
          for (const { id, name } of added) if (!made.has(id)) work.say({ code: hadLine(id), name, kind: 'block', title: `${name} มีบรรทัดในร่างอยู่ก่อนแล้ว จึงยังไม่ได้เพิ่มบรรทัดใหม่`, text: 'ถ้าเป็นกล่องใหม่ กด “อีก Lot ของตัวนี้” ที่บรรทัดเดิม', isLacking: true })
        })
        release.current?.()
        release.current = undefined
        setPage(undefined)
      },
      focusAfter: () => document.querySelector<HTMLElement>(`[data-line="${[...made.values()][0]}"] select`) ?? (((isDone || !opener?.isConnected) && search()) || true),
    })
  }
  return { begin, page }
}

function maybeOf(maybe: Maybe[]): BoxSaid {
  const names = maybe.map(({ name }) => name).join(', ')
  const words = [...new Set(maybe.map(({ q }) => `“${q}”`))]
  return {
    code: `อาจเพิ่มแล้ว ${names}`, name: names, kind: 'unknown', title: `ไม่ทราบว่าเพิ่ม ${names} แล้วหรือยัง`, isLacking: true,
    text: `ส่งไปแล้วไม่ได้คำตอบ อาจเพิ่มไปแล้วแต่ยังไม่มีบรรทัดในร่าง ก่อนเพิ่มอีกครั้งให้${words.length > 1 ? 'ค้นทีละคำ' : 'ค้นคำว่า'} ${words.join(', ')} ถ้าเจอให้เลือก แล้วกด “ดูแล้ว”`,
  }
}

function saidOf(added: Added[]): BoxSaid {
  const names = (which: (one: Added) => boolean) => added.filter(which).map(({ name }) => name).join(', ')
  const isUnknown = ({ isSoldHere, isChecked }: Added) => isSoldHere === undefined || isChecked === undefined
  const parts: [string, string, string][] = [
    ['ยังไม่ตรวจ', names(({ isChecked }) => isChecked === false), 'รับเข้าได้ ให้เภสัชกรดูภายหลัง'],
    ['สาขานี้ยังไม่ได้เปิดขาย', names(({ isSoldHere }) => isSoldHere === false), 'รับเข้าได้ แต่ขายที่นี่ไม่ได้จนกว่าจะเปิดขายที่หน้ารายการสินค้า'],
    ['ไม่ทราบว่าสาขานี้เปิดขายหรือมีคนตรวจแล้วหรือยัง', names(isUnknown), 'ดูที่หน้ารายการสินค้า'],
  ]
  return {
    code: `เพิ่มแล้ว ${added.map(({ id }) => id).join()}`, name: names(() => true), kind: 'warn', title: `สินค้าที่เพิ่มมาอยู่ในร่างแล้ว ${added.length} ตัว เลือกหน่วยตามกล่องและใส่จำนวน`,
    text: parts.filter(([, of]) => of).map(([title, of, then]) => `${title}: ${of} ${then}`).join(' · '),
  }
}
