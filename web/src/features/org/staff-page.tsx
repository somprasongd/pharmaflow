import { Tabs } from '@base-ui/react/tabs'
import { Check, Plus } from 'lucide-react'
import { Fragment, useState, type ReactNode } from 'react'
import type { RightInfo, Staff } from '@/api/api.gen.schemas'
import { useListRights, useListStaff } from '@/api/org'
import { Button } from '@/ui/button'
import { columnsOf, DataTable } from '@/ui/data-table'
import { formatDate } from '@/ui/dates'
import { Notice } from '@/ui/notice'
import { Page } from '@/ui/page'
import { StaffDialog } from './staff-dialog'
import { licence, ofOnePerson, roleNames, seen, unreachable } from './staff-form'

// The server may be this machine or in the shop, so it also answers when the browser says that there is no internet.
const query = { retry: false, networkMode: 'always' } as const

export function StaffPage() {
  const staff = useListStaff({ query })
  const rights = useListRights({ query })
  // The person as they were when the dialog opened. A list that loads again behind it changes nothing in it.
  // A copy for every dialog, so an answer that comes late finds out that its dialog is gone.
  const [open, setOpen] = useState<Staff | 'new'>()
  const [saved, setSaved] = useState('')
  const people = rowsOf(staff)

  async function reload(asking: Staff) {
    const fresh = rowsOf(await staff.refetch())?.find((each) => each.id === asking.id)
    if (fresh) setOpen((now) => (now === asking ? { ...fresh } : now))
    return !!fresh
  }

  return (
    <Page title="พนักงาน">
      <Tabs.Root defaultValue="people" className="flex flex-col gap-4">
        <div className="flex flex-wrap-reverse items-start justify-between gap-3 border-b border-border">
          <Tabs.List className="flex gap-1">
            {[['people', 'พนักงาน'], ['rights', 'สิทธิ์ตามบทบาท']].map(([value, title]) => (
              <Tabs.Tab key={value} value={value} className="h-control border-y-3 border-transparent px-3.5 font-display font-semibold text-muted-foreground -outline-offset-2 data-active:border-b-current data-active:text-link">{title}</Tabs.Tab>
            ))}
          </Tabs.List>
          {people && <div className="pb-2"><Button onClick={() => { setSaved(''); setOpen('new') }}><Plus className="size-5" />เพิ่มพนักงาน</Button></div>}
        </div>
        <p role="status" className="text-sm text-muted-foreground empty:absolute">{saved}</p>
        <Tabs.Panel value="people">
          <Answer query={staff}>
            {(rows) => <DataTable label="พนักงาน" columns={staffColumns} rows={rows} rowKey={(each) => `${each.id}`} onSelect={(key) => { setSaved(''); const row = rows.find((each) => `${each.id}` === key); setOpen(row && { ...row }) }} />}
          </Answer>
        </Tabs.Panel>
        <Tabs.Panel value="rights" className="flex flex-col gap-3">
          <Answer query={rights}>
            {(rows) => (
              <>
                <DataTable label="สิทธิ์ตามบทบาท" columns={rightColumns} rows={rows} rowKey={(each) => each.id} />
                <p className="text-sm text-muted-foreground">สิทธิ์ของเภสัชกรที่เขียนว่า “ต้องมีเลขใบประกอบ” ให้ได้เฉพาะคนที่มีเลขในทะเบียนพนักงาน เปิดให้คนอื่นไม่ได้ · ปรับสิทธิ์รายคนได้ที่แท็บพนักงาน</p>
              </>
            )}
          </Answer>
        </Tabs.Panel>
      </Tabs.Root>
      {open === 'new' && <StaffDialog rights={rowsOf(rights)} onSaved={done} onCancel={() => setOpen(undefined)} />}
      {open && open !== 'new' && <StaffDialog key={`${open.id} ${open.version}`} staff={open} rights={rowsOf(rights)} onSaved={done} onCancel={() => setOpen(undefined)} onReload={() => reload(open)} />}
    </Page>
  )

  function done(what: string) {
    setSaved(what)
    setOpen(undefined)
  }
}

type Asked<Row> = { data?: { data: Row[] | { message?: string } }; isError: boolean }

/** Undefined when the last question was not answered with a list. An older list is not shown then. */
const rowsOf = <Row,>({ data, isError }: Asked<Row>) => (!isError && Array.isArray(data?.data) ? data.data : undefined)

function Answer<Row>({ query: asked, children }: { query: Asked<Row> & { isPending: boolean; isFetching: boolean; refetch: () => unknown }; children: (rows: Row[]) => ReactNode }) {
  const rows = rowsOf(asked)
  if (rows) return children(rows)
  if (asked.isPending) return <p role="status" className="text-muted-foreground">กำลังโหลด…</p>
  const answer = asked.isError || Array.isArray(asked.data?.data) ? undefined : asked.data?.data
  return <Notice kind="warn" title={answer?.message || unreachable} actions={<Button variant="outline" busy={asked.isFetching} onClick={() => void asked.refetch()}>ลองใหม่</Button>} />
}

const faded = (staff: Staff, content: ReactNode) => <span className={`max-md:[overflow-wrap:anywhere] ${staff.now?.active ? '' : 'text-muted-foreground'}`}>{content}</span>
const nameOfRole = Object.fromEntries(roleNames)

const people = columnsOf<Staff>()
const staffColumns = people.columns([
  people.accessor((staff) => seen(staff).name, { id: 'name', header: 'ชื่อ', cell: ({ row: { original }, getValue }) => faded(original, <span className="[overflow-wrap:anywhere]">{getValue()}{original.isYou && ' (คุณ)'}</span>) }),
  people.accessor((staff) => seen(staff).roles.map(({ role, validUntil }) => `${nameOfRole[role]}${validUntil ? ` ถึง ${formatDate(validUntil)}` : ''}`).join(', '), { id: 'roles', header: 'บทบาท', cell: ({ row, getValue }) => faded(row.original, getValue().split(/(?<=,) /).map((role, index) => <Fragment key={role}>{index > 0 && ' '}<span className="inline-block">{role}</span></Fragment>)) }),
  people.accessor((staff) => licence(seen(staff).licenseNo ?? ''), { id: 'licence', header: 'ใบประกอบ', cell: ({ row, getValue }) => faded(row.original, getValue()) }),
  people.accessor((staff) => ofOnePerson(seen(staff)), { id: 'changes', header: 'สิทธิ์เพิ่มหรือลด', cell: ({ row, getValue }) => faded(row.original, getValue()) }),
  people.accessor(({ now }) => (now ? `${now.active ? 'ใช้งาน' : 'ปิดการใช้งาน'}${now.isElsewhere ? ' · ทำอีกสาขาด้วย' : ''}` : 'เลิกทำแล้ว'), { id: 'status', header: 'สถานะ', cell: ({ row, getValue }) => faded(row.original, getValue()) }),
])

const right = columnsOf<RightInfo>()
const rightColumns = right.columns([
  right.accessor('name', { header: 'สิทธิ์', cell: ({ row: { original }, getValue }) => <>{getValue()}{original.licensed && <span className="block text-xs font-normal text-muted-foreground">ต้องมีเลขใบประกอบ</span>}</> }),
  ...roleNames.map(([role, title]) => right.accessor((each) => each.roles.includes(role), { id: role, header: title, cell: ({ getValue }) => (getValue() ? <span className="inline-flex items-center gap-1 whitespace-nowrap"><Check className="size-4" />ได้</span> : <span className="whitespace-nowrap text-muted-foreground">ไม่ได้</span>) })),
])
