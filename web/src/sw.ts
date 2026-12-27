// Keeps the files of the program on this machine, so that the page opens while the server is down. The browser runs one
// version for all tabs and asks the server for a new /sw.js by itself. docs/design/06 section 2 says how a version
// changes, and how to take back one that is broken.

/** Address → hash of every file of this build, written by vite.config.ts. Empty: stop keeping files (S10). */
export type Files = Record<string, string>
declare const PAGE_FILES: Files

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
  const got = await Promise.all(Object.entries(files).map(async ([path, integrity]) =>
    // The hash refuses everything else: an error, a page instead of a file, a server that was upgraded just now.
    [path, await fetch(path, { integrity, cache: 'reload' })] as const))
  const cache = await caches.open(name)
  await Promise.all(got.map(([path, answer]) => cache.put(path, answer)))
}

const older = async () => (await caches.keys()).filter((each) => each.startsWith(ours) && each !== name)

async function takeOver() {
  const old = await older()
  const windows = await worker.clients.matchAll({ type: 'window', includeUncontrolled: true })
  // Tabs of older versions still load fonts. One window is the one where somebody pressed. The version before stays also
  // then, for a page that is just being opened.
  if (windows.length <= 1) await Promise.all(old.slice(0, -1).map((each) => caches.delete(each)))
  // Also the page of the first visit, so that the next version waits for it.
  await worker.clients.claim()
}

async function stop() {
  await Promise.all((await older()).map((each) => caches.delete(each)))
  await worker.registration.unregister()
}

worker.addEventListener('fetch', (event) => {
  const { request } = event
  const { origin, pathname } = new URL(request.url)
  // Without respondWith the browser does what it would do without this worker. Nothing of /api passes through here, and
  // nothing is kept but in keep().
  if (!page || request.method !== 'GET' || origin !== worker.location.origin || /^\/api(\/|$)/i.test(pathname)) return
  // Pages are routed in the browser, and none has a dot in its last part: that is a file.
  if (request.mode === 'navigate') {
    if (!/\.[^/]*$/.test(pathname)) event.respondWith(kept('/', { cacheName: name }))
  // From any version: these names have a hash of what is in them.
  } else if (pathname.startsWith('/assets/')) event.respondWith(kept(pathname))

  async function kept(path: string, where?: MultiCacheQueryOptions) {
    return await caches.match(path, { ...where, ignoreVary: true }) ?? fetch(request)
  }
})
