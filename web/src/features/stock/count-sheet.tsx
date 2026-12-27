import { useMutation } from '@tanstack/react-query'
import { Printer } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { createPortal, flushSync } from 'react-dom'
import type { ExpiringLot, ExpiringLotPage, ExpiryGroup } from '@/api/api.gen.schemas'
import { getMe } from '@/api/org'
import { listExpiringLots } from '@/api/stock'
import { inTime, loaded } from '@/ui/answers'
import { Button } from '@/ui/button'
import { formatDate, formatDateTime } from '@/ui/dates'
import { Notice } from '@/ui/notice'
import { UNKNOWN } from '@/ui/unknown'
import { daysText, hasChanged, nameOf, quantities } from './lot-words'

type Sheet = { shop: string; asOf: string; counts: ExpiringLotPage['counts']; lots: ExpiringLot[] }

/** The whole group as the server has it now, or an error: a sheet that lacks a lot looks like one that does not. */
async function sheetOf(group: ExpiryGroup, isGone: AbortSignal): Promise<Sheet> {
  const { shop } = await loaded(getMe({ signal: AbortSignal.any([isGone, inTime()]) }))
  const pages: ExpiringLotPage[] = []
  let last: ExpiringLotPage | undefined
  do {
    last = await loaded(listExpiringLots({ group, ...(last?.next && { page: last.next }) }, { signal: AbortSignal.any([isGone, inTime()]) }))
    pages.push(last)
  } while (last.next)
  if (hasChanged(group, pages)) throw new Error('ของในสต็อกเปลี่ยนระหว่างโหลด')
  return { shop, asOf: last.asOf, counts: last.counts, lots: pages.flatMap((each) => each.lots) }
}

/** Give it the group as its key: a sheet of another group must not stay. */
export function CountSheet({ group, count }: { group: ExpiryGroup; count?: number }) {
  const loading = useRef<AbortController>(undefined)
  const { data, error, isPending, mutate } = useMutation({ mutationFn: () => sheetOf(group, (loading.current = new AbortController()).signal), networkMode: 'always' })
  // Nothing more is asked for in the name of who is gone: a lock takes this away too.
  useEffect(() => () => loading.current?.abort(), [])
  const [old, setOld] = useState<Sheet>()
  const sheet = data === old ? undefined : data
  useEffect(() => {
    if (!data) return
    let isOurs = true
    // Whoever prints again from the menu of the browser would get this sheet as if it were of now.
    const onPrint = () => { if (!isOurs) flushSync(() => setOld(data)); isOurs = false }
    addEventListener('beforeprint', onPrint)
    window.print()
    return () => removeEventListener('beforeprint', onPrint)
  }, [data])
  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="outline" busy={isPending} disabledReason={count === 0 ? 'ไม่มี Lot ให้พิมพ์ในกลุ่มนี้' : undefined} onClick={() => mutate()}><Printer className="size-5" />พิมพ์ไปเดินเก็บ</Button>
        <span role="status" className="text-sm text-muted-foreground">{isPending ? 'กำลังโหลดทั้งกลุ่ม…' : sheet && `เตรียมใบเดินเก็บแล้ว ${sheet.lots.length} Lot`}</span>
      </div>
      {error && <Notice kind="warn" title={error.message}>ยังไม่ได้พิมพ์ เพราะโหลดรายการได้ไม่ครบ กดพิมพ์ใหม่อีกครั้ง</Notice>}
      {createPortal(<div className="paper">{sheet ? <Paper group={group} sheet={sheet} /> : <p>ยังไม่ใช่ใบเดินเก็บ รายการบนจออาจไม่ครบ กด “พิมพ์ไปเดินเก็บ” ในหน้า Lot และวันหมดอายุ</p>}</div>, document.body)}
    </>
  )
}

const cell = 'border border-current px-1.5 py-1 text-left align-top wrap-anywhere'

/** The heading is in the head of the table, so it is on every page of paper. */
function Paper({ group, sheet: { shop, asOf, counts, lots } }: { group: ExpiryGroup; sheet: Sheet }) {
  return (
    <table className="w-full border-collapse text-sm">
      <thead>
        <tr>
          <th colSpan={7} className="pb-2 text-left">
            <span className="block text-xl">ใบเดินเก็บ · {nameOf(group)}</span>
            <span className="block">สาขา: {shop} · ทั้งหมด {lots.length} Lot · พิมพ์เมื่อ {formatDateTime(asOf)}</span>
            {group.startsWith('within') && counts.expired > 0 && <span className="block">มีอีก {counts.expired} Lot ที่หมดอายุแล้ว ไม่อยู่ในใบนี้</span>}
            {group !== 'unknown' && counts.unknown > 0 && <span className="block">มีอีก {counts.unknown} Lot ที่ไม่ทราบวันหมดอายุ ไม่อยู่ในใบนี้</span>}
          </th>
        </tr>
        <tr>{['ที่', 'สินค้า', 'Lot', 'หมดอายุ', 'ที่เก็บ', 'จำนวนในระบบ', 'นับได้'].map((name) => <th key={name} scope="col" className={cell}>{name}</th>)}</tr>
      </thead>
      <tbody>
        {lots.map((lot, at) => (
          <tr key={lot.id} className="break-inside-avoid">
            <td className={cell}>{at + 1}</td>
            <th scope="row" className={cell}>{lot.tradeName}<span className="block font-normal">ความแรง {lot.strengthText ?? UNKNOWN}</span></th>
            <td className={cell}>{lot.lotNo ?? UNKNOWN}</td>
            <td className={`whitespace-nowrap ${cell}`}>{formatDate(lot.expiresOn)}<span className="block">{daysText(lot)}</span></td>
            <td className={cell}>{lot.storagePlace ?? <span className="whitespace-nowrap">{UNKNOWN}</span>}</td>
            <td className={`whitespace-nowrap ${cell}`}>{quantities(lot).map((each) => <span key={each} className="block">{each}</span>)}</td>
            <td className={`w-24 ${cell}`} />
          </tr>
        ))}
      </tbody>
    </table>
  )
}
