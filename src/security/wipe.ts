import { signOut } from 'firebase/auth'
import { firebaseAuth } from '../auth/firebase'
import { destroyBrowserDriveFiles } from '../data/driveFolderRepository'
import { destroyMobileDriveData } from '../data/mobileDriveRepository'
import { disconnectMobileDriveSession } from '../data/mobileDriveSession'
import { lockVault, submitVaultPassword, type WipeScope } from './vault'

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

export async function wipe(scope: WipeScope) {
  lockVault()
  if (scope === 'cloud') {
    await destroyMobileDriveData().catch(() => undefined)
  } else {
    await disconnectMobileDriveSession().catch(() => undefined)
  }
  if (firebaseAuth) await signOut(firebaseAuth).catch(() => undefined)
  if (window.desktopApp?.secureWipe) {
    await window.desktopApp.secureWipe(scope).catch(() => undefined)
  } else if (scope === 'cloud') {
    await destroyBrowserDriveFiles().catch(() => undefined)
  }
  await clearBrowserStorage().catch(() => undefined)
  window.location.reload()
}

export async function unlockOrWipe(password: string) {
  const result = await submitVaultPassword(password)
  if (result === 'exhausted-local') await wipe('local')
  if (result === 'exhausted-cloud') await wipe('cloud')
  return result
}
