import { ref, watch, onBeforeUnmount } from 'vue'
import { CONNECT_TIMEOUT_MS } from '../constants.js'

/**
 * Becomes true if `isLoading()` stays true for longer than `ms`.
 * Resets as soon as loading finishes (e.g. a slow connection that does get through).
 */
export function useLoadTimeout(isLoading, ms = CONNECT_TIMEOUT_MS) {
  const timedOut = ref(false)
  let timer = null
  watch(
    isLoading,
    (loading) => {
      clearTimeout(timer)
      if (loading) timer = setTimeout(() => { timedOut.value = true }, ms)
      else timedOut.value = false
    },
    { immediate: true },
  )
  onBeforeUnmount(() => clearTimeout(timer))
  return timedOut
}

/** Plain-language message for connection/sign-in errors. */
export function describeConnectError(err) {
  const code = err?.code || ''
  if (code === 'auth/timeout') return 'Signing in to the server took too long.'
  if (code === 'auth/network-request-failed') return 'Couldn\'t reach the server. Check the internet connection.'
  if (code === 'auth/admin-restricted-operation' || code === 'auth/operation-not-allowed')
    return 'Anonymous sign-in is turned off in this Firebase project (Authentication → Sign-in method).'
  if (code === 'PERMISSION_DENIED' || /permission/i.test(err?.message || '')) return 'The server refused access (security rules).'
  return err?.message || String(err || 'Unknown error')
}
