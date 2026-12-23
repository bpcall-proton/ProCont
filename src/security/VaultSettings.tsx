import { useState, useSyncExternalStore, type FormEvent } from 'react'
import { useAppStore } from '../store/AppStoreContext'
import {
  disableVault,
  getVaultSnapshot,
  passwordProblem,
  setVaultPassword,
  subscribeVault,
} from './vault'
import { unlockOrWipe } from './wipe'

export function VaultSettings() {
  const { protectAllData } = useAppStore()
  const vault = useSyncExternalStore(subscribeVault, getVaultSnapshot)
  const [current, setCurrent] = useState('')
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent) {
    event.preventDefault()
    setMessage(null)
    const problem = passwordProblem(password)
    if (problem) return setMessage(problem)
    if (password !== confirmation) {
      return setMessage('Le due password non coincidono.')
    }
    const confirmed = window.confirm(
      'Se la password viene sbagliata 2 volte, ProCont cancella i dati di questo dispositivo e scollega Google Drive. Se dopo il ricollegamento viene sbagliata altre 2 volte, cancella anche i JSON su Google Drive. Se la dimentichi, i dati non si recuperano. Continuare?',
    )
    if (!confirmed) return
    setBusy(true)
    if (vault.protected) {
      const result = await unlockOrWipe(current)
      if (result !== 'ok') {
        setBusy(false)
        setCurrent('')
        return setMessage('Password attuale errata.')
      }
    }
    const recoveryKey = await setVaultPassword(password)
    if (recoveryKey) {
      const url = URL.createObjectURL(
        new Blob([recoveryKey], { type: 'text/plain' }),
      )
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = 'ProCont-chiave-di-recupero.txt'
      anchor.click()
      URL.revokeObjectURL(url)
    }
    const result = await protectAllData()
    setBusy(false)
    setCurrent('')
    setPassword('')
    setConfirmation('')
    setMessage(
      result.ok
        ? `Protezione attiva: archivi locali, Google Drive e backup sono cifrati.${
            recoveryKey
              ? ' Sposta subito il file ProCont-chiave-di-recupero.txt scaricato su una chiavetta e cancellalo dal PC: senza quel file e la password i file cancellati da Drive non si recuperano.'
              : ''
          } Su Google Drive svuota una volta il Cestino per eliminare le vecchie copie in chiaro.`
        : result.error ?? 'Cifratura degli archivi non completata.',
    )
  }

  async function disable() {
    setMessage(null)
    if (!current) return setMessage('Scrivi la password attuale.')
    if (!window.confirm('Disattivare la protezione? I file torneranno leggibili.')) {
      return
    }
    setBusy(true)
    const check = await unlockOrWipe(current)
    if (check !== 'ok') {
      setBusy(false)
      setCurrent('')
      return setMessage('Password attuale errata.')
    }
    disableVault()
    const result = await protectAllData()
    setBusy(false)
    setCurrent('')
    setMessage(
      result.ok
        ? 'Protezione disattivata: archivi locali, Google Drive e backup sono di nuovo in chiaro.'
        : result.error ?? 'Decifratura degli archivi non completata.',
    )
  }

  return (
    <article className="panel">
      <div className="panel-heading">
        <div>
          <span className="eyebrow">SICUREZZA</span>
          <h2>Password di protezione</h2>
          <p>
            Chiesta a ogni apertura. I JSON su Google Drive e i backup restano
            cifrati e illeggibili anche con Blocco note. Dopo 2 password
            errate ProCont cancella i dati di questo dispositivo e scollega
            Google Drive. Se viene ricollegato e la password è sbagliata altre
            2 volte, cancella anche i JSON e i backup cifrati su Google Drive.
          </p>
        </div>
        <strong className={vault.protected ? 'active' : ''}>
          {vault.protected ? 'ON' : 'OFF'}
        </strong>
      </div>
      <form className="vault-settings-form" onSubmit={submit}>
        {vault.protected && (
          <label>
            Password attuale
            <input
              autoComplete="current-password"
              onChange={(event) => setCurrent(event.target.value)}
              required
              type="password"
              value={current}
            />
          </label>
        )}
        <label>
          {vault.protected ? 'Nuova password' : 'Password'}
          <input
            autoComplete="new-password"
            minLength={10}
            onChange={(event) => setPassword(event.target.value)}
            required
            type="password"
            value={password}
          />
        </label>
        <label>
          Ripeti password
          <input
            autoComplete="new-password"
            minLength={10}
            onChange={(event) => setConfirmation(event.target.value)}
            required
            type="password"
            value={confirmation}
          />
        </label>
        <button className="button button-primary" disabled={busy}>
          {busy
            ? 'Cifratura in corso...'
            : vault.protected
              ? 'Cambia password'
              : 'Attiva protezione'}
        </button>
        {vault.protected && (
          <button
            className="button button-secondary"
            disabled={busy}
            onClick={() => void disable()}
            type="button"
          >
            Disattiva protezione
          </button>
        )}
        {message && <p className="settings-note">{message}</p>}
      </form>
    </article>
  )
}
