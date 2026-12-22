<script setup>
// Draws subtitles over the video from parsed cues. Our own overlay (not <track>) so it looks
// the same everywhere and keeps working with playsinline on iPhone.
import { ref, watch, onMounted, onBeforeUnmount } from 'vue'
import { activeCues, formatCueHtml } from '../lib/subtitles.js'

const props = defineProps({
  video: { type: Object, default: null }, // HTMLVideoElement
  cues: { type: Array, default: () => [] },
  enabled: { type: Boolean, default: true },
  large: { type: Boolean, default: false },
  lift: { type: Boolean, default: false }, // raise above fullscreen controls while they're shown
})

const lines = ref([])
let raf = 0
let lastKey = ''

function tick() {
  raf = requestAnimationFrame(tick)
  if (!props.enabled || !props.video || !props.cues.length) {
    if (lastKey) { lines.value = []; lastKey = '' }
    return
  }
  const active = activeCues(props.cues, props.video.currentTime)
  const key = active.map((c) => c.s + ':' + c.e).join('|')
  if (key === lastKey) return
  lastKey = key
  lines.value = active.map((c) => formatCueHtml(c.t))
}

watch(() => props.cues, () => { lastKey = '__reset' })
onMounted(() => { raf = requestAnimationFrame(tick) })
onBeforeUnmount(() => cancelAnimationFrame(raf))
</script>

<template>
  <div class="subs" :class="{ large, lift }" aria-live="off">
    <!-- formatCueHtml escapes all HTML except bare <i>/<b>/<u> -->
    <span v-for="(html, i) in lines" :key="i" class="cue" v-html="html" />
  </div>
</template>

<style scoped>
.subs {
  position: absolute;
  left: 4%;
  right: 4%;
  bottom: 6%;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  pointer-events: none;
  text-align: center;
  z-index: 3;
}
.cue {
  display: inline-block;
  max-width: 100%;
  padding: 2px 10px;
  border-radius: 6px;
  background: rgba(0, 0, 0, 0.62);
  color: #fff;
  font-size: clamp(14px, 2.6vw, 26px);
  line-height: 1.3;
  font-weight: 550;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.8);
  white-space: pre-line;
}
.large .cue { font-size: clamp(18px, 3.4vw, 40px); }
.subs { transition: bottom 0.25s; }
.subs.lift { bottom: calc(96px + env(safe-area-inset-bottom)); }
</style>
