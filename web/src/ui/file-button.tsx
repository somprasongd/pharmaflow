import { useRef, type ComponentProps } from 'react'
import { Button } from './button'

type FileButtonProps = Omit<ComponentProps<typeof Button>, 'type' | 'onClick'> & {
  /** The types that the browser offers. Somebody can still pick another one. */
  accept: string
  onPick: (file: File) => void
}

/** Lets somebody pick one file. The field of the browser is hidden: its own words are not in Thai. */
export function FileButton({ accept, onPick, ...rest }: FileButtonProps) {
  const field = useRef<HTMLInputElement>(null)
  return (
    <>
      <Button {...rest} onClick={() => field.current?.click()} />
      <input
        ref={field}
        type="file"
        hidden
        accept={accept}
        onChange={({ target }) => {
          const file = target.files?.[0]
          // Otherwise nothing happens when the same file is picked again.
          target.value = ''
          if (file) onPick(file)
        }}
      />
    </>
  )
}
