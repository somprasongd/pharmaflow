import { expect, it } from 'vitest'
import { getOpenCustomerHealthQueryOptions } from '../../api/customer'

it('CUS-01/S41 asks for health data only when somebody opens it, as each answer is in the log of who looked', () => {
  expect(getOpenCustomerHealthQueryOptions('made-up', { about: 'both' })).toMatchObject({ gcTime: 0, retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false })
})
