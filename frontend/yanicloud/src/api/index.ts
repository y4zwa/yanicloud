import type { BannerFit, BannerInfo, BannerPosition } from '@/utils/banner'

export type HeroMode = 'banner' | 'stats'
export type ProgressStyle = 'wavy' | 'flat'

export interface User {
  id: number
  username: string
  quotaBytes: number
  isAdmin: boolean
  banner: boolean
  bannerFit?: BannerFit
  bannerPosition?: BannerPosition
  bannerZoom?: number
  bannerCrop?: string | null
  /** null — пользователь ещё не выбирал акцентную тему */
  accentId?: string | null
  /** Что показывать справа на главной: баннер или мониторинг сервера (только админ). */
  heroMode?: HeroMode
  /** Форма индикатора нагрузки: живая волна или ровная полоска. */
  progressStyle?: ProgressStyle
}

export interface AdminUser {
  id: number
  username: string
  quotaBytes: number
  isAdmin: boolean
  used: number
  createdAt: number
  storagePath?: string | null
  migration?: Migration | null
}

export interface AdminSettings {
  defaultQuota: number
  storageDir: string
  storageAvailable: boolean
  trashRetentionDays: number
  lyricsOnline: boolean
  diskTotal: number
  diskFree: number
  userCount: number
}

export interface AdminDisk {
  path: string
  total: number
  free: number
  current: boolean
  device: string | null
}

export interface Migration {
  userId: number
  status: 'preparing' | 'copying' | 'verifying' | 'switching' | 'resyncing' | 'cleaning' | 'done' | 'failed'
  active: boolean
  fromDir: string | null
  toDir: string | null
  totalBytes: number
  copiedBytes: number
  progress: number | null
  error: string | null
  backupDir: string | null
  startedAt: number | null
  finishedAt: number | null
}

export interface NodeItem {
  id: string
  parentId: string | null
  name: string
  type: 'file' | 'folder'
  size: number
  mimeType: string | null
  isFavorite: boolean
  deletedAt: number | null
  createdAt: number
  updatedAt: number
  items?: number
}

export interface StorageInfo {
  used: number
  quota: number
  /** Ёмкость пользователя: квота или (для безлимита) свободно на диске + его файлы. */
  capacity: number
  /** Сколько пользователь может добавить прямо сейчас. */
  remaining: number
  percent: number
  dir?: string
  available: boolean
  diskTotal: number
  diskFree: number
  reservedByOthers: number
  availableTotal: number
}

export type FileMetadata = Record<string, any>

export interface FileDetails extends NodeItem {
  kind: string
  metadata: FileMetadata
}

export interface ServerStats {
  hostname: string
  uptime: number
  cpu: {
    cores: number
    physicalCores?: number
    threads?: number
    load1: number
    load5: number
    load15: number
    percent: number
    source?: 'load' | 'proc'
    /** Текущая частота в МГц и температура пакета, если сервер их отдаёт. */
    mhz?: number | null
    tempC?: number | null
  }
  memory: {
    total: number
    used: number
    free: number
    percent: number
  }
  disk: {
    path: string
    total: number
    used: number
    free: number
    percent: number
    available: boolean
  }
}

export interface LyricsWord {
  t: number
  text: string
}

export interface LyricsLine {
  t: number | null
  text: string
  w?: LyricsWord[]
}

export interface LyricsResult {
  lines: LyricsLine[]
  synced: boolean
  source: 'lrc' | 'tags' | 'lrclib' | 'none'
}

const TOKEN_KEY = 'yanicloud_token'

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY)
}

export function setToken(token: string): void {
  localStorage.setItem(TOKEN_KEY, token)
}

export function clearToken(): void {
  localStorage.removeItem(TOKEN_KEY)
}

/** Сообщает приложению, что сессия кончилась: оно само покажет экран входа. */
function notifyUnauthorized(): void {
  clearToken()
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('yanicloud:unauthorized'))
}

async function request<T>(path: string, opts: RequestInit = {}): Promise<T> {
  const token = getToken()
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {}
  if (opts.body && !(opts.body instanceof FormData)) {
    headers['Content-Type'] = 'application/json'
  }
  const res = await fetch(path, { ...opts, headers })
  if (res.status === 401) {
    // Не разлогиниваем, если за время запроса уже вошли другим токеном.
    if (getToken() === token) notifyUnauthorized()
    throw new ApiError(401, 'Сессия истекла')
  }
  if (!res.ok) {
    let msg = 'Ошибка запроса'
    try {
      const j = await res.json()
      msg = j.error || j.message || msg
    } catch {
      /* ignore */
    }
    throw new ApiError(res.status, msg)
  }
  return (await res.json()) as T
}

export interface AuthConfig {
  hasUsers: boolean
  registrationOpen: boolean
}

export function getAuthConfig(): Promise<AuthConfig> {
  return request<AuthConfig>('/api/auth/config')
}

export async function register(username: string, password: string): Promise<{ token: string; user: User }> {
  const res = await request<{ token: string; user: User }>('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ username, password }),
  })
  setToken(res.token)
  return res
}

export async function login(username: string, password: string): Promise<{ token: string; user: User }> {
  const res = await request<{ token: string; user: User }>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username, password }),
  })
  setToken(res.token)
  return res
}

export async function me(): Promise<User> {
  const res = await request<{ user: User }>('/api/auth/me')
  return res.user
}

/** Личные настройки аккаунта (акцент и блок на главной живут на сервере, а не в браузере). */
export async function savePreferences(prefs: {
  accentId?: string
  heroMode?: HeroMode
  progressStyle?: ProgressStyle
}): Promise<User> {
  const res = await request<{ user: User }>('/api/auth/preferences', {
    method: 'PATCH',
    body: JSON.stringify(prefs),
  })
  return res.user
}

export async function listFiles(parentId?: string | null): Promise<NodeItem[]> {
  const q = parentId ? `?parent=${encodeURIComponent(parentId)}` : ''
  const res = await request<{ items: NodeItem[] }>(`/api/files${q}`)
  return res.items
}

export async function listFavorites(): Promise<NodeItem[]> {
  const res = await request<{ items: NodeItem[] }>('/api/files/favorites')
  return res.items
}

export async function listRecent(): Promise<NodeItem[]> {
  const res = await request<{ items: NodeItem[] }>('/api/files/recent')
  return res.items
}

export async function listTrash(): Promise<NodeItem[]> {
  const res = await request<{ items: NodeItem[] }>('/api/files/trash')
  return res.items
}

export async function searchFiles(q: string): Promise<NodeItem[]> {
  const res = await request<{ items: NodeItem[] }>(`/api/files/search?q=${encodeURIComponent(q)}`)
  return res.items
}

export async function createFolder(name: string, parentId?: string | null): Promise<NodeItem> {
  return request<NodeItem>('/api/files/folders', {
    method: 'POST',
    body: JSON.stringify({ name, parentId }),
  })
}

export function uploadFiles(
  files: File[],
  parentId: string | null,
  onProgress?: (loaded: number, total: number) => void
): Promise<NodeItem[]> {
  return new Promise((resolve, reject) => {
    const fd = new FormData()
    for (const f of files) fd.append('files', f, f.name)
    const q = parentId ? `?parent=${encodeURIComponent(parentId)}` : ''
    const xhr = new XMLHttpRequest()
    xhr.open('POST', `/api/files/upload${q}`)
    const token = getToken()
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`)
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && onProgress) onProgress(e.loaded, e.total)
    }
    xhr.onload = () => {
      if (xhr.status === 401) {
        if (getToken() === token) notifyUnauthorized()
        reject(new ApiError(401, 'Сессия истекла'))
        return
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText).files || [])
        } catch {
          resolve([])
        }
      } else {
        let msg = 'Ошибка загрузки'
        try {
          msg = JSON.parse(xhr.responseText).error || msg
        } catch {
          /* ignore */
        }
        reject(new ApiError(xhr.status, msg))
      }
    }
    xhr.onerror = () => reject(new ApiError(0, 'Сетевая ошибка'))
    xhr.send(fd)
  })
}

export async function downloadFile(node: NodeItem): Promise<void> {
  const res = await request<{ url: string }>(`/api/files/${node.id}/download-url`, {
    method: 'POST',
  })
  const a = document.createElement('a')
  a.href = res.url
  a.download = node.name
  document.body.appendChild(a)
  a.click()
  a.remove()
}

export async function renameNode(id: string, name: string): Promise<NodeItem> {
  return request<NodeItem>(`/api/files/${id}`, { method: 'PATCH', body: JSON.stringify({ name }) })
}

export async function setFavorite(id: string, isFavorite: boolean): Promise<NodeItem> {
  return request<NodeItem>(`/api/files/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ isFavorite }),
  })
}

export async function setHiddenRecent(id: string, hidden: boolean): Promise<NodeItem> {
  return request<NodeItem>(`/api/files/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ hiddenRecent: hidden }),
  })
}

export async function moveNode(id: string, parentId: string | null): Promise<NodeItem> {
  return request<NodeItem>(`/api/files/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ parentId }),
  })
}

export async function trashNode(id: string): Promise<void> {
  await request(`/api/files/${id}`, { method: 'DELETE' })
}

export async function deleteNodePermanent(id: string): Promise<void> {
  await request(`/api/files/${id}/permanent`, { method: 'DELETE' })
}

export async function restoreNode(id: string): Promise<void> {
  await request(`/api/files/${id}/restore`, { method: 'POST' })
}

export async function emptyTrash(): Promise<void> {
  await request('/api/files/trash', { method: 'DELETE' })
}

export async function getStorage(): Promise<StorageInfo> {
  return request<StorageInfo>('/api/storage')
}

export async function getStreamUrl(id: string): Promise<string> {
  const res = await request<{ url: string }>(`/api/files/${id}/stream-url`, { method: 'POST' })
  return res.url
}

export async function getFileDetails(id: string): Promise<FileDetails> {
  return request<FileDetails>(`/api/files/${id}/details`)
}

export async function getLyrics(id: string): Promise<LyricsResult> {
  return request<LyricsResult>(`/api/files/${id}/lyrics`)
}

export async function getCoverUrl(id: string): Promise<string> {
  const res = await request<{ url: string }>(`/api/files/${id}/cover-url`, { method: 'POST' })
  return res.url
}

export async function getThumbUrls(ids: string[]): Promise<Record<string, string>> {
  const res = await request<{ urls: Record<string, string> }>('/api/files/thumb-urls', {
    method: 'POST',
    body: JSON.stringify({ ids }),
  })
  return res.urls
}

export async function fetchTextPreview(url: string): Promise<string> {
  const token = getToken()
  const res = await fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
  if (res.status === 401) {
    if (getToken() === token) notifyUnauthorized()
    throw new ApiError(401, 'Сессия истекла')
  }
  if (!res.ok) throw new ApiError(res.status, 'Ошибка загрузки')
  return res.text()
}

export async function adminListUsers(): Promise<AdminUser[]> {
  const res = await request<{ users: AdminUser[] }>('/api/admin/users')
  return res.users
}

export async function adminCreateUser(data: {
  username: string
  password: string
  quotaBytes?: number | null
  isAdmin?: boolean
}): Promise<AdminUser> {
  const res = await request<{ user: AdminUser }>('/api/admin/users', {
    method: 'POST',
    body: JSON.stringify(data),
  })
  return res.user
}

export async function adminUpdateUser(
  id: number,
  data: {
    quotaBytes?: number | null
    isAdmin?: boolean
    password?: string
    storagePath?: string | null
  }
): Promise<{ user: AdminUser; migration: Migration | null }> {
  return request(`/api/admin/users/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(data),
  })
}

export async function adminDeleteUser(id: number): Promise<void> {
  await request(`/api/admin/users/${id}`, { method: 'DELETE' })
}

export async function adminGetSettings(): Promise<AdminSettings> {
  return request<AdminSettings>('/api/admin/settings')
}

export async function adminGetUserMigration(id: number): Promise<Migration | null> {
  const res = await request<{ migration: Migration | null }>(`/api/admin/users/${id}/migration`)
  return res.migration
}

export async function adminUpdateSettings(data: {
  defaultQuota?: number | null
  storageDir?: string
  lyricsOnline?: boolean
}): Promise<AdminSettings> {
  return request<AdminSettings>('/api/admin/settings', {
    method: 'PUT',
    body: JSON.stringify(data),
  })
}

export async function adminGetDisks(): Promise<AdminDisk[]> {
  const res = await request<{ disks: AdminDisk[] }>('/api/admin/disks')
  return res.disks
}

export async function getServerStats(): Promise<ServerStats> {
  return request<ServerStats>('/api/admin/server-stats')
}

export async function listPins(): Promise<NodeItem[]> {
  const res = await request<{ items: NodeItem[] }>('/api/pins')
  return res.items
}

export async function pinNode(id: string): Promise<void> {
  await request(`/api/pins/${id}`, { method: 'POST' })
}

export async function unpinNode(id: string): Promise<void> {
  await request(`/api/pins/${id}`, { method: 'DELETE' })
}

export async function getBannerInfo(): Promise<BannerInfo> {
  return request<BannerInfo>('/api/banner-url', { method: 'POST' })
}

export async function uploadBanner(file: File): Promise<void> {
  const fd = new FormData()
  fd.append('banner', file, file.name)
  await request('/api/banner', { method: 'PUT', body: fd })
}

export async function updateBannerSettings(settings: {
  fit: BannerFit
  position: BannerPosition
  zoom: number
  crop: string | null
}): Promise<void> {
  await request('/api/banner', {
    method: 'PATCH',
    body: JSON.stringify(settings),
  })
}

export async function deleteBanner(): Promise<void> {
  await request('/api/banner', { method: 'DELETE' })
}
