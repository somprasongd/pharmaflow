import { X } from 'lucide-react'
import { useId, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react'
import { Button, IconButton } from './button'

type ConfirmDialogProps = {
  title: string
  /** Says what will happen, such as "ยกเลิกบิล คืน 135.00". Not "ตกลง". */
  confirm: string
  cancel?: string
  onConfirm: () => void
  /** Also called for Esc, the close button and a click outside. Stop rendering the dialog here. */
  onCancel: () => void
  children?: ReactNode
}

/** Open for as long as it is rendered. */
export function ConfirmDialog({ title, confirm, cancel = 'ไม่ทำ', onConfirm, onCancel, children }: ConfirmDialogProps) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  useLayoutEffect(() => (ref.current ? openDialog(ref.current) : undefined), [])
  return (
    <dialog
      ref={ref}
      closedby="any"
      aria-labelledby={titleId}
      onCancel={onCancel}
      className="m-auto w-full max-w-[26rem] rounded-xl bg-popover text-popover-foreground shadow-overlay backdrop:bg-plum-950/50 max-sm:mb-0 max-sm:max-w-none max-sm:rounded-b-none"
    >
      <form className="flex max-h-[94dvh] flex-col" onKeyDown={stopHeldEnter} onSubmit={(event) => { event.preventDefault(); onConfirm() }}>
        <div className="flex items-center gap-2 border-b border-border py-3 pr-3 pl-5">
          <h2 id={titleId} className="min-w-0 flex-1 text-lg font-semibold">{title}</h2>
          <IconButton label="ปิด" onClick={onCancel}><X className="size-5" /></IconButton>
        </div>
        {children && <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 py-4">{children}</div>}
        <div className="flex flex-wrap justify-end gap-2 border-t border-border px-5 py-3 max-sm:*:flex-1">
          <Button onClick={onCancel}>{cancel}</Button>
          <Button kind="primary" type="submit">{confirm}</Button>
        </div>
      </form>
    </dialog>
  )
}

/** Opens above the page and keeps the keyboard inside. Returns how to close it, which puts the focus back. */
export function openDialog(dialog: HTMLDialogElement) {
  dialog.showModal()
  const first = dialog.querySelector<HTMLElement>(':is(input, select, textarea):enabled') ?? dialog.querySelector<HTMLElement>('[type=submit]')
  first?.focus()
  return () => dialog.close()
}

/** The Enter that opened the dialog may still be held down. Only a new press may confirm. */
export function stopHeldEnter(event: Pick<KeyboardEvent, 'key' | 'repeat' | 'preventDefault'>) {
  if (event.key === 'Enter' && event.repeat) event.preventDefault()
}
