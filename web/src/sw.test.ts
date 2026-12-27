import { createHash } from 'node:crypto'
import { afterEach, expect, test, vi } from 'vitest'

// The worker runs here with a made-up browser around it. What the real one does with it is tried by hand (docs/design/06, section 2).
const home = 'https://shop.test'
const hash = (text: string) => `sha256-${createHash('sha256').update(text).digest('base64')}`
const page = (version: number) => `<title>${version}</title>`
const filesOf = (version: number) => ({ '/': page(version), [`/assets/app-${version}.js`]: `run(${version})`, '/assets/thai.woff2': 'font', '/assets/mark.svg': '<svg/>' })

let server: Record<string, string> | 'down'
/** What the worker asked of the server. */
let asked: string[]
let kept: Map<string, Map<string, Response>>
let windows: number
afterEach(() => vi.unstubAllGlobals())

const pathOf = (request: string | Request) => (typeof request === 'string' ? request : new URL(request.url).pathname)
async function answer(request: string | Request, { integrity }: RequestInit = {}) {
  asked.push(pathOf(request))
  if (server === 'down') throw new TypeError('Failed to fetch')
  // As internal/server does: a file that is gone is no page, and every other address is one.
  const path = pathOf(request)
  const body = server[path] ?? (path.startsWith('/assets/') ? undefined : server['/'])
  if (integrity && hash(body ?? '') !== integrity) throw new TypeError('Failed integrity')
  return new Response(body, { status: body === undefined ? 404 : 200 })
}
const caches = {
  keys: async () => [...kept.keys()],
  delete: async (name: string) => kept.delete(name),
  open: async (name: string) => {
    const cache = kept.get(name) ?? new Map<string, Response>()
    kept.set(name, cache)
    return { put: async (path: string, response: Response) => { cache.set(path, response) } }
  },
  match: async (path: string, { cacheName }: { cacheName?: string } = {}) => [...kept].filter(([name]) => !cacheName || name === cacheName).map(([, cache]) => cache.get(path)).find(Boolean)?.clone(),
}

/** A browser that has never opened the program, and a server with one version. */
function start(files: Record<string, string> | 'down' = filesOf(1)) {
  server = files
  asked = []
  kept = new Map()
  windows = 1
}
/** The worker of a version. Its list is what the build writes. */
async function worker(files: Record<string, string>) {
  const listeners = new Map<string, (event: object) => void>()
  const did: string[] = []
  const note = (what: string) => async () => { did.push(what) }
  const scope = {
    location: new URL('/sw.js', home),
    addEventListener: (type: string, listener: (event: object) => void) => { listeners.set(type, listener) },
    skipWaiting: note('takes over'),
    registration: { unregister: note('unregisters') },
    clients: { claim: note('claims'), matchAll: async () => Array.from({ length: windows }) },
  }
  vi.stubGlobal('self', scope)
  vi.stubGlobal('caches', caches)
  vi.stubGlobal('fetch', answer)
  vi.stubGlobal('PAGE_FILES', Object.fromEntries(Object.entries(files).map(([path, text]) => [path, hash(text)])))
  vi.resetModules()
  await import('./sw')
  /** Returns what the worker answers, or undefined when it leaves the request to the browser. */
  async function send(type: string, event: object = {}) {
    vi.stubGlobal('self', scope)
    const waits: unknown[] = []
    let response: Promise<Response> | undefined
    listeners.get(type)?.({ ...event, waitUntil: (wait: unknown) => waits.push(wait), respondWith: (given: Promise<Response>) => { response = given } })
    await Promise.all(waits)
    return response
  }
  const get = async (address: string, init: { mode?: string; method?: string } = {}) => {
    const request = { url: new URL(address, home).href, method: 'GET', mode: 'no-cors', ...init }
    const response = await send('fetch', { request })
    return response?.ok ? response.text() : response?.status
  }
  return { did, send, get, open: (address: string) => get(address, { mode: 'navigate' }), install: () => send('install'), activate: () => send('activate') }
}
async function using(version: number) {
  const it = await worker(filesOf(version))
  await it.install()
  await it.activate()
  return it
}
const keptFiles = () => [...kept.values()].map((cache) => [...cache.keys()].toSorted())

test('OFF-01/S2 every file is kept before a version is used', async () => {
  start()
  await (await worker(filesOf(1))).install()
  expect(keptFiles()).toEqual([Object.keys(filesOf(1)).toSorted()])
})

const { '/assets/thai.woff2': _, ...noFont } = filesOf(2)
test.each([
  ['a file is gone', noFont],
  ['a file is of another version', { ...filesOf(2), '/assets/app-2.js': 'run(3)' }],
  ['the page is of another version', { ...filesOf(2), '/': page(3) }],
  ['a page comes instead of a file', { ...filesOf(2), '/assets/thai.woff2': page(2) }],
  ['the server stops', 'down'],
] as const)('OFF-01/S2 %s: nothing of the new version is kept, and the old one still opens', async (_what, files) => {
  start()
  const old = await using(1)
  server = files
  const next = await worker(filesOf(2))
  await expect(next.install()).rejects.toThrow(TypeError)
  expect(keptFiles()).toEqual([Object.keys(filesOf(1)).toSorted()])
  server = 'down'
  expect(await old.open('/')).toBe(page(1))
})

test.each(['/', '/sale', '/stock/receipts?receipt=12', '/catalog/products?q=a.b', '/nothing/here/'])('OFF-01/S3 %s opens while the server is down', async (address) => {
  start()
  const it = await using(1)
  server = 'down'
  expect(await it.open(address)).toBe(page(1))
})

test('OFF-01/S3 the files of the page come from this machine', async () => {
  start()
  const it = await using(1)
  server = 'down'
  for (const [path, text] of Object.entries(filesOf(1))) if (path !== '/') expect(await it.get(path)).toBe(text)
})

test('OFF-01/S4 a file that nobody knows is never answered with the page', async () => {
  start()
  const it = await using(1)
  expect(await it.get('/assets/app-0.js')).toBe(404)
  // Left to the browser.
  expect(await it.get('/other.js')).toBeUndefined()
  expect(await it.get('/')).toBeUndefined()
  expect(await it.open('/assets/app-0.js')).toBeUndefined()
  expect(await it.open('/sw.js')).toBeUndefined()
  server = 'down'
  await expect(it.get('/assets/app-0.js')).rejects.toThrow(TypeError)
})

test('OFF-01/S4 what the browser threw away comes from the server', async () => {
  start()
  const it = await using(1)
  kept.clear()
  expect([await it.open('/sale'), await it.get('/assets/app-1.js')]).toEqual([page(1), 'run(1)'])
  expect(keptFiles()).toEqual([])
})

test('OFF-01/S5 the worker answers, sends and keeps nothing of the API', async () => {
  start()
  const it = await using(1)
  asked = []
  for (const address of ['/api/me', '/api', '/api/files/3', '/API/me', '/api/products?q=x']) for (const mode of ['cors', 'navigate', 'same-origin']) expect(await it.get(address, { mode })).toBeUndefined()
  for (const method of ['POST', 'PUT', 'DELETE', 'HEAD']) for (const address of ['/api/device/lock', '/assets/app-1.js', '/sale']) expect(await it.get(address, { method, mode: 'navigate' })).toBeUndefined()
  expect(await it.get('https://other.test/assets/app-1.js')).toBeUndefined()
  expect(asked).toEqual([])
  expect(keptFiles()).toEqual([Object.keys(filesOf(1)).toSorted()])
})

test('OFF-01/S7 a new version waits until somebody says so', async () => {
  start()
  await using(1)
  server = filesOf(2)
  const next = await worker(filesOf(2))
  await next.install()
  await next.send('message', { data: 'something else' })
  expect(next.did).toEqual([])
  await next.send('message', { data: 'take over' })
  expect(next.did).toEqual(['takes over'])
  await next.activate()
  expect(next.did).toEqual(['takes over', 'claims'])
  expect(await next.open('/')).toBe(page(2))
})

test('OFF-01/S8 a tab of the version before still gets its files, and versions do not pile up', async () => {
  start()
  kept.set('of another part', new Map())
  await using(1)
  windows = 3
  for (const version of [2, 3]) {
    server = filesOf(version)
    await using(version)
  }
  server = filesOf(4)
  const now = await using(4)
  expect([await now.get('/assets/app-1.js'), await now.get('/assets/app-3.js'), await now.open('/')]).toEqual(['run(1)', 'run(3)', page(4)])
  windows = 1
  server = filesOf(5)
  const last = await using(5)
  server = 'down'
  expect([await last.get('/assets/app-4.js'), await last.get('/assets/app-5.js'), await last.open('/')]).toEqual(['run(4)', 'run(5)', page(5)])
  expect(kept.size).toBe(3)
  expect(kept.has('of another part')).toBe(true)
})

test('OFF-01/S10 a release without files takes the worker and everything it kept off the machine', async () => {
  start()
  kept.set('of another part', new Map())
  await using(1)
  server = 'down'
  const gone = await worker({})
  await gone.install()
  expect(gone.did).toEqual(['takes over'])
  await gone.activate()
  expect(gone.did).toEqual(['takes over', 'unregisters'])
  expect([...kept.keys()]).toEqual(['of another part'])
  expect([await gone.open('/sale'), await gone.get('/assets/app-1.js')]).toEqual([undefined, undefined])
})
