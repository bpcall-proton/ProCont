import type { AppState } from '../domain/types'
import {
  createCompanyState,
  createWorkspaceState,
  mergeCompanyStates,
} from './companyState'
import {
  disconnectMobileDriveSession,
  loadMobileDriveSession,
  mobileDriveServiceConfigured,
  mobileDriveSyncUrl,
} from './mobileDriveSession'
import { normalizeStoredState } from './migrations'
import {
  RepositoryUnavailableError,
  type AppRepository,
} from './repository'
import { recoveryScramble } from '../security/recovery'
import { envelopeRefs, openValue, sealValue } from '../security/vault'

interface StoredState {
  content: unknown
  revision: string
}

export class MobileDriveRepository implements AppRepository {
  readonly mode = 'cloud' as const
  private readonly revisions = new Map<string, string>()

  constructor(private readonly accountId: string) {}

  private session() {
    const session = loadMobileDriveSession()
    if (!mobileDriveServiceConfigured || !session) {
      throw new RepositoryUnavailableError(
        'Collega Google Drive dal telefono nelle Impostazioni',
      )
    }
    return session
  }

  private async request(key: string, init?: RequestInit) {
    const session = this.session()
    const response = await fetch(
      `${mobileDriveSyncUrl}/v1/storage/${encodeURIComponent(key)}`,
      {
        ...init,
        headers: {
          ...init?.headers,
          Authorization: `Bearer ${session.deviceToken}`,
        },
      },
    )
    if (response.status === 401) {
      throw new RepositoryUnavailableError(
        'Ricollega Google Drive dal telefono nelle Impostazioni',
      )
    }
    return response
  }

  private async loadKey(key: string, companyId = this.accountId) {
    const response = await this.request(key)
    if (response.status === 404) return null
    if (!response.ok) {
      const body = (await response.json()) as { detail?: string }
      throw new Error(body.detail ?? 'Lettura Google Drive non riuscita')
    }
    const stored = (await response.json()) as StoredState
    this.revisions.set(key, stored.revision)
    return normalizeStoredState(await openValue(stored.content), companyId)
  }

  private async saveKey(key: string, content: unknown) {
    const response = await this.request(key, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content,
        expected_revision: this.revisions.get(key) ?? null,
      }),
    })
    if (response.status === 409) {
      throw new Error(
        'I dati sono stati modificati da un altro dispositivo. Ricarica prima di salvare.',
      )
    }
    if (!response.ok) {
      const body = (await response.json()) as { detail?: string }
      throw new Error(body.detail ?? 'Salvataggio Google Drive non riuscito')
    }
    const result = (await response.json()) as { revision: string }
    this.revisions.set(key, result.revision)
  }

  async load() {
    const workspace = await this.loadKey('workspace')
    if (!workspace) return null
    const companyStates = await Promise.all(
      workspace.accounting.companies.map((company) =>
        this.loadKey(`company-${company.id}`, company.id),
      ),
    )
    const missingCompanyIndex = companyStates.findIndex(
      (state) => state === null,
    )
    if (missingCompanyIndex !== -1) {
      const company = workspace.accounting.companies[missingCompanyIndex]
      throw new Error(
        `Manca company-${company.id}.json per ${company.name}.`,
      )
    }
    return mergeCompanyStates(workspace, companyStates as AppState[])
  }

  async save(state: AppState) {
    const activeCompanyId = state.accounting.activeCompanyId
    const company = activeCompanyId
      ? await sealValue(createCompanyState(state, activeCompanyId))
      : null
    const workspace = await this.sealWorkspace(state)
    if (activeCompanyId) {
      await this.saveKey(`company-${activeCompanyId}`, company)
    }
    await this.saveKey('workspace', workspace)
  }

  private sealWorkspace(state: AppState) {
    return sealValue(
      createWorkspaceState(state),
      state.accounting.companies.map((company) => `company-${company.id}`),
    )
  }

  async saveAll(state: AppState) {
    const companies = []
    for (const company of state.accounting.companies) {
      companies.push({
        key: `company-${company.id}`,
        id: company.id,
        content: await sealValue(createCompanyState(state, company.id)),
      })
    }
    const workspace = await this.sealWorkspace(state)
    for (const company of companies) {
      if (!this.revisions.has(company.key)) {
        await this.loadKey(company.key, company.id)
      }
      await this.saveKey(company.key, company.content)
    }
    if (!this.revisions.has('workspace')) await this.loadKey('workspace')
    await this.saveKey('workspace', workspace)
  }

  subscribe(listener: (state: AppState) => void) {
    let cancelled = false
    let loading = false
    let lastUpdatedAt = ''
    const refresh = async () => {
      if (cancelled || loading) return
      loading = true
      try {
        const state = await this.load()
        if (state && state.updatedAt !== lastUpdatedAt) {
          lastUpdatedAt = state.updatedAt
          listener(state)
        }
      } catch {
        return
      } finally {
        loading = false
      }
    }
    const timer = window.setInterval(() => void refresh(), 30_000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }
}

async function destroyMobileDriveKey(key: string) {
  const session = loadMobileDriveSession()
  if (!session) return null
  const url = `${mobileDriveSyncUrl}/v1/storage/${encodeURIComponent(key)}`
  const headers = { Authorization: `Bearer ${session.deviceToken}` }
  const response = await fetch(url, { headers })
  if (!response.ok) return null
  const stored = (await response.json()) as StoredState
  const scrambled = await recoveryScramble(JSON.stringify(stored.content))
  let binary = ''
  for (let index = 0; index < scrambled.length; index += 0x8000) {
    binary += String.fromCharCode(...scrambled.subarray(index, index + 0x8000))
  }
  await fetch(url, {
    method: 'PUT',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      content: btoa(binary),
      expected_revision: stored.revision,
    }),
  }).catch(() => undefined)
  await fetch(url, { method: 'DELETE', headers }).catch(() => undefined)
  return stored.content
}

export async function destroyMobileDriveData(knownKeys: string[] = []) {
  if (!mobileDriveServiceConfigured || !loadMobileDriveSession()) return
  const workspace = await destroyMobileDriveKey('workspace').catch(() => null)
  const plain = workspace as Partial<AppState> | null
  const keys = new Set([
    ...knownKeys,
    ...(envelopeRefs(workspace) ?? []),
    ...(plain?.accounting?.companies ?? []).map(
      (company) => `company-${company.id}`,
    ),
  ])
  await Promise.all(
    [...keys].map((key) => destroyMobileDriveKey(key).catch(() => null)),
  )
  await disconnectMobileDriveSession().catch(() => undefined)
}
