<template>
  <div
    class="wavy-progress"
    role="progressbar"
    aria-valuemin="0"
    aria-valuemax="100"
    :aria-valuenow="clamped"
    :aria-label="label || 'Прогресс'"
  >
    <canvas ref="canvasEl" class="wavy-progress__canvas" aria-hidden="true"></canvas>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { ProgressStyle } from '@/api'

const props = withDefaults(
  defineProps<{ value: number; label?: string; shape?: ProgressStyle }>(),
  { label: '', shape: 'wavy' }
)

const clamped = computed(() => Math.max(0, Math.min(100, Math.round(props.value))))

const canvasEl = ref<HTMLCanvasElement | null>(null)
const HEIGHT = 16
const WAVELENGTH = 28
const AMPLITUDE = 5
const STROKE = 6
// 10px: после круглого наконечника волны остаётся видимый зазор до трека (а не 1px).
const GAP = 10
const WAVE_MS = 1600
/** Заполнение не телепортируется: волна переплывает к новому значению. */
const FILL_MS = 650

let ctx: CanvasRenderingContext2D | null = null
let width = 0
let dpr = 1
let raf = 0
let observer: ResizeObserver | null = null
let activeColor = '#D0BCFF'
let trackColor = '#4A4458'
let currentValue = 0
let fromValue = 0
let targetValue = 0
let animStart = 0
const reducedMotion =
  typeof window !== 'undefined' && window.matchMedia
    ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
    : false

function refreshColors(): void {
  const el = canvasEl.value
  if (!el) return
  const cs = getComputedStyle(el)
  activeColor = cs.getPropertyValue('--md-sys-color-primary').trim() || activeColor
  trackColor = cs.getPropertyValue('--md-sys-color-secondary-container').trim() || trackColor
}

function resize(): void {
  const el = canvasEl.value
  if (!el) return
  const rect = el.getBoundingClientRect()
  width = rect.width
  dpr = Math.min(window.devicePixelRatio || 1, 2)
  el.width = Math.max(1, Math.round(width * dpr))
  el.height = Math.round(HEIGHT * dpr)
  ctx = el.getContext('2d')
  ctx?.setTransform(dpr, 0, 0, dpr, 0, 0)
  refreshColors()
  draw(performance.now())
}

function drawTrack(x0: number, x1: number): void {
  if (!ctx) return
  const inset = STROKE / 2
  const start = Math.max(x0, inset)
  const end = Math.min(x1, width - inset)
  if (end - start <= inset) return
  ctx.beginPath()
  ctx.moveTo(start, HEIGHT / 2)
  ctx.lineTo(end, HEIGHT / 2)
  ctx.strokeStyle = trackColor
  ctx.lineWidth = STROKE
  ctx.lineCap = 'round'
  ctx.stroke()
}

/** Живая волна как в Nyampy: одна длина волны за 1600 мс, без швов на стыке. */
/** Ровная заполненная часть: круглые наконечники с обеих сторон, зазор, без волны. */
function drawFlatActive(x0: number, x1: number): void {
  if (!ctx) return
  const inset = STROKE / 2
  const start = Math.max(x0, inset)
  const end = Math.min(x1, width - inset)
  if (end - start <= 0.5) return
  ctx.beginPath()
  ctx.moveTo(start, HEIGHT / 2)
  ctx.lineTo(end, HEIGHT / 2)
  ctx.strokeStyle = activeColor
  ctx.lineWidth = STROKE
  ctx.lineCap = 'round'
  ctx.stroke()
}

function drawWave(x0: number, x1: number, now: number): void {
  if (!ctx || x1 <= x0) return
  const phase = reducedMotion ? 0 : ((now % WAVE_MS) / WAVE_MS) * WAVELENGTH
  const mid = HEIGHT / 2
  const step = WAVELENGTH / 16
  ctx.beginPath()
  let x = x0
  let y = mid + AMPLITUDE * Math.sin((2 * Math.PI * (x + phase)) / WAVELENGTH)
  ctx.moveTo(x, y)
  while (x < x1) {
    x = Math.min(x + step, x1)
    y = mid + AMPLITUDE * Math.sin((2 * Math.PI * (x + phase)) / WAVELENGTH)
    ctx.lineTo(x, y)
  }
  ctx.strokeStyle = activeColor
  ctx.lineWidth = STROKE
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.stroke()
}

function currentAt(now: number): number {
  if (!animStart) return currentValue
  const progress = Math.min(1, (now - animStart) / FILL_MS)
  const eased = 1 - Math.pow(1 - progress, 3)
  currentValue = fromValue + (targetValue - fromValue) * eased
  if (progress >= 1) {
    currentValue = targetValue
    animStart = 0
  }
  return currentValue
}

function setTarget(nextValue: number): void {
  const next = Math.max(0, Math.min(100, nextValue))
  if (next === targetValue) return
  fromValue = currentAt(performance.now())
  targetValue = next
  if (reducedMotion || Math.abs(targetValue - currentValue) < 0.01) {
    currentValue = targetValue
    animStart = 0
  } else {
    animStart = performance.now()
  }
  refreshColors()
  draw(performance.now())
  ensureLoop()
}

function draw(now: number): void {
  if (!ctx || width <= 0) return
  ctx.clearRect(0, 0, width, HEIGHT)
  const value = currentAt(now)
  const right = (width * value) / 100
  const wavy = props.shape !== 'flat'

  if (value <= 0.001) {
    // Пока прогресса нет — только плоский трек, как в M3 Expressive.
    drawTrack(0, width)
    return
  }
  if (value >= 99.999) {
    if (wavy) drawWave(0, width, now)
    else drawFlatActive(0, width)
    return
  }
  // Трек после заполненной части, с небольшим зазором; под ней трек не рисуется.
  drawTrack(right + GAP, width)
  if (wavy) drawWave(0, right, now)
  else drawFlatActive(0, right)
}

function needsLoop(): boolean {
  const wavePhase = props.shape !== 'flat' && props.value > 0.001
  return (
    !reducedMotion &&
    (wavePhase || animStart > 0 || Math.abs(currentValue - targetValue) > 0.01)
  )
}

function tick(now: number): void {
  draw(now)
  if (needsLoop()) raf = requestAnimationFrame(tick)
  else raf = 0
}

function ensureLoop(): void {
  if (raf || !needsLoop()) return
  raf = requestAnimationFrame(tick)
}

function stopLoop(): void {
  if (raf) cancelAnimationFrame(raf)
  raf = 0
}

watch(
  () => props.value,
  (value) => setTarget(value)
)

watch(
  () => props.shape,
  () => {
    refreshColors()
    draw(performance.now())
    ensureLoop()
  }
)

onMounted(() => {
  if (!canvasEl.value) return
  observer = new ResizeObserver(resize)
  observer.observe(canvasEl.value)
  targetValue = Math.max(0, Math.min(100, props.value))
  fromValue = 0
  currentValue = 0
  animStart = reducedMotion || targetValue <= 0 ? 0 : performance.now()
  if (reducedMotion) currentValue = targetValue
  resize()
  ensureLoop()
})

onBeforeUnmount(() => {
  stopLoop()
  observer?.disconnect()
  observer = null
})
</script>

<style scoped>
.wavy-progress {
  width: 100%;
  height: 16px;
}
.wavy-progress__canvas {
  display: block;
  width: 100%;
  height: 100%;
}
</style>
