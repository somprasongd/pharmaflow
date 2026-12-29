import { useQuery } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { getFirstShop, getGetFirstShopQueryKey } from '@/api/org'
import { inTime, loaded } from '@/ui/answers'
import { Notice } from '@/ui/notice'

const every = 5_000

/** What stands here instead of the form to sign in as long as the server says that it has no shop (test/scenarios/SYS-03.md, from S110 on). When nobody knows, it is the form. */
export function UnlessNoShop({ children }: { children: ReactNode }) {
  const { data, error } = useQuery({
    queryKey: getGetFirstShopQueryKey(),
    queryFn: ({ signal }) => loaded(getFirstShop({ signal: AbortSignal.any([signal, inTime()]) })),
    retry: false, networkMode: 'always',
    // Whoever makes the shop comes back to this page, and a server that has one is asked no more.
    refetchInterval: ({ state }) => state.data?.isNeeded === true && every,
  })
  if (error || data?.isNeeded !== true) return children
  return (
    <section className="flex flex-col gap-4">
      <div>
        <h1 className="text-2xl font-semibold">ยังไม่มีร้านในเซิร์ฟเวอร์นี้</h1>
        <p className="text-sm text-muted-foreground">ต้องสร้างร้านก่อนจึงเข้าใช้ได้ ทำครั้งเดียว และทำจากหน้าเว็บไม่ได้</p>
      </div>
      <Notice kind="warn" title="เคยมีร้านแล้ว อย่าสร้างใหม่">ให้ผู้ดูแลเครื่องเซิร์ฟเวอร์ดูว่าเซิร์ฟเวอร์ต่อกับฐานข้อมูลเดิมหรือไม่ ถ้าฐานข้อมูลเสียหรือหาย ให้กู้จากไฟล์สำรองก่อน โปรแกรมยังไม่มีปุ่มกู้คืน</Notice>
      <ol className="flex list-decimal flex-col gap-2 pl-6">
        <li>ที่เครื่องเซิร์ฟเวอร์ เปิดหน้าต่างพิมพ์คำสั่ง ด้วยค่าตั้งเดียวกับที่ใช้เปิดเซิร์ฟเวอร์</li>
        <li>พิมพ์คำสั่งนี้แล้วกด Enter<code className="mt-1 block rounded-md border border-border bg-muted px-3 py-2">pharmaflow create-shop</code></li>
        <li>ตอบคำถามทีละข้อ แล้วจำชื่อเข้าใช้กับรหัสผ่านที่ตั้งไว้</li>
        <li>กลับมาที่หน้านี้ แล้วเข้าใช้ด้วยชื่อกับรหัสผ่านนั้น</li>
      </ol>
      <p role="status" className="text-sm text-muted-foreground">สร้างร้านเสร็จแล้ว ช่องเข้าใช้จะขึ้นเองภายในไม่กี่วินาที</p>
    </section>
  )
}
