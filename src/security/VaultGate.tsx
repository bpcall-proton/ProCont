import { useState, useSyncExternalStore, type FormEvent, type ReactNode } from 'react'
import { Logo } from '../components/Logo'
import {
  cancelVaultRequest,
  getVaultSnapshot,
  submitVaultPassword,
  subscribeVault,
} from './vault'
import { unlockOrWipe } from './wipe'

function UnlockForm({ archive }: { archive: boolean }) {
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError(null)
    const result = archive
      ? await submitVaultPassword(password)
      : await unlockOrWipe(password)
    setPassword('')
    setBusy(false)
    if (result === 'wrong') setError('Password errata')
  }

  return (
    <form className="login-form" onSubmit={submit}>
      <label>
        Password
        <input
          autoComplete="current-password"
          autoFocus
          onChange={(event) => setPassword(event.target.value)}
          required
          type="password"
          value={password}
        />
      </label>
      {error && <p className="form-error">{error}</p>}
      <button className="button button-primary" disabled={busy}>
        {busy ? 'Verifica...' : 'Entra'}
      </button>
      {archive && (
        <button
          className="text-button"
          onClick={cancelVaultRequest}
          type="button"
        >
          Annulla
        </button>
      )}
    </form>
  )
}

export function VaultGate({ children }: { children: ReactNode }) {
  const vault = useSyncExternalStore(subscribeVault, getVaultSnapshot)
  const locked = (vault.protected && !vault.unlocked) || vault.requesting

  return (
    <>
      {!(vault.protected && !vault.unlocked) && children}
      {locked && (
        <main className="login-page vault-lock">
          <section className="login-panel">
            <Logo />
            <UnlockForm archive={vault.archive} />
          </section>
        </main>
      )}
    </>
  )
}
