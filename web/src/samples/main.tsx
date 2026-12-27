import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { SaleSample, TillSample } from './sale'
import { Samples } from './samples'
import '../app/styles.css'
import './samples.css'

const root = document.getElementById('root')
if (!root) throw new Error('samples.html has no #root')
const asked = new URLSearchParams(location.search)
const [sale, till] = [asked.get('sale'), asked.get('till')]
const page = till ? <TillSample shopId={Number(till)} /> : sale === null ? <Samples /> : <SaleSample count={Number(sale)} />
createRoot(root).render(<StrictMode>{page}</StrictMode>)
