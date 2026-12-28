import { Check } from 'lucide-react'
import { Button } from '@/ui/button'
import { UNKNOWN } from '@/ui/unknown'

export type NextStep = { name: string; /** Undefined: nobody knows. */ isDone?: boolean; isOptional?: boolean; /** The button and what it does, or who else has to do it. */ act: [words: string, go: () => void] | string }

/** What is left before a product that was just added can be sold. */
export function NextSteps({ steps, isBusy }: { steps: NextStep[]; isBusy: boolean }) {
  return (
    <section aria-label="ที่เหลือก่อนขายได้" className="flex flex-col gap-2 rounded-md border border-border bg-secondary px-3 py-2.5">
      <h3 className="font-semibold">ที่เหลือก่อนขายได้</h3>
      <ul className="flex flex-col gap-2">
        {steps.map(({ name, isDone, isOptional, act }) => (
          <li key={name} className="flex min-h-control-sm flex-wrap items-center gap-x-3 gap-y-1">
            <span className="min-w-32 flex-1">{name}{isOptional && ' (ไม่บังคับ)'}{isDone === undefined && `: ${UNKNOWN}`}</span>
            {isDone ? <span className="inline-flex items-center gap-1 text-sm font-semibold text-done-foreground"><Check className="size-4" />ทำแล้ว</span>
              : typeof act === 'string' ? <span className="text-sm">{act}</span>
              : <Button variant="outline" size="sm" busy={isBusy} onClick={act[1]}>{act[0]}</Button>}
          </li>
        ))}
      </ul>
    </section>
  )
}
