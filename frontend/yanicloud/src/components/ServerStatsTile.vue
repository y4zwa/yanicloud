<template>
  <div class="server-stats">
    <header class="server-stats__head">
      <div class="server-stats__badge">
        <v-icon icon="mdi-server-outline" size="22" color="primary"></v-icon>
      </div>
      <div class="server-stats__identity">
        <div class="server-stats__name">{{ stats?.hostname ?? 'Сервер' }}</div>
        <div class="server-stats__state">{{ stateLine }}</div>
      </div>
      <v-icon
        v-if="error"
        icon="mdi-alert-circle-outline"
        size="20"
        color="warning"
        title="Нет связи с сервером"
        class="server-stats__warn"
      ></v-icon>
    </header>

    <div class="server-stats__metrics">
      <section class="metric" :title="cpuTitle">
        <div class="metric__icon">
          <v-icon icon="mdi-cpu-64-bit" size="22" color="primary"></v-icon>
        </div>
        <div class="metric__body">
          <div class="metric__top">
            <span class="metric__label">Процессор</span>
            <span class="metric__value">{{ stats ? `${cpuPercent}%` : '—' }}</span>
          </div>
          <WavyProgress :value="cpuPercent" :shape="shape" label="Процессор" />
          <div class="metric__sub">{{ cpuSub }}</div>
        </div>
      </section>

      <section class="metric" :title="memoryTitle">
        <div class="metric__icon">
          <v-icon icon="mdi-memory" size="22" color="primary"></v-icon>
        </div>
        <div class="metric__body">
          <div class="metric__top">
            <span class="metric__label">Память</span>
            <span class="metric__value">{{ stats ? `${memoryPercent}%` : '—' }}</span>
          </div>
          <WavyProgress :value="memoryPercent" :shape="shape" label="Память" />
          <div class="metric__sub">{{ memorySub }}</div>
        </div>
      </section>

      <section class="metric" :title="diskTitle">
        <div class="metric__icon">
          <v-icon icon="mdi-harddisk" size="22" color="primary"></v-icon>
        </div>
        <div class="metric__body">
          <div class="metric__top">
            <span class="metric__label">Диск</span>
            <span class="metric__value">{{ stats ? `${diskPercent}%` : '—' }}</span>
          </div>
          <WavyProgress :value="diskPercent" :shape="shape" label="Диск" />
          <div class="metric__sub">{{ diskSub }}</div>
        </div>
      </section>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { getServerStats, type ProgressStyle, type ServerStats } from '@/api'
import { formatBytes } from '@/utils/format'
import WavyProgress from '@/components/WavyProgress.vue'

withDefaults(defineProps<{ shape?: ProgressStyle }>(), { shape: 'wavy' })

const stats = ref<ServerStats | null>(null)
const loading = ref(false)
const error = ref('')
let timer: number | undefined

const cpuPercent = computed(() => stats.value?.cpu.percent ?? 0)
const memoryPercent = computed(() => stats.value?.memory.percent ?? 0)
const diskPercent = computed(() => stats.value?.disk.percent ?? 0)
const uptimeLabel = computed(() => (stats.value ? formatUptime(stats.value.uptime) : ''))

const stateLine = computed(() => {
  if (!stats.value) return error.value ? 'нет связи' : 'подключение…'
  return error.value ? `аптайм ${uptimeLabel.value} · нет связи` : `аптайм ${uptimeLabel.value}`
})

function plural(n: number, one: string, few: string, many: string): string {
  const mod10 = n % 10
  const mod100 = n % 100
  if (mod10 === 1 && mod100 !== 11) return one
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return few
  return many
}

const cpuSummary = computed(() => {
  const cpu = stats.value?.cpu
  if (!cpu) return ''
  const cores = cpu.physicalCores ?? cpu.cores
  const threads = cpu.threads ?? cpu.cores
  if (cores === threads) {
    return `${threads} ${plural(threads, 'ядро', 'ядра', 'ядер')}`
  }
  return `${cores} ${plural(cores, 'ядро', 'ядра', 'ядер')} · ${threads} ${plural(
    threads,
    'поток',
    'потока',
    'потоков'
  )}`
})

/** Живые показатели CPU, чтобы строка не выглядела мёртвой при 0% загрузки. */
const cpuLive = computed(() => {
  const cpu = stats.value?.cpu
  if (!cpu) return [] as string[]
  const parts: string[] = []
  if (cpu.mhz) parts.push(`${(cpu.mhz / 1000).toFixed(2)} ГГц`)
  if (cpu.tempC) parts.push(`${cpu.tempC}°C`)
  return parts
})

const cpuSub = computed(() => {
  const load = stats.value ? `нагрузка ${stats.value.cpu.load1.toFixed(2)}` : ''
  const parts = [cpuSummary.value, load, ...cpuLive.value].filter(Boolean)
  return parts.length ? parts.join(' · ') : 'ядро · потоки'
})
const memorySub = computed(() =>
  stats.value ? `${formatBytes(stats.value.memory.used)} из ${formatBytes(stats.value.memory.total)}` : 'память сервера'
)
const diskSub = computed(() => {
  if (!stats.value) return 'хранилище'
  if (!stats.value.disk.available) return 'диск не подключён'
  return `${formatBytes(stats.value.disk.used)} из ${formatBytes(stats.value.disk.total)}`
})

const cpuTitle = computed(() => {
  if (!stats.value) return 'Процессор'
  const parts = [
    'Процессор',
    cpuSummary.value,
    ...cpuLive.value,
    `нагрузка ${stats.value.cpu.load1.toFixed(2)}`,
  ].filter(Boolean)
  return parts.join(' · ')
})
const memoryTitle = computed(() =>
  stats.value
    ? `Память · ${formatBytes(stats.value.memory.used)} из ${formatBytes(stats.value.memory.total)}`
    : 'Память'
)
const diskTitle = computed(() => {
  if (!stats.value) return 'Диск'
  if (!stats.value.disk.available) return 'Диск не подключён'
  return `Диск · ${formatBytes(stats.value.disk.used)} из ${formatBytes(stats.value.disk.total)}`
})

function formatUptime(seconds: number): string {
  const days = Math.floor(seconds / 86400)
  const hours = Math.floor((seconds % 86400) / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  if (days > 0) return `${days} д ${hours} ч`
  if (hours > 0) return `${hours} ч ${minutes} мин`
  return `${minutes} мин`
}

async function load(): Promise<void> {
  if (loading.value) return
  loading.value = true
  try {
    stats.value = await getServerStats()
    error.value = ''
  } catch {
    error.value = 'Нет связи с сервером'
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  void load()
  timer = window.setInterval(() => {
    if (!document.hidden) void load()
  }, 5000)
})

onBeforeUnmount(() => {
  window.clearInterval(timer)
})
</script>

<style scoped>
.server-stats {
  position: absolute;
  inset: 0;
  padding: 26px 30px;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 18px;
  overflow: hidden;
  background: var(--md-sys-color-surface-container);
}
.server-stats__head {
  position: relative;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: 12px;
  flex-shrink: 0;
}
.server-stats__badge {
  width: 44px;
  height: 44px;
  border-radius: 16px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: color-mix(in srgb, var(--md-sys-color-primary) 14%, transparent);
  border: 1px solid color-mix(in srgb, var(--md-sys-color-primary) 18%, transparent);
  flex-shrink: 0;
}
.server-stats__identity {
  min-width: 0;
  flex: 1;
}
.server-stats__name {
  font-size: 16px;
  font-weight: 600;
  line-height: 1.2;
  color: var(--md-sys-color-on-surface);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.server-stats__state {
  margin-top: 2px;
  font-size: 12px;
  font-weight: 500;
  color: var(--md-sys-color-on-surface-variant);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.server-stats__warn {
  flex-shrink: 0;
}
.server-stats__metrics {
  position: relative;
  z-index: 2;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  justify-content: space-evenly;
  gap: 14px;
}
.metric {
  display: grid;
  grid-template-columns: 40px minmax(0, 1fr);
  gap: 12px;
  align-items: center;
}
.metric__icon {
  width: 40px;
  height: 40px;
  border-radius: 14px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: color-mix(in srgb, var(--md-sys-color-primary) 11%, transparent);
  border: 1px solid color-mix(in srgb, var(--md-sys-color-primary) 14%, transparent);
}
.metric__body {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.metric__top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
}
.metric__label {
  font-size: 12px;
  font-weight: 500;
  letter-spacing: 0.1px;
  color: var(--md-sys-color-on-surface-variant);
}
.metric__value {
  font-size: 16px;
  font-weight: 600;
  line-height: 1;
  font-variant-numeric: tabular-nums;
  color: var(--md-sys-color-on-surface);
}
.metric__sub {
  font-size: 12px;
  font-weight: 500;
  color: var(--md-sys-color-on-surface-variant);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-variant-numeric: tabular-nums;
}
</style>
