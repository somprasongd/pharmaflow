import { Inbox, type LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'

/** Nothing to show here. Say why, and what to do next if there is something to do. */
export function Empty({ icon: Icon = Inbox, children, action }: { icon?: LucideIcon; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 px-4 py-10 text-center text-muted-foreground">
      <Icon className="size-8" />
      <div>{children}</div>
      {action}
    </div>
  )
}
