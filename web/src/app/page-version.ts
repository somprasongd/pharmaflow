const header = 'X-Page-Version'
let own: string | undefined
let theirs: string | null = null

/**
 * Before the first request. Every request says which version this page is, so that the server knows which device has an old
 * one, and every answer says which one the server has. The build writes it into index.html, and make dev has none.
 */
export function tellVersion() {
  const version = own = document.querySelector<HTMLMetaElement>('meta[name=version]')?.content
  if (!version) return
  const send = globalThis.fetch
  globalThis.fetch = async (to, init) => {
    if (typeof to !== 'string' || !to.startsWith('/api/')) return send(to, init)
    const headers = new Headers(init?.headers)
    headers.set(header, version)
    const answer = await send(to, { ...init, headers })
    theirs = answer.headers.get(header) ?? theirs
    return answer
  }
}

/** The server has another version, newer or older. */
export const isOtherVersion = () => !!own && !!theirs && own !== theirs
