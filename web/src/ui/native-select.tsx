import type { ComponentProps } from 'react'
import { box } from './input'

/** The list of the browser itself: it works with every keyboard, finger and screen reader, also without any code of ours. */
export function NativeSelect({ className = '', ...rest }: ComponentProps<'select'>) {
  return <select data-slot="native-select" {...rest} className={`${box} ${className}`} />
}
