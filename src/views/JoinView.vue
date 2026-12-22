<script setup>
import { ref, computed } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { normalizeCode, isValidCode } from '../lib/code.js'
import { CODE_LENGTH } from '../constants.js'

const router = useRouter()
const route = useRoute()
const code = ref(normalizeCode(route.query.code))
const valid = computed(() => isValidCode(code.value))

function onInput(e) {
  code.value = normalizeCode(e.target.value)
  e.target.value = code.value
}
function submit() {
  if (valid.value) router.push(`/j/${code.value}`)
}
</script>

<template>
  <div class="page center">
    <form class="card narrow stack" @submit.prevent="submit">
      <h1>Join a lobby</h1>
      <p class="muted small">Enter the {{ CODE_LENGTH }}-character code on the host's screen, or scan its QR code with your camera.</p>
      <input
        class="input code-input"
        :value="code"
        :maxlength="CODE_LENGTH + 2"
        inputmode="text"
        autocapitalize="characters"
        autocomplete="off"
        autocorrect="off"
        spellcheck="false"
        placeholder="ABC123"
        aria-label="Lobby code"
        autofocus
        @input="onInput"
      />
      <button class="btn primary big block" :disabled="!valid">Join</button>
      <router-link to="/" class="muted small">← Back</router-link>
    </form>
  </div>
</template>
