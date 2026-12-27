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
    & ((type: 'fetch', listener: (event: Happening & { request: Request; resultingClientId: string; respondWith: (answer: Promise<Response>) => void }) => void) => void)
  clients: { claim: () => Promise<void>; matchAll: (which: { type: 'window'; includeUncontrolled: boolean }) => Promise<{ id: string }[]> }
  location: Location
  registration: ServiceWorkerRegistration
  skipWaiting: () => Promise<void>
}

const files = PAGE_FILES
const page = files['/']
const ours = 'page '
// The page names its scripts and styles by their hash, so its own hash is that of the whole version.
const name = `${ours}${page}`

worker.addEventListener('install', (event) => { event.waitUntil(page ? navigator.locks.request(ours, keep) : worker.skipWaiting()) })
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
/** At most once a minute while this worker runs, and only when somebody opens something: a full disk, or a server of another version, must not cost all files on every page. */
function repair(opened?: string) {
  return repairing ??= fill().then(mark).catch(() => {}).then(async () => {
    setTimeout(() => { repairing = undefined }, 60_000)
    if (opened !== undefined) await forget(0, opened)
  }).catch(() => {})
}

const older = async () => (await caches.keys()).filter((each) => each.startsWith(ours) && each !== name)

/** On the kept page of a version: the highest number came into use last. A version that never did has none. */
const use = 'use'
const useOf = async (each: string) => Number(/^\d{1,9}$/.exec((await (await caches.open(each)).match('/', { ignoreVary: true }))?.headers.get(use) ?? '')?.[0] ?? 0)
async function mark() {
  const last = Math.max(0, ...await Promise.all((await older()).map(useOf)))
  const body = await useOf(name) > last ? undefined : await bodyIn(name, '/')
  if (body) await (await caches.open(name)).put('/', new Response(body, { headers: { [use]: `${last + 1}` } }))
}

async function takeOver() {
  await mark().catch(() => {})
  // One window is the one where somebody pressed.
  await forget(1).catch(() => {})
  // Also the page of the first visit, so that the next version waits for it.
  await worker.clients.claim()
}

/** Drops what no tab needs, unless more windows are open than most. The one that is being opened now does not count. */
async function forget(most: number, opened?: string) {
  const windows = await worker.clients.matchAll({ type: 'window', includeUncontrolled: true })
  // Tabs of older versions still load fonts.
  if (windows.filter(({ id }) => id !== opened).length > most) return
  // Never while another version is loaded or waits: its files have no use yet, and look like those that nobody needs.
  await navigator.locks.request(ours, { ifAvailable: true }, async (lock) => {
    if (!lock || worker.registration.installing || worker.registration.waiting) return
    const old = await older()
    const uses = await Promise.all(old.map(useOf))
    // The version before stays, for a page that is just being opened.
    const before = uses.lastIndexOf(Math.max(...uses))
    await Promise.all(old.filter((_, i) => i !== before).map((each) => caches.delete(each)))
  })
}

async function stop() {
  await Promise.all((await older()).map((each) => caches.delete(each)))
  await worker.registration.unregister()
}

/** What a file must be. The build names files by their hash, so this knows also the fonts and pictures of another version. */
function hashFor(path: string) {
  const named = /-([\w-]{43})\.(?:woff2?|svg)$/.exec(path)?.[1]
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

/**
 * The script of a page of another version, which was opened just when this version took over. When the server has it no
 * more the page would stay empty, so it is opened again and gets this version: once for each script, and not again before
 * the program ran in that tab (app/new-version.tsx). So it always ends, also when the server gives pages of two versions
 * in turn. Never when somebody works in it.
 */
async function script(request: Request, path: string) {
  const answer = await fetch(request).catch(() => undefined)
  if (answer?.ok) return answer
  // A browser that remembers nothing for the tab does not load it again: nothing would end that.
  const code = `if (document.readyState !== 'complete') {
  const [again, last] = ['pharmaflow-again', 'pharmaflow-again-for']
  let isFirst = false
  try {
    isFirst = !sessionStorage.getItem(again) && sessionStorage.getItem(last) !== '${path}'
    if (isFirst) for (const key of [again, last]) sessionStorage.setItem(key, '${path}')
  } catch { isFirst = false }
  if (isFirst) location.reload()
  else document.body.textContent = 'เปิดหน้าเว็บไม่ได้ ดูว่าเซิร์ฟเวอร์เปิดอยู่ แล้วโหลดหน้านี้ใหม่'
}`
  return new Response(code, { headers: { ...PAGE_HEADERS, 'Content-Type': types.js! } })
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
  const isOldScript = request.destination === 'script' && !files[pathname] && /^[\w/.-]+$/.test(pathname)
  const answer = isPage ? open(request) : kept(pathname).then((here) => here ?? (isOldScript ? script(request, pathname) : fetch(request)))
  event.respondWith(answer)
  const after = () => repair(isPage ? event.resultingClientId ?? '' : undefined)
  event.waitUntil(answer.then(after, after))
})
