import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { useId, type ComponentProps, type KeyboardEvent } from 'react'

/** An Enter that is held down presses a button again and again. The one that confirmed a dialog would
 *  also press the button that gets the focus back, and open the dialog again. */
function ignoreHeldEnter(event: KeyboardEvent) {
  if (event.key === 'Enter' && event.repeat) event.preventDefault()
}

/** For the few places that look like something else, such as the name of a row. Everywhere else use Button. */
export function PlainButton(props: Omit<ComponentProps<'button'>, 'type' | 'onKeyDown'>) {
  return <button {...props} type="button" onKeyDown={ignoreHeldEnter} />
}

const light = 'not-data-disabled:hover:bg-secondary not-data-disabled:hover:text-secondary-foreground'
const variants = {
  default: 'border-transparent bg-primary text-primary-foreground not-data-disabled:hover:bg-primary-hover',
  /** The one most important step of the page. At most one per page. */
  action: 'border-transparent bg-action text-action-foreground not-data-disabled:hover:bg-action-hover',
  secondary: 'border-transparent bg-secondary text-secondary-foreground not-data-disabled:hover:bg-secondary-hover',
  outline: `border-input bg-card text-foreground ${light}`,
  ghost: `border-transparent ${light}`,
  /** On the bar and the menu. */
  bar: 'border-transparent not-data-disabled:hover:bg-bar-hover',
}
const sizes = {
  sm: 'h-control-sm px-3 text-sm',
  default: 'h-control px-4',
  lg: 'h-control-lg px-5 text-xl',
  icon: 'size-control',
  'icon-sm': 'size-control-sm',
}

type ButtonProps = Omit<ButtonPrimitive.Props, 'disabled' | 'focusableWhenDisabled' | 'className'> & {
  className?: string
  variant?: keyof typeof variants
  size?: keyof typeof sizes
  /** Shown at the end of the button. The page itself listens for the key. */
  shortcut?: string
  /** Turns the button off. Say what is missing; it is shown next to the button. */
  disabledReason?: string
  /** Off while the work is going on. Keeps the focus, so the keyboard does not lose its place. */
  busy?: boolean
}

export function Button({ variant = 'default', size = variant === 'action' ? 'lg' : 'default', shortcut, disabledReason, busy = false, className = '', 'aria-describedby': described, onKeyDown, children, ...rest }: ButtonProps) {
  const reason = useId()
  return (
    <>
      <ButtonPrimitive
        data-slot="button"
        {...rest}
        onKeyDown={(event) => {
          ignoreHeldEnter(event)
          onKeyDown?.(event)
        }}
        disabled={!!disabledReason || busy}
        focusableWhenDisabled={busy && !disabledReason}
        aria-describedby={[described, disabledReason && reason].filter(Boolean).join(' ') || undefined}
        className={`inline-flex shrink-0 items-center justify-center gap-2 rounded-md border font-semibold whitespace-nowrap transition-colors data-disabled:cursor-not-allowed data-disabled:border-border data-disabled:bg-muted data-disabled:text-muted-foreground ${variants[variant]} ${sizes[size]} ${className}`}
      >
        {children}
        {shortcut && <kbd className="rounded-sm border border-current/40 px-1.5 font-mono text-xs font-normal">{shortcut}</kbd>}
      </ButtonPrimitive>
      {disabledReason && <span id={reason} className="text-sm text-muted-foreground">{disabledReason}</span>}
    </>
  )
}

type IconButtonProps = Omit<ButtonProps, 'aria-label' | 'title' | 'variant' | 'size' | 'shortcut' | 'disabledReason'> & {
  label: string
  /** On the bar and the menu. */
  onBar?: boolean
}

export function IconButton({ label, onBar, className = '', ...rest }: IconButtonProps) {
  return <Button {...rest} variant={onBar ? 'bar' : 'ghost'} size={onBar ? 'icon-sm' : 'icon'} aria-label={label} title={label} className={onBar ? className : `text-muted-foreground ${className}`} />
}
