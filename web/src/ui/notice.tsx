import { Check, CircleQuestionMark, OctagonX, TriangleAlert } from 'lucide-react'
import type { ReactNode } from 'react'

// The word is read out before the title. On screen the icon and the title say it.
const kinds = {
  /** Cannot go on. */
  block: { word: 'กั้น', role: 'alert', Icon: OctagonX, look: 'border-block-border bg-block-surface text-block-foreground' },
  /** Good to know, and can go on. */
  warn: { word: 'เตือน', role: 'status', Icon: TriangleAlert, look: 'border-warn-border bg-warn-surface text-warn-foreground' },
  /** Could not be checked. Say which data is missing. */
  unknown: { word: 'ไม่ทราบ', role: 'status', Icon: CircleQuestionMark, look: 'border-dashed border-unknown-border bg-unknown-surface text-unknown-foreground' },
}

type NoticeProps = {
  kind: keyof typeof kinds
  title: string
  children?: ReactNode
  actions?: ReactNode
  /** Inside a part of the page that is already read out when it changes. Otherwise it is read twice. */
  quiet?: boolean
}

export function Notice({ kind, title, children, actions, quiet }: NoticeProps) {
  const { word, role, Icon, look } = kinds[kind]
  return (
    <div role={quiet ? undefined : role} className={`flex gap-2.5 rounded-md border px-3 py-2.5 text-md ${look}`}>
      <Icon className="mt-0.5 size-5 shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="font-display font-semibold"><span className="sr-only">{word}: </span>{title}</p>
        {children && <div>{children}</div>}
        {actions && <div className="mt-3 flex flex-wrap items-center gap-2 text-foreground">{actions}</div>}
      </div>
    </div>
  )
}

const badges = { block: kinds.block, warn: kinds.warn, unknown: kinds.unknown, done: { Icon: Check, look: 'border-transparent bg-done-surface text-done-foreground' } }

/** A few words about one row, in the look of a notice. The words say everything: the colour only helps. */
export function StatusBadge({ kind, children }: { kind: keyof typeof badges; children: string }) {
  const { Icon, look } = badges[kind]
  return <span className={`inline-flex min-h-7 items-center gap-1 rounded-sm border px-2 font-display text-sm font-semibold ${look}`}><Icon className="size-4 shrink-0" />{children}</span>
}
