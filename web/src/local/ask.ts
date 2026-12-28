import { isObject } from './cart'

// The server as the page to sell on asks it (test/scenarios/OFF-01.md, S212). The functions of the API lose the status of an answer that is no
// JSON, and that is how a proxy answers while the server behind it is away.

/** The server says why in a code, also with its own 503. */
const isAway = (status: number, data: unknown) => status >= 502 && status <= 504 && !(isObject(data) && typeof data.code === 'string')

/** status 0: nothing came, or not in time, or something in between said that the server does not answer. An answer that is not from this program
 *  is 400 when it says that what was sent is not taken, and else 500. */
export async function askServer(url: string, options: RequestInit): Promise<{ status: number; data: unknown }> {
  let [status, text] = [0, '']
  try {
    const answer = await fetch(url, options)
    text = await answer.text()
    status = answer.status
    const data: unknown = text ? JSON.parse(text) : {}
    return isAway(status, data) ? { status: 0, data: null } : { status, data }
  } catch {
    if (!status || isAway(status, null)) return { status: 0, data: null }
    return { status: status >= 400 && status < 500 && status !== 401 && status !== 429 ? 400 : 500, data: null }
  }
}
const sends = (type: string, body: BodyInit): RequestInit => ({ method: 'POST', headers: { 'Content-Type': type }, body })
export const json = (its: unknown) => sends('application/json', JSON.stringify(its))
/** As POST /api/bills takes it, and nothing else does. */
export const bill = (content: unknown) => sends('application/vnd.pharmaflow.bill+json', new Blob([JSON.stringify(content)]))
