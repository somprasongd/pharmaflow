import type { ReactNode } from 'react'

export function Page({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <div className="mx-auto flex w-full max-w-[90rem] flex-col gap-4 p-4 md:p-6">
      {title && <h1 className="text-2xl font-semibold">{title}</h1>}
      {children}
    </div>
  )
}
