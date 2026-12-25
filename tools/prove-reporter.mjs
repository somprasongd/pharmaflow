// Writes each result of node --test as one line of JSON, for prove.mjs.
export default async function* (events) {
  for await (const { type, data } of events) {
    if (type !== 'test:pass' && type !== 'test:fail') continue
    const { cause = data.details.error } = data.details.error ?? {}
    yield `${JSON.stringify({ name: data.name, file: data.file, ok: type === 'test:pass', skipped: data.skip !== undefined || data.todo !== undefined, error: cause && `${cause.name}: ${cause.message}` })}\n`
  }
}
