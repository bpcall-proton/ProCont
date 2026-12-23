import type { AppState } from '../domain/types'
import {
  createCompanyState,
  createWorkspaceState,
  mergeCompanyStates,
} from './companyState'
import { normalizeStoredState } from './migrations'
import type { AppRepository } from './repository'
import { openText, openValue, sealText, sealValue } from '../security/vault'

const DATABASE_NAME = 'fatture-incassi-pro'
const STORE_NAME = 'application-state'

function workspaceStorageId(accountId: string) {
  return `${accountId}-workspace`
}

function companyStorageId(companyId: string) {
  return `company-${companyId}`
}

function openDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, 1)
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME)
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function loadFromIndexedDb(storageId: string, companyId: string) {
  const database = await openDatabase()
  const stored = await new Promise<unknown>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, 'readonly')
    const request = transaction.objectStore(STORE_NAME).get(storageId)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => {
      database.close()
      reject(request.error)
    }
    transaction.oncomplete = () => database.close()
  })
  return normalizeStoredState(await openValue(stored), companyId)
}

async function saveToIndexedDb(storageId: string, state: AppState) {
  const sealed = await sealValue(state)
  const database = await openDatabase()
  return new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, 'readwrite')
    transaction.objectStore(STORE_NAME).put(sealed, storageId)
    transaction.oncomplete = () => {
      database.close()
      resolve()
    }
    transaction.onerror = () => {
      database.close()
      reject(transaction.error)
    }
  })
}

async function deleteFromIndexedDb(storageId: string) {
  const database = await openDatabase()
  return new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, 'readwrite')
    transaction.objectStore(STORE_NAME).delete(storageId)
    transaction.oncomplete = () => {
      database.close()
      resolve()
    }
    transaction.onerror = () => {
      database.close()
      reject(transaction.error)
    }
  })
}

export class LocalRepository implements AppRepository {
  readonly mode = 'local' as const

  constructor(private readonly companyId: string) {}

  private async loadState(storageId: string) {
    if (window.desktopApp) {
      const raw = await window.desktopApp.loadLocalState(storageId)
      if (!raw) return null
      const content = await openText(raw)
      try {
        const parsed: unknown = JSON.parse(content)
        return normalizeStoredState(parsed, this.companyId)
      } catch {
        return null
      }
    }
    return loadFromIndexedDb(storageId, this.companyId)
  }

  private async saveState(storageId: string, state: AppState) {
    if (window.desktopApp) {
      await window.desktopApp.saveLocalState(
        storageId,
        await sealText(JSON.stringify(state)),
      )
      return
    }
    await saveToIndexedDb(storageId, state)
  }

  private async deleteState(storageId: string) {
    if (window.desktopApp) {
      await window.desktopApp.deleteLocalState(storageId)
      return
    }
    await deleteFromIndexedDb(storageId)
  }

  private async saveAllCompanyStates(state: AppState) {
    const companies = new Map(
      state.accounting.companies.map((company) => [company.id, company]),
    )
    await Promise.all(
      [...companies.values()].map((company) =>
        this.saveState(
          companyStorageId(company.id),
          createCompanyState(state, company.id),
        ),
      ),
    )
  }

  async load() {
    const workspace = await this.loadState(workspaceStorageId(this.companyId))
    if (workspace) {
      const companies = new Map(
        workspace.accounting.companies.map((company) => [company.id, company]),
      )
      const companyStates = await Promise.all(
        [...companies.values()].map(async (company) => {
          const state = await this.loadState(companyStorageId(company.id))
          return state ? createCompanyState(state, company.id) : null
        }),
      )
      const state = mergeCompanyStates(
        workspace,
        companyStates.filter((state): state is AppState => state !== null),
      )
      await this.deleteState(this.companyId)
      return state
    }

    const legacyState = await this.loadState(this.companyId)
    if (!legacyState) return null
    await this.saveAllCompanyStates(legacyState)
    await this.saveState(
      workspaceStorageId(this.companyId),
      createWorkspaceState(legacyState),
    )
    await this.deleteState(this.companyId)
    return legacyState
  }

  async save(state: AppState) {
    const activeCompanyId = state.accounting.activeCompanyId
    if (activeCompanyId) {
      await this.saveState(
        companyStorageId(activeCompanyId),
        createCompanyState(state, activeCompanyId),
      )
    }
    await this.saveState(
      workspaceStorageId(this.companyId),
      createWorkspaceState(state),
    )
  }

  async saveAll(state: AppState) {
    await this.saveAllCompanyStates(state)
    await this.saveState(
      workspaceStorageId(this.companyId),
      createWorkspaceState(state),
    )
  }
}
