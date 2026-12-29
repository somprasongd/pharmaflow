/** In milliseconds. A scanner that works as a keyboard is faster between two keys, a person is slower. */
export const quickestPerson = 50

const modifiers = ['Shift', 'Alt', 'AltGraph', 'Control', 'Meta']
/** The Enter that is down, until it pressed a button. isScanned: it came on a button, too soon after another key. */
let enter: { isScanned: boolean } | undefined
let lastKey = -Infinity
let waiting: ReturnType<typeof setTimeout> | undefined

// Here, before anything on the page gets the key or the click, it is one place for every button and every form.
addEventListener('keydown', (event) => {
  const { key, target, timeStamp: at } = event
  if (key === 'Enter' && event.repeat) {
    // An Enter that is held down is pressed again and again. The one that confirmed a dialog would then
    // act on what gets the focus back, a button or a field of a form, and open the dialog again.
    if (!(target instanceof HTMLTextAreaElement)) event.preventDefault()
    return
  }
  // It belongs to the key after it.
  if (modifiers.includes(key)) return
  clearTimeout(waiting)
  const isPlain = key === 'Enter' && !event.ctrlKey && !event.altKey && !event.metaKey
  enter = isPlain ? { isScanned: target instanceof HTMLButtonElement && at - lastKey < quickestPerson } : undefined
  lastKey = at
}, true)
addEventListener('keyup', ({ key }) => { if (key === 'Enter') enter = undefined }, true)

// Some scanners send an Enter before the code, and that one looks like a person's. So the click that a browser makes of
// Enter, on a button or on the one that sends the form of a field, waits until no other key can come from a scanner.
// The click and not the key: whatever listens for the key gets it at once, and may still stop it.
addEventListener('click', (event) => {
  const button = event.target
  // A mouse or a finger counts its clicks.
  if (!enter || event.detail > 0 || !(button instanceof HTMLButtonElement)) return
  const { isScanned } = enter
  enter = undefined
  event.preventDefault()
  event.stopImmediatePropagation()
  if (isScanned) return
  const focus = document.activeElement
  clearTimeout(waiting)
  // One that is off or gone by then does nothing. The focus may be in a field, so a button that is gone is asked for itself.
  waiting = setTimeout(() => { if (button.isConnected && document.activeElement === focus) button.click() }, quickestPerson)
}, true)
