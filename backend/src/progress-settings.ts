/**
 * Форма индикатора нагрузки в мониторинге:
 * - `wavy` — живая волна (как в Nyampy);
 * - `flat` — ровная заполненная полоска, зазор и ровный трек.
 */
export type ProgressStyle = 'wavy' | 'flat'

export const PROGRESS_STYLES: readonly ProgressStyle[] = ['wavy', 'flat']

/** Безопасный дефолт для старых аккаунтов и битых значений. */
export function normalizeProgressStyle(value: unknown): ProgressStyle {
  return value === 'flat' ? 'flat' : 'wavy'
}

/** Строгий разбор для API: `null`, если пришло что-то кроме wavy/flat. */
export function parseProgressStyle(value: unknown): ProgressStyle | null {
  const raw = String(value ?? '')
    .trim()
    .toLowerCase()
  return (PROGRESS_STYLES as readonly string[]).includes(raw) ? (raw as ProgressStyle) : null
}
