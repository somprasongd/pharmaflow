import { useQuery } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { useState } from 'react'
import type { IngredientFound } from '@/api/api.gen.schemas'
import { findIngredients, getFindIngredientsQueryKey } from '@/api/catalog'
import { Button, IconButton } from '@/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/ui/dialog'
import { TextField } from '@/ui/form-fields'
import { Notice } from '@/ui/notice'
import { usePaused } from './queries'
import { inTime, loaded, problemOf } from './words'

type IngredientPickerProps = { has: (code: string) => boolean; onPick: (found: IngredientFound) => void; onClose: () => void }

/** Only what is in the register: a name that somebody types cannot be checked for allergy or interactions. */
export function IngredientPicker({ has, onPick, onClose }: IngredientPickerProps) {
  const [typed, setTyped] = useState('')
  const q = usePaused(typed)
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: getFindIngredientsQueryKey({ q }),
    queryFn: ({ signal }) => loaded(findIngredients({ q }, { signal: AbortSignal.any([signal, inTime()]) })),
    enabled: !!q,
    retry: false,
    networkMode: 'always',
    gcTime: 0,
  })
  const wrong = problemOf(error).fields?.[0]?.message
  const isSearching = isFetching || typed.trim() !== q
  const found = !isSearching && !error && q ? data : undefined
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="sm:max-w-[34rem]">
        <DialogHeader>
          <DialogTitle className="min-w-0 flex-1 text-lg font-semibold">เลือกตัวยาจากทะเบียน</DialogTitle>
          <IconButton label="ปิด" onClick={onClose}><X className="size-5" /></IconButton>
        </DialogHeader>
        <div className="flex min-h-0 flex-col gap-3 overflow-y-auto px-5 py-4">
          <TextField label="ชื่อตัวยา" type="search" autoComplete="off" maxLength={100} hint="บางส่วนของชื่ออังกฤษ ไทย หรือชื่อเรียกอื่น" value={typed} onChange={setTyped} error={isSearching ? undefined : wrong} />
          <p role="status" className="text-sm text-muted-foreground empty:absolute">
            {isSearching ? 'กำลังค้นหา…' : found && (found.ingredients.length === 0 ? 'ไม่พบในทะเบียนตัวยา ถ้ารู้ตัวอื่น ให้เลือกว่า “รู้ไม่ครบ” ถ้าไม่รู้เลย ให้เลือกว่า “ไม่ทราบ”' : `พบ ${found.ingredients.length} ตัว${found.hasMore ? 'แรก ยังมีอีก พิมพ์ชื่อให้ยาวขึ้น' : ''}`)}
          </p>
          {error && !wrong && !isSearching && <Notice kind="warn" title={error.message} actions={<Button variant="outline" onClick={() => void refetch()}>ลองใหม่</Button>}>ค้นตัวยาไม่ได้</Notice>}
          <ul className="flex flex-col gap-1">
            {found?.ingredients.map((each) => (
              <li key={each.code} className="flex flex-col border-b border-border pb-1 last:border-0">
                {has(each.code) ? <span className="px-4 py-2">{each.name} · มีในรายการแล้ว</span> : <Button variant="ghost" className="h-auto! min-h-control justify-start py-2 text-left whitespace-normal! wrap-anywhere text-link underline underline-offset-3" onClick={() => onPick(each)}>{each.name}</Button>}
                {(each.nameTh || each.foundAs) && <span className="px-4 text-sm wrap-anywhere text-muted-foreground">{[each.nameTh, each.foundAs && `เจอจากชื่อ ${each.foundAs}`].filter(Boolean).join(' · ')}</span>}
              </li>
            ))}
          </ul>
        </div>
      </DialogContent>
    </Dialog>
  )
}
