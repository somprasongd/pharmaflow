import { App } from './app'
import { Gate } from './gate'
import { allRights } from './menu'
import { NewVersion } from './new-version'
import { PersonMenu } from './person-menu'

export function Program() {
  return (
    <>
      <Gate>
        {(me, lock) => <App shopId={me.shopId} rights={new Set([...allRights].filter((right) => me.rights.includes(right)))} person={<PersonMenu me={me} onLock={lock} />} />}
      </Gate>
      <NewVersion />
    </>
  )
}
