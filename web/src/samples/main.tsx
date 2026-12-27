import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { SaleSample } from './sale'
import { Samples } from './samples'
import '../app/styles.css'
import './samples.css'

const root = document.getElementById('root')
if (!root) throw new Error('samples.html has no #root')
const sale = new URLSearchParams(location.search).get('sale')
createRoot(root).render(<StrictMode>{sale === null ? <Samples /> : <SaleSample count={Number(sale)} />}</StrictMode>)
