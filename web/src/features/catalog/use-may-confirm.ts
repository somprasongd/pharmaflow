import { useState } from 'react'

/** Whether this person may confirm. The server can say no before the rights here know it. refuse: it just did, and that holds until the right comes back. */
export function useMayConfirm(mayClassify: boolean): [mayConfirm: boolean, refuse: () => void] {
  const [had, setHad] = useState(mayClassify)
  const [isRefused, setIsRefused] = useState(false)
  if (mayClassify !== had) {
    setHad(mayClassify)
    if (mayClassify) setIsRefused(false)
  }
  return [mayClassify && !isRefused, () => setIsRefused(true)]
}
