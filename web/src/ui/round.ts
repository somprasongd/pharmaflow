import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement, useEffect, useLayoutEffect, useState, type ReactNode } from 'react'

const over = new WeakSet<QueryClient>()

/** The person who was there is gone: another one may use the device by now, so nothing is sent for the first one any more. */
export const isRoundOver = (client: QueryClient) => over.has(client)

/** What one person has on the screen until it is locked. Whoever is next begins with nothing of it. */
export function Round({ children }: { children: ReactNode }) {
  const [client] = useState(() => new QueryClient())
  // A layout effect ends before the others: what closes with the page asks whether it may still send something.
  useLayoutEffect(() => {
    over.delete(client)
    return () => { over.add(client) }
  }, [client])
  useEffect(() => () => client.clear(), [client])
  return createElement(QueryClientProvider, { client }, children)
}
