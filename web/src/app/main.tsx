import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './app'
import { allRights } from './menu'
import './styles.css'

const root = document.getElementById('root')
if (!root) throw new Error('index.html has no #root')

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={new QueryClient()}>
      {/* Nobody signs in yet. Issue 21 puts the rights of the person here. */}
      <App rights={allRights} />
    </QueryClientProvider>
  </StrictMode>,
)
