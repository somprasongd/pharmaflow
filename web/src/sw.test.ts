import { createHash } from 'node:crypto'
import { afterEach, expect, test, vi } from 'vitest'

// The worker runs here with a made-up browser around it. What the real one does with it is tried by hand (docs/design/06, section 2).
const home = 'https://shop.test'
const hash = (text: string) => `sha256-${createHash('sha256').update(text).digest('base64')}`
const page = (version: number) => `<title>${version}</title>`
/** As the build does: a font or a picture has its hash in its name. */
const named = (name: string, text: string) => `/assets/${name}-${createHash('sha256').update(text).digest('base64url')}.${name === 'thai' ? 'woff2' : 'svg'}`
const font = named('thai', 'font')
const mark = (version: number) => named('mark', `<svg id="${version}"/>`)
const filesOf = (version: number) => ({ '/': page(version), [`/assets/app-${version}.js`]: `run(${version})`, [font]: 'font', [mark(version)]: `<svg id="${version}"/>` })
const safe = { 'Content-Security-Policy': "default-src 'none'", 'X-Content-Type-Options': 'nosniff' }

let server: Record<string, string> | 'down'
/** What the worker asked of the server. */
let asked: string[]
let kept: Map<string, Map<string, Response>>
let windows: number
/** What the browser does with other versions while the worker of this one works. */
let registration: { installing?: string; waiting?: string }
/** The server answers after this. */
let held: Promise<unknown> | undefined
/** How many files still fit on the disk. */
let room: number
afterEach(() => vi.unstubAllGlobals())

const pathOf = (request: string | Request) => (typeof request === 'string' ? request : new URL(request.url).pathname)
async function answer(request: string | Request, { integrity }: RequestInit = {}) {
  asked.push(pathOf(request))
  await held
  if (server === 'down') throw new TypeError('Failed to fetch')
  // As internal/server does: a file that is gone is no page, and every other address is one.
  const path = pathOf(request)
  const body = server[path] ?? (path.startsWith('/assets/') ? undefined : server['/'])
  if (integrity && hash(body ?? '') !== integrity) throw new TypeError('Failed integrity')
  return new Response(body, { status: body === undefined ? 404 : 200 })
}
const caches = {
  keys: async () => [...kept.keys()],
  has: async (name: string) => kept.has(name),
  delete: async (name: string) => kept.delete(name),
  open: async (name: string) => {
    const cache = kept.get(name) ?? new Map<string, Response>()
    kept.set(name, cache)
    return {
      put: async (path: string, response: Response) => {
        if (room-- <= 0) throw new DOMException('full', 'QuotaExceededError')
        cache.set(path, response)
      },
      match: async (path: string) => cache.get(path)?.clone(),
    }
  },
  match: async (path: string, { cacheName }: { cacheName?: string } = {}) => [...kept].filter(([name]) => !cacheName || name === cacheName).map(([, cache]) => cache.get(path)).find(Boolean)?.clone(),
}

/** A browser that has never opened the program, and a server with one version. */
function start(files: Record<string, string> | 'down' = filesOf(1)) {
  server = files
  asked = []
  kept = new Map()
  windows = 1
  registration = {}
  held = undefined
  room = Infinity
}
/** The worker of a version. Its list is what the build writes. */
async function worker(files: Record<string, string>, headers: Record<string, string> = safe) {
  const listeners = new Map<string, (event: object) => void>()
  const did: string[] = []
  const note = (what: string) => async () => { did.push(what) }
  const scope = {
    location: new URL('/sw.js', home),
    addEventListener: (type: string, listener: (event: object) => void) => { listeners.set(type, listener) },
    skipWaiting: note('takes over'),
    registration: { get installing() { return registration.installing }, get waiting() { return registration.waiting }, unregister: note('unregisters') },
    clients: { claim: note('claims'), matchAll: async () => Array.from({ length: windows }, (_, id) => ({ id: `${id}` })) },
  }
  vi.stubGlobal('self', scope)
  vi.stubGlobal('caches', caches)
  vi.stubGlobal('fetch', answer)
  vi.stubGlobal('PAGE_FILES', Object.fromEntries(Object.entries(files).map(([path, text]) => [path, hash(text)])))
  vi.stubGlobal('PAGE_HEADERS', headers)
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
  const ask = (address: string, init: { mode?: string; method?: string; destination?: string } = {}) => send('fetch', { request: { url: new URL(address, home).href, method: 'GET', mode: 'no-cors', ...init } })
  const get = async (...request: Parameters<typeof ask>) => {
    const response = await ask(...request)
    return response?.ok ? response.text() : response?.status
  }
  return { did, send, ask, get, open: (address: string) => get(address, { mode: 'navigate' }), install: () => send('install'), activate: () => send('activate') }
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

const { [font]: _, ...noFont } = filesOf(2)
test.each([
  ['a file is gone', noFont],
  ['a file is of another version', { ...filesOf(2), '/assets/app-2.js': 'run(3)' }],
  ['the page is of another version', { ...filesOf(2), '/': page(3) }],
  ['a page comes instead of a file', { ...filesOf(2), [font]: page(2) }],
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
  expect([await now.get(mark(1)), await now.get(mark(3)), await now.open('/')]).toEqual([filesOf(1)[mark(1)], filesOf(3)[mark(3)], page(4)])
  windows = 1
  server = filesOf(5)
  const last = await using(5)
  server = 'down'
  expect([await last.get(mark(4)), await last.get('/assets/app-5.js'), await last.open('/')]).toEqual([filesOf(4)[mark(4)], 'run(5)', page(5)])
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

const cacheOf = (version: number) => kept.get(`page ${hash(page(version))}`)!
const all = (version: number) => Object.keys(filesOf(version)).toSorted()

test.each([
  ['everything', () => kept.clear()],
  ['the page', () => cacheOf(1).delete('/')],
  ['the script', () => cacheOf(1).delete('/assets/app-1.js')],
  ['a font', () => cacheOf(1).delete(font)],
] as const)('OFF-01/S13 %s is gone: the page opens from the server, and all is kept again without a new version', async (_what, lose) => {
  start()
  const it = await using(1)
  lose()
  expect([await it.open('/sale'), await it.get('/assets/app-1.js')]).toEqual([page(1), 'run(1)'])
  expect(keptFiles()).toEqual([all(1)])
  server = 'down'
  expect([await it.open('/sale'), await it.get(font)]).toEqual([page(1), 'font'])
})

const broken = async () => { throw new DOMException('broken', 'UnknownError') }
test('OFF-01/S13 the storage cannot be read: everything comes from the server, which is not asked for all files each time', async () => {
  start()
  const it = await using(1)
  vi.stubGlobal('caches', { keys: broken, open: broken, has: broken, delete: broken })
  asked = []
  for (let i = 0; i < 3; i++) expect([await it.open('/'), await it.get('/assets/app-1.js'), await it.get(mark(0))]).toEqual([page(1), 'run(1)', 404])
  expect(asked).toHaveLength(9)
})

test('OFF-01/S13 the script is gone and the server has another version: its page opens. Without a server the kept page does', async () => {
  start()
  const it = await using(1)
  cacheOf(1).delete('/assets/app-1.js')
  server = filesOf(2)
  expect([await it.open('/'), await it.get('/assets/app-2.js')]).toEqual([page(2), 'run(2)'])
  server = 'down'
  expect(await it.open('/')).toBe(page(1))
})

test.each(all(1))('OFF-01/S14 %s was changed on this machine: it is not used, and is kept anew', async (path) => {
  start()
  const it = await using(1)
  cacheOf(1).set(path, new Response('something else'))
  expect(path === '/' ? await it.open('/') : await it.get(path)).toBe(filesOf(1)[path])
  await it.open('/')
  expect(await cacheOf(1).get(path)?.clone().text()).toBe(filesOf(1)[path])
})

test('OFF-01/S14 a changed file of the version before, or one that no build made, is not used', async () => {
  start()
  await using(1)
  server = filesOf(2)
  const it = await using(2)
  cacheOf(1).set(mark(1), new Response('something else'))
  cacheOf(1).set('/assets/app-9.js', new Response('something else'))
  expect([await it.get(mark(1)), await it.get('/assets/app-9.js')]).toEqual([404, 404])
})

test('OFF-01/S14 what comes from this machine has the headers of the server, not those that were kept', async () => {
  start()
  const it = await using(1)
  cacheOf(1).set('/', new Response(page(1), { headers: { 'Content-Security-Policy': "default-src *", Refresh: '0' } }))
  server = 'down'
  const types = { '/': 'text/html', '/assets/app-1.js': 'text/javascript', [font]: 'font/woff2', [mark(1)]: 'image/svg+xml' }
  for (const [path, type] of Object.entries(types)) {
    const response = await it.ask(path, { mode: path === '/' ? 'navigate' : 'cors' })
    const headers = Object.fromEntries(response!.headers)
    expect(headers['content-type']).toContain(type)
    expect({ ...headers, 'content-type': '' }).toEqual({ 'content-type': '', 'content-security-policy': "default-src 'none'", 'x-content-type-options': 'nosniff' })
  }
})

test('OFF-01/S15 the disk gets full halfway: nothing of that version stays, and what is in use does', async () => {
  start()
  room = 2
  await expect((await worker(filesOf(1))).install()).rejects.toThrow('full')
  expect(keptFiles()).toEqual([])
  room = Infinity
  await using(1)
  server = filesOf(2)
  room = 3
  await expect((await worker(filesOf(2))).install()).rejects.toThrow('full')
  expect(keptFiles()).toEqual([all(1)])
  // The same page with another worker.
  cacheOf(1).delete(font)
  server = filesOf(1)
  room = 0
  await expect((await worker(filesOf(1))).install()).rejects.toThrow('full')
  expect(keptFiles()).toEqual([all(1).filter((path) => path !== font)])
})

test('OFF-01/S16 the version before is the one that was used last, not the one that was kept last', async () => {
  start()
  const use = (version: number) => { server = filesOf(version); return using(version) }
  await use(1)
  server = filesOf(2)
  await (await worker(filesOf(2))).install()
  await use(3)
  expect(keptFiles()).toEqual([all(1), all(3)])
  // The server goes back, and then on.
  await use(1)
  await use(4)
  expect(keptFiles()).toEqual([all(1), all(4)])
})

test('OFF-01/S17 only the headers are new: the next worker sends them, and loads no file again', async () => {
  start()
  await using(1)
  asked = []
  const next = await worker(filesOf(1), { 'Content-Security-Policy': "default-src 'self'" })
  await next.install()
  await next.activate()
  expect(asked).toEqual([])
  expect((await next.ask('/', { mode: 'navigate' }))!.headers.get('Content-Security-Policy')).toBe("default-src 'self'")
})

test('OFF-01/S13 files that cannot be kept are not asked for more than once a minute, also when pages are opened all the time', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout'] })
  start()
  const it = await using(1)
  cacheOf(1).delete(font)
  room = 0
  asked = []
  for (let i = 0; i < 5; i++) await it.open('/')
  expect(asked).toEqual([font])
  await vi.advanceTimersByTimeAsync(60_000)
  await it.open('/')
  expect(asked).toEqual([font, font])
  vi.useRealTimers()
})

test('OFF-01/S14 another version gives fonts and pictures only, also when a name fits what is in it', async () => {
  start()
  const it = await using(1)
  const bad = ['js', 'css', 'mjs', 'html'].map((kind) => named('mark', 'evil=1').replace('svg', kind))
  kept.set('page of nobody', new Map(bad.map((path) => [path, new Response('evil=1')])))
  for (const path of bad) expect(await it.get(path)).toBe(404)
})

/** Version one is in use, two waits, and the browser has just found three. */
async function threeVersions() {
  start()
  await using(1)
  server = filesOf(2)
  const two = await worker(filesOf(2))
  await two.install()
  server = filesOf(3)
  return { two, three: await worker(filesOf(3)) }
}

test('OFF-01/S24 two takes over while three is loaded: three is whole, and opens without a server', async () => {
  const { two, three } = await threeVersions()
  let go!: () => void
  held = new Promise<void>((ready) => { go = ready })
  registration = { installing: 'three' }
  const isKept = three.install()
  await vi.waitFor(() => expect(asked.at(-1)).toBe(mark(3)))
  await two.activate()
  go()
  await isKept
  registration = { waiting: 'three' }
  windows = 0
  await two.open('/')
  expect(keptFiles()).toEqual([all(1), all(2), all(3)])
  server = 'down'
  registration = {}
  await three.activate()
  expect(await three.open('/')).toBe(page(3))
  expect(keptFiles()).toEqual([all(2), all(3)])
})

test('OFF-01/S24 two takes over and the load of three fails: nothing of three stays', async () => {
  const { two, three } = await threeVersions()
  registration = { installing: 'three' }
  server = { ...filesOf(3), '/': page(4) }
  await Promise.all([two.activate(), expect(three.install()).rejects.toThrow(TypeError)])
  registration = {}
  server = 'down'
  expect(await two.open('/')).toBe(page(2))
  expect(keptFiles()).toEqual([all(1), all(2)])
})

test('OFF-01/S24 three was here before, and is taken again while old versions go', async () => {
  start()
  for (const version of [3, 1]) { server = filesOf(version); await using(version) }
  server = filesOf(2)
  const two = await worker(filesOf(2))
  await two.install()
  server = filesOf(3)
  const three = await worker(filesOf(3))
  // The browser finds it just after the worker of two has seen that there is none.
  let isKept: Promise<unknown> | undefined
  registration = { get installing() { isKept ??= three.install(); return undefined } }
  await two.activate()
  await isKept
  expect((await Promise.all(all(3).map((path) => cacheOf(3)?.has(path)))).every(Boolean)).toBe(true)
})

test('OFF-01/S24 what stayed for other tabs goes when the program is opened with no other tab', async () => {
  start()
  windows = 3
  for (const version of [1, 2, 3]) { server = filesOf(version); await using(version) }
  const it = await worker(filesOf(3))
  windows = 1
  await it.open('/')
  expect(kept.size).toBe(3)
  windows = 0
  await (await worker(filesOf(3))).open('/')
  expect(keptFiles()).toEqual([all(2), all(3)])
})

test('OFF-01/S24 the disk is so full that not even the use of a version can be noted: old versions go all the same', async () => {
  const { two } = await threeVersions()
  kept.set('page 0', new Map())
  room = 0
  await two.activate()
  expect(keptFiles()).toEqual([all(1), all(2)])
})

test.each([['has it no more', () => { server = filesOf(2) }], ['does not answer', () => { server = 'down' }]])('OFF-01/S23 a page of the version before asks for its script when the server %s: it is loaded again, once', async (_what, change) => {
  start()
  await using(1)
  server = filesOf(2)
  const it = await using(2)
  change()
  const { run, reload } = tabWith()
  const script = await it.get('/assets/app-1.js', { destination: 'script' })
  run(script, 'complete')
  expect(reload).not.toHaveBeenCalled()
  for (let i = 0; i < 3; i++) run(script)
  expect(reload).toHaveBeenCalledTimes(1)
})

/** A tab that runs what it gets for its script. */
function tabWith(isRefused = false) {
  const reload = vi.fn()
  const session = new Map<string, string>()
  const refuse = () => { if (isRefused) throw new DOMException('no', 'SecurityError') }
  const storage = { getItem: (key: string) => { refuse(); return session.get(key) ?? null }, setItem: (key: string, value: string) => { refuse(); session.set(key, value) } }
  const body = { textContent: '' }
  return { reload, session, body, run: (script: unknown, readyState = 'interactive') => new Function('document', 'location', 'sessionStorage', String(script))({ readyState, body }, { reload }, storage) }
}

test('OFF-01/S25 the server gives pages of two versions in turn, and the script of neither: the tab is loaded again once, and again only after the program ran', async () => {
  start(filesOf(3))
  const it = await using(3)
  const { run, reload, session, body } = tabWith()
  const load = async (version: number) => run(await it.get(`/assets/app-${version}.js`, { destination: 'script' }))
  for (const version of [1, 2, 1, 2, 4]) await load(version)
  expect(reload).toHaveBeenCalledTimes(1)
  session.delete('pharmaflow-again')
  await load(2)
  expect(reload).toHaveBeenCalledTimes(2)
  // The program ran, and the script that it was loaded again for is gone once more.
  session.delete('pharmaflow-again')
  await load(2)
  expect(reload).toHaveBeenCalledTimes(2)
  expect(body.textContent).toContain('โหลดหน้านี้ใหม่')
})

test('OFF-01/S25 the browser keeps nothing for a tab: it is not loaded again, and says so instead of staying empty', async () => {
  start(filesOf(3))
  const it = await using(3)
  const { run, reload, body } = tabWith(true)
  run(await it.get('/assets/app-1.js', { destination: 'script' }))
  expect([reload.mock.calls.length, body.textContent]).toEqual([0, expect.stringContaining('โหลดหน้านี้ใหม่')])
})
