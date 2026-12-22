<script setup>
import { APP_VERSION } from '../constants.js'
</script>

<template>
  <div class="version-label">v{{ APP_VERSION }}</div>
</template>

<style scoped>
.version-label {
  position: fixed;
  left: max(8px, env(safe-area-inset-left));
  bottom: max(6px, env(safe-area-inset-bottom));
  font-family: var(--mono);
  font-size: 11px;
  color: var(--faint);
  pointer-events: none;
  z-index: 1000;
}
</style>
