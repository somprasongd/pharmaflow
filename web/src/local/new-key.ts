/** A UUID. crypto.randomUUID is only there with https or on this machine, and the shop may use neither. */
export function newKey() {
  const hex = [...crypto.getRandomValues(new Uint8Array(16))].map((each, i) => (i === 6 ? (each & 15) | 64 : i === 8 ? (each & 63) | 128 : each).toString(16).padStart(2, '0')).join('')
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-')
}
