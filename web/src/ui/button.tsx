import { useId, type ComponentProps } from 'react'

const base = 'inline-flex items-center justify-center gap-2 rounded-md border font-semibold whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:border-border disabled:bg-muted disabled:text-muted-foreground'
const light = 'enabled:hover:bg-secondary enabled:hover:text-secondary-foreground'
const outline = `border-input bg-card text-foreground ${light}`
const kinds = {
  /** The one most important step of the page. At most one per page. */
  action: 'h-control-lg px-5 text-xl border-transparent bg-action text-action-foreground enabled:hover:bg-action-hover',
  primary: 'h-control px-4 border-transparent bg-primary text-primary-foreground enabled:hover:bg-primary-hover',
  secondary: 'h-control px-4 border-transparent bg-secondary text-secondary-foreground enabled:hover:bg-secondary-hover',
  outline: `h-control px-4 ${outline}`,
  ghost: `h-control px-4 border-transparent text-foreground ${light}`,
  small: `h-control-sm px-3 text-sm ${outline}`,
}

type ButtonProps = Omit<ComponentProps<'button'>, 'disabled'> & {
  kind?: keyof typeof kinds
  /** Shown at the end of the button. The page itself listens for the key. */
  shortcut?: string
  /** Turns the button off. Say what is missing; it is shown next to the button. */
  disabledReason?: string
}

export function Button({ kind = 'outline', shortcut, disabledReason, className = '', children, ...rest }: ButtonProps) {
  const reason = useId()
  return (
    <>
      <button type="button" {...rest} disabled={!!disabledReason} aria-describedby={disabledReason ? reason : undefined} className={`${base} ${kinds[kind]} ${className}`}>
        {children}
        {shortcut && <kbd className="rounded-sm border border-current/40 px-1.5 font-mono text-xs font-normal">{shortcut}</kbd>}
      </button>
      {disabledReason && <span id={reason} className="text-sm text-muted-foreground">{disabledReason}</span>}
    </>
  )
}

type IconButtonProps = Omit<ComponentProps<'button'>, 'aria-label' | 'title' | 'disabled'> & {
  label: string
  /** On the bar and the menu. */
  onBar?: boolean
}

export function IconButton({ label, onBar, className = '', ...rest }: IconButtonProps) {
  const look = onBar ? 'size-control-sm hover:bg-bar-hover' : `size-control text-muted-foreground ${light}`
  return <button type="button" {...rest} aria-label={label} title={label} className={`inline-flex shrink-0 items-center justify-center rounded-md transition-colors ${look} ${className}`} />
}
