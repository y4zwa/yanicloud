import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import Database from 'better-sqlite3'
import { config, dbPath, filesDir, cacheDir } from './config.js'

fs.mkdirSync(config.dataDir, { recursive: true })
fs.mkdirSync(filesDir, { recursive: true })
fs.mkdirSync(cacheDir, { recursive: true })

const secretPath = `${config.dataDir}/.jwt-secret`
if (!fs.existsSync(secretPath)) {
  fs.writeFileSync(secretPath, randomBytes(48).toString('hex'), { mode: 0o600 })
}
export const jwtSecret = fs.readFileSync(secretPath, 'utf8').trim()

export const db = new Database(dbPath)
db.pragma('journal_mode = WAL')
db.pragma('foreign_keys = ON')

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    quota_bytes INTEGER NOT NULL DEFAULT ${config.defaultQuota},
    is_admin INTEGER NOT NULL DEFAULT 0,
    banner INTEGER NOT NULL DEFAULT 0,
    token_version INTEGER NOT NULL DEFAULT 0,
    hero_mode TEXT NOT NULL DEFAULT 'banner',
    progress_style TEXT NOT NULL DEFAULT 'wavy',
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS nodes (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    parent_id TEXT,
    name TEXT NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('file', 'folder')),
    size INTEGER NOT NULL DEFAULT 0,
    mime_type TEXT,
    storage_key TEXT,
    is_favorite INTEGER NOT NULL DEFAULT 0,
    hidden_recent INTEGER NOT NULL DEFAULT 0,
    deleted_at INTEGER,
    trash_id TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS pins (
    user_id INTEGER NOT NULL,
    node_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, node_id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (node_id) REFERENCES nodes(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_nodes_user_parent ON nodes(user_id, parent_id);
  CREATE INDEX IF NOT EXISTS idx_nodes_user_deleted ON nodes(user_id, deleted_at);
  CREATE INDEX IF NOT EXISTS idx_nodes_user_fav ON nodes(user_id, is_favorite);
  CREATE INDEX IF NOT EXISTS idx_nodes_user_name ON nodes(user_id, name);
  -- подсчёт детей папки (items в листинге, избранном и закреплённых) ищет по parent_id без user_id:
  -- без этого индекса каждая строка листинга сканирует всю таблицу nodes всех пользователей
  CREATE INDEX IF NOT EXISTS idx_nodes_parent ON nodes(parent_id, deleted_at);
`)

// Migrations
const userCols = db.prepare('PRAGMA table_info(users)').all() as any[]
if (!userCols.some((c) => c.name === 'is_admin')) {
  db.exec('ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0')
}
if (!userCols.some((c) => c.name === 'storage_path')) {
  db.exec('ALTER TABLE users ADD COLUMN storage_path TEXT')
}
if (!userCols.some((c) => c.name === 'banner')) {
  db.exec('ALTER TABLE users ADD COLUMN banner INTEGER NOT NULL DEFAULT 0')
}
// Версия сессии: увеличивается при смене пароля, старые токены перестают действовать.
if (!userCols.some((c) => c.name === 'token_version')) {
  db.exec('ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0')
}
if (!userCols.some((c) => c.name === 'banner_fit')) {
  db.exec("ALTER TABLE users ADD COLUMN banner_fit TEXT NOT NULL DEFAULT 'contain'")
}
if (!userCols.some((c) => c.name === 'banner_position')) {
  db.exec("ALTER TABLE users ADD COLUMN banner_position TEXT NOT NULL DEFAULT '50% 50%'")
}
if (!userCols.some((c) => c.name === 'banner_zoom')) {
  db.exec('ALTER TABLE users ADD COLUMN banner_zoom REAL NOT NULL DEFAULT 1')
}
if (!userCols.some((c) => c.name === 'banner_crop')) {
  db.exec('ALTER TABLE users ADD COLUMN banner_crop TEXT')
}
// NULL = пользователь ещё не выбирал акцентную тему (см. accent-settings.ts)
if (!userCols.some((c) => c.name === 'accent_id')) {
  db.exec('ALTER TABLE users ADD COLUMN accent_id TEXT')
}
// Что показывать справа на главной: баннер или мониторинг сервера (см. hero-settings.ts)
if (!userCols.some((c) => c.name === 'hero_mode')) {
  db.exec("ALTER TABLE users ADD COLUMN hero_mode TEXT NOT NULL DEFAULT 'banner'")
}
// Форма индикатора нагрузки в мониторинге (см. progress-settings.ts)
if (!userCols.some((c) => c.name === 'progress_style')) {
  db.exec("ALTER TABLE users ADD COLUMN progress_style TEXT NOT NULL DEFAULT 'wavy'")
}

const nodeCols = db.prepare('PRAGMA table_info(nodes)').all() as any[]
if (!nodeCols.some((c) => c.name === 'hidden_recent')) {
  db.exec('ALTER TABLE nodes ADD COLUMN hidden_recent INTEGER NOT NULL DEFAULT 0')
}
// Метка «удалено этой операцией»: по ней восстановление папки возвращает только своё поддерево
// и не воскрешает файлы, которые пользователь отправил в корзину раньше и отдельно.
if (!nodeCols.some((c) => c.name === 'trash_id')) {
  db.exec('ALTER TABLE nodes ADD COLUMN trash_id TEXT')
}

// Promote the very first user to admin with unlimited quota if no admin exists yet
const adminRow = db.prepare('SELECT COUNT(*) AS c FROM users WHERE is_admin = 1').get() as any
if (!adminRow?.c) {
  const first = db.prepare('SELECT id FROM users ORDER BY id ASC LIMIT 1').get() as any
  if (first) {
    db.prepare('UPDATE users SET is_admin = 1, quota_bytes = 0 WHERE id = ?').run(first.id)
  }
}

export function getSetting(key: string): string | null {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as any
  return row?.value ?? null
}

export function setSetting(key: string, value: string): void {
  db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, value)
}

export class StorageUnavailableError extends Error {
  readonly code = 'STORAGE_UNAVAILABLE'
  readonly statusCode = 503
  readonly expose = true
  readonly path: string

  constructor(dir: string, cause?: unknown) {
    const reason = cause instanceof Error ? cause.message : String(cause ?? '')
    super(reason ? `Хранилище недоступно: ${dir} (${reason})` : `Хранилище недоступно: ${dir}`)
    this.name = 'StorageUnavailableError'
    this.path = dir
  }
}

const STORAGE_ERROR_CODES = new Set([
  'EIO',
  'ENODEV',
  'ENXIO',
  'EROFS',
  'ESTALE',
  'ETIMEDOUT',
  'EDQUOT',
  'EACCES',
  'EPERM',
  'ENOTDIR',
])

export function isStorageError(err: unknown): boolean {
  if (err instanceof StorageUnavailableError) return true
  const code = (err as any)?.code
  return typeof code === 'string' && STORAGE_ERROR_CODES.has(code)
}

/** Каталоги внутри DATA_DIR (файлы по умолчанию и кэш) сервис создаёт сам. */
function isManagedDir(dir: string): boolean {
  const resolved = path.resolve(dir)
  return resolved === path.resolve(filesDir) || resolved === path.resolve(cacheDir)
}

/**
 * Проверяет, что каталог хранилища доступен.
 *
 * Внешние каталоги (отдельный диск, личный каталог пользователя) здесь НЕ создаются: если диск
 * не смонтирован, пути на нём нет, и `mkdir -p` молча завёл бы пустой каталог на системном диске —
 * новые файлы уходили бы туда, а удаление принимало бы «файла нет» за «уже удалён».
 * Такой каталог создаётся один раз при настройке (создание пользователя, перенос хранилища).
 */
export function ensureStorageDir(dir: string): string {
  try {
    if (isManagedDir(dir)) {
      fs.mkdirSync(dir, { recursive: true })
    } else if (!fs.statSync(dir).isDirectory()) {
      throw new Error('это не каталог')
    }
    return dir
  } catch (err) {
    throw new StorageUnavailableError(dir, err)
  }
}

/** Настроенный каталог хранилища без проверки доступности. Безопасен для чтения настроек. */
export function resolveFilesDir(): string {
  const s = getSetting('storage_dir')
  return s && s.trim() ? s.trim() : filesDir
}

export function getFilesDir(): string {
  return ensureStorageDir(resolveFilesDir())
}

export function getDefaultQuota(): number {
  const s = getSetting('default_quota')
  if (s !== null && s !== '' && !Number.isNaN(Number(s))) return Number(s)
  return config.defaultQuota
}

/**
 * Искать ли тексты песен во внешнем каталоге LRCLIB. Запрос отправляет наружу артиста
 * и название трека, поэтому это настройка: в админке можно выключить, NULL — значение из окружения.
 */
export function lyricsOnlineEnabled(): boolean {
  const s = getSetting('lyrics_online')
  if (s === null) return config.lyricsOnline
  return s === '1'
}

export function reservedQuotaBytes(excludeUserId?: number): number {
  const row = excludeUserId
    ? db
        .prepare('SELECT COALESCE(SUM(quota_bytes), 0) AS s FROM users WHERE quota_bytes > 0 AND id != ?')
        .get(excludeUserId)
    : db.prepare('SELECT COALESCE(SUM(quota_bytes), 0) AS s FROM users WHERE quota_bytes > 0').get()
  return (row as any)?.s ?? 0
}

export function rowToNode(row: any): any {
  if (!row) return null
  return {
    id: row.id,
    userId: row.user_id,
    parentId: row.parent_id,
    name: row.name,
    type: row.type,
    size: row.size,
    mimeType: row.mime_type,
    storageKey: row.storage_key,
    isFavorite: row.is_favorite === 1,
    hiddenRecent: row.hidden_recent === 1,
    deletedAt: row.deleted_at,
    trashId: row.trash_id ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    items: row.items,
  }
}

/** Каталог файлов пользователя без проверки доступности. */
export function resolveUserFilesDir(userId: number): string {
  const row = db.prepare('SELECT storage_path FROM users WHERE id = ?').get(userId) as any
  const own = typeof row?.storage_path === 'string' ? row.storage_path.trim() : ''
  return own || resolveFilesDir()
}

export function getUserFilesDir(userId: number): string {
  return ensureStorageDir(resolveUserFilesDir(userId))
}

export function toPublic(node: any): any {
  if (!node) return null
  // userId наружу не отдаём (он и так известен из сессии), storageKey — это путь на диске,
  // trashId — служебная метка корзины
  const { userId: _userId, storageKey: _storageKey, trashId: _trashId, ...rest } = node
  return rest
}

export function getCacheDir(): string {
  return ensureStorageDir(cacheDir)
}
