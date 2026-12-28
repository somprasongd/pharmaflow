// The one way for a file of tools/ to know that it is the program that was started, and not imported by another tool or a
// test. It does nothing else, so every tool can use it. What must hold is in test/scenarios/chores.md.
import { existsSync, realpathSync } from 'node:fs'
import { isMainThread } from 'node:worker_threads'

/**
 * For import.meta. Node names a file by where it really is, and the command may have come through a link, so both are
 * looked up. Not import.meta.main: turn.mjs starts a tool by importing it, and Node before 24.2 does not have it.
 */
export function started({ filename }) {
  const [, file] = process.argv
  return isMainThread && existsSync(file ?? '') && realpathSync.native(file) === realpathSync.native(filename)
}
