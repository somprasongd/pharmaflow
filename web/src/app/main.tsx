import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { startLook } from './look'
import { tellVersion } from './page-version'
import { Program } from './program'
import './styles.css'

const root = document.getElementById('root')
if (!root) throw new Error('index.html has no #root')

startLook()
tellVersion()
createRoot(root).render(<StrictMode><Program /></StrictMode>)
