import { wrongWith, type Refusal } from '@/ui/attempt'
import { TextField } from '@/ui/form-fields'

type Account = { login: string; password: string }

/** The account of an owner. The browser of a till is used by everybody, so it is asked not to keep it. */
export function AccountFields({ value, onChange, refusal, passwordLabel = 'รหัสผ่าน' }: { value: Account; onChange: (account: Account) => void; refusal?: Refusal; passwordLabel?: string }) {
  return (
    <>
      <TextField label="ชื่อเข้าใช้" autoComplete="off" autoCapitalize="none" spellCheck={false} value={value.login} onChange={(login) => onChange({ ...value, login })} error={wrongWith(refusal, 'login')} />
      {/* Without value: React would write it into the page as an attribute. */}
      <TextField label={passwordLabel} type="password" autoComplete="off" defaultValue="" onChange={(password) => onChange({ ...value, password })} error={wrongWith(refusal, 'password')} />
    </>
  )
}
