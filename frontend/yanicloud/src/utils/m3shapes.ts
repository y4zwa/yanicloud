/**
 * Геометрия фирменных фигур Material 3 (Cookie, Clover, Sunny, Pill).
 *
 * Путь генерируется один раз: 96 точек по мягкой волне и квадратичные кривые
 * между серединами отрезков. Так фигуры получаются гладкими и без «изломов»,
 * а масштабирование не искажает пропорции.
 */
export function createStaticM3ShapePath(
  cx: number,
  cy: number,
  baseR: number,
  lobes: number,
  lobeDepth: number,
  rotation = 0
): string {
  const numPts = 96
  const pts: [number, number][] = []
  for (let i = 0; i < numPts; i++) {
    const a = (i / numPts) * Math.PI * 2
    const r = baseR * (1 + Math.cos(a * lobes + rotation) * lobeDepth)
    pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r])
  }
  const len = pts.length
  const startMidX = (pts[len - 1][0] + pts[0][0]) * 0.5
  const startMidY = (pts[len - 1][1] + pts[0][1]) * 0.5
  let d = `M ${startMidX.toFixed(2)} ${startMidY.toFixed(2)}`
  for (let i = 0; i < len; i++) {
    const p0 = pts[i]
    const p1 = pts[(i + 1) % len]
    const midX = (p0[0] + p1[0]) * 0.5
    const midY = (p0[1] + p1[1]) * 0.5
    d += ` Q ${p0[0].toFixed(2)} ${p0[1].toFixed(2)} ${midX.toFixed(2)} ${midY.toFixed(2)}`
  }
  return `${d} Z`
}

// Центры фигур в системе координат 600×420, как у hero-карточки на главной.
export const STATIC_SHAPE_COOKIE = createStaticM3ShapePath(525, 86, 184, 8, 0.068, 0.2)
export const STATIC_SHAPE_CLOVER = createStaticM3ShapePath(490, 352, 146, 4, 0.11, 0.6)
export const STATIC_SHAPE_SUNNY = createStaticM3ShapePath(425, 206, 90, 12, 0.058, 0.1)
export const STATIC_SHAPE_PILL = createStaticM3ShapePath(556, 224, 54, 4, 0.088, 0.8)
