import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Samples } from './samples'
import '../app/styles.css'
import './samples.css'

const root = document.getElementById('root')
if (!root) throw new Error('samples.html has no #root')
createRoot(root).render(<StrictMode><Samples /></StrictMode>)
