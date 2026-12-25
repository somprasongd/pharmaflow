import { Lock, Users, X } from 'lucide-react'
import { useState } from 'react'
import type { Me } from '@/api/api.gen.schemas'
import { Avatar } from '@/features/org/avatar'
import { roleNames } from '@/features/org/staff-form'
import { Button, IconButton } from '@/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/ui/dialog'

/** Who is there, and the way out. Both buttons lock: the next person starts at the list of names. */
export function PersonMenu({ me, onLock }: { me: Me; onLock: () => void }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button variant="bar" size="icon-sm" className="ml-auto" aria-label={`บัญชีของ ${me.name}`} title={me.name} aria-haspopup="dialog" onClick={() => setOpen(true)}><Avatar name={me.name} /></Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="min-w-0 flex-1 text-lg font-semibold wrap-anywhere">{me.name}</DialogTitle>
            <IconButton label="ปิด" onClick={() => setOpen(false)}><X className="size-5" /></IconButton>
          </DialogHeader>
          <div className="flex flex-col gap-3 px-5 py-4">
            <DialogDescription className="text-muted-foreground">{roleNames.filter(([role]) => me.roles.includes(role)).map(([, name]) => name).join(', ')}<br />เครื่อง {me.deviceCode} · {me.device} · {me.shop}</DialogDescription>
            <Button variant="outline" onClick={onLock}><Users className="size-5" />สลับคน</Button>
            <Button variant="outline" onClick={onLock}><Lock className="size-5" />Lock จอ</Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
