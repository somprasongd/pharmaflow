/** False when the browser refuses. Nothing of the bill or of the page may fail with that. */
export function openPrint() {
  let isOpened = false
  const onPrint = () => { isOpened = true }
  addEventListener('beforeprint', onPrint)
  try { window.print() } catch { /* Told as refused. */ } finally { removeEventListener('beforeprint', onPrint) }
  return isOpened
}
