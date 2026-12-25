// What the tabs and windows of this browser tell each other. They share one session on the server.

/** Set until the server has taken a lock. The page stays covered, also when it is loaded again. */
export const owed = 'pharmaflow-lock-owed'
/** When somebody last pressed or touched, in milliseconds of the clock of this machine. */
export const lastUse = 'pharmaflow-last-use'

// A browser may refuse to keep anything. Then each tab looks after itself.
export function read(key: string) {
  try { return localStorage.getItem(key) } catch { return null }
}
export function write(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch { /* See above. */ }
}
