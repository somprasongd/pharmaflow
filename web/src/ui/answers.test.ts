import { expect, test } from 'vitest'
import { staysTyped } from './answers'

test.each<[string, string, string[], boolean]>([
  // typed, now, what was there and then everything that was sent without an answer
  ['old', 'first', ['old', 'first', 'second'], true], ['old', 'first', ['old', 'first', 'old'], true], ['second', 'first', ['old', 'first', 'second'], true],
  ['old', 'old', ['old', 'first'], false], ['old', 'theirs', ['old'], false], ['mine', 'theirs', ['old'], true],
])('PRD-03/S37 BUY-03/S35 typed %s, now %s, before %j: stays %s', (typed, now, before, stays) => {
  expect(staysTyped(typed, now, before)).toBe(stays)
})
