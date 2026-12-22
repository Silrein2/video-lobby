<script setup>
import { firebaseConfigured } from './firebase.js'
import VersionLabel from './components/VersionLabel.vue'
</script>

<template>
  <div v-if="!firebaseConfigured" class="page center">
    <div class="card narrow">
      <h1>Firebase not configured</h1>
      <p class="muted">Copy <code>.env.example</code> to <code>.env.local</code>, fill in your web app config (including the Realtime Database URL), then restart <code>npm run dev</code>.</p>
    </div>
  </div>
  <router-view v-else />
  <VersionLabel />
</template>
