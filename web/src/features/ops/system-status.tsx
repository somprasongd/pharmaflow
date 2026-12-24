import type { Health } from '@/api/api.gen.schemas'
import { type getHealthResponse, useGetHealth } from '@/api/ops'

export type Status = { kind: 'loading' } | { kind: 'ready'; health: Health } | { kind: 'failed'; message: string }

export function SystemStatus() {
  const { data, isError } = useGetHealth({ query: { refetchInterval: 10_000, retry: false } })
  return <SystemStatusView status={toStatus(data, isError)} />
}

export function toStatus(res: getHealthResponse | undefined, unreachable: boolean): Status {
  if (unreachable) return { kind: 'failed', message: 'ติดต่อเซิร์ฟเวอร์ไม่ได้' }
  if (!res) return { kind: 'loading' }
  if (res.status === 200) return { kind: 'ready', health: res.data }
  return { kind: 'failed', message: res.data.message }
}

export function SystemStatusView({ status }: { status: Status }) {
  return (
    <section aria-live="polite">
      <h1 className="font-display text-xl font-semibold">สถานะระบบ</h1>
      {status.kind === 'loading' && <p className="mt-4 text-muted-foreground">กำลังตรวจ…</p>}
      {status.kind === 'failed' && (
        <p className="mt-4 rounded-md border border-warn-border bg-warn-surface p-4 text-warn-foreground">
          {status.message} ระบบจะลองใหม่เอง
        </p>
      )}
      {status.kind === 'ready' && (
        <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-6 gap-y-2">
          <dt className="text-muted-foreground">เซิร์ฟเวอร์</dt>
          <dd>พร้อมใช้งาน</dd>
          <dt className="text-muted-foreground">รุ่นโปรแกรม</dt>
          <dd>{status.health.version}</dd>
          <dt className="text-muted-foreground">รุ่น PostgreSQL</dt>
          <dd>{status.health.databaseVersion}</dd>
        </dl>
      )}
    </section>
  )
}
