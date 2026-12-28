import { useEffect, useState } from 'react'
import { watchForget } from '@/local/forget'
import { ourDay } from '@/features/sale/till-page'
import { openBills } from '@/local/open-bill'
import { App } from './app'
import { Gate } from './gate'
import { allRights } from './menu'
import { NewVersion } from './new-version'
import { PersonMenu } from './person-menu'

export function Program() {
  // Above the lock, or a bill would go with it. What is here goes with the data of the device.
  const [bills] = useState(openBills)
  const [day] = useState(ourDay)
  const [names] = useState(() => new Map<number, string>())
  useEffect(() => watchForget((mark) => { bills.forget(mark); day.tell(false); if (!mark.but) names.clear() }), [bills, day, names])
  useEffect(() => {
    // Whatever page is shown. What is kept on this device comes back (cart-store.ts).
    const ask = (event: Event) => { if (bills.wouldGo()) event.preventDefault() }
    addEventListener('beforeunload', ask)
    return () => removeEventListener('beforeunload', ask)
  }, [bills])
  return (
    <NewVersion bills={bills}>
      <Gate>
        {(me, lock, server, pins) => <App server={server} onLock={lock} shopId={me.shopId} rights={new Set([...allRights].filter((right) => me.rights.includes(right)))} selling={{ me, bills, day, names, pins }} person={<PersonMenu me={me} without={server.onPin ? 'ใส่ PIN กับเซิร์ฟเวอร์' : server.isAway ? 'ต่อเซิร์ฟเวอร์ได้' : undefined} onLock={lock} />} />}
      </Gate>
    </NewVersion>
  )
}
