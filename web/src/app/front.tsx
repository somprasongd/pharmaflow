import { useEffect, type ReactNode } from 'react'
import logo from '../../../assets/pharmaflow-logo-dark.svg'
import mark from '../../../assets/pharmaflow-mark-dark.svg'

/** What stands before the program: nothing of a page or a person is on it. */
export function Front({ children }: { children: ReactNode }) {
  useEffect(() => { document.title = 'PharmaFlow' }, [])
  return (
    <div className="grid min-h-full grid-rows-[auto_1fr] bg-background text-foreground min-[56.25rem]:grid-cols-2 min-[56.25rem]:grid-rows-1">
      <div className="relative flex flex-col gap-3 overflow-hidden bg-bar p-4 text-bar-foreground min-[56.25rem]:justify-center min-[56.25rem]:gap-6 min-[56.25rem]:p-12">
        <img src={logo} alt="PharmaFlow" className="h-8.5 self-start min-[56.25rem]:h-12" />
        <p className="font-display text-amount font-semibold max-[56.25rem]:hidden">ร้านของคุณ ข้อมูลของคุณ</p>
        <p className="max-w-[32em] text-bar-foreground/80">โปรแกรมบริหารร้านยาที่ร้านติดตั้งและเก็บข้อมูลเอง</p>
        <img src={mark} alt="" className="absolute -right-10 -bottom-10 size-64 opacity-10 max-[56.25rem]:hidden" />
      </div>
      <main className="flex justify-center p-4 min-[56.25rem]:items-center min-[56.25rem]:p-12">
        <div className="flex w-full max-w-[30rem] flex-col gap-4">{children}</div>
      </main>
    </div>
  )
}
