const RSA = { name: 'RSA-OAEP', hash: 'SHA-256' } as const

export async function createRecoveryKeys() {
  const pair = await crypto.subtle.generateKey(
    {
      ...RSA,
      modulusLength: 3072,
      publicExponent: new Uint8Array([1, 0, 1]),
    },
    true,
    ['encrypt', 'decrypt'],
  )
  const publicKey = await crypto.subtle.exportKey('jwk', pair.publicKey)
  const privateKey = new Uint8Array(
    await crypto.subtle.exportKey('pkcs8', pair.privateKey),
  )
  let binary = ''
  privateKey.forEach((byte) => {
    binary += String.fromCharCode(byte)
  })
  const lines = btoa(binary).match(/.{1,64}/g) ?? []
  const privateText = [
    'PROCONT - CHIAVE DI RECUPERO',
    'Tienila su una chiavetta, lontano dal PC. Serve con la password per riaprire',
    'i file su Google Drive nel programma ProCont-Recupero.html.',
    '',
    '-----BEGIN PRIVATE KEY-----',
    ...lines,
    '-----END PRIVATE KEY-----',
    '',
  ].join('\n')
  return { publicKey, privateText }
}

function recoveryKeyOf(raw: string) {
  try {
    const parsed = JSON.parse(raw) as { vault?: string; rk?: JsonWebKey }
    return parsed?.vault === 'PROCONT-VAULT' && parsed.rk ? parsed.rk : null
  } catch {
    return null
  }
}

function randomBytes(size: number) {
  const bytes = new Uint8Array(Math.max(size, 1024))
  for (let offset = 0; offset < bytes.length; offset += 65_536) {
    crypto.getRandomValues(bytes.subarray(offset, offset + 65_536))
  }
  return bytes
}

export async function recoveryScramble(raw: string) {
  const recoveryKey = recoveryKeyOf(raw)
  if (!recoveryKey) return randomBytes(raw.length)
  const publicKey = await crypto.subtle.importKey(
    'jwk',
    recoveryKey,
    RSA,
    false,
    ['encrypt'],
  )
  const fileKey = await crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt'],
  )
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const body = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      fileKey,
      new TextEncoder().encode(raw),
    ),
  )
  const wrapped = new Uint8Array(
    await crypto.subtle.encrypt(
      RSA,
      publicKey,
      await crypto.subtle.exportKey('raw', fileKey),
    ),
  )
  const result = new Uint8Array(wrapped.length + iv.length + body.length)
  result.set(wrapped)
  result.set(iv, wrapped.length)
  result.set(body, wrapped.length + iv.length)
  return result
}
