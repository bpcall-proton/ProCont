import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { installSelectTypeahead } from './hooks/selectTypeahead'
import './index.css'

installSelectTypeahead()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

if ('serviceWorker' in navigator && window.location.protocol !== 'file:') {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('./service-worker.js')
  })
}
