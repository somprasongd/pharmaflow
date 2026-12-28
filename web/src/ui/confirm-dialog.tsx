import { X } from 'lucide-react'
import { useRef, useState, type ReactNode } from 'react'
import { Button, IconButton } from './button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './dialog'
import { Saving } from './saving'

type ConfirmDialogProps = {
  title: string
  /** What happens then. Read out when the dialog opens. */
  description?: ReactNode
  /** Says what will happen, such as "ยกเลิกบิล คืน 135.00". Not "ตกลง". Missing: there is only something to read. */
  confirm?: string | undefined
  cancel?: string
  /** Return a promise when the work takes time. It cannot be started twice, and the dialog stays until it ends.
   *  When it fails, catch that here and show why in the dialog, which is still open for another try. */
  onConfirm: () => void | Promise<void>
  /** Also called for Esc, the close button and a press outside. Stop rendering the dialog here. */
  onCancel: () => void
  /** Not at the first field: there is something to read before it. */
  startAtTop?: boolean
  /** Where the focus goes after it, when what opened it may be gone by then. */
  focusAfter?: () => HTMLElement | null
  /** The fields to fill in. */
  children?: ReactNode
}

/** Open for as long as it is rendered. */
export function ConfirmDialog({ title, description, confirm, cancel = 'ไม่ทำ', onConfirm, onCancel, startAtTop, focusAfter, children }: ConfirmDialogProps) {
  const [busy, setBusy] = useState(false)
  // The state only changes with the next render, which is too late for a second press.
  const running = useRef(false)

  async function run() {
    if (running.current) return
    running.current = true
    setBusy(true)
    try {
      await onConfirm()
    } finally {
      running.current = false
      setBusy(false)
    }
  }
  function close() {
    if (!running.current) onCancel()
  }

  return (
    <Dialog open onOpenChange={close}>
      <DialogContent startAtTop={startAtTop} finalFocus={focusAfter}>
        <DialogHeader>
          <DialogTitle className="min-w-0 flex-1 text-lg font-semibold">{title}</DialogTitle>
          <IconButton label="ปิด" busy={busy} onClick={close}><X className="size-5" /></IconButton>
        </DialogHeader>
        <form className="flex min-h-0 flex-col" onSubmit={(event) => { event.preventDefault(); void run() }}>
          {(description || children) && (
            <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 py-4">
              {description && <DialogDescription>{description}</DialogDescription>}
              <Saving value={busy}>{children}</Saving>
            </div>
          )}
          <DialogFooter>
            {/* Always there, so a screen reader hears the words arrive. Empty, it takes no room between the buttons. */}
            <p role="status" className="text-sm text-muted-foreground empty:absolute">{busy && 'กำลังบันทึก…'}</p>
            <Button variant="outline" busy={busy} onClick={close}>{cancel}</Button>
            {confirm && <Button type="submit" busy={busy}>{confirm}</Button>}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
