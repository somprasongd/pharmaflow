import { readFileSync } from 'node:fs'
import { expect, test, vi } from 'vitest'
import { lockDevice, stayActive } from '../api/org'

// The server is tested with the same file (TestWhatThePageSends in internal/server).
test('SYS-03/S37 the page sends what the server is tested with', async () => {
  const sent: unknown[] = []
  vi.stubGlobal('fetch', (url: string, { method, headers, body, ...rest }: RequestInit) => {
    sent.push({ method, url, headers: Object.fromEntries(Object.entries(headers ?? {})), body, ...rest })
    return Promise.resolve(new Response(null, { status: 204 }))
  })
  await stayActive({})
  await lockDevice({})
  vi.unstubAllGlobals()
  expect(sent).toEqual(JSON.parse(readFileSync(new URL('../../../internal/server/testdata/page-sends.json', import.meta.url), 'utf8')))
})
