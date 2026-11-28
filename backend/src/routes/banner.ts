import fs from 'node:fs'
import path from 'node:path'
import type { FastifyInstance } from 'fastify'
import sharp from 'sharp'
import { db } from '../db.js'
import { config } from '../config.js'
import { requireAuth, fail, userIdOf, activeSession } from '../auth.js'
import {
  normalizeBannerCrop,
  normalizeBannerFit,
  normalizeBannerPosition,
  normalizeBannerZoom,
} from '../banner-settings.js'

const MAX_BANNER_BYTES = 25 * 1024 * 1024
const MAX_BANNER_DIMENSION = 2560

function jpegPath(userId: number): string {
  return path.join(config.dataDir, `banner-${userId}.jpg`)
}

function gifPath(userId: number): string {
  return path.join(config.dataDir, `banner-${userId}.gif`)
}

function isGif(buf: Buffer): boolean {
  const signature = buf.subarray(0, 6).toString('ascii')
  return signature === 'GIF87a' || signature === 'GIF89a'
}

/** Обычная картинка: приводим к JPEG, как и раньше. */
async function saveStill(buf: Buffer, dst: string): Promise<void> {
  const tmp = `${dst}.tmp`
  try {
    await sharp(buf, { limitInputPixels: 100_000_000 })
      .rotate()
      .resize(MAX_BANNER_DIMENSION, MAX_BANNER_DIMENSION, {
        fit: 'inside',
        withoutEnlargement: true,
      })
      .jpeg({ quality: 88 })
      .toFile(tmp)
    fs.renameSync(tmp, dst)
  } catch (err) {
    fs.rmSync(tmp, { force: true })
    throw err
  }
}

/**
 * Анимированный GIF: sharp с `animated: true` перекодирует все кадры,
 * поэтому анимация не теряется. Если сборка sharp не умеет писать GIF,
 * кладём оригинал без изменений — лучше тяжёлый баннер, чем статичная гифка.
 */
async function saveAnimated(buf: Buffer, dst: string): Promise<void> {
  const tmp = `${dst}.tmp`
  try {
    await sharp(buf, { animated: true, limitInputPixels: 100_000_000 })
      .resize(MAX_BANNER_DIMENSION, MAX_BANNER_DIMENSION, {
        fit: 'inside',
        withoutEnlargement: true,
      })
      .gif({ effort: 3 })
      .toFile(tmp)
    fs.renameSync(tmp, dst)
  } catch (err) {
    fs.rmSync(tmp, { force: true })
    if (buf.length <= MAX_BANNER_BYTES) {
      fs.writeFileSync(tmp, buf)
      fs.renameSync(tmp, dst)
      return
    }
    throw err
  }
}

function existingBanner(userId: number): { file: string; contentType: string } | null {
  const gif = gifPath(userId)
  if (fs.existsSync(gif)) return { file: gif, contentType: 'image/gif' }
  const jpg = jpegPath(userId)
  if (fs.existsSync(jpg)) return { file: jpg, contentType: 'image/jpeg' }
  return null
}

export async function bannerRoutes(app: FastifyInstance): Promise<void> {
  app.put('/api/banner', { preHandler: requireAuth }, async (req, reply) => {
    const userId = userIdOf(req)
    // Отсекаем заведомо большой файл до чтения тела: иначе пришлось бы принять весь аплоад.
    const declared = Number(req.headers['content-length'] ?? 0)
    if (Number.isFinite(declared) && declared > MAX_BANNER_BYTES + 1024 * 1024) {
      return fail(reply, 413, 'Файл больше 25 МБ')
    }
    const parts = req.parts()
    let buf: Buffer | null = null
    for await (const part of parts) {
      if (part.type !== 'file') continue
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of part.file) {
        const b = chunk as Buffer
        chunks.push(b)
        size += b.length
        if (size > MAX_BANNER_BYTES) {
          // Дочитываем остаток в никуда, чтобы не рвать соединение на середине multipart.
          part.file.resume()
          break
        }
      }
      if (size <= MAX_BANNER_BYTES) buf = Buffer.concat(chunks)
      break
    }
    if (!buf) return fail(reply, 400, 'Файл не найден или больше 25 МБ')

    const dstJpeg = jpegPath(userId)
    const dstGif = gifPath(userId)
    try {
      if (isGif(buf)) {
        await saveAnimated(buf, dstGif)
        fs.rmSync(dstJpeg, { force: true })
      } else {
        await saveStill(buf, dstJpeg)
        fs.rmSync(dstGif, { force: true })
      }
      db.prepare('UPDATE users SET banner = 1 WHERE id = ?').run(userId)
      return { ok: true }
    } catch {
      return fail(reply, 422, 'Не удалось обработать изображение')
    }
  })

  app.get('/api/banner', async (req, reply) => {
    let userId: number | null = null
    let mediaTv: number | null = null
    const t = (req.query as any)?.t
    if (t) {
      try {
        const payload = app.jwt.verify(t) as any
        if (payload?.kind === 'banner') {
          userId = Number(payload.sub)
          mediaTv = Number(payload.tv ?? 0)
        }
      } catch {
        /* ignore */
      }
    } else {
      try {
        await req.jwtVerify()
        userId = activeSession(req)?.id ?? null
      } catch {
        /* ignore */
      }
    }
    if (!userId) return fail(reply, 401, 'Unauthorized')

    const row = db.prepare('SELECT banner, token_version FROM users WHERE id = ?').get(userId) as any
    // Медиа-токен отзывается вместе с сессией: смена пароля увеличивает token_version.
    if (mediaTv !== null && mediaTv !== Number(row?.token_version ?? 0)) {
      return fail(reply, 401, 'Unauthorized')
    }
    const banner = existingBanner(userId)
    if (!row?.banner || !banner) return fail(reply, 404, 'Баннер не найден')
    reply.header('Content-Type', banner.contentType)
    reply.header('Content-Length', fs.statSync(banner.file).size)
    reply.header('Cache-Control', 'public, max-age=3600')
    return reply.send(fs.createReadStream(banner.file))
  })

  app.patch('/api/banner', { preHandler: requireAuth }, async (req) => {
    const userId = userIdOf(req)
    const body = (req.body || {}) as any
    const current = db
      .prepare('SELECT banner_fit, banner_position, banner_zoom, banner_crop FROM users WHERE id = ?')
      .get(userId) as any
    const fit = normalizeBannerFit(body.fit === undefined ? current?.banner_fit : body.fit)
    const position = normalizeBannerPosition(body.position === undefined ? current?.banner_position : body.position)
    const zoom = normalizeBannerZoom(body.zoom === undefined ? current?.banner_zoom : body.zoom)
    const crop = normalizeBannerCrop(body.crop === undefined ? current?.banner_crop : body.crop)
    db.prepare(
      'UPDATE users SET banner_fit = ?, banner_position = ?, banner_zoom = ?, banner_crop = ? WHERE id = ?'
    ).run(fit, position, zoom, crop, userId)
    return { ok: true, fit, position, zoom, crop }
  })

  app.delete('/api/banner', { preHandler: requireAuth }, async (req) => {
    const userId = userIdOf(req)
    fs.rmSync(jpegPath(userId), { force: true })
    fs.rmSync(gifPath(userId), { force: true })
    db.prepare('UPDATE users SET banner = 0 WHERE id = ?').run(userId)
    return { ok: true }
  })

  app.post('/api/banner-url', { preHandler: requireAuth }, async (req) => {
    const userId = userIdOf(req)
    const row = db
      .prepare(
        'SELECT banner, banner_fit, banner_position, banner_zoom, banner_crop, token_version FROM users WHERE id = ?'
      )
      .get(userId) as any
    const fit = normalizeBannerFit(row?.banner_fit)
    const position = normalizeBannerPosition(row?.banner_position)
    const zoom = normalizeBannerZoom(row?.banner_zoom)
    const crop = normalizeBannerCrop(row?.banner_crop)
    if (!row?.banner || !existingBanner(userId)) return { url: null, fit, position, zoom, crop }
    const token = app.jwt.sign(
      { sub: String(userId), kind: 'banner', tv: Number(row?.token_version ?? 0) },
      { expiresIn: '12h' }
    )
    return { url: `/api/banner?t=${token}`, fit, position, zoom, crop }
  })
}
