import { Tabs as TabsPrimitive } from '@base-ui/react/tabs'
import type { ReactNode } from 'react'

type Tab = { id: string; title: string; content: ReactNode; isHidden?: boolean }

/** The parts of a page. One that is not shown stays there, with what somebody typed in it. */
export function Tabs({ label, tabs, value, onChange }: { label: string; tabs: Tab[]; value: string | undefined; onChange: (id: string) => void }) {
  return (
    <TabsPrimitive.Root value={value ?? null} onValueChange={(id) => onChange(String(id))} className="flex flex-col gap-4">
      <TabsPrimitive.List aria-label={label} className="flex gap-1 overflow-x-auto border-b border-border empty:hidden">
        {tabs.filter(({ isHidden }) => !isHidden).map(({ id, title }) => <TabsPrimitive.Tab key={id} value={id} className="min-h-control shrink-0 border-b-3 border-transparent px-4 font-display font-semibold text-muted-foreground -outline-offset-2 hover:text-foreground data-active:border-link data-active:text-link">{title}</TabsPrimitive.Tab>)}
      </TabsPrimitive.List>
      {tabs.map(({ id, content }) => <TabsPrimitive.Panel key={id} value={id} keepMounted className="flex flex-col gap-4">{content}</TabsPrimitive.Panel>)}
    </TabsPrimitive.Root>
  )
}
