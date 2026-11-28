/**
 * Что показывать на главной вместо баннера справа:
 * - `banner` — картинка пользователя, а если её нет — матовое стекло;
 * - `stats` — компактный мониторинг сервера (только администратор).
 *
 * Значение хранится у пользователя, поэтому на другом устройстве выбор сохраняется.
 */
export type HeroMode = 'banner' | 'stats'

export const HERO_MODES: readonly HeroMode[] = ['banner', 'stats']

/** Неизвестное/битое значение считаем баннером — это безопасный дефолт. */
export function normalizeHeroMode(value: unknown): HeroMode {
  return value === 'stats' ? 'stats' : 'banner'
}

/** Строгий разбор для API: `null`, если пришло что-то кроме banner/stats. */
export function parseHeroMode(value: unknown): HeroMode | null {
  const raw = String(value ?? '')
    .trim()
    .toLowerCase()
  return (HERO_MODES as readonly string[]).includes(raw) ? (raw as HeroMode) : null
}
