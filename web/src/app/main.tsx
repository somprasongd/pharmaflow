import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Program } from './program'
import './styles.css'

const root = document.getElementById('root')
if (!root) throw new Error('index.html has no #root')

createRoot(root).render(<StrictMode><Program /></StrictMode>)
