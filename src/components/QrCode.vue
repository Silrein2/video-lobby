<script setup>
import { ref, watchEffect } from 'vue'
import QRCode from 'qrcode'

const props = defineProps({ text: { type: String, required: true }, size: { type: Number, default: 240 } })
const src = ref('')

watchEffect(async () => {
  src.value = await QRCode.toDataURL(props.text, {
    width: props.size * 2, // crisp on retina
    margin: 1,
    errorCorrectionLevel: 'M',
    color: { dark: '#0e0f13', light: '#ffffff' },
  })
})
</script>

<template>
  <img v-if="src" :src="src" :width="size" :height="size" alt="QR code to join the lobby" class="qr" />
</template>

<style scoped>
.qr { display: block; border-radius: 10px; background: #fff; max-width: 100%; height: auto; }
</style>
