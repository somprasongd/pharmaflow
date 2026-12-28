import { X } from 'lucide-react'
import { useRef, useState } from 'react'
import { changeMyPin } from '@/api/org'
import { inTime, noAnswer, useAttempt, type Attempt, type Refusal } from '@/ui/attempt'
import { IconButton } from '@/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/ui/dialog'
import { PinPad } from '@/ui/pin-pad'

type NewPinProps = {
  attempt: Attempt
  /** What shows who it is: the PIN of now, or a code. Without it whoever shows this has it already, and only the new PIN is asked for. */
  proof?: { label: string; length: number }
  onSend: (proof: string, newPin: string) => Promise<Refusal | undefined>
}

/** Asks for the proof, and twice for the new PIN. Nothing of it is in the page or in the state of React. */
export function NewPin({ attempt, proof, onSend }: NewPinProps) {
  const first = proof ? 0 : 1
  const [step, setStep] = useState(first)
  const typed = useRef({ proof: '', pin: '' })

  function next(digits: string) {
    const { proof: shown, pin } = typed.current
    if (step === 0) {
      typed.current.proof = digits
      setStep(1)
      return
    }
    if (step === 1) {
      typed.current.pin = digits
      setStep(2)
      return
    }
    typed.current.pin = ''
    if (digits !== pin) {
      attempt.setRefusal({ code: '', message: 'PIN ใหม่สองครั้งไม่ตรงกัน ตั้งใหม่อีกครั้ง' })
      setStep(1)
      return
    }
    return send(shown, pin)
  }
  async function send(shown: string, pin: string) {
    const refused = await onSend(shown, pin)
    const isProofGood = !!refused?.fields?.length && refused.fields.every(({ field }) => field === 'newPin')
    if (!isProofGood) typed.current.proof = ''
    setStep(isProofGood ? 1 : first)
  }
  const { label, length } = [proof ?? { label: '', length: 0 }, { label: 'ตั้ง PIN ใหม่ 6 หลัก', length: 6 }, { label: 'ใส่ PIN ใหม่อีกครั้ง', length: 6 }][step]!
  return <PinPad label={label} length={length} attempt={attempt} onFull={next} />
}

/** For the person who is at work. */
export function ChangePin({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const attempt = useAttempt()
  async function change(pin: string, newPin: string) {
    const refused = await attempt.send(() => changeMyPin({ pin, newPin }, inTime()))
    // The server knows the same two PINs again, and does not count them as a wrong try.
    if (refused === noAnswer) attempt.setRefusal({ code: '', message: 'ไม่ได้คำตอบ PIN อาจเปลี่ยนไปแล้ว ใส่ PIN เดิมและ PIN ใหม่ชุดเดิมอีกครั้ง' })
    if (!refused) onDone()
    return refused
  }
  return (
    <Dialog open onOpenChange={() => { if (!attempt.busy) onCancel() }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="flex-1 text-lg font-semibold">เปลี่ยน PIN</DialogTitle>
          <IconButton label="ปิด" busy={attempt.busy} onClick={onCancel}><X className="size-5" /></IconButton>
        </DialogHeader>
        <div className="overflow-y-auto px-5 py-4"><NewPin attempt={attempt} proof={{ label: 'ใส่ PIN เดิม 6 หลัก', length: 6 }} onSend={change} /></div>
      </DialogContent>
    </Dialog>
  )
}
