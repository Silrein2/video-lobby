<script setup>
// /host        → create / resume a lobby (single active lobby across the whole site)
// /host/:code  → the host's control room
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'
import { useRouter } from 'vue-router'
import { ensureSignedIn } from '../firebase.js'
import { startServerClock, serverNow, watchLock, lockBlocks, createLobby, LobbyBusyError } from '../lib/lobby.js'
import { LOCK_STALE_MS } from '../constants.js'
import HostRoom from '../components/HostRoom.vue'
import ConnectError from '../components/ConnectError.vue'
import { useLoadTimeout, describeConnectError } from '../lib/watchdog.js'

const props = defineProps({ code: { type: String, default: '' } })
const router = useRouter()

const uid = ref('')
const lock = ref(undefined) // undefined = not loaded yet
const error = ref('')
const connectError = ref(null) // { message, code } when sign-in / first load fails
const creating = ref(false)
const now = ref(Date.now())
let stopLock = null
let clock = null

onMounted(async () => {
  try {
    const user = await ensureSignedIn()
    uid.value = user.uid
    startServerClock()
    stopLock = watchLock((l) => { lock.value = l })
    clock = setInterval(() => { now.value = Date.now() }, 5000)
  } catch (err) {
    connectError.value = { message: describeConnectError(err), code: err?.code || '' }
  }
})
const lockTimedOut = useLoadTimeout(() => !connectError.value && lock.value === undefined)
onBeforeUnmount(() => { stopLock?.(); clearInterval(clock) })

const mineActive = computed(() => lock.value && !lock.value.ended && lock.value.hostUid === uid.value)
const blocked = computed(() => { void now.value; return lockBlocks(lock.value, uid.value) })
const freeInMin = computed(() => {
  void now.value
  if (!blocked.value) return 0
  return Math.max(1, Math.ceil((LOCK_STALE_MS - (serverNow() - (lock.value.heartbeatAt || 0))) / 60000))
})

async function create() {
  creating.value = true
  error.value = ''
  try {
    const code = await createLobby(uid.value)
    router.replace(`/host/${code}`)
  } catch (err) {
    error.value = err instanceof LobbyBusyError ? err.message : `Could not create lobby: ${err.message || err}`
  } finally {
    creating.value = false
  }
}
</script>

<template>
  <div v-if="connectError" class="page"><ConnectError :message="connectError.message" :code="connectError.code" /></div>
  <div v-else-if="lockTimedOut" class="page"><ConnectError code="timeout/lock" /></div>
  <HostRoom v-else-if="props.code && uid" :key="props.code" :code="props.code.toUpperCase()" :uid="uid" />

  <div v-else class="page center">
    <div class="card narrow stack">
      <h1>Host a lobby</h1>

      <p v-if="lock === undefined && !error" class="muted">Connecting…</p>

      <template v-else-if="mineActive">
        <p>You already have a lobby running: <b class="mono">{{ lock.code }}</b></p>
        <router-link :to="`/host/${lock.code}`" class="btn primary big block">Resume lobby</router-link>
        <button class="btn block" :disabled="creating" @click="create">Start a new lobby instead</button>
        <p class="muted small">Starting a new one closes the old lobby and deletes its video.</p>
      </template>

      <template v-else-if="blocked">
        <div class="notice warn">
          Another lobby (<b class="mono">{{ lock.code }}</b>) is in progress. Only one lobby can run at a time.
        </div>
        <p class="muted small">
          You can start a new one when that host ends their lobby, or after they've been disconnected for
          {{ LOCK_STALE_MS / 60000 }} minutes (about {{ freeInMin }} min from now if they don't come back).
        </p>
        <router-link :to="`/j/${lock.code}`" class="btn block">Watch that lobby instead</router-link>
      </template>

      <template v-else-if="lock !== undefined">
        <p class="muted">You'll get a code and QR for viewers. Then upload the video (and an optional subtitle file).</p>
        <p v-if="lock && !lock.ended" class="muted small">The previous lobby has been idle and will be closed.</p>
        <button class="btn primary big block" :disabled="creating" @click="create">
          {{ creating ? 'Creating…' : 'Create lobby' }}
        </button>
      </template>

      <div v-if="error" class="notice err">{{ error }}</div>
      <router-link to="/" class="muted small">← Back</router-link>
    </div>
  </div>
</template>
