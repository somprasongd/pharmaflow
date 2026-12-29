import { Dialog as DialogPrimitive } from '@base-ui/react/dialog'
import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type KeyboardEvent } from 'react'
import { Button } from './button'
import { quickestPerson } from './held-enter'

export { quickestPerson }

export const Dialog = DialogPrimitive.Root
export const DialogTitle = DialogPrimitive.Title
export const DialogDescription = DialogPrimitive.Description

export function DialogOverlay() {
  return <DialogPrimitive.Backdrop data-slot="dialog-overlay" className="fixed inset-0 z-50 bg-plum-950/50" />
}

/** The keyboard of a phone covers the end of the page, and with it the buttons of a dialog. A page that somebody made larger is no keyboard. */
function useRoomForKeyboard() {
  useLayoutEffect(() => {
    const view = window.visualViewport as VisualViewport | null | undefined
    if (!view) return
    const over = new AbortController()
    const fit = () => document.documentElement.style.setProperty('--covered', view.scale > 1.01 ? '0px' : `${Math.max(0, innerHeight - view.height - view.offsetTop)}px`)
    for (const type of ['resize', 'scroll']) view.addEventListener(type, fit, { signal: over.signal })
    fit()
    return () => over.abort()
  }, [])
}

const field = ':is(input, select, textarea):not([aria-hidden], [type=hidden], :disabled), [role=checkbox]:not([aria-disabled=true]), [role=radio][tabindex="0"]'

type DialogContentProps = Omit<DialogPrimitive.Popup.Props, 'className' | 'initialFocus' | 'onKeyDownCapture' | 'onKeyUpCapture'> & { className?: string; /** Not at a field: the fields are not what it is opened for. */ startAtTop?: boolean; /** The field to start at, when it is there. */ startAt?: string | undefined; /** Nothing can be told over this one: it is what is told. */ isTold?: boolean }

/** Starts at the first field. Without a field it starts at the dialog itself, never at a button. */
export function DialogContent({ className = '', startAtTop = false, startAt, isTold = false, ...rest }: DialogContentProps) {
  const popup = useRef<HTMLDivElement>(null)
  useRoomForKeyboard()
  return (
    <DialogPrimitive.Portal>
      <DialogOverlay />
      <DialogPrimitive.Popup
        ref={popup}
        data-slot="dialog-content"
        {...rest}
        {...useScanGuard()}
        initialFocus={() => (startAtTop ? undefined : (startAt && popup.current?.querySelector<HTMLElement>(startAt)) || popup.current?.querySelector<HTMLElement>(field)) ?? popup.current}
        className={`fixed inset-0 z-50 m-auto flex h-fit max-h-[calc(94dvh-var(--covered,0px))] w-full max-w-[26rem] flex-col rounded-xl bg-popover text-popover-foreground shadow-overlay max-sm:mb-(--covered,0px) max-sm:max-w-none max-sm:rounded-b-none ${className}`}
      />
      {!isTold && <ToldOver />}
    </DialogPrimitive.Portal>
  )
}

type Told = { title: string; text: string; from: Element | null; /** What is selected in that field. */ marked: [number | null, number | null] }
/** Of each open dialog, the one on top last. */
const tellers: ((its: Told) => void)[] = []
/** Why a key of the page does nothing while a dialog is open, over that dialog. What somebody types next goes nowhere, and the focus comes back after. */
export function tellOver(title: string, text: string) {
  const from = document.activeElement
  tellers.at(-1)?.({ title, text, from, marked: from instanceof HTMLInputElement ? [from.selectionStart, from.selectionEnd] : [null, null] })
}
/** To the very place. Base UI would take the first button of a dialog that has the focus itself, and a field that selects all when it is entered would lose what somebody typed with the next key. */
function goBack({ from, marked: [start, end] }: Told) {
  if (!(from instanceof HTMLElement) || !from.isConnected) return
  from.focus({ preventScroll: true })
  if (from instanceof HTMLInputElement && start !== null) from.setSelectionRange(start, end)
}
/** At once: the next key may come before the dialog takes the focus itself. */
const takeFocus = (inside: HTMLElement | null) => inside?.closest<HTMLElement>('[role=dialog]')?.focus({ preventScroll: true })
/** In whatever opens over the page. */
export function ToldOver() {
  const [told, setTold] = useState<Told>()
  useEffect(() => {
    const tell = (its: Told) => setTold((now) => now ?? its)
    tellers.push(tell)
    return () => { tellers.splice(tellers.indexOf(tell), 1) }
  }, [])
  const close = () => setTold(undefined)
  return told && (
    <Dialog open onOpenChange={close}>
      {/* The dialog under it hears its keys too, and would take a digit or an Enter as its own. */}
      <DialogContent isTold startAtTop finalFocus={() => { queueMicrotask(() => goBack(told)); return false }} onKeyDown={(event) => { if (event.key !== 'Escape' && event.key !== 'Tab') event.stopPropagation() }}>
        <DialogHeader><DialogTitle className="text-lg font-semibold">{told.title}</DialogTitle></DialogHeader>
        <div ref={takeFocus} className="px-5 py-4"><DialogDescription>{told.text}</DialogDescription></div>
        <DialogFooter><Button onClick={close}>กลับไปหน้าต่างเดิม</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function DialogHeader({ className = '', ...rest }: ComponentProps<'div'>) {
  return <div data-slot="dialog-header" {...rest} className={`flex items-center gap-2 border-b border-border py-3 pr-3 pl-5 ${className}`} />
}

export function DialogFooter({ className = '', ...rest }: ComponentProps<'div'>) {
  return <div data-slot="dialog-footer" {...rest} className={`flex flex-wrap items-center justify-end gap-2 border-t border-border px-5 py-3 max-sm:[&>button]:flex-1 ${className}`} />
}

/**
 * Keeps a barcode scanner from confirming and from changing a choice. Only a key that a person
 * presses may do that. The Enter that opened the dialog and is still held down, and one that comes before a code: held-enter.ts.
 * Also for a form on a page, where Enter saves.
 */
export function useScanGuard() {
  const last = useRef(-Infinity)
  const spaceIsDown = useRef(false)
  useLayoutEffect(() => {
    // The code may have started before the dialog was there.
    last.current = performance.now()
  }, [])
  return {
    onKeyDownCapture(event: KeyboardEvent) {
      const { target, key } = event
      const scanned = !event.repeat && event.timeStamp - last.current < quickestPerson
      last.current = event.timeStamp
      // A code goes into a text field as it is. Elsewhere a space in it presses a button or a choice.
      const typing = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement
      // A letter in a list takes the first choice that starts with it, and the first key of a code
      // looks like that of a person. The arrow keys do the same work, so no letter is let through.
      const letter = key.length === 1 && key !== ' ' && !event.ctrlKey && !event.metaKey && !event.altKey
      if ((scanned && (key === 'Enter' || (key === ' ' && !typing))) || (letter && target instanceof HTMLSelectElement)) event.preventDefault()
      if (key === ' ') spaceIsDown.current = !event.defaultPrevented
    },
    // Checkboxes and choices act when Space comes up, whatever happened when it went down.
    onKeyUpCapture(event: KeyboardEvent) {
      if (event.key !== ' ') return
      if (!spaceIsDown.current) event.preventDefault()
      spaceIsDown.current = false
    },
  }
}
