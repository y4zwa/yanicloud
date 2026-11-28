import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { FastifyInstance } from 'fastify'
import {
  db,
  setSetting,
  resolveFilesDir,
  resolveUserFilesDir,
  ensureStorageDir,
  getDefaultQuota,
  lyricsOnlineEnabled,
  isStorageError,
} from '../db.js'
import { config } from '../config.js'
import { requireAdmin, fail, userIdOf } from '../auth.js'
import { hashPassword } from '../password.js'
import { deleteUserFiles } from '../nodes.js'
import { diskInfo } from '../disk.js'
import {
  startUserMigration,
  getMigrationJob,
  isMigrationActive,
  forgetMigrationJob,
  serializeMigration,
  moveStorageRoot,
  type MigrationJob,
} from './migrations.js'

const USERNAME_RE = /^[a-zA-Z0-9_.-]{3,32}$/

function serializeUser(r: any) {
  return {
    id: r.id,
    username: r.username,
    isAdmin: r.is_admin === 1,
    quotaBytes: r.quota_bytes,
    storagePath: r.storage_path,
  }
}

/** Убирает каталог, созданный этим запросом, если он так и остался пустым. */
function removeEmptyDir(dir: string | null): void {
  if (!dir) return
  try {
    fs.rmdirSync(dir)
  } catch {
    /* не пустой или уже удалён — не трогаем */
  }
}

interface CpuTimes {
  total: number
  idle: number
}

function readCpuTimes(): CpuTimes | null {
  try {
    const line = fs.readFileSync('/proc/stat', 'utf8').split('\n', 1)[0]
    if (!line.startsWith('cpu ')) return null
    const fields = line.trim().split(/\s+/).slice(1).map(Number)
    if (fields.length < 4 || fields.some((n) => !Number.isFinite(n))) return null
    const total = fields.reduce((sum, n) => sum + n, 0)
    // idle + iowait: оба означают, что процессор не работал
    const idle = fields[3] + (fields[4] ?? 0)
    return { total, idle }
  } catch {
    return null
  }
}

/**
 * Реальная загрузка CPU за короткое окно. Load average на простаивающей машине
 * всегда 0.00 и выглядит как «статистика умерла», поэтому считаем дельту /proc/stat.
 */
async function sampleCpuPercent(): Promise<number | null> {
  const first = readCpuTimes()
  if (!first) return null
  await new Promise((resolve) => setTimeout(resolve, 180))
  const second = readCpuTimes()
  if (!second) return null
  const total = second.total - first.total
  const idle = second.idle - first.idle
  if (total <= 0) return null
  return Math.min(100, Math.max(0, Math.round(((total - idle) / total) * 100)))
}

/** Текущая частота CPU в МГц (средняя по логическим ядрам), если ядро её отдаёт. */
function cpuFrequencyMhz(): number | null {
  try {
    const values = [...fs.readFileSync('/proc/cpuinfo', 'utf8').matchAll(/^cpu MHz\s*:\s*([\d.]+)/gm)]
      .map((m) => Number(m[1]))
      .filter((n) => Number.isFinite(n) && n > 0)
    if (!values.length) return null
    return Math.round(values.reduce((sum, n) => sum + n, 0) / values.length)
  } catch {
    return null
  }
}

/** Температура пакета CPU из thermal_zone (x86_pkg_temp/coretemp), если доступна. */
function cpuTemperatureC(): number | null {
  try {
    for (const zone of fs.readdirSync('/sys/class/thermal')) {
      if (!zone.startsWith('thermal_zone')) continue
      const base = path.join('/sys/class/thermal', zone)
      const type = fs.readFileSync(path.join(base, 'type'), 'utf8').trim().toLowerCase()
      if (!/(x86_pkg_temp|coretemp|cpu|soc)/.test(type)) continue
      const raw = Number(fs.readFileSync(path.join(base, 'temp'), 'utf8').trim())
      if (Number.isFinite(raw) && raw > 0) return Math.round(raw / 1000)
    }
  } catch {
    /* не Linux или thermal недоступен */
  }
  return null
}

/** Физические ядра отдельно от потоков (SMT). На i3-7100T это 2 ядра / 4 потока. */
function physicalCores(logical: number): number {
  try {
    const info = fs.readFileSync('/proc/cpuinfo', 'utf8')
    const pairs = new Set<string>()
    for (const block of info.split('\n\n')) {
      const physical = /^physical id\s*:\s*(.+)$/m.exec(block)?.[1].trim()
      const core = /^core id\s*:\s*(.+)$/m.exec(block)?.[1].trim()
      if (physical !== undefined && core !== undefined) pairs.add(`${physical}:${core}`)
    }
    if (pairs.size > 0) return pairs.size
    const perSocket = [...info.matchAll(/^cpu cores\s*:\s*(\d+)/gm)]
      .map((m) => Number(m[1]))
      .filter((n) => Number.isInteger(n) && n > 0)
    if (perSocket.length > 0) {
      const sockets = new Set([...info.matchAll(/^physical id\s*:\s*(.+)$/gm)].map((m) => m[1].trim()))
      return Math.max(...perSocket) * Math.max(1, sockets.size)
    }
  } catch {
    /* не Linux — считаем по логическим */
  }
  return logical
}

export async function adminRoutes(app: FastifyInstance): Promise<void> {
  // ---------- пользователи ----------

  app.get('/api/admin/users', { preHandler: requireAdmin }, async () => {
    const rows = db
      .prepare(
        `SELECT u.id, u.username, u.storage_path, u.is_admin, u.quota_bytes, u.created_at,
          (SELECT COALESCE(SUM(size), 0) FROM nodes n WHERE n.user_id = u.id AND n.type = 'file' AND n.deleted_at IS NULL) AS used
         FROM users u ORDER BY u.id ASC`
      )
      .all() as any[]
    return {
      users: rows.map((r) => ({
        ...serializeUser(r),
        used: r.used,
        createdAt: r.created_at,
        migration: serializeMigration(getMigrationJob(r.id)),
      })),
    }
  })

  app.post('/api/admin/users', { preHandler: requireAdmin }, async (req, reply) => {
    const body = req.body as any
    const username = String(body?.username ?? '').trim()
    const password = String(body?.password ?? '')
    if (!USERNAME_RE.test(username)) {
      return fail(reply, 400, 'Логин должен быть 3-32 символа (латиница, цифры, _ . -)')
    }
    if (password.length < 6 || password.length > 128) {
      return fail(reply, 400, 'Пароль должен быть от 6 до 128 символов')
    }
    const exists = db.prepare('SELECT id FROM users WHERE username = ?').get(username) as any
    if (exists) return fail(reply, 409, 'Такой пользователь уже существует')

    let quota = getDefaultQuota()
    if (body?.quotaBytes !== undefined && body?.quotaBytes !== null && body?.quotaBytes !== '') {
      quota = Number(body.quotaBytes)
      if (Number.isNaN(quota) || quota < 0) return fail(reply, 400, 'Некорректная квота')
    }
    const isAdmin = body?.isAdmin === true || body?.isAdmin === 1 ? 1 : 0
    const storagePath =
      body?.storagePath && String(body.storagePath).trim() !== '' ? String(body.storagePath).trim() : null
    let createdDir: string | null = null
    if (storagePath) {
      // Личный каталог создаётся здесь, один раз: при работе сервис внешние каталоги сам не создаёт
      // (см. ensureStorageDir), чтобы не писать на системный диск, пока нужный диск не подключён.
      const existed = fs.existsSync(storagePath)
      try {
        fs.mkdirSync(storagePath, { recursive: true })
      } catch (err) {
        return fail(reply, 400, `Не удалось создать каталог хранилища: ${(err as Error).message}`)
      }
      if (!existed) createdDir = storagePath
    }
    const now = Date.now()
    const passwordHash = await hashPassword(password)
    let info: any
    try {
      info = db
        .prepare(
          'INSERT INTO users (username, password_hash, quota_bytes, is_admin, storage_path, created_at) VALUES (?, ?, ?, ?, ?, ?)'
        )
        .run(username, passwordHash, quota, isAdmin, storagePath, now)
    } catch (err: any) {
      // Каталог уже создан — не оставляем его сиротой, если пользователя создать не удалось
      removeEmptyDir(createdDir)
      if (String(err?.code ?? '').startsWith('SQLITE_CONSTRAINT')) {
        return fail(reply, 409, 'Такой пользователь уже существует')
      }
      throw err
    }
    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid) as any
    return { user: serializeUser(row) }
  })

  app.patch('/api/admin/users/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const id = Number((req.params as any).id)
    const body = req.body as any
    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as any
    if (!row) return fail(reply, 404, 'Пользователь не найден')

    const updates: string[] = []
    const params: any[] = []

    // 1. Проверяем всё до записи в БД: иначе при ошибке миграции ответ будет 400,
    //    а квота/пароль/isAdmin уже изменятся.
    if (body?.quotaBytes !== undefined && body?.quotaBytes !== null && body?.quotaBytes !== '') {
      const q = Number(body.quotaBytes)
      if (Number.isNaN(q) || q < 0) return fail(reply, 400, 'Некорректная квота')
      updates.push('quota_bytes = ?')
      params.push(q)
    }

    if (body?.isAdmin !== undefined) {
      const makeAdmin = body.isAdmin === true || body.isAdmin === 1
      if (!makeAdmin) {
        // Иначе можно остаться без единого администратора и потерять доступ к настройкам
        if (id === userIdOf(req)) return fail(reply, 400, 'Нельзя снять права администратора с себя')
        const admins = db.prepare('SELECT COUNT(*) AS c FROM users WHERE is_admin = 1').get() as any
        if ((admins?.c ?? 0) <= 1) return fail(reply, 400, 'Это последний администратор')
      }
      updates.push('is_admin = ?')
      params.push(makeAdmin ? 1 : 0)
    }

    let passwordHash: string | null = null
    if (body?.password !== undefined && body?.password !== null && body?.password !== '') {
      const password = String(body.password)
      if (password.length < 6 || password.length > 128) {
        return fail(reply, 400, 'Пароль должен быть от 6 до 128 символов')
      }
      passwordHash = await hashPassword(password)
    }

    let targetPath: string | null = row.storage_path ?? null
    const storageChanged = body?.storagePath !== undefined
    if (storageChanged) {
      targetPath = body.storagePath === null ? null : String(body.storagePath).trim() || null
      if (targetPath === (row.storage_path ?? null)) {
        // путь не изменился — миграция не нужна
      } else if (isMigrationActive(id)) {
        return fail(reply, 409, 'Для этого пользователя уже выполняется миграция, дождитесь завершения')
      }
    }

    // 2. Запускаем миграцию. Если она не стартовала, в БД ещё ничего не записано.
    let migration: MigrationJob | null = null
    if (storageChanged && targetPath !== (row.storage_path ?? null)) {
      try {
        migration = await startUserMigration(id, targetPath)
      } catch (err: any) {
        if (isStorageError(err)) throw err
        return fail(reply, 400, err?.message ?? 'Не удалось запустить миграцию')
      }
    }

    // 3. Применяем изменения пользователя.
    if (passwordHash !== null) {
      updates.push('password_hash = ?')
      params.push(passwordHash)
      // Смена пароля должна выкинуть старые сессии этого пользователя
      updates.push('token_version = token_version + 1')
    }

    if (updates.length > 0) {
      params.push(id)
      db.prepare(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`).run(...params)
    }

    const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as any
    return { user: serializeUser(updated), migration: serializeMigration(migration) }
  })

  app.get('/api/admin/users/:id/migration', { preHandler: requireAdmin }, async (req) => {
    const id = Number((req.params as any).id)
    return { migration: serializeMigration(getMigrationJob(id)) }
  })

  app.delete('/api/admin/users/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const id = Number((req.params as any).id)
    if (id === userIdOf(req)) return fail(reply, 400, 'Нельзя удалить собственный аккаунт')
    const row = db.prepare('SELECT id FROM users WHERE id = ?').get(id) as any
    if (!row) return fail(reply, 404, 'Пользователь не найден')
    if (isMigrationActive(id)) {
      return fail(reply, 409, 'Нельзя удалять пользователя, пока идёт перенос его файлов')
    }
    try {
      deleteUserFiles(id)
    } catch (err) {
      // ?force=1 — аварийный выход, если каталог хранилища пропал навсегда:
      // удаляем пользователя, файлы (если они где-то есть) остаются сиротами
      if (String((req.query as any)?.force ?? '') !== '1' || !isStorageError(err)) throw err
      console.warn(`[admin] пользователь ${id} удалён без удаления файлов: хранилище недоступно`)
    }
    // Баннеры лежат не в узлах и каскадом не удаляются — иначе остаются сиротами в data/.
    fs.rmSync(path.join(config.dataDir, `banner-${id}.jpg`), { force: true })
    fs.rmSync(path.join(config.dataDir, `banner-${id}.gif`), { force: true })
    forgetMigrationJob(id)
    db.prepare('DELETE FROM users WHERE id = ?').run(id)
    return { ok: true }
  })

  // ---------- мониторинг сервера ----------

  app.get('/api/admin/server-stats', { preHandler: requireAdmin }, async (req) => {
    const userId = userIdOf(req)
    const percent = (used: number, total: number): number =>
      total > 0 ? Math.min(100, Math.max(0, Math.round((used / total) * 100))) : 0

    const threads = os.cpus().length || 1
    const cores = physicalCores(threads)
    const [load1, load5, load15] = os.loadavg()
    const cpuSample = await sampleCpuPercent()
    const cpuMhz = cpuFrequencyMhz()
    const cpuTempC = cpuTemperatureC()
    const memoryTotal = os.totalmem()
    const memoryFree = os.freemem()
    const memoryUsed = Math.max(0, memoryTotal - memoryFree)

    // Показываем диск, на котором реально лежат файлы этого админа.
    const dir = resolveUserFilesDir(userId)
    let disk = { total: 0, free: 0 }
    let available = true
    try {
      ensureStorageDir(dir)
      disk = diskInfo(dir)
    } catch (err) {
      if (!isStorageError(err)) throw err
      available = false
    }
    const diskUsed = Math.max(0, disk.total - disk.free)

    return {
      // В контейнере os.hostname() — это ID контейнера, поэтому имя задаётся снаружи.
      hostname: process.env.SERVER_NAME?.trim() || os.hostname(),
      uptime: os.uptime(),
      cpu: {
        // cores — логические CPU (для совместимости), physicalCores — реальные ядра.
        cores: threads,
        physicalCores: cores,
        threads,
        load1,
        load5,
        load15,
        percent: cpuSample ?? percent(load1, threads),
        source: cpuSample === null ? 'load' : 'proc',
        mhz: cpuMhz,
        tempC: cpuTempC,
      },
      memory: {
        total: memoryTotal,
        used: memoryUsed,
        free: memoryFree,
        percent: percent(memoryUsed, memoryTotal),
      },
      disk: {
        path: dir,
        total: disk.total,
        used: diskUsed,
        free: disk.free,
        percent: percent(diskUsed, disk.total),
        available,
      },
    }
  })

  // ---------- диски ----------

  app.get('/api/admin/disks', { preHandler: requireAdmin }, async () => {
    const currentDir = path.resolve(resolveFilesDir())
    let currentDev = -1
    try {
      currentDev = fs.statSync(currentDir).dev
    } catch {
      /* ignore */
    }

    const deviceNameByDev = new Map<number, string>()
    const mounts = fs
      .readFileSync('/proc/mounts', 'utf8')
      .split('\n')
      .filter((l) => l.startsWith('/dev/'))
      .map((l) => {
        const parts = l.split(/\s+/)
        return { device: parts[0], mount: parts[1] }
      })

    const candidates: string[] = []
    const seen = new Set<string>()
    const add = (p: string) => {
      const abs = path.resolve(p)
      if (!seen.has(abs)) {
        seen.add(abs)
        candidates.push(abs)
      }
    }

    for (const m of mounts) {
      if (m.mount.startsWith('/etc/')) continue
      add(m.mount)
    }
    for (const base of ['/data', '/mnt', '/media']) {
      add(base)
      try {
        for (const name of fs.readdirSync(base)) add(path.join(base, name))
      } catch {
        /* ignore */
      }
    }

    const byDev = new Map<number, { paths: string[]; total: number; free: number }>()
    for (const c of candidates) {
      try {
        const st = fs.statSync(c)
        if (!st.isDirectory()) continue
        const d = diskInfo(c)
        let g = byDev.get(st.dev)
        if (!g) {
          g = { paths: [], total: d.total, free: d.free }
          byDev.set(st.dev, g)
        }
        g.paths.push(c)
        if (d.total > g.total) {
          g.total = d.total
          g.free = d.free
        }
      } catch {
        /* ignore */
      }
    }

    for (const m of mounts) {
      try {
        const dev = fs.statSync(m.mount).dev
        if (!deviceNameByDev.has(dev)) deviceNameByDev.set(dev, m.device)
      } catch {
        /* ignore */
      }
    }

    const disks: any[] = []
    for (const [dev, g] of byDev) {
      const sorted = g.paths.slice().sort((a, b) => a.length - b.length)
      let rep: string
      if (dev === currentDev) {
        const prefix = g.paths
          .filter((p) => currentDir === p || currentDir.startsWith(p + '/'))
          .sort((a, b) => b.length - a.length)[0]
        rep = prefix ?? sorted[0]
      } else {
        rep = sorted[0]
      }
      disks.push({
        device: deviceNameByDev.get(dev) ?? null,
        path: rep,
        total: g.total,
        free: g.free,
        current: dev === currentDev,
      })
    }
    disks.sort((a, b) => Number(b.current) - Number(a.current) || b.free - a.free)
    return { disks }
  })

  // ---------- настройки ----------

  function currentSettings() {
    const storageDir = resolveFilesDir()
    let storageAvailable = true
    let disk = { total: 0, free: 0 }
    try {
      ensureStorageDir(storageDir)
      disk = diskInfo(storageDir)
    } catch (err) {
      if (!isStorageError(err)) throw err
      storageAvailable = false
    }
    return {
      defaultQuota: getDefaultQuota(),
      storageDir,
      storageAvailable,
      trashRetentionDays: config.trashRetentionDays,
      lyricsOnline: lyricsOnlineEnabled(),
      diskTotal: disk.total,
      diskFree: disk.free,
      userCount: (db.prepare('SELECT COUNT(*) AS c FROM users').get() as any).c,
    }
  }

  app.get('/api/admin/settings', { preHandler: requireAdmin }, async () => currentSettings())

  app.put('/api/admin/settings', { preHandler: requireAdmin }, async (req, reply) => {
    // PUT без тела не должен падать: раньше обращение к полям undefined давало 500
    const body = (req.body ?? {}) as any

    if (body.defaultQuota !== undefined && body.defaultQuota !== null && body.defaultQuota !== '') {
      const q = Number(body.defaultQuota)
      if (Number.isNaN(q) || q < 0) return fail(reply, 400, 'Некорректная квота по умолчанию')
      setSetting('default_quota', String(q))
    }

    if (body.lyricsOnline !== undefined) {
      // выключение убирает запросы к lrclib.net (наружу уходят артист и название трека)
      setSetting('lyrics_online', body.lyricsOnline ? '1' : '0')
    }

    if (body.storageDir !== undefined && body.storageDir !== null && String(body.storageDir).trim() !== '') {
      const newDir = path.resolve(String(body.storageDir).trim())
      const oldDir = path.resolve(resolveFilesDir())
      if (newDir !== oldDir) {
        try {
          await moveStorageRoot(oldDir, newDir)
          setSetting('storage_dir', newDir)
        } catch (err: any) {
          if (isStorageError(err)) throw err
          return fail(reply, 400, `Не удалось перенести хранилище: ${err.message}`)
        }
      }
    }

    return currentSettings()
  })
}
