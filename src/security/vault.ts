import { createRecoveryKeys } from './recovery'

const VAULT_TAG = 'PROCONT-VAULT'
const META_KEY = 'fip:vault'
const ATTEMPTS_KEY = 'fip:vault-attempts'
const CHECK_TEXT = 'procont-vault-ok'
const ITERATIONS = 600_000
export const MAX_PASSWORD_ATTEMPTS = 2

export interface VaultEnvelope {
  vault: typeof VAULT_TAG
  v: 1
  kdf: 'PBKDF2-SHA256'
  iterations: number
  salt: string
  iv: string
  data: string
  refs?: string[]
  rk?: JsonWebKey
}

export type WipeScope = 'local' | 'cloud'
export type UnlockResult = 'ok' | 'wrong' | `exhausted-${WipeScope}`

export interface VaultSnapshot {
  protected: boolean
  unlocked: boolean
  requesting: boolean
  archive: boolean
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const keys = new Map<string, CryptoKey>()
const archiveKeys = new Map<string, CryptoKey>()
let activeSalt: string | null = null
let activeRecovery: JsonWebKey | null = null
let pending: {
  envelope: VaultEnvelope
  archive: boolean
  promise: Promise<void>
  resolve: () => void
  reject: (error: Error) => void
} | null = null
const listeners = new Set<() => void>()
let snapshot: VaultSnapshot = readSnapshot()

function readSnapshot(): VaultSnapshot {
  const meta = readMeta()
  return {
    protected: meta !== null,
    unlocked: activeSalt !== null && keys.has(activeSalt),
    requesting: pending !== null,
    archive: pending?.archive ?? false,
  }
}

function emit() {
  snapshot = readSnapshot()
  listeners.forEach((listener) => listener())
}

export function subscribeVault(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getVaultSnapshot() {
  return snapshot
}

function toBase64(bytes: Uint8Array) {
  let binary = ''
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000))
  }
  return btoa(binary)
}

function fromBase64(value: string) {
  return Uint8Array.from(atob(value), (character) => character.charCodeAt(0))
}

export function isVaultEnvelope(value: unknown): value is VaultEnvelope {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<VaultEnvelope>
  return (
    candidate.vault === VAULT_TAG &&
    typeof candidate.salt === 'string' &&
    typeof candidate.iv === 'string' &&
    typeof candidate.data === 'string' &&
    typeof candidate.iterations === 'number'
  )
}

function readMeta(): VaultEnvelope | null {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(META_KEY) ?? 'null')
    return isVaultEnvelope(parsed) ? parsed : null
  } catch {
    return null
  }
}

async function deriveKey(password: string, salt: string, iterations: number) {
  const base = await crypto.subtle.importKey(
    'raw',
    encoder.encode(password.normalize('NFC')),
    'PBKDF2',
    false,
    ['deriveKey'],
  )
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: fromBase64(salt),
      iterations,
    },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

async function encryptWith(
  key: CryptoKey,
  salt: string,
  plain: string,
  refs?: string[],
): Promise<VaultEnvelope> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const data = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    encoder.encode(plain),
  )
  return {
    vault: VAULT_TAG,
    v: 1,
    kdf: 'PBKDF2-SHA256',
    iterations: ITERATIONS,
    salt,
    iv: toBase64(iv),
    data: toBase64(new Uint8Array(data)),
    ...(refs ? { refs } : {}),
    ...(activeRecovery ? { rk: activeRecovery } : {}),
  }
}

async function decryptWith(key: CryptoKey, envelope: VaultEnvelope) {
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromBase64(envelope.iv) },
    key,
    fromBase64(envelope.data),
  )
  return decoder.decode(plain)
}

function failedAttempts() {
  const value = Number(localStorage.getItem(ATTEMPTS_KEY))
  return Number.isFinite(value) && value > 0 ? value : 0
}

function recordFailure(scope: WipeScope): UnlockResult {
  const attempts = failedAttempts() + 1
  localStorage.setItem(ATTEMPTS_KEY, String(attempts))
  return attempts >= MAX_PASSWORD_ATTEMPTS ? `exhausted-${scope}` : 'wrong'
}

async function adopt(key: CryptoKey, salt: string, recovery?: JsonWebKey) {
  keys.set(salt, key)
  activeSalt = salt
  if (recovery) activeRecovery = recovery
  localStorage.setItem(
    META_KEY,
    JSON.stringify(await encryptWith(key, salt, CHECK_TEXT)),
  )
  localStorage.removeItem(ATTEMPTS_KEY)
}

export function passwordProblem(password: string) {
  if (password.length < 10) return 'Usa almeno 10 caratteri.'
  if (!/\p{L}/u.test(password) || !/\d/.test(password)) {
    return 'Usa lettere e numeri.'
  }
  return null
}

export async function setVaultPassword(password: string) {
  const problem = passwordProblem(password)
  if (problem) throw new Error(problem)
  let privateText: string | null = null
  if (!activeRecovery) {
    const recovery = await createRecoveryKeys()
    activeRecovery = recovery.publicKey
    privateText = recovery.privateText
  }
  const salt = toBase64(crypto.getRandomValues(new Uint8Array(16)))
  await adopt(await deriveKey(password, salt, ITERATIONS), salt)
  emit()
  return privateText
}

export async function submitVaultPassword(
  password: string,
): Promise<UnlockResult> {
  const meta = readMeta()
  const target = pending?.envelope ?? meta
  if (!target) return 'ok'
  const archive = pending?.archive ?? false
  let key: CryptoKey
  try {
    key = await deriveKey(password, target.salt, target.iterations)
    await decryptWith(key, target)
  } catch {
    if (archive) return 'wrong'
    return recordFailure(pending && !meta ? 'cloud' : 'local')
  }
  if (archive) archiveKeys.set(target.salt, key)
  else await adopt(key, target.salt, target.rk)
  const request = pending
  pending = null
  request?.resolve()
  emit()
  return 'ok'
}

export function disableVault() {
  if (!activeSalt) throw new Error('Archivio protetto bloccato')
  activeSalt = null
  activeRecovery = null
  localStorage.removeItem(META_KEY)
  localStorage.removeItem(ATTEMPTS_KEY)
  emit()
}

export function lockVault() {
  keys.clear()
  archiveKeys.clear()
  activeRecovery = null
  activeSalt = null
  emit()
}

function requestUnlock(envelope: VaultEnvelope, archive: boolean) {
  if (pending) return pending.promise
  let resolve = () => undefined as void
  let reject: (error: Error) => void = () => undefined
  const promise = new Promise<void>((done, fail) => {
    resolve = done
    reject = fail
  })
  pending = { envelope, archive, promise, resolve, reject }
  emit()
  return promise
}

export function cancelVaultRequest() {
  const request = pending
  if (!request?.archive) return
  pending = null
  request.reject(new Error('Archivio protetto da un\'altra password'))
  emit()
}

export async function sealText(plain: string, refs?: string[]) {
  if (!activeSalt) {
    if (readMeta()) throw new Error('Archivio protetto bloccato')
    return plain
  }
  const key = keys.get(activeSalt)
  if (!key) throw new Error('Archivio protetto bloccato')
  return JSON.stringify(await encryptWith(key, activeSalt, plain, refs))
}

export async function sealValue<Value>(value: Value, refs?: string[]) {
  if (!activeSalt && !readMeta()) return value
  return JSON.parse(await sealText(JSON.stringify(value), refs)) as VaultEnvelope
}

function knownKey(salt: string, archive: boolean) {
  return keys.get(salt) ?? (archive ? archiveKeys.get(salt) : undefined)
}

export async function openEnvelope(envelope: VaultEnvelope, archive = false) {
  while (!knownKey(envelope.salt, archive)) {
    await requestUnlock(envelope, archive)
  }
  return decryptWith(knownKey(envelope.salt, archive)!, envelope)
}

export async function openValue(value: unknown): Promise<unknown> {
  if (!isVaultEnvelope(value)) return value
  return JSON.parse(await openEnvelope(value))
}

function parseEnvelope(raw: string) {
  if (!raw.trimStart().startsWith('{')) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    return isVaultEnvelope(parsed) ? parsed : null
  } catch {
    return null
  }
}

export async function openText(raw: string) {
  const envelope = parseEnvelope(raw)
  return envelope ? openEnvelope(envelope) : raw
}

export async function openArchiveText(raw: string) {
  const envelope = parseEnvelope(raw)
  return envelope ? openEnvelope(envelope, true) : raw
}

export async function openKnownText(raw: string) {
  const envelope = parseEnvelope(raw)
  if (!envelope) return raw
  const key = knownKey(envelope.salt, true)
  return key ? decryptWith(key, envelope) : null
}

export function envelopeRefs(raw: unknown) {
  try {
    const value = typeof raw === 'string' ? JSON.parse(raw) : raw
    return isVaultEnvelope(value) ? value.refs ?? [] : null
  } catch {
    return null
  }
}
