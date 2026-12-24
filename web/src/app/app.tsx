import mark from '../../../assets/pharmaflow-mark-dark.svg'
import { SystemStatus } from '@/features/ops/system-status'

export function App() {
  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="flex h-14 items-center gap-3 bg-bar px-4 text-bar-foreground">
        <img src={mark} alt="" className="h-8" />
        <span className="font-display text-lg font-semibold">PharmaFlow</span>
      </header>
      <main className="mx-auto max-w-2xl p-6">
        <SystemStatus />
      </main>
    </div>
  )
}
