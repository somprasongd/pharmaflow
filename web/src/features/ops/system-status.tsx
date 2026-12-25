import type { Health } from '@/api/api.gen.schemas'
import { type getHealthResponse, useGetHealth } from '@/api/ops'
import { Notice } from '@/ui/notice'
import { Page } from '@/ui/page'

export type Status = { kind: 'loading' } | { kind: 'ready'; health: Health } | { kind: 'failed'; message: string }

export function SystemStatus() {
  const { data, isError } = useGetHealth({ query: { refetchInterval: 10_000, retry: false } })
  return <SystemStatusView status={toStatus(data, isError)} />
}

export function toStatus(res: getHealthResponse | undefined, unreachable: boolean): Status {
  const noAnswer: Status = { kind: 'failed', message: 'ติดต่อเซิร์ฟเวอร์ไม่ได้' }
  if (unreachable) return noAnswer
  if (!res) return { kind: 'loading' }
  if (res.status === 200) return { kind: 'ready', health: res.data }
  // A proxy in front of a server that is down answers without a message.
  return res.data.message ? { kind: 'failed', message: res.data.message } : noAnswer
}

export function SystemStatusView({ status }: { status: Status }) {
  return (
    <Page title="สถานะระบบ">
      <section aria-live="polite">
        {status.kind === 'loading' && <p className="text-muted-foreground">กำลังตรวจ…</p>}
        {status.kind === 'failed' && <Notice kind="warn" quiet title={status.message}>ระบบจะลองใหม่เอง</Notice>}
        {status.kind === 'ready' && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 rounded-lg border border-border bg-card p-4">
            <dt className="text-muted-foreground">เซิร์ฟเวอร์</dt>
            <dd>พร้อมใช้งาน</dd>
            <dt className="text-muted-foreground">รุ่นโปรแกรม</dt>
            <dd>{status.health.version}</dd>
            <dt className="text-muted-foreground">รุ่น PostgreSQL</dt>
            <dd>{status.health.databaseVersion}</dd>
          </dl>
        )}
      </section>
    </Page>
  )
}
