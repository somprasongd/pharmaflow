// An Enter that is held down is pressed again and again. The one that confirmed a dialog would then
// act on what gets the focus back, a button or a field of a form, and open the dialog again.
// Here, before anything on the page gets the key, it is one place for all of them.
addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && event.repeat && !(event.target instanceof HTMLTextAreaElement)) event.preventDefault()
}, true)
