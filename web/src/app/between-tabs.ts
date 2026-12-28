// What the tabs and windows of this browser tell each other. They share one session on the server.

/** Set until the server has taken a lock. The page stays covered, also when it is loaded again. */
export const owed = 'pharmaflow-lock-owed'
/** When somebody last pressed or touched, in milliseconds of the clock of this machine. */
export const lastUse = 'pharmaflow-last-use'

/** Written when somebody unlocked, or the device signed in or out. The other tabs ask the server again. */
export const changed = 'pharmaflow-who-changed'
/** Somebody is leaving the shop account: when that was sent, or 'lost' when no answer came. Until the server says whether this browser is still a
 *  device of the shop, also when the page is loaded again meanwhile. */
export const leaving = 'pharmaflow-leaving'
/** Of this tab only: whose PIN got no answer, until it is known who is there. */
export const unsure = 'pharmaflow-pin-unsure'

type Place = 'localStorage' | 'sessionStorage'
// A browser may refuse to keep anything. Then each tab looks after itself.
export function read(key: string, place: Place = 'localStorage') {
  try { return globalThis[place].getItem(key) } catch { return null }
}
export function write(key: string, value: string | null, place: Place = 'localStorage') {
  try {
    if (value === null) globalThis[place].removeItem(key)
    else globalThis[place].setItem(key, value)
  } catch { /* See above. */ }
}
