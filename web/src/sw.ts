// Keeps the files of the program on this machine, so that the page opens while the server is down. The browser runs one
// version for all tabs and asks the server for a new /sw.js by itself. docs/design/06 section 2 says how a version
// changes, and how to take back one that is broken.

/** Address → hash of every file of this build, written by vite.config.ts. Empty: stop keeping files (S10). */
export type Files = Record<string, string>
declare const PAGE_FILES: Files
/** The security headers of the server, which writes them before this code (internal/server/page.go). */
declare const PAGE_HEADERS: Record<string, string>

type Happening = Event & { waitUntil: (work: Promise<unknown>) => void }
// TypeScript has these in a library that cannot stand next to the one for pages.
const worker = self as unknown as {
  addEventListener: ((type: 'install' | 'activate', listener: (event: Happening) => void) => void)
    & ((type: 'message', listener: (event: Happening & { data: unknown }) => void) => void)
    & ((type: 'fetch', listener: (event: Happening & { request: Request; respondWith: (answer: Promise<Response>) => void }) => void) => void)
  clients: { claim: () => Promise<void>; matchAll: (which: { type: 'window'; includeUncontrolled: boolean }) => Promise<unknown[]> }
  location: Location
  registration: ServiceWorkerRegistration
  skipWaiting: () => Promise<void>
}

const files = PAGE_FILES
const page = files['/']
const ours = 'page '
// The page names its scripts and styles by their hash, so its own hash is that of the whole version.
const name = `${ours}${page}`

worker.addEventListener('install', (event) => { event.waitUntil(page ? keep() : worker.skipWaiting()) })
worker.addEventListener('activate', (event) => { event.waitUntil(page ? takeOver() : stop()) })
worker.addEventListener('message', (event) => { if (event.data === 'take over') event.waitUntil(worker.skipWaiting()) })

/** All or nothing: the browser does not use a version whose install failed. */
async function keep() {
  const isNew = !(await caches.has(name))
  try {
    await fill()
  } catch (error) {
    // Also when the disk got full halfway. What was here before may be in use: only the worker or the headers are new.
    if (isNew) await caches.delete(name)
    throw error
  }
}

/** Keeps every file that is not here as it was built. */
async function fill() {
  // First, so that nothing is loaded when nothing can be kept.
  const cache = await caches.open(name)
  const got = await Promise.all(Object.entries(files).map(async ([path, integrity]) =>
    // The hash refuses everything else: an error, a page instead of a file, a server that was upgraded just now.
    (await bodyIn(name, path)) ? undefined : [path, await fetch(path, { integrity, cache: 'reload' })] as const))
  await Promise.all(got.map((each) => each && cache.put(...each)))
}

let repairing: Promise<void> | undefined
/** At most once a minute: a full disk, or a server of another version, must not cost all files on every page. */
function repair() {
  return repairing ??= fill().then(mark).catch(() => {}).then(() => { setTimeout(() => { repairing = undefined }, 60_000) })
}

const older = async () => (await caches.keys()).filter((each) => each.startsWith(ours) && each !== name)

/** On the kept page of a version: the highest number came into use last. A version that never did has none. */
const use = 'use'
const useOf = async (each: string) => Number((await (await caches.open(each)).match('/', { ignoreVary: true }))?.headers.get(use)) || 0
async function mark() {
  const last = Math.max(0, ...await Promise.all((await older()).map(useOf)))
  const body = await useOf(name) > last ? undefined : await bodyIn(name, '/')
  if (body) await (await caches.open(name)).put('/', new Response(body, { headers: { [use]: `${last + 1}` } }))
}

async function takeOver() {
  await mark().then(forget).catch(() => {})
  // Also the page of the first visit, so that the next version waits for it.
  await worker.clients.claim()
}

async function forget() {
  const windows = await worker.clients.matchAll({ type: 'window', includeUncontrolled: true })
  // Tabs of older versions still load fonts. One window is the one where somebody pressed. The version before stays also
  // then, for a page that is just being opened.
  if (windows.length > 1) return
  const old = await older()
  const uses = await Promise.all(old.map(useOf))
  const before = uses.lastIndexOf(Math.max(...uses))
  await Promise.all(old.filter((_, i) => i !== before).map((each) => caches.delete(each)))
}

async function stop() {
  await Promise.all((await older()).map((each) => caches.delete(each)))
  await worker.registration.unregister()
}

/** What a file must be. The build names fonts and pictures by their hash, so this knows also those of another version. */
function hashFor(path: string) {
  const named = /-([\w-]{43})\.\w+$/.exec(path)?.[1]
  return files[path] ?? (named && `sha256-${named.replaceAll('-', '+').replaceAll('_', '/')}=`)
}

/** Nothing when it is not here, cannot be read, or is not what was built. */
async function bodyIn(cache: string, path: string) {
  try {
    const body = await (await (await caches.open(cache)).match(path, { ignoreVary: true }))?.arrayBuffer()
    if (!body) return
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', body))
    if (`sha256-${btoa(String.fromCharCode(...hash))}` === hashFor(path)) return body
  } catch { /* The server has it. */ }
}

const types: Record<string, string> = { js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', svg: 'image/svg+xml', woff: 'font/woff', woff2: 'font/woff2' }

async function kept(path: string) {
  for (const each of files[path] ? [name] : await older().catch(() => [])) {
    const body = await bodyIn(each, path)
    if (body) return new Response(body, { headers: { ...PAGE_HEADERS, 'Content-Type': types[path.split('.').at(-1) ?? ''] ?? 'text/html; charset=utf-8' } })
  }
}

async function open(request: Request) {
  const here = await kept('/')
  const needed = Object.keys(files).filter((path) => /\.(js|css)$/.test(path))
  if (here && (await Promise.all(needed.map((path) => bodyIn(name, path)))).every(Boolean)) return here
  // Without its script the page stays empty, and a server of another version has that script no more. Its own page works.
  return fetch(request).catch((error) => {
    if (here) return here
    throw error
  })
}

worker.addEventListener('fetch', (event) => {
  const { request } = event
  const { origin, pathname } = new URL(request.url)
  // Without respondWith the browser does what it would do without this worker. Nothing of /api passes through here, and
  // nothing is kept but in fill().
  if (!page || request.method !== 'GET' || origin !== worker.location.origin || /^\/api(\/|$)/i.test(pathname)) return
  // Pages are routed in the browser, and none has a dot in its last part: that is a file.
  const isPage = request.mode === 'navigate'
  if (isPage ? /\.[^/]*$/.test(pathname) : !pathname.startsWith('/assets/')) return
  const answer = isPage ? open(request) : kept(pathname).then((here) => here ?? fetch(request))
  event.respondWith(answer)
  event.waitUntil(answer.then(repair, repair))
})
