<template>
  <div class="hero-glass">
    <div class="hero-glass__content">
      <div class="hero-glass__icon">
        <v-icon :icon="loading ? 'mdi-cloud-outline' : 'mdi-image-outline'" size="46" color="primary"></v-icon>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
withDefaults(defineProps<{ loading?: boolean }>(), {
  loading: false,
})
</script>

<style scoped>
.hero-glass {
  position: absolute;
  inset: 0;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--md-sys-color-surface-container);
}
.hero-glass__content {
  position: relative;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: center;
}
.hero-glass__icon {
  width: 88px;
  height: 88px;
  border-radius: 28px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: color-mix(in srgb, var(--md-sys-color-primary) 15%, transparent);
  border: 1px solid color-mix(in srgb, var(--md-sys-color-primary) 20%, transparent);
  box-shadow: 0 18px 50px rgba(0, 0, 0, 0.18);
}
</style>
