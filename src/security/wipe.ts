import { signOut } from 'firebase/auth'
import { firebaseAuth } from '../auth/firebase'
import { destroyBrowserDriveFiles } from '../data/driveFolderRepository'
import { destroyMobileDriveData } from '../data/mobileDriveRepository'
import { lockVault, submitVaultPassword } from './vault'

async function clearBrowserStorage() {
  const databases = (await indexedDB.databases?.().catch(() => [])) ?? []
  const names = new Set([
    'fatture-incassi-pro',
    'fatture-incassi-pro-drive-folder',
    'firebaseLocalStorageDb',
    ...databases.flatMap((database) => (database.name ? [database.name] : [])),
  ])
  await Promise.all(
    [...names].map(
      (name) =>
        new Promise<void>((resolve) => {
          const request = indexedDB.deleteDatabase(name)
          request.onsuccess = () => resolve()
          request.onerror = () => resolve()
          request.onblocked = () => resolve()
        }),
    ),
  )
  if ('caches' in window) {
    const cacheNames = await caches.keys().catch(() => [])
    await Promise.all(cacheNames.map((name) => caches.delete(name)))
  }
  localStorage.clear()
  sessionStorage.clear()
}

export async function wipeEverything() {
  lockVault()
  await destroyMobileDriveData().catch(() => undefined)
  if (firebaseAuth) await signOut(firebaseAuth).catch(() => undefined)
  if (window.desktopApp?.secureWipe) {
    await window.desktopApp.secureWipe().catch(() => undefined)
  } else {
    await destroyBrowserDriveFiles().catch(() => undefined)
  }
  await clearBrowserStorage().catch(() => undefined)
  window.location.reload()
}

export async function unlockOrWipe(password: string) {
  const result = await submitVaultPassword(password)
  if (result === 'exhausted') await wipeEverything()
  return result
}
