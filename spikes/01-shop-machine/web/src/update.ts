import { registerSW } from 'virtual:pwa-register'
import { db } from './db'
import { VERSION } from './version'


// A new page is taken only when nobody is in the middle of paying or printing. The cart survives the reload (see main.tsx).
let busy = false, wanted = false, reg: ServiceWorkerRegistration | undefined
export function setBusy(b: boolean) { busy = b; if (!b && wanted) location.reload() }
function reloadWhenFree() { if (busy) wanted = true; else location.reload() }

const apply = registerSW({
  onNeedRefresh: () => { const go = () => (busy ? setTimeout(go, 300) : apply(false)); go() },
  onRegisteredSW: (_url, r) => { reg = r },
})
const had = !!navigator.serviceWorker?.controller
navigator.serviceWorker?.addEventListener('controllerchange', () => { if (had) reloadWhenFree() })
db.on('versionchange', () => { db.close(); reloadWhenFree() }) // another window already runs the new version

/** A counter stays open for days, and browsers look for a new page only when one is opened. */
export function serverVersion(v: string) { if (v && v !== VERSION) reg?.update().catch(() => {}) }
