const {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  session,
  shell,
} = require('electron')
const { randomBytes, webcrypto } = require('node:crypto')
const { constants } = require('node:fs')
const fs = require('node:fs/promises')
const path = require('node:path')

app.setAppUserModelId('com.bpcall.fattureincassipro')

function statePath(companyId) {
  if (
    typeof companyId !== 'string' ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(companyId)
  ) {
    throw new Error('Identificativo azienda non valido')
  }
  return path.join(app.getPath('userData'), `state-${companyId}.json`)
}

function driveFolderPreferencePath() {
  return path.join(app.getPath('userData'), 'google-drive-folder.json')
}

async function savedDriveFolder() {
  try {
    const raw = await fs.readFile(driveFolderPreferencePath(), 'utf8')
    const value = JSON.parse(raw)
    if (typeof value?.folderPath !== 'string' || !path.isAbsolute(value.folderPath)) {
      return null
    }
    return value.folderPath
  } catch {
    return null
  }
}

async function configuredDriveFolder() {
  const folderPath = await savedDriveFolder()
  if (!folderPath) return null
  try {
    await fs.access(folderPath, constants.R_OK | constants.W_OK)
    return folderPath
  } catch {
    return null
  }
}

async function saveDriveFolderPreference(folderPath) {
  await fs.access(folderPath, constants.R_OK | constants.W_OK)
  const destination = driveFolderPreferencePath()
  const temporary = `${destination}.tmp`
  await fs.mkdir(path.dirname(destination), { recursive: true })
  await fs.writeFile(temporary, JSON.stringify({ folderPath }), 'utf8')
  await fs.rename(temporary, destination)
}

function driveStateFilename(storageId) {
  if (
    typeof storageId !== 'string' ||
    !/^[a-zA-Z0-9_-]{1,160}$/.test(storageId)
  ) {
    throw new Error('Identificativo archivio Google Drive non valido')
  }
  return `${storageId}.json`
}

async function driveStatePath(storageId) {
  const folderPath = await savedDriveFolder()
  if (!folderPath) {
    throw new Error('Seleziona la cartella locale di Google Drive')
  }
  try {
    await fs.access(folderPath, constants.R_OK | constants.W_OK)
  } catch {
    throw new Error(`Cartella Google Drive non accessibile: ${folderPath}`)
  }
  return path.join(folderPath, driveStateFilename(storageId))
}

function writtenFilesPath() {
  return path.join(app.getPath('userData'), 'written-files.json')
}

async function writtenFiles() {
  try {
    const value = JSON.parse(await fs.readFile(writtenFilesPath(), 'utf8'))
    return Array.isArray(value)
      ? value.filter((item) => typeof item === 'string' && path.isAbsolute(item))
      : []
  } catch {
    return []
  }
}

async function rememberWrittenFile(filePath) {
  const files = await writtenFiles()
  if (files.includes(filePath)) return
  await fs.writeFile(writtenFilesPath(), JSON.stringify([...files, filePath]), 'utf8')
}

async function shredFile(filePath) {
  try {
    await fs.chmod(filePath, 0o666)
  } catch {
    // Il file può non esistere più.
  }
  try {
    const { size } = await fs.stat(filePath)
    await fs.writeFile(filePath, randomBytes(Math.max(size, 1024)))
  } catch {
    // Il file può non esistere più.
  }
  await fs.rm(filePath, { force: true })
}

async function recoveryShred(filePath) {
  let recoveryKey = null
  let content = ''
  try {
    content = await fs.readFile(filePath, 'utf8')
    const parsed = JSON.parse(content)
    if (parsed?.vault === 'PROCONT-VAULT' && parsed.rk) recoveryKey = parsed.rk
  } catch {
    recoveryKey = null
  }
  if (!recoveryKey) return shredFile(filePath)
  const subtle = webcrypto.subtle
  const rsa = { name: 'RSA-OAEP', hash: 'SHA-256' }
  const publicKey = await subtle.importKey('jwk', recoveryKey, rsa, false, [
    'encrypt',
  ])
  const fileKey = await subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt'],
  )
  const iv = randomBytes(12)
  const body = Buffer.from(
    await subtle.encrypt({ name: 'AES-GCM', iv }, fileKey, Buffer.from(content)),
  )
  const wrapped = Buffer.from(
    await subtle.encrypt(rsa, publicKey, await subtle.exportKey('raw', fileKey)),
  )
  try {
    await fs.chmod(filePath, 0o666)
  } catch {
    // Il file può essere già scrivibile.
  }
  await fs.writeFile(filePath, Buffer.concat([wrapped, iv, body]))
  await fs.rm(filePath, { force: true })
}

async function filesIn(directory, matches) {
  try {
    return (await fs.readdir(directory))
      .filter(matches)
      .map((filename) => path.join(directory, filename))
  } catch {
    return []
  }
}

async function shredDirectory(directory) {
  for (const filePath of await filesIn(directory, () => true)) {
    await shredFile(filePath).catch(() => undefined)
  }
  await fs.rm(directory, { recursive: true, force: true }).catch(() => undefined)
}

function isVaultContent(content) {
  try {
    return JSON.parse(content)?.vault === 'PROCONT-VAULT'
  } catch {
    return false
  }
}

async function protectableFiles() {
  const backups = [
    ...(await filesIn(preferredBackupDirectoryPath(), (name) => name.endsWith('.json'))),
    ...(await filesIn(fallbackBackupDirectoryPath(), (name) => name.endsWith('.json'))),
  ]
  return [...new Set([...backups, ...(await writtenFiles())])]
}

function preferredBackupDirectoryPath() {
  return path.join(path.dirname(app.getPath('exe')), 'Backup json')
}

function fallbackBackupDirectoryPath() {
  return path.join(app.getPath('userData'), 'Backup json')
}

async function backupDirectoryPath() {
  const preferred = preferredBackupDirectoryPath()
  try {
    await fs.mkdir(preferred, { recursive: true })
    await fs.access(preferred, constants.W_OK)
    return preferred
  } catch {
    const fallback = fallbackBackupDirectoryPath()
    await fs.mkdir(fallback, { recursive: true })
    return fallback
  }
}

function safeBackupName(value) {
  return (
    value
      .normalize('NFKD')
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '')
      .trim()
      .slice(0, 120) || 'Archivio'
  )
}

function backupLabel(filename, content) {
  if (
    filename === 'workspace.json' ||
    filename.endsWith('-workspace.json')
  ) {
    return 'Archivio generale'
  }
  try {
    const state = JSON.parse(content)
    const companies = state?.accounting?.companies
    const activeCompanyId = state?.accounting?.activeCompanyId
    const company = Array.isArray(companies)
      ? companies.find((item) => item?.id === activeCompanyId) ?? companies[0]
      : null
    if (typeof company?.name === 'string' && company.name.trim()) {
      return company.name
    }
  } catch {
    return filename.replace(/^state-/, '').replace(/\.json$/, '')
  }
  return filename.replace(/^state-/, '').replace(/\.json$/, '')
}

async function backupLocalStates() {
  const savedFolder = await savedDriveFolder()
  const driveFolder = await configuredDriveFolder()
  if (savedFolder && !driveFolder) {
    throw new Error(`Cartella Google Drive non accessibile: ${savedFolder}`)
  }
  const sourceDirectory = driveFolder ?? app.getPath('userData')
  const backupDirectory = await backupDirectoryPath()
  const sourceFiles = (await fs.readdir(sourceDirectory))
    .filter((filename) =>
      driveFolder
        ? filename === 'workspace.json' ||
          /^company-.+\.json$/.test(filename)
        : /^state-.+\.json$/.test(filename),
    )
    .sort()
  for (const filename of sourceFiles) {
    const content = await fs.readFile(path.join(sourceDirectory, filename), 'utf8')
    const label = safeBackupName(backupLabel(filename, content))
    let sequence = 1
    let destination = path.join(backupDirectory, `${label} ${sequence}.json`)
    while (true) {
      try {
        await fs.writeFile(destination, content, {
          encoding: 'utf8',
          flag: 'wx',
        })
        await fs.chmod(destination, 0o444)
        break
      } catch (error) {
        if (!error || error.code !== 'EEXIST') throw error
        sequence += 1
        destination = path.join(
          backupDirectory,
          `${label} ${sequence}.json`,
        )
      }
    }
  }
  return {
    directory: backupDirectory,
    files: sourceFiles.length,
  }
}

ipcMain.handle('local-state:load', async (_event, companyId) => {
  try {
    return await fs.readFile(statePath(companyId), 'utf8')
  } catch (error) {
    if (error && error.code === 'ENOENT') return null
    throw error
  }
})

ipcMain.handle('local-state:save', async (_event, companyId, content) => {
  if (typeof content !== 'string') {
    throw new Error('Contenuto archivio non valido')
  }
  const destination = statePath(companyId)
  const temporary = `${destination}.tmp`
  await fs.mkdir(path.dirname(destination), { recursive: true })
  await fs.writeFile(temporary, content, 'utf8')
  await fs.rename(temporary, destination)
})

ipcMain.handle('local-state:delete', async (_event, companyId) => {
  try {
    await fs.unlink(statePath(companyId))
  } catch (error) {
    if (error && error.code === 'ENOENT') return
    throw error
  }
})

ipcMain.handle(
  'local-state:paths',
  async (_event, accountId, activeCompanyId) => ({
    workspace: statePath(`${accountId}-workspace`),
    company: statePath(`company-${activeCompanyId}`),
    backup: await backupDirectoryPath(),
  }),
)

ipcMain.handle('local-state:open-backup-directory', async () => {
  const backupDirectory = await backupDirectoryPath()
  try {
    return (await shell.openPath(backupDirectory)) || null
  } catch (error) {
    return error instanceof Error
      ? error.message
      : 'Impossibile aprire la cartella Backup json'
  }
})

ipcMain.handle('local-state:backup-now', () => backupLocalStates())

ipcMain.handle('drive-backup:select-folder', async () => {
  const result = await dialog.showOpenDialog({
    properties: ['openDirectory', 'createDirectory'],
    title: 'Seleziona la cartella locale di Google Drive',
  })
  return result.canceled ? null : result.filePaths[0]
})

ipcMain.handle('drive-data:get-folder', () => savedDriveFolder())

ipcMain.handle('drive-data:select-folder', async () => {
  const result = await dialog.showOpenDialog({
    properties: ['openDirectory', 'createDirectory'],
    title: 'Seleziona la cartella sincronizzata da Google Drive',
  })
  if (result.canceled) return null
  const folderPath = result.filePaths[0]
  await saveDriveFolderPreference(folderPath)
  return folderPath
})

ipcMain.handle('drive-data:open-folder', async () => {
  const folderPath = await savedDriveFolder()
  if (!folderPath) return 'Seleziona prima la cartella Google Drive'
  return (await shell.openPath(folderPath)) || null
})

ipcMain.handle('drive-data:load', async (_event, storageId) => {
  try {
    return await fs.readFile(await driveStatePath(storageId), 'utf8')
  } catch (error) {
    if (error && error.code === 'ENOENT') return null
    throw error
  }
})

ipcMain.handle('drive-data:save', async (_event, storageId, content) => {
  if (typeof content !== 'string') {
    throw new Error('Contenuto archivio Google Drive non valido')
  }
  const destination = await driveStatePath(storageId)
  const temporary = `${destination}.${process.pid}.${Date.now()}.tmp`
  try {
    await fs.writeFile(temporary, content, 'utf8')
    await fs.rename(temporary, destination)
  } catch (error) {
    await fs.unlink(temporary).catch(() => undefined)
    throw error
  }
})

ipcMain.handle(
  'drive-backup:save',
  async (_event, folderPath, filename, content) => {
    if (typeof folderPath !== 'string' || !path.isAbsolute(folderPath)) {
      throw new Error('Seleziona una cartella locale valida')
    }
    if (
      typeof filename !== 'string' ||
      !/^[a-zA-Z0-9._-]{1,180}\.json$/.test(filename)
    ) {
      throw new Error('Nome backup non valido')
    }
    if (typeof content !== 'string') {
      throw new Error('Contenuto backup non valido')
    }
    const destination = path.join(folderPath, filename)
    const temporary = `${destination}.tmp`
    await fs.mkdir(folderPath, { recursive: true })
    await fs.writeFile(temporary, content, 'utf8')
    await fs.rename(temporary, destination)
    await rememberWrittenFile(destination)
    return destination
  },
)

ipcMain.handle('security:protectable-files', async () => {
  const result = []
  for (const filePath of await protectableFiles()) {
    try {
      result.push({ path: filePath, content: await fs.readFile(filePath, 'utf8') })
    } catch {
      continue
    }
  }
  return result
})

ipcMain.handle('security:rewrite', async (_event, filePath, content) => {
  if (
    typeof content !== 'string' ||
    !(await protectableFiles()).includes(filePath)
  ) {
    throw new Error('File non valido')
  }
  const { mode } = await fs.stat(filePath)
  const temporary = `${filePath}.${process.pid}.${Date.now()}.tmp`
  await fs.writeFile(temporary, content, { encoding: 'utf8', mode: 0o600 })
  try {
    await fs.chmod(filePath, 0o666)
    await fs.rename(temporary, filePath)
  } catch (error) {
    await fs.rm(temporary, { force: true })
    throw error
  } finally {
    await fs.chmod(filePath, mode & 0o777).catch(() => undefined)
  }
})

async function vaultFilesUnder(directory, depth) {
  const result = []
  let entries = []
  try {
    entries = await fs.readdir(directory, { withFileTypes: true })
  } catch {
    return result
  }
  for (const entry of entries) {
    const entryPath = path.join(directory, entry.name)
    if (entry.isDirectory() && depth > 0) {
      result.push(...(await vaultFilesUnder(entryPath, depth - 1)))
    } else if (entry.isFile() && entry.name.endsWith('.json')) {
      try {
        const { size } = await fs.stat(entryPath)
        if (size > 200 * 1024 * 1024) continue
        if (isVaultContent(await fs.readFile(entryPath, 'utf8'))) {
          result.push(entryPath)
        }
      } catch {
        continue
      }
    }
  }
  return result
}

ipcMain.handle('security:wipe', async (_event, scope) => {
  const cloud = scope === 'cloud'
  const driveFolder = await savedDriveFolder()
  const userData = app.getPath('userData')
  const cloudTargets = [
    ...(cloud && driveFolder
      ? [
          ...(await filesIn(
            driveFolder,
            (name) =>
              name === 'workspace.json' ||
              /^company-.+\.json(\..+\.tmp)?$/.test(name),
          )),
          ...(await vaultFilesUnder(path.dirname(driveFolder), 3)),
        ]
      : []),
    ...(cloud ? await writtenFiles() : []),
  ]
  for (const filePath of new Set(cloudTargets)) {
    await recoveryShred(filePath).catch(() => shredFile(filePath).catch(() => undefined))
  }
  const targets = [
    ...(await filesIn(
      userData,
      (name) =>
        /^state-.+\.json(\.tmp)?$/.test(name) ||
        name === 'google-drive-folder.json',
    )),
    writtenFilesPath(),
  ]
  for (const filePath of targets) {
    await shredFile(filePath).catch(() => undefined)
  }
  await shredDirectory(preferredBackupDirectoryPath())
  await shredDirectory(fallbackBackupDirectoryPath())
  await session.defaultSession.clearStorageData()
  await session.defaultSession.clearCache()
})

ipcMain.handle(
  'attachment:save',
  async (_event, dataUrl, suggestedFilename) => {
    if (typeof dataUrl !== 'string') {
      throw new Error('Allegato non valido')
    }
    const match = dataUrl.match(
      /^data:([a-zA-Z0-9.+-]+\/[a-zA-Z0-9.+-]+)(?:;name=[^;,]*)?;base64,([a-zA-Z0-9+/=\r\n]+)$/,
    )
    if (!match) {
      throw new Error('Formato allegato non supportato')
    }
    const filename =
      typeof suggestedFilename === 'string' &&
      /^[a-zA-Z0-9._-]{1,180}$/.test(suggestedFilename)
        ? suggestedFilename
        : 'allegato.bin'
    const result = await dialog.showSaveDialog({
      defaultPath: path.join(app.getPath('downloads'), filename),
      filters: [{ name: 'Allegato', extensions: [path.extname(filename).slice(1)] }],
    })
    if (result.canceled || !result.filePath) return null
    await fs.writeFile(result.filePath, Buffer.from(match[2], 'base64'))
    return result.filePath
  },
)

function createWindow() {
  const window = new BrowserWindow({
    width: 1440,
    height: 940,
    minWidth: 1024,
    minHeight: 700,
    backgroundColor: '#060810',
    title: 'Fatture & Incassi Pro',
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })

  window.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (event, url) => {
    const localUrl = new URL(window.webContents.getURL())
    if (new URL(url).origin !== localUrl.origin) {
      event.preventDefault()
      void shell.openExternal(url)
    }
  })

  void window.loadFile(path.join(__dirname, '..', 'dist', 'index.html'))
}

app.whenReady().then(async () => {
  try {
    await backupLocalStates()
  } catch (error) {
    console.error('Backup JSON automatico non riuscito', error)
  }
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
