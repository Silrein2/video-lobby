<script setup>
// Shown instead of an endless "Connecting…". The details line lets a user report exactly
// what their device saw (device / browser string, app version, error code).
import { APP_VERSION } from '../constants.js'

defineProps({
  title: { type: String, default: 'Couldn\'t connect' },
  message: { type: String, default: 'The connection to the lobby server is taking too long.' },
  code: { type: String, default: '' },
})

const ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''
const retry = () => window.location.reload()
</script>

<template>
  <div class="card narrow stack connect-error">
    <h1>{{ title }}</h1>
    <div class="notice err">{{ message }}</div>
    <p class="muted small">
      Try again. If it keeps failing, try turning off content blockers or iCloud Private Relay for this site,
      switching networks (e.g. mobile data), or updating the device.
    </p>
    <button class="btn primary block" @click="retry">Retry</button>
    <details class="small muted">
      <summary>Details for the host</summary>
      <p class="mono details">v{{ APP_VERSION }}<template v-if="code"> · {{ code }}</template><br />{{ ua }}</p>
    </details>
  </div>
</template>

<style scoped>
.connect-error { margin: 8vh auto 0; }
.details { word-break: break-word; margin-top: 6px; }
summary { cursor: pointer; }
</style>
