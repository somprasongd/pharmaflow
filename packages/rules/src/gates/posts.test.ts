import { expect, test } from 'vitest'
import file from '../../../../test/cases/pharmacist-posts.json'
import { isPharmacistHere, type Post } from '../index'

// The server and its database go by the same file (internal/modules/org/post_test.go).
test.each(file.cases)('SYS-04/S8 $name', ({ post, holds, not, wrong }) => {
  const facts = { staff: [{ id: 1, mayDispense: true, mayOverrideSafety: true, mayExceedDiscount: false }], onDuty: [1], posts: [{ staffId: 1, ...post } as Post] }
  const on = (days: string[]) => days.filter((today) => isPharmacistHere(1, { ...facts, today }))
  expect([on(holds), on(not)]).toEqual([holds, []])
  expect(on([post.startsOn])).toEqual(wrong.length ? [] : [post.startsOn])
})
