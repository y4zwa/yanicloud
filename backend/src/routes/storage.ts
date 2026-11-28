import type { FastifyInstance } from 'fastify'
import { requireAuth, userIdOf } from '../auth.js'
import { getQuota, usedBytes } from '../nodes.js'
import { ensureStorageDir, resolveUserFilesDir, reservedQuotaBytes, isStorageError } from '../db.js'
import { diskInfo } from '../disk.js'

export async function storageRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/storage', { preHandler: requireAuth }, async (req) => {
    const userId = userIdOf(req)
    const used = usedBytes(userId)
    const quota = getQuota(userId)

    // Диск считаем по тому, где РЕАЛЬНО лежат файлы пользователя,
    // а не по глобальному storage_dir
    const dir = resolveUserFilesDir(userId)
    let available = true
    let disk = { total: 0, free: 0 }
    try {
      ensureStorageDir(dir)
      disk = diskInfo(dir)
    } catch (err) {
      if (!isStorageError(err)) throw err
      // Диск отключён/недоступен: отдаём статистику по БД, чтобы интерфейс
      // мог показать предупреждение, а не падать с 500.
      available = false
    }

    const reservedByOthers = reservedQuotaBytes(userId)

    // Без квоты ёмкость пользователя = свободно на диске + его собственные файлы.
    // Это максимум, который он может занять: всё остальное на диске уже принадлежит
    // другим пользователям YaniCloud и другим контейнерам.
    const availableTotal = available ? disk.free + used : 0
    const capacity = quota > 0 ? quota : availableTotal
    const remaining = quota > 0 ? Math.max(0, quota - used) : available ? disk.free : 0

    return {
      used,
      quota,
      // capacity — знаменатель для виджета; remaining — сколько можно добавить сейчас.
      capacity,
      remaining,
      percent: capacity > 0 ? Math.min(100, Math.round((used / capacity) * 100)) : 0,
      dir,
      available,
      diskTotal: disk.total,
      diskFree: disk.free,
      reservedByOthers,
      availableTotal,
    }
  })
}
