import { useEffect, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import type { ProductToSell } from '@/api/api.gen.schemas'
import type { BoxSaid, OpenDraft } from './open-draft'
import { lineOf } from './receipt-draft'

/** Undefined: not known. */
type Added = { id: number; name: string; isSoldHere?: boolean; isChecked?: boolean }
/** What was not found: a word, a number that was scanned, or a product that this shop does not sell yet. */
type Asked = { q?: string; code?: string; product?: ProductToSell }
/** The pages that add a product belong to another part, so the program hands them in. */
type Page = Asked & {
  /** As soon as they are there. */
  onAdded: (ids: number[]) => void
  onClose: (added: Added[]) => void
  focusAfter: () => HTMLElement | true | null
}
export type Adder = (page: Page) => ReactNode

export const whoAdds = 'ให้เจ้าของ เภสัชกร หรือคนที่มีสิทธิ์แก้ทะเบียนสินค้า'
const left: BoxSaid = { code: 'ที่กำลังเพิ่ม', kind: 'unknown', title: 'ออกจากร่างนี้ขณะกำลังเพิ่มสินค้า ใบนี้อาจขาดกล่อง', text: 'เทียบกล่องจริงกับบรรทัดในใบนี้ ยิงหรือค้นตัวที่ขาด แล้วกด “ดูแล้ว”' }

/**
 * Adds products from a draft that stays open behind it. Until that is closed a box may be missing, as with one that has no
 * answer yet, so whoever opens the draft after a lock is told. onDone: what was asked, and the products that are there now.
 */
export function useAdding(work: OpenDraft, onDone: (asked: Asked, ids: number[]) => void, search: () => HTMLElement | null | undefined) {
  const [page, setPage] = useState<Page>()
  const release = useRef<() => void>(undefined)
  const first = useRef<string>(undefined)
  // The page closes, also with the lock. What was sent may still come.
  useEffect(() => () => {
    if (!release.current) return
    work.say(left)
    release.current()
    release.current = undefined
  }, [work])

  function onAdded(ids: number[]) {
    const { draft } = work.view
    const lines = ids.filter((id) => !draft.lines.some(({ productId }) => productId === id)).map((id) => lineOf(id, null))
    first.current ??= lines[0]?.key
    if (lines.length > 0) work.change({ ...draft, lines: [...draft.lines, ...lines] })
  }
  function begin(asked: Asked) {
    if (release.current) return
    first.current = undefined
    release.current = work.hold()
    let isDone = false
    setPage({
      ...asked, onAdded,
      onClose: (added) => {
        isDone = added.length > 0
        // At once, so that the new line is there when the page goes and the focus with it.
        if (isDone) flushSync(() => { onDone(asked, added.map(({ id }) => id)); work.say(saidOf(added)) })
        release.current?.()
        release.current = undefined
        setPage(undefined)
      },
      focusAfter: () => document.querySelector<HTMLElement>(`[data-line="${first.current}"] select`) ?? ((isDone && search()) || true),
    })
  }
  return { begin, page }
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
    code: added.map(({ name }) => name).join(', '), kind: 'warn', title: `สินค้าที่เพิ่มมาอยู่ในร่างแล้ว ${added.length} ตัว เลือกหน่วยตามกล่องและใส่จำนวน`,
    text: parts.filter(([, of]) => of).map(([title, of, then]) => `${title}: ${of} ${then}`).join(' · '),
  }
}
