import { Activity, IdCard, KeyRound, Lock, Users, X } from 'lucide-react'
import { useRef, useState } from 'react'
import type { Me } from '@/api/api.gen.schemas'
import { Avatar } from '@/features/org/avatar'
import { ChangePin } from '@/features/org/new-pin'
import { ColorModeForm } from '@/features/org/settings-page'
import { roleNames } from '@/features/org/staff-form'
import { Button, IconButton } from '@/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/ui/dialog'
import { navigate } from './location'

/** Who is there, their PIN, the state of the system, and the way out. The last two buttons lock: the next person starts at the list of names. */
export function PersonMenu({ me, without, onLock }: { me: Me; /** What is needed first for what only the server can do. */ without?: string | undefined; onLock: () => void }) {
  const [open, setOpen] = useState(false)
  const [isChanging, setChanging] = useState(false)
  const [isChanged, setChanged] = useState(false)
  /** The focus goes to the page that was chosen, and otherwise back to the button. */
  const isLeaving = useRef(false)
  const go = (path: string) => { isLeaving.current = true; setOpen(false); navigate(path) }
  return (
    <>
      <Button variant="bar" size="icon-sm" className="ml-auto" aria-label={`บัญชีของ ${me.name}`} title={me.name} aria-haspopup="dialog" onClick={() => { isLeaving.current = false; setChanged(false); setOpen(true) }}><Avatar name={me.name} /></Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent startAtTop finalFocus={() => (isLeaving.current ? document.getElementById('main') : true)}>
          <DialogHeader>
            <DialogTitle className="min-w-0 flex-1 text-lg font-semibold wrap-anywhere">{me.name}</DialogTitle>
            <IconButton label="ปิด" onClick={() => setOpen(false)}><X className="size-5" /></IconButton>
          </DialogHeader>
          <div className="flex min-h-0 flex-col gap-3 overflow-y-auto px-5 py-4">
            <DialogDescription className="text-muted-foreground">{isChanged && <strong className="block text-foreground">เปลี่ยน PIN แล้ว</strong>}{roleNames.filter(([role]) => me.roles.includes(role)).map(([, name]) => name).join(', ')}<br />{[`เครื่อง ${me.deviceCode}`, me.device, me.shop].filter(Boolean).join(' · ')}</DialogDescription>
            {without ? <p className="text-md">เปลี่ยน PIN และตั้งค่าได้เมื่อ{without}</p> : <Button variant="outline" onClick={() => { setChanged(false); setOpen(false); setChanging(true) }}><KeyRound className="size-5" />เปลี่ยน PIN</Button>}
            <Button variant="outline" onClick={onLock}><Users className="size-5" />สลับคน</Button>
            <Button variant="outline" onClick={onLock}><Lock className="size-5" />Lock จอ</Button>
            {!without && me.rights.includes('record-duty-pharmacists') && <Button variant="outline" onClick={() => go('/settings/duty-pharmacists')}><IdCard className="size-5" />เภสัชกรผู้มีหน้าที่</Button>}
            <Button variant="outline" onClick={() => go('/settings/system')}><Activity className="size-5" />สถานะระบบ</Button>
            {!without && <div className="border-t border-border pt-3"><ColorModeForm /></div>}
          </div>
        </DialogContent>
      </Dialog>
      {isChanging && <ChangePin onDone={() => { setChanging(false); setChanged(true); setOpen(true) }} onCancel={() => { setChanging(false); setOpen(true) }} />}
    </>
  )
}
