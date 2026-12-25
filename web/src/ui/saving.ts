import { createContext } from 'react'

/** True while the dialog around a field saves what it says. The field then keeps its value and the focus. */
export const Saving = createContext(false)
